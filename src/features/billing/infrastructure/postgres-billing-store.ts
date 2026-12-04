import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import {
  CapabilityNotActivatedError,
  CLOSED_CAPABILITIES,
  CommandRejection,
  PRIVILEGE_REFUSALS,
  refusedPrivilege,
  rejectionForConstraint,
  violatedConstraint,
  type Database,
  type DatabaseTransaction,
  type RejectionCode,
} from '@/features/platform';
import {
  advancePayment,
  advanceRefund,
  type PaymentPurpose,
  type PaymentState,
  type RefundState,
} from '../domain/payment';
import { directIntent } from '../domain/direct-intent';
import { luxplusIntent } from '../domain/luxplus-intent';
import type { SettlementKind } from '../domain/settlement';
import type {
  DirectBillingStore,
  DirectPaymentAttempt,
  GatewayEvent,
  LuxplusBillingStore,
  LockedPayment,
  PaymentRecord,
  RefundRecord,
} from '../application/ports';

interface PaymentRow {
  readonly id: string;
  readonly payer_party_id: string;
  readonly created_by_user_id: string;
  readonly purpose: PaymentPurpose;
  readonly amount_minor: string;
  readonly currency: string;
  readonly provider: string;
  readonly provider_payment_id: string | null;
  readonly request_hash: string;
  readonly state: PaymentState;
  readonly direct_intent: unknown;
  readonly luxplus_intent: unknown;
  readonly idempotency_key: string;
}

interface RefundRow {
  readonly id: string;
  readonly payment_id: string;
  readonly amount_minor: string;
  readonly currency: string;
  readonly state: RefundState;
  readonly provider: string;
  readonly provider_payment_id: string;
}

// Legacy Billing can read the schema restored by the down of migration 75 (or 76). The JSON keys are absent there.
const PAYMENT_COLUMNS =
  sql.raw(`p.id, p.payer_party_id, p.created_by_user_id, p.purpose, p.amount_minor::text AS amount_minor,
  p.currency, p.provider, p.provider_payment_id, p.request_hash, p.state, p.idempotency_key,
  to_jsonb(p)->'direct_intent' AS direct_intent, to_jsonb(p)->'luxplus_intent' AS luxplus_intent`);

/**
 * Settlement `luxplus` que apura o pagamento `p` (W24, migration 76): reached through the committed `buy_luxplus` of the
 * same attempt (indexed idempotency record) and checked against `settlement.payment_id`. Read through JSON so the query
 * still parses on the schema of migration 75, where no Luxplus payment exists.
 */
const LUXPLUS_SETTLEMENT = (payment: string) =>
  sql.raw(`SELECT s.id FROM app.idempotency_record i
    JOIN app.settlement s ON s.operation_id = i.operation_id AND s.kind = 'luxplus'
   WHERE ${payment}.purpose = 'luxplus' AND i.scope = 'user:' || ${payment}.created_by_user_id::text
     AND i.idempotency_key = ${payment}.idempotency_key AND i.command = 'buy_luxplus' AND i.outcome = 'committed'
     AND to_jsonb(s)->>'payment_id' = ${payment}.id::text`);
const REFUND_COLUMNS =
  sql.raw(`r.id, r.payment_id, r.amount_minor::text AS amount_minor, r.currency, r.state, p.provider,
  p.provider_payment_id`);

const toPayment = (row: PaymentRow): PaymentRecord => ({
  id: row.id,
  payerPartyId: row.payer_party_id,
  createdByUserId: row.created_by_user_id,
  purpose: row.purpose,
  amountMinor: BigInt(row.amount_minor),
  currency: row.currency,
  provider: row.provider,
  providerPaymentId: row.provider_payment_id,
  requestHash: row.request_hash,
  state: row.state,
  ...(row.direct_intent === null
    ? {}
    : { idempotencyKey: row.idempotency_key, directIntent: directIntent.parse(row.direct_intent) }),
  ...(row.luxplus_intent == null
    ? {}
    : {
        idempotencyKey: row.idempotency_key,
        luxplusIntent: luxplusIntent.parse(row.luxplus_intent),
      }),
});

const toRefund = (row: RefundRow): RefundRecord => ({
  id: row.id,
  paymentId: row.payment_id,
  amountMinor: BigInt(row.amount_minor),
  currency: row.currency,
  state: row.state,
  provider: row.provider,
  providerPaymentId: row.provider_payment_id,
});

/** K5 fechada no banco (`payments_not_activated`): funcionalidade fechada, não falha (ADR-0035 §8). */
function closedCapability(error: unknown): never {
  if (refusedPrivilege(error) === 'payments_not_activated')
    throw new CapabilityNotActivatedError('payments');
  throw error;
}

type AttemptRow = PaymentRow & {
  readonly booking_id: string | null;
  readonly refund_state: RefundState | null;
  readonly rejected_code: RejectionCode | null;
};

const attempt = (row: AttemptRow | undefined): DirectPaymentAttempt | null =>
  row === undefined
    ? null
    : {
        payment: toPayment(row),
        bookingId: row.booking_id,
        refundState: row.refund_state,
        rejectedCode: row.rejected_code,
      };

// Evento já registrado por outra transação: desfaz a corrente e responde `duplicate`.
class DuplicateEvent extends Error {}

/**
 * Billing no PostgreSQL (ADR-0035). Toda transição de pagamento ou estorno trava a linha (`FOR UPDATE`) antes de decidir;
 * o banco repete as regras nos gatilhos. Instantes sempre do relógio do banco.
 */
export function createPostgresBillingStore(
  db: Database,
): DirectBillingStore<DatabaseTransaction> & LuxplusBillingStore<DatabaseTransaction> {
  async function own<T>(work: (tx: DatabaseTransaction) => Promise<T>): Promise<T> {
    try {
      return await db.transaction().execute(work);
    } catch (error) {
      return closedCapability(error);
    }
  }

  async function paymentById(tx: Database | DatabaseTransaction, id: string, lock: boolean) {
    const { rows } =
      await sql<PaymentRow>`SELECT ${PAYMENT_COLUMNS} FROM app.payment p WHERE p.id = ${id}::uuid
      ${lock ? sql`FOR UPDATE` : sql``}`.execute(tx);
    return rows[0] === undefined ? null : toPayment(rows[0]);
  }

  async function refundById(tx: Database | DatabaseTransaction, id: string, lock: boolean) {
    const { rows } = await sql<RefundRow>`SELECT ${REFUND_COLUMNS}
      FROM app.refund r JOIN app.payment p ON p.id = r.payment_id WHERE r.id = ${id}::uuid
      ${lock ? sql`FOR UPDATE OF r` : sql``}`.execute(tx);
    return rows[0] === undefined ? null : toRefund(rows[0]);
  }

  async function setPayment(
    tx: DatabaseTransaction,
    id: string,
    state: PaymentState,
    reference: string | null,
  ) {
    await sql`UPDATE app.payment SET state = ${state}, provider_payment_id = coalesce(provider_payment_id, ${reference})
              WHERE id = ${id}::uuid`.execute(tx);
  }

  async function setRefund(
    tx: DatabaseTransaction,
    id: string,
    state: RefundState,
    reference: string | null,
  ) {
    await sql`UPDATE app.refund SET state = ${state}, provider_refund_id = coalesce(provider_refund_id, ${reference})
              WHERE id = ${id}::uuid`.execute(tx);
  }

  /** Aplica um evento autenticado sob a trava do objeto; devolve o resultado e o objeto resolvido. */
  async function applyEvent(tx: DatabaseTransaction, provider: string, event: GatewayEvent) {
    if ('providerPaymentId' in event) {
      const { rows } = await sql<{ id: string }>`SELECT id FROM app.payment
        WHERE provider = ${provider} AND provider_payment_id = ${event.providerPaymentId} FOR UPDATE`.execute(
        tx,
      );
      const payment = rows[0] === undefined ? null : await paymentById(tx, rows[0].id, false);
      if (payment === null)
        return { outcome: 'unknown_object' as const, paymentId: null, refundId: null };
      const transition = advancePayment(
        payment.state,
        event.type === 'payment.approved' ? 'approved' : 'failed',
      );
      if (transition.kind === 'advance') await setPayment(tx, payment.id, transition.to, null);
      const outcome = transition.kind === 'advance' ? ('applied' as const) : ('no_change' as const);
      return { outcome, paymentId: payment.id, refundId: null };
    }
    const refund = /^[0-9a-f-]{36}$/.test(event.refundId)
      ? await refundById(tx, event.refundId, true)
      : null;
    if (refund === null || refund.provider !== provider)
      return { outcome: 'unknown_object' as const, paymentId: null, refundId: null };
    const transition = advanceRefund(
      refund.state,
      event.type === 'refund.succeeded' ? 'succeeded' : 'failed',
    );
    if (transition.kind === 'advance')
      await setRefund(tx, refund.id, transition.to, event.providerRefundId);
    const outcome = transition.kind === 'advance' ? ('applied' as const) : ('no_change' as const);
    return { outcome, paymentId: refund.paymentId, refundId: refund.id };
  }

  return {
    async openPayment(draft, validateNew) {
      try {
        return await own(async (tx) => {
          const byAttempt = () =>
            sql<PaymentRow>`SELECT ${PAYMENT_COLUMNS} FROM app.payment p
          WHERE p.created_by_user_id = ${draft.createdByUserId}::uuid
            AND p.idempotency_key = ${draft.idempotencyKey}`.execute(tx);
          if (validateNew !== undefined) {
            const {
              rows: [existing],
            } = await byAttempt();
            if (existing !== undefined) return toPayment(existing);
            await validateNew(tx);
          }
          const intent = draft.directIntent ?? draft.luxplusIntent;
          const intentColumn =
            draft.directIntent !== undefined
              ? sql`, direct_intent`
              : draft.luxplusIntent !== undefined
                ? sql`, luxplus_intent`
                : sql``;
          const intentValue =
            intent === undefined ? sql`` : sql`, ${JSON.stringify(intent)}::jsonb`;
          await sql`INSERT INTO app.payment (id, payer_party_id, created_by_user_id, purpose, amount_minor, currency,
                    provider, idempotency_key, request_hash, state${intentColumn})
                  VALUES (${draft.id}::uuid, ${draft.payerPartyId}::uuid, ${draft.createdByUserId}::uuid,
                    ${draft.purpose}, ${draft.amountMinor.toString()}::bigint, ${draft.currency}, ${draft.provider},
                    ${draft.idempotencyKey}, ${draft.requestHash}, 'pending'${intentValue})
                  ON CONFLICT ON CONSTRAINT billing_payment_idempotency DO NOTHING`.execute(tx);
          const { rows } = await byAttempt();
          return toPayment(rows[0]!);
        });
      } catch (error) {
        if (draft.directIntent !== undefined || draft.luxplusIntent !== undefined) {
          const constraint = violatedConstraint(error);
          const refusal = constraint === null ? null : rejectionForConstraint(constraint);
          if (draft.luxplusIntent !== undefined && refusal !== null)
            throw new CommandRejection(refusal);
          const privilege = refusedPrivilege(error);
          const capability = privilege === null ? undefined : CLOSED_CAPABILITIES.get(privilege);
          if (capability !== undefined) throw new CapabilityNotActivatedError(capability);
          const rejection = privilege === null ? undefined : PRIVILEGE_REFUSALS.get(privilege);
          if (rejection !== undefined) throw new CommandRejection(rejection);
        }
        throw error;
      }
    },

    findPayment: (id) => paymentById(db, id, false),

    async findLuxplusAttempt(userId, idempotencyKey) {
      const { rows } = await sql<AttemptRow>`
        SELECT ${PAYMENT_COLUMNS}, b.id AS booking_id,
          CASE WHEN o.id IS NOT NULL THEN i.response->>'code' END AS rejected_code,
          (SELECT r.state FROM app.refund r WHERE r.payment_id = p.id
            ORDER BY CASE r.state WHEN 'succeeded' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END, r.id LIMIT 1) AS refund_state
        FROM app.payment p
        LEFT JOIN app.booking b ON b.channel = 'luxplus'
          AND b.opened_by_operation = (SELECT s.operation_id FROM app.settlement s
                                        WHERE s.id = (${LUXPLUS_SETTLEMENT('p')}))
        LEFT JOIN app.idempotency_record i ON i.scope = 'user:' || p.created_by_user_id::text
          AND i.idempotency_key = p.idempotency_key AND i.command = 'buy_luxplus' AND i.outcome = 'rejected'
        LEFT JOIN app.operation o ON o.id = i.operation_id AND o.acting_party_id = p.payer_party_id
          AND o.second_home_id = (to_jsonb(p)->'luxplus_intent'->>'second_home_id')::uuid AND o.state = 'failed'
        WHERE p.created_by_user_id = ${userId}::uuid AND p.idempotency_key = ${idempotencyKey}`.execute(
        db,
      );
      return attempt(rows[0]);
    },

    async findDirectAttempt(userId, idempotencyKey) {
      const { rows } = await sql<
        PaymentRow & {
          booking_id: string | null;
          refund_state: RefundState | null;
          rejected_code: RejectionCode | null;
        }
      >`
        SELECT ${PAYMENT_COLUMNS}, b.id AS booking_id,
          CASE WHEN o.id IS NOT NULL THEN i.response->>'code' END AS rejected_code,
          (SELECT r.state FROM app.refund r WHERE r.payment_id = p.id
            ORDER BY CASE r.state WHEN 'succeeded' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END, r.id LIMIT 1) AS refund_state
        FROM app.payment p
        LEFT JOIN app.fee_charge f ON f.payment_id = p.id AND p.direct_intent IS NOT NULL
        LEFT JOIN app.booking b ON b.opened_by_operation = f.operation_id AND b.channel = 'luxchange_direct'
        LEFT JOIN app.idempotency_record i ON i.scope = 'user:' || p.created_by_user_id::text
          AND i.idempotency_key = p.idempotency_key AND i.command = 'create_direct' AND i.outcome = 'rejected'
        LEFT JOIN app.operation o ON o.id = i.operation_id AND o.acting_party_id = p.payer_party_id
          AND o.second_home_id = (p.direct_intent->>'second_home_id')::uuid AND o.state = 'failed'
        WHERE p.created_by_user_id = ${userId}::uuid AND p.idempotency_key = ${idempotencyKey}`.execute(
        db,
      );
      const row = rows[0];
      return row === undefined
        ? null
        : {
            payment: toPayment(row),
            bookingId: row.booking_id,
            refundState: row.refund_state,
            rejectedCode: row.rejected_code,
          };
    },

    async updatePayment(id, decide) {
      return own(async (tx) => {
        const before = await paymentById(tx, id, true);
        if (before === null) return null;
        const update = decide(before);
        if (update === null) return { before, changed: false };
        await setPayment(tx, id, update.state ?? before.state, update.providerPaymentId ?? null);
        return { before, changed: true };
      });
    },

    findRefund: (id) => refundById(db, id, false),

    async updateRefund(id, decide) {
      return own(async (tx) => {
        const before = await refundById(tx, id, true);
        if (before === null) return null;
        const update = decide(before);
        if (update === null) return { before, changed: false };
        await setRefund(tx, id, update.state ?? before.state, update.providerRefundId ?? null);
        return { before, changed: true };
      });
    },

    async recordWebhook({ provider, event, payloadSha256 }) {
      const { rows: seen } = await sql`SELECT 1 FROM app.webhook_inbox
        WHERE provider = ${provider} AND event_id = ${event.eventId}`.execute(db);
      if (seen.length > 0) return 'duplicate';
      try {
        return await own(async (tx) => {
          const applied = await applyEvent(tx, provider, event);
          const { rows } =
            await sql`INSERT INTO app.webhook_inbox (id, provider, event_id, event_type, payload_sha256,
              payment_id, refund_id, outcome)
            VALUES (${randomUUID()}::uuid, ${provider}, ${event.eventId}, ${event.type}, ${payloadSha256},
              ${applied.paymentId}::uuid, ${applied.refundId}::uuid, ${applied.outcome})
            ON CONFLICT ON CONSTRAINT webhook_inbox_event_unique DO NOTHING RETURNING id`.execute(
              tx,
            );
          if (rows.length === 0) throw new DuplicateEvent();
          return applied.outcome;
        });
      } catch (error) {
        if (error instanceof DuplicateEvent) return 'duplicate';
        throw error;
      }
    },

    async lockPayment(tx, id) {
      const payment = await paymentById(tx, id, true);
      if (payment === null) return null;
      const { rows: fees } = await sql<{ id: string; reversed: boolean; settled: boolean }>`
        SELECT f.id,
               EXISTS (SELECT 1 FROM app.fee_charge_reversal r WHERE r.fee_charge_id = f.id) AS reversed,
               EXISTS (SELECT 1 FROM app.settlement s WHERE s.fee_charge_id = f.id) AS settled
          FROM app.fee_charge f WHERE f.payment_id = ${id}::uuid`.execute(tx);
      const { rows: refunds } = await sql<{ state: RefundState; amount_minor: string }>`
        SELECT state, amount_minor::text AS amount_minor FROM app.refund
         WHERE payment_id = ${id}::uuid ORDER BY created_at, id`.execute(tx);
      const { rows: settlements } =
        payment.purpose === 'luxplus'
          ? await sql<{ id: string }>`SELECT x.id FROM app.payment p
              CROSS JOIN LATERAL (${LUXPLUS_SETTLEMENT('p')}) x WHERE p.id = ${id}::uuid`.execute(
              tx,
            )
          : { rows: [] };
      const locked: LockedPayment = {
        ...payment,
        feeCharge: fees[0] ?? null,
        luxplusSettlement: settlements[0] ?? null,
        refunds: refunds.map((row) => ({
          state: row.state,
          amountMinor: BigInt(row.amount_minor),
        })),
      };
      return locked;
    },

    async insertFeeCharge(tx, row) {
      const id = randomUUID();
      await sql`INSERT INTO app.fee_charge (id, operation_id, payment_id, payer_party_id, prl_total_minor, amount_minor,
                  currency)
                VALUES (${id}::uuid, ${row.operationId}::uuid, ${row.paymentId}::uuid, ${row.payerPartyId}::uuid,
                  ${row.prlTotalMinor.toString()}::bigint, ${row.amountMinor.toString()}::bigint, ${row.currency})`.execute(
        tx,
      );
      return id;
    },

    async findFeeCharge(tx, id) {
      const { rows } = await sql<{
        id: string;
        payment_id: string;
        operation_id: string;
        amount_minor: string;
        currency: string;
      }>`SELECT id, payment_id, operation_id, amount_minor::text AS amount_minor, currency
           FROM app.fee_charge WHERE id = ${id}::uuid`.execute(tx);
      const row = rows[0];
      return row === undefined
        ? null
        : {
            id: row.id,
            paymentId: row.payment_id,
            operationId: row.operation_id,
            amountMinor: BigInt(row.amount_minor),
            currency: row.currency,
          };
    },

    async insertFeeReversal(tx, feeChargeId, operationId) {
      await sql`INSERT INTO app.fee_charge_reversal (fee_charge_id, operation_id)
                VALUES (${feeChargeId}::uuid, ${operationId}::uuid)`.execute(tx);
    },

    async insertRefund(tx, row) {
      const id = randomUUID();
      await sql`INSERT INTO app.refund (id, payment_id, operation_id, amount_minor, currency, state)
                VALUES (${id}::uuid, ${row.paymentId}::uuid, ${row.operationId}::uuid,
                  ${row.amountMinor.toString()}::bigint, ${row.currency}, 'pending')`.execute(tx);
      return id;
    },

    async insertSettlement(tx, row) {
      const id = randomUUID();
      // `payment_id` only for the Luxplus settlement, so Fee settlements keep the column list of migration 75.
      const paymentColumn = row.paymentId === undefined ? sql`` : sql`, payment_id`;
      const paymentValue = row.paymentId === undefined ? sql`` : sql`, ${row.paymentId}::uuid`;
      await sql`INSERT INTO app.settlement (id, operation_id, kind, beneficiary_party_id, amount_minor, currency,
                  fee_charge_id${paymentColumn})
                VALUES (${id}::uuid, ${row.operationId}::uuid, ${row.kind}, ${row.beneficiaryPartyId}::uuid,
                  ${row.amountMinor.toString()}::bigint, ${row.currency}, ${row.feeChargeId}::uuid${paymentValue})`.execute(
        tx,
      );
      return id;
    },

    async stalePendingPayments(graceSeconds) {
      const { rows } = await sql<{ id: string }>`SELECT id FROM app.payment
        WHERE state = 'pending' AND created_at < clock_timestamp() - make_interval(secs => ${graceSeconds})
        ORDER BY created_at, id`.execute(db);
      return rows.map((row) => row.id);
    },

    async paymentsNeedingRefund(graceSeconds) {
      const { rows } = await sql<{ id: string }>`SELECT p.id FROM app.payment p
        LEFT JOIN app.fee_charge f ON f.payment_id = p.id
        WHERE p.state = 'approved'
          AND (f.id IS NULL OR EXISTS (SELECT 1 FROM app.fee_charge_reversal r WHERE r.fee_charge_id = f.id))
          AND NOT EXISTS (${LUXPLUS_SETTLEMENT('p')})
          AND p.amount_minor > coalesce((SELECT sum(x.amount_minor) FROM app.refund x
                                          WHERE x.payment_id = p.id AND x.state <> 'failed'), 0)
          AND p.resolved_at < clock_timestamp() - make_interval(secs => ${graceSeconds})
        ORDER BY p.created_at, p.id`.execute(db);
      return rows.map((row) => row.id);
    },

    async pendingRefunds() {
      const { rows } = await sql<{ id: string }>`SELECT id FROM app.refund WHERE state = 'pending'
        ORDER BY created_at, id`.execute(db);
      return rows.map((row) => row.id);
    },

    async settlementTotals() {
      const { rows } = await sql<{
        kind: SettlementKind;
        currency: string;
        entries: string;
        amount: string;
      }>`
        SELECT kind, currency, count(*)::text AS entries, sum(amount_minor)::text AS amount
          FROM app.settlement GROUP BY kind, currency ORDER BY kind, currency`.execute(db);
      return rows.map((row) => ({
        kind: row.kind,
        currency: row.currency,
        entries: Number(row.entries),
        amountMinor: BigInt(row.amount),
      }));
    },

    async reconciliationSummary(graceSeconds) {
      const grace = graceSeconds ?? 0;
      const { rows } = await sql<{
        pending_payments: string;
        approved_without_outcome: string;
        pending_refunds: string;
        failed_refunds_without_retry: string;
      }>`SELECT
          (SELECT count(*) FROM app.payment WHERE state = 'pending')::text AS pending_payments,
          (SELECT count(*) FROM app.payment p
             WHERE p.state = 'approved'
               AND NOT EXISTS (SELECT 1 FROM app.fee_charge f WHERE f.payment_id = p.id)
               AND NOT EXISTS (${LUXPLUS_SETTLEMENT('p')})
               AND NOT EXISTS (SELECT 1 FROM app.refund r WHERE r.payment_id = p.id AND r.state <> 'failed')
               AND p.resolved_at < clock_timestamp() - make_interval(secs => ${grace}))::text AS approved_without_outcome,
          (SELECT count(*) FROM app.refund WHERE state = 'pending')::text AS pending_refunds,
          (SELECT count(*) FROM app.payment p
             WHERE EXISTS (SELECT 1 FROM app.refund r WHERE r.payment_id = p.id AND r.state = 'failed')
               AND NOT EXISTS (SELECT 1 FROM app.refund r WHERE r.payment_id = p.id AND r.state <> 'failed'))::text
            AS failed_refunds_without_retry`.execute(db);
      const row = rows[0]!;
      return {
        pendingPayments: Number(row.pending_payments),
        approvedWithoutOutcome: Number(row.approved_without_outcome),
        pendingRefunds: Number(row.pending_refunds),
        failedRefundsWithoutRetry: Number(row.failed_refunds_without_retry),
      };
    },
  };
}
