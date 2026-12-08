import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { createAuthorizationGuard } from '@/features/identity/application/authorization-guard';
import { createPostgresGrantDirectory } from '@/features/identity/infrastructure/postgres-grants';
import { createPostgresDelegationDirectory } from '@/features/identity/infrastructure/postgres-parties';
import { createPostgresStaffDirectory } from '@/features/identity/infrastructure/postgres-staff-directory';
import {
  commandRegistry,
  createCommandExecutor,
  createPostgresCommandStore,
  systemClock,
  type CommandHandler,
  type DatabaseTransaction,
  type JsonValue,
} from '@/features/platform';
import { createConfirmRentalProductionHandler } from '@/features/booking/presentation/rental-offer-routes';
import type { CreditsHarness } from '../credits/credits-support';

/**
 * W25/E2 — fixtures da confirmação da locação externa. Valores sintéticos; nenhum canal, referência ou base real.
 */
type Queryable = Pick<pg.Client | pg.Pool, 'query'>;

/** Executor real (TECH-054) com o guard de staff (Admin, AAL2) e os privilégios do `luxtory_app`. */
export function adminRentalRunner(c: CreditsHarness, maxAttempts = 1) {
  const db = c.h.db;
  const executor = createCommandExecutor({
    store: createPostgresCommandStore(db),
    guard: createAuthorizationGuard({
      session: { userId: c.admin.userId, assurance: 'aal2' },
      staff: createPostgresStaffDirectory(() => db),
      grants: createPostgresGrantDirectory(() => db),
      delegations: createPostgresDelegationDirectory(() => db),
      clock: systemClock,
    }),
    clock: systemClock,
    limits: { maxAttempts, lockTimeoutMs: 20_000 },
    log: c.h.log,
    registry: commandRegistry,
  });
  const run = <I, R extends JsonValue>(
    handler: CommandHandler<I, R, DatabaseTransaction>,
    input: unknown,
    key: string = randomUUID(),
  ) =>
    executor.execute(handler, {
      actor: { kind: 'user', userId: c.admin.userId, actingPartyId: null, role: 'admin' },
      idempotencyKey: key,
      correlationId: randomUUID(),
      input,
    });
  return {
    run,
    confirm: (input: Record<string, unknown>, key?: string) =>
      run(createConfirmRentalProductionHandler(db), input, key),
  };
}

let reference = 0;

/** Entrada da confirmação: canal e referência sintéticos e únicos, bruto e retido declarados. */
export function confirmInput(
  offer: { readonly offer_id: string; readonly second_home_id: string },
  overrides: Record<string, unknown> = {},
) {
  reference += 1;
  return {
    offer_id: offer.offer_id,
    second_home_id: offer.second_home_id,
    channel: 'canal-teste',
    external_reference: `W25-E2-${reference}-${randomUUID().slice(0, 8)}`,
    authorization_ref: 'Extrato do canal (teste W25/E2)',
    gross_amount_minor: '60000',
    channel_retained_amount_minor: '6664',
    currency: 'BRL',
    ...overrides,
  };
}

/** Efeitos da confirmação gravados pela operação (o dono do schema lê tudo). */
export async function confirmationOf(db: Queryable, bookingId: string) {
  const { rows } = await db.query<{
    operation_id: string;
    channel: string;
    holding_id: string;
    stake_id: string | null;
    party_id: string | null;
    state: string;
  }>(
    `SELECT opened_by_operation AS operation_id, channel, holding_id, stake_id, party_id, state
       FROM app.booking WHERE id = $1`,
    [bookingId],
  );
  const booking = rows[0]!;
  const op = booking.operation_id;
  const settlements = (
    await db.query<{ kind: string; beneficiary_party_id: string | null; amount_minor: string }>(
      `SELECT kind, beneficiary_party_id, amount_minor::text FROM app.settlement WHERE operation_id = $1
        ORDER BY kind`,
      [op],
    )
  ).rows;
  const contract = (
    await db.query<Record<string, string>>(
      `SELECT channel, external_reference, authorization_ref, gross_amount_minor::text,
              channel_retained_amount_minor::text, currency FROM app.rental_contract WHERE operation_id = $1`,
      [op],
    )
  ).rows[0];
  const snapshot = (
    await db.query<{ policy_id: string | null; parameter_id: string | null; parameters: number }>(
      `SELECT (SELECT policy_id FROM app.economic_snapshot_policy WHERE operation_id = $1) AS policy_id,
              (SELECT parameter_id FROM app.economic_snapshot_parameter
                WHERE operation_id = $1 AND parameter_key = 'rental_commission_rate') AS parameter_id,
              (SELECT count(*)::int FROM app.economic_snapshot_parameter WHERE operation_id = $1) AS parameters`,
      [op],
    )
  ).rows[0]!;
  const occupancies = (
    await db.query<{ stay_date: string; custody_matches: boolean; active: boolean }>(
      `SELECT x.stay_date::text, EXISTS (SELECT 1 FROM app.rental_offer_night n JOIN app.rental_offer o ON o.id = n.offer_id
                WHERE o.closed_by_operation = $1 AND n.stay_date = x.stay_date AND n.custody_id = x.custody_id)
                AS custody_matches, x.released_at IS NULL AS active
         FROM app.date_occupancy x WHERE x.booking_id = $2 ORDER BY x.stay_date`,
      [op, bookingId],
    )
  ).rows;
  return { booking, settlements, contract, snapshot, occupancies, operationId: op };
}

/** Linhas de efeito econômico e de capacidade (para provar ausência de efeito parcial). */
export async function economicFacts(db: Queryable) {
  const { rows } = await db.query<Record<string, number>>(
    `SELECT (SELECT count(*)::int FROM app.booking) AS bookings,
            (SELECT count(*)::int FROM app.booking_state_transition) AS booking_transitions,
            (SELECT count(*)::int FROM app.date_occupancy) AS occupancies,
            (SELECT count(*)::int FROM app.date_occupancy WHERE released_at IS NOT NULL) AS released,
            (SELECT count(*)::int FROM app.date_custody) AS custodies,
            (SELECT count(*)::int FROM app.use_right_ledger) AS use_right,
            (SELECT count(*)::int FROM app.credit_entry) AS credit_entries,
            (SELECT count(*)::int FROM app.credit_lot) AS credit_lots,
            (SELECT count(*)::int FROM app.settlement) AS settlements,
            (SELECT count(*)::int FROM app.fee_charge_reversal) AS fee_reversals,
            (SELECT count(*)::int FROM app.refund) AS refunds,
            (SELECT count(*)::int FROM app.luxchange_request_transition) AS request_closings,
            (SELECT count(*)::int FROM app.rental_offer_transition) AS offer_transitions,
            (SELECT count(*)::int FROM app.rental_contract) AS contracts,
            (SELECT count(*)::int FROM app.economic_snapshot) AS snapshots,
            (SELECT count(*)::int FROM app.outbox) AS events`,
  );
  return rows[0]!;
}

/** Espera `count` sessões bloqueadas numa trava consultiva (barreira para corridas reais). */
export async function waitForAdvisoryWaiters(db: pg.Pool, count: number) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const { rows } = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_locks l JOIN pg_database d ON d.oid = l.database
        WHERE l.locktype = 'advisory' AND NOT l.granted AND d.datname = current_database()`,
    );
    if (rows[0]!.n >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('concurrent attempts never reached the barrier');
}

/** Espera `count` sessões bloqueadas por outra (trava de linha ou consultiva): barreira para corridas reais. */
export async function waitForBlockedSessions(db: pg.Pool, count: number) {
  for (let attempt = 0; attempt < 240; attempt += 1) {
    const { rows } = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock' AND cardinality(pg_blocking_pids(pid)) > 0`,
    );
    if (rows[0]!.n >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('concurrent attempts never reached the barrier');
}
