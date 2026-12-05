import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { createAuthorizationGuard } from '@/features/identity/application/authorization-guard';
import { postgresMembershipGate } from '@/features/identity/infrastructure/postgres-membership';
import { createPostgresGrantDirectory } from '@/features/identity/infrastructure/postgres-grants';
import { createPostgresDelegationDirectory } from '@/features/identity/infrastructure/postgres-parties';
import { createPostgresStaffDirectory } from '@/features/identity/infrastructure/postgres-staff-directory';
import { createHoldingDirectory } from '@/features/ownership';
import {
  commandRegistry,
  createCommandExecutor,
  createPostgresCommandStore,
  systemClock,
  type CommandHandler,
  type DatabaseTransaction,
  type JsonValue,
} from '@/features/platform';
import { createPolicyHandlers } from '@/features/pricing/policies';
import {
  createAuthorizeRentalProductionHandler,
  createWithdrawRentalOfferProductionHandler,
} from '@/features/booking/presentation/rental-offer-routes';
import { rentalOfferTerms } from '@/features/booking/presentation/rental-offer-read';
import type { Titular } from './booking-support';
import { asOperation } from './lifecycle-support';
import type { CreditsHarness, CreditTitular } from '../credits/credits-support';
import { staffRunner } from '../pricing/pricing-support';
import { TEST_POLICIES } from '../pricing/policy-fixtures';

/**
 * W25/E1 — fixtures da oferta de locação externa. A comissão de teste é deliberadamente arbitrária (nenhum valor real é
 * fixado pelo plano nem publicado aqui); a política vem das fixtures da W18.
 */
type Queryable = Pick<pg.Client | pg.Pool, 'query'>;

export const TEST_COMMISSION = '0.1875';

/** Política `rental_external` de teste (Admin), pelo command real da W18. */
export async function publishRentalPolicy(c: CreditsHarness): Promise<void> {
  const outcome = await staffRunner(c.h).as(
    { ...c.admin, role: 'admin' },
    createPolicyHandlers().publishPolicy,
    {
      mechanism: 'rental_external',
      config: TEST_POLICIES.rental_external,
      effective_from: null,
      effective_to: null,
      basis: 'W25 PostgreSQL fixture',
    },
  );
  if (outcome.status !== 'committed') throw new Error(JSON.stringify(outcome));
}

/** `set_parameter` global de `rental_commission_rate`; `effectiveFrom` nulo = vigência imediata pelo banco. */
export async function publishCommission(
  c: CreditsHarness,
  value: string,
  effectiveFrom: Date | null = null,
): Promise<string> {
  return asOperation(
    c.h.database.appUrl,
    'set_parameter',
    { kind: 'admin', admin: c.admin },
    async (client, op) => {
      const id = randomUUID();
      await client.query(
        `INSERT INTO app.parameter (id, key, second_home_id, value, currency, effective_from, effective_to, authority,
         authorization_ref, created_at, created_by, operation_id)
       VALUES ($1, 'rental_commission_rate', NULL, $2, NULL, $3, NULL, 'admin', 'Ata Luxtory W25 (teste)', now(), $4,
               $5)`,
        [id, value, effectiveFrom, c.admin.userId, op],
      );
      return id;
    },
  );
}

/** Versões vigentes lidas pela mesma leitura que a tela usará (D3): ids para o Titular aceitar. */
export async function acceptedTerms(c: CreditsHarness) {
  const terms = await rentalOfferTerms(c.h.db);
  return {
    policy_id: terms.policy?.policyId ?? randomUUID(),
    commission_rate_parameter_id: terms.commission?.parameterId ?? randomUUID(),
  };
}

/** Executor real (TECH-054) com o guard do Titular, a verificação de Membership e os privilégios do `luxtory_app`. */
export function rentalRunner(c: CreditsHarness, titular: Titular, maxAttempts = 1) {
  const db = c.h.db;
  const guard = createAuthorizationGuard({
    session: { userId: titular.userId, assurance: 'aal1' },
    staff: createPostgresStaffDirectory(() => db),
    grants: createPostgresGrantDirectory(() => db),
    delegations: createPostgresDelegationDirectory(() => db),
    holdings: createHoldingDirectory(() => db),
    clock: systemClock,
  });
  const executor = createCommandExecutor({
    store: createPostgresCommandStore(db),
    guard,
    clock: systemClock,
    limits: { maxAttempts, lockTimeoutMs: 20_000 },
    log: c.h.log,
    registry: commandRegistry,
    membership: postgresMembershipGate,
  });
  const run = <I, R extends JsonValue>(
    handler: CommandHandler<I, R, DatabaseTransaction>,
    input: unknown,
    key: string = randomUUID(),
  ) =>
    executor.execute(handler, {
      actor: {
        kind: 'user',
        userId: titular.userId,
        actingPartyId: titular.partyId,
        role: 'titular',
      },
      idempotencyKey: key,
      correlationId: randomUUID(),
      input,
    });
  return {
    run,
    authorize: (input: Record<string, unknown>, key?: string) =>
      run(createAuthorizeRentalProductionHandler(), input, key),
    withdraw: (offerId: string, key?: string) =>
      run(
        createWithdrawRentalOfferProductionHandler(),
        { party_id: titular.partyId, offer_id: offerId },
        key,
      ),
  };
}

/** Entrada da oferta Owner do período `[noites[0], última + 1)`, com os termos vigentes aceitos. */
export async function ownerOffer(
  c: CreditsHarness,
  titular: CreditTitular,
  checkin: string,
  checkout: string,
) {
  return { second_home_id: titular.homeId, checkin, checkout, ...(await acceptedTerms(c)) };
}

export interface OfferRow {
  readonly recorded_state: string;
  readonly closure_reason: string | null;
  readonly state: string;
  readonly reason: string | null;
}

/** Estado gravado e efetivo (o dono do schema lê tudo; o efetivo vem do predicado do banco). */
export async function offerRow(db: Queryable, offerId: string): Promise<OfferRow> {
  const { rows } = await db.query<OfferRow>(
    `SELECT o.recorded_state, o.closure_reason, s.state, s.reason
       FROM app.rental_offer o, app.rental_offer_effective_state(o.id) s WHERE o.id = $1`,
    [offerId],
  );
  return rows[0]!;
}

/** Fatos de capacidade e economia: a oferta e a retirada nunca os alteram (TECH-024). */
export async function capacityFacts(db: Queryable) {
  const { rows } = await db.query<Record<string, number>>(
    `SELECT (SELECT count(*)::int FROM app.date_custody) AS custodies,
            (SELECT count(*)::int FROM app.date_custody WHERE closed_at IS NOT NULL) AS closed_custodies,
            (SELECT count(*)::int FROM app.date_occupancy) AS occupancies,
            (SELECT count(*)::int FROM app.date_occupancy WHERE released_at IS NOT NULL) AS released,
            (SELECT count(*)::int FROM app.booking) AS bookings,
            (SELECT count(*)::int FROM app.booking_state_transition) AS booking_transitions,
            (SELECT count(*)::int FROM app.use_right_ledger) AS use_right,
            (SELECT count(*)::int FROM app.credit_entry) AS credit_entries,
            (SELECT count(*)::int FROM app.credit_lot) AS credit_lots,
            (SELECT count(*)::int FROM app.settlement) AS settlements,
            (SELECT count(*)::int FROM app.luxchange_request_transition) AS request_closings`,
  );
  return rows[0]!;
}

/** As quatro invariantes operacionais (booking, billing, credit, luxchange) — vazias. */
export async function invariantBreaches(db: Queryable) {
  const { rows } = await db.query<{ source: string; invariant: string; detail: string }>(
    `SELECT 'booking' AS source, invariant, detail FROM app.booking_invariant_breaches()
     UNION ALL SELECT 'billing', invariant, detail FROM app.billing_invariant_breaches()
     UNION ALL SELECT 'credit', invariant::text, detail::text FROM app.credit_invariant_breaches()
     UNION ALL SELECT 'luxchange', invariant::text, detail::text FROM app.luxchange_invariant_breaches()`,
  );
  return rows;
}
