import 'server-only';
import { sql } from 'kysely';
import { z } from 'zod';
import { createPostgresBillingStore } from '@/features/billing';
import { readAvailableCredits } from '@/features/credits';
import { readTitularOverview, type VerifiedSession } from '@/features/identity';
import { directInventoryNights, listDirectInventoryHomes } from '@/features/inventory';
import {
  CommandRejection,
  withUserThenServerRead,
  type Database,
  type DatabaseTransaction,
} from '@/features/platform';
import { MAX_PRL_NIGHTS } from '@/features/pricing';
import type { PolicyConfig } from '@/features/pricing/policy-components';
import { matchesDirectPayment } from '../application/create-direct';
import { projectDirectAttempt } from '../application/direct-flow';
import {
  quoteDirect,
  type DirectAttemptInput,
  type DirectPeriod,
} from '../application/direct-quote';
import { directDependencies } from './direct-production';

const browserKey = z.uuidv4();

export async function directParties(session: VerifiedSession, db: Database) {
  const overview = await readTitularOverview(session, { db });
  return overview.representations.map(({ partyId, documentType, maskedDocument }) => ({
    partyId,
    documentType,
    maskedDocument,
  }));
}

/** Authorize the party in the same read-only snapshot that supplies its Billing and inventory projection. */
function asParty<T>(
  db: Database,
  session: VerifiedSession,
  partyId: string,
  read: (tx: DatabaseTransaction) => Promise<T>,
) {
  return withUserThenServerRead(
    db,
    { sub: session.userId, role: 'authenticated' },
    async (tx) =>
      (await tx
        .selectFrom('app.party')
        .select('id')
        .where('id', '=', partyId)
        .executeTakeFirst()) ?? null,
    (tx) => read(tx),
  );
}

/** Reopen an existing browser attempt by actor and represented party; pick the same period when reopening calendar. */
async function recent(
  tx: DatabaseTransaction,
  userId: string,
  partyId: string,
  period?: DirectPeriod,
) {
  const { rows } = await sql<{
    key: string;
    second_home_id: string;
    checkin: string;
    checkout: string;
  }>`
    SELECT idempotency_key AS key,
           direct_intent->>'second_home_id' AS second_home_id,
           direct_intent->>'checkin' AS checkin, direct_intent->>'checkout' AS checkout
      FROM app.payment
     WHERE created_by_user_id = ${userId}::uuid AND payer_party_id = ${partyId}::uuid
       AND direct_intent IS NOT NULL
       AND idempotency_key ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
       ${
         period === undefined
           ? sql``
           : sql`
         AND direct_intent->>'second_home_id' = ${period.second_home_id}
         AND direct_intent->>'checkin' = ${period.checkin}
         AND direct_intent->>'checkout' = ${period.checkout}`
       }
     ORDER BY created_at DESC, id DESC LIMIT 1`.execute(tx);
  return rows[0] ?? null;
}

export function readDirectStart(
  db: Database,
  session: VerifiedSession,
  partyId: string,
  homeId: string | null,
) {
  const deps = directDependencies(db);
  return asParty(db, session, partyId, async (tx) => {
    const latest = await recent(tx, session.userId, partyId);
    const capabilities = await deps.store.capabilities(tx);
    const open = capabilities.credits && capabilities.payments && capabilities.exchange;
    const at = await deps.terms.databaseInstant(tx);
    const eligible =
      (await deps.store.membershipsEligible(tx, [partyId])) &&
      (await deps.store.currentHoldings(tx, partyId, new Date(at))).length > 0;
    const homes = open && eligible ? await listDirectInventoryHomes(tx) : [];
    const home = homeId === null ? undefined : homes.find(({ id }) => id === homeId);
    if (home === undefined) return { latest, open, eligible, homes, calendar: null };

    const { rows } = await sql<{ date: string }>`
      SELECT stay_date::text AS date FROM app.second_home_date
       WHERE second_home_id = ${home.id}::uuid AND checkin_at > clock_timestamp()
       ORDER BY stay_date`.execute(tx);
    const nights = await directInventoryNights(
      tx,
      home.id,
      rows.map(({ date }) => date),
      false,
    );
    const dates: string[] = [];
    for (let offset = 0; offset < nights.length; offset += MAX_PRL_NIGHTS) {
      const batch = nights.slice(offset, offset + MAX_PRL_NIGHTS).map(({ date }) => date);
      const priced = await deps.terms.prlNightsAt(tx, home.id, batch, at);
      dates.push(...priced.filter((row) => row.prlId !== null).map((row) => row.stayDate));
    }
    return { latest, open, eligible, homes, calendar: { home, dates } };
  });
}

const canReviewAgain = (attempt: ReturnType<typeof projectDirectAttempt>) =>
  attempt.state === 'payment_failed' ||
  (attempt.state === 'financial_recovery' && attempt.recovery === 'succeeded');

export function readDirectAttempt(
  db: Database,
  session: VerifiedSession,
  period: DirectPeriod,
  key: string | null,
  newReview: boolean,
) {
  return asParty(db, session, period.party_id, async (tx) => {
    const requested = key ?? (await recent(tx, session.userId, period.party_id, period))?.key;
    if (requested === undefined) return { kind: 'review' } as const;
    if (!browserKey.safeParse(requested).success) return { kind: 'missing' } as const;
    const record = await createPostgresBillingStore(tx).findDirectAttempt(
      session.userId,
      requested,
    );
    if (record === null) return { kind: 'unstarted', key: requested } as const;
    const revision = record.payment.directIntent;
    if (
      revision == null ||
      revision.second_home_id !== period.second_home_id ||
      revision.checkin !== period.checkin ||
      revision.checkout !== period.checkout
    )
      return { kind: 'missing' } as const;
    const input: DirectAttemptInput = {
      party_id: period.party_id,
      review: {
        revision,
        fee_amount_minor: record.payment.amountMinor.toString(),
        fee_currency: 'BRL',
      },
    };
    if (!matchesDirectPayment(record.payment, session.userId, requested, input))
      return { kind: 'missing' } as const;
    const attempt = projectDirectAttempt(record);
    if (key === null && newReview && canReviewAgain(attempt)) return { kind: 'review' } as const;
    const home = await tx
      .selectFrom('app.second_home')
      .select('label')
      .where('id', '=', period.second_home_id)
      .executeTakeFirstOrThrow();
    return { kind: 'attempt', key: requested, input, attempt, home: home.label } as const;
  });
}

export async function readDirectReview(
  db: Database,
  session: VerifiedSession,
  period: DirectPeriod,
) {
  const deps = directDependencies(db);
  const review = await db
    .transaction()
    .execute((tx) => quoteDirect(deps, tx, session.userId, period));
  // Quote already checked membership and delegation; the wallet applies its own RLS.
  const [policy, home, balance] = await Promise.all([
    db
      .selectFrom('app.commercial_policy')
      .select(['config', 'effective_from'])
      .where('id', '=', review.revision.policy_id)
      .where('mechanism', '=', 'luxchange_direct')
      .executeTakeFirst(),
    db
      .selectFrom('app.second_home')
      .select('label')
      .where('id', '=', period.second_home_id)
      .executeTakeFirstOrThrow(),
    readAvailableCredits(session, period.party_id, true, { db }),
  ]);
  if (policy === undefined) throw new CommandRejection('ERR_POLICY_MISSING');
  return {
    review,
    home: home.label,
    balance,
    policy: {
      config: policy.config as unknown as PolicyConfig,
      effectiveFrom: new Date(policy.effective_from).toISOString(),
    },
  };
}
