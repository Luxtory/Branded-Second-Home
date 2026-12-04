import { sql } from 'kysely';
import { z } from 'zod';
import { createPostgresBillingStore, type LuxplusIntent } from '@/features/billing';
import { readTitularOverview, type VerifiedSession } from '@/features/identity';
import { directInventoryNights, listDirectInventoryHomes } from '@/features/inventory';
import {
  CommandRejection,
  withUserThenServerRead,
  type Database,
  type DatabaseTransaction,
} from '@/features/platform';
import { MAX_PRL_NIGHTS, type PolicyConfig } from '@/features/pricing';
import { matchesLuxplusPayment } from '../application/buy-luxplus';
import { projectLuxplusAttempt, type LuxplusAttempt } from '../application/luxplus-flow';
import {
  luxplusReview,
  quoteLuxplus,
  type LuxplusAttemptInput,
  type LuxplusPeriod,
  type LuxplusReview,
} from '../application/luxplus-quote';
import { luxplusDependencies } from './luxplus-production';

/**
 * Leituras da jornada Luxplus (W24/E3; TECH-052): a party é provada pela RLS do usuário e o restante é lido pelo
 * servidor no mesmo instantâneo (padrão do Direct da W23). Nenhum valor econômico vem do navegador: a revisão é a
 * prévia do servidor e a tentativa retomada reconstrói a revisão das versões gravadas na intenção do pagamento.
 */
const browserKey = z.uuidv4();

export async function luxplusParties(session: VerifiedSession, db: Database) {
  const overview = await readTitularOverview(session, { db });
  return overview.representations.map(({ partyId, documentType, maskedDocument }) => ({
    partyId,
    documentType,
    maskedDocument,
  }));
}

/** K5 `payments` e K8 `luxplus` ativas (estado global, sem dado de party). */
export function luxplusOpen(db: Database) {
  const { store } = luxplusDependencies(db);
  return db.transaction().execute(async (tx) => {
    const active = await store.capabilities(tx);
    return active.payments && active.luxplus;
  });
}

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

/** Última tentativa do próprio usuário para a party (opcionalmente no mesmo período), só com chave gerada pela tela. */
async function recent(
  tx: DatabaseTransaction,
  userId: string,
  partyId: string,
  period?: LuxplusPeriod,
) {
  const intent = sql`to_jsonb(p)->'luxplus_intent'`;
  const { rows } = await sql<{
    key: string;
    second_home_id: string;
    checkin: string;
    checkout: string;
  }>`
    SELECT p.idempotency_key AS key, ${intent}->>'second_home_id' AS second_home_id,
           ${intent}->>'checkin' AS checkin, ${intent}->>'checkout' AS checkout
      FROM app.payment p
     WHERE p.created_by_user_id = ${userId}::uuid AND p.payer_party_id = ${partyId}::uuid
       AND p.purpose = 'luxplus'
       AND p.idempotency_key ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
       ${
         period === undefined
           ? sql``
           : sql`
         AND ${intent}->>'second_home_id' = ${period.second_home_id}
         AND ${intent}->>'checkin' = ${period.checkin}
         AND ${intent}->>'checkout' = ${period.checkout}`
       }
     ORDER BY p.created_at DESC, p.id DESC LIMIT 1`.execute(tx);
  return rows[0] ?? null;
}

export function readLuxplusStart(
  db: Database,
  session: VerifiedSession,
  partyId: string,
  homeId: string | null,
) {
  const deps = luxplusDependencies(db);
  return asParty(db, session, partyId, async (tx) => {
    const latest = await recent(tx, session.userId, partyId);
    const capabilities = await deps.store.capabilities(tx);
    const open = capabilities.payments && capabilities.luxplus;
    const instant = await deps.terms.databaseInstant(tx);
    const at = new Date(instant);
    const eligible =
      (await deps.store.membershipEligible(tx, partyId)) &&
      (await deps.store.hasCurrentHolding(tx, partyId, at));
    const homes = open && eligible ? await listDirectInventoryHomes(tx) : [];
    const home = homeId === null ? undefined : homes.find(({ id }) => id === homeId);
    if (home === undefined) return { latest, open, eligible, homes, calendar: null };

    // Mesmo predicado da prévia e do command: noites seladas, futuras, no Inventário, livres e com PRL vigente.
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
      const priced = await deps.terms.prlNightsAt(tx, home.id, batch, instant);
      dates.push(...priced.filter((row) => row.prlId !== null).map((row) => row.stayDate));
    }
    return { latest, open, eligible, homes, calendar: { home, dates } };
  });
}

/**
 * Revisão aceita na tentativa, a partir das versões imutáveis nomeadas na intenção (PRL por noite e versão do
 * desconto) e do valor gravado no pagamento: são os mesmos números que o servidor apresentou antes da cobrança.
 */
async function acceptedReview(
  tx: DatabaseTransaction,
  intent: LuxplusIntent,
  amountMinor: bigint,
): Promise<LuxplusReview | null> {
  const { rows } = await sql<{ prl_total: string | null; prl_count: number; rate: string | null }>`
    SELECT (SELECT sum(p.amount_minor)::text FROM app.prl p WHERE p.id = ANY(${[...intent.prl_ids]}::uuid[]))
             AS prl_total,
           (SELECT count(*)::int FROM app.prl p WHERE p.id = ANY(${[...intent.prl_ids]}::uuid[])) AS prl_count,
           (SELECT v.value FROM app.parameter v
             WHERE v.id = ${intent.parameter_ids.luxplus_discount_rate}::uuid
               AND v.key = 'luxplus_discount_rate') AS rate`.execute(tx);
  const row = rows[0];
  if (row?.prl_total == null || row.rate === null || row.prl_count !== intent.prl_ids.length)
    return null;
  const parsed = luxplusReview.safeParse({
    revision: intent,
    prl_total_minor: row.prl_total,
    discount_rate: row.rate,
    discount_minor: (BigInt(row.prl_total) - amountMinor).toString(),
    amount_minor: amountMinor.toString(),
    currency: 'BRL',
  });
  return parsed.success ? parsed.data : null;
}

const canReviewAgain = (attempt: LuxplusAttempt) =>
  attempt.state === 'payment_failed' ||
  (attempt.state === 'financial_recovery' && attempt.recovery === 'succeeded');

export function readLuxplusAttempt(
  db: Database,
  session: VerifiedSession,
  period: LuxplusPeriod,
  key: string | null,
  newReview: boolean,
) {
  return asParty(db, session, period.party_id, async (tx) => {
    const requested = key ?? (await recent(tx, session.userId, period.party_id, period))?.key;
    if (requested === undefined) return { kind: 'review' } as const;
    if (!browserKey.safeParse(requested).success) return { kind: 'missing' } as const;
    const record = await createPostgresBillingStore(tx).findLuxplusAttempt(
      session.userId,
      requested,
    );
    if (record === null) return { kind: 'unstarted', key: requested } as const;
    const revision = record.payment.luxplusIntent;
    if (
      revision == null ||
      revision.second_home_id !== period.second_home_id ||
      revision.checkin !== period.checkin ||
      revision.checkout !== period.checkout
    )
      return { kind: 'missing' } as const;
    const review = await acceptedReview(tx, revision, record.payment.amountMinor);
    if (review === null) return { kind: 'missing' } as const;
    const input: LuxplusAttemptInput = { party_id: period.party_id, review };
    if (!matchesLuxplusPayment(record.payment, session.userId, requested, input))
      return { kind: 'missing' } as const;
    const attempt = projectLuxplusAttempt(record);
    if (key === null && newReview && canReviewAgain(attempt)) return { kind: 'review' } as const;
    const home = await tx
      .selectFrom('app.second_home')
      .select('label')
      .where('id', '=', period.second_home_id)
      .executeTakeFirstOrThrow();
    return { kind: 'attempt', key: requested, input, attempt, home: home.label } as const;
  });
}

/** Prévia do servidor (representação, K5/K8, Membership, Inventário integral e termos completos) e a política vigente. */
export async function readLuxplusReview(
  db: Database,
  session: VerifiedSession,
  period: LuxplusPeriod,
) {
  const deps = luxplusDependencies(db);
  const review = await db
    .transaction()
    .execute((tx) => quoteLuxplus(deps, tx, session.userId, period));
  const [policy, home] = await Promise.all([
    db
      .selectFrom('app.commercial_policy')
      .select(['config', 'effective_from'])
      .where('id', '=', review.revision.policy_id)
      .where('mechanism', '=', 'luxplus')
      .executeTakeFirst(),
    db
      .selectFrom('app.second_home')
      .select('label')
      .where('id', '=', period.second_home_id)
      .executeTakeFirstOrThrow(),
  ]);
  if (policy === undefined) throw new CommandRejection('ERR_POLICY_MISSING');
  return {
    review,
    home: home.label,
    policy: {
      config: policy.config as unknown as PolicyConfig,
      effectiveFrom: new Date(policy.effective_from).toISOString(),
    },
  };
}
