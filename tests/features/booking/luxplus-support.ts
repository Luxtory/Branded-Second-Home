import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { applyCharge } from '@/features/billing/application/payments';
import { createPolicyHandlers } from '@/features/pricing/policies';
import { addDays } from './booking-support';
import { asOperation, connect } from './lifecycle-support';
import type { CreditTitular, CreditsHarness } from '../credits/credits-support';
import { staffRunner } from '../pricing/pricing-support';
import { TEST_POLICIES } from '../pricing/policy-fixtures';
import type { RequestFixture } from '../luxchange/request-support';

/**
 * W24/E1 — fixtures do Luxplus no PostgreSQL. Gravam, pelo papel da aplicação e na operação `pending` de `buy_luxplus`,
 * o que o command da E2 gravará: snapshot (PRL por noite, `luxplus_discount_rate`, política `luxplus`), reserva
 * `luxplus`, uma ocupação por noite sobre a custódia vigente e o settlement vinculado ao pagamento aprovado. Os valores
 * vêm das versões vigentes lidas do banco; o banco confere tudo no COMMIT. Desconto de teste fora de qualquer valor real.
 */
type Queryable = Pick<pg.Client | pg.Pool, 'query'>;

export interface LuxplusIntent {
  readonly version: 1;
  readonly second_home_id: string;
  readonly checkin: string;
  readonly checkout: string;
  readonly parameter_ids: Record<string, string>;
  readonly policy_id: string;
  readonly prl_ids: readonly string[];
}

export interface LuxplusPayment {
  readonly id: string;
  readonly key: string;
  readonly intent: LuxplusIntent;
  readonly amount: string;
  readonly prl: string;
}

export async function publishLuxplusPolicy(f: RequestFixture): Promise<void> {
  const r = await staffRunner(f.c.h).as(
    { ...f.c.admin, role: 'admin' },
    createPolicyHandlers().publishPolicy,
    {
      mechanism: 'luxplus',
      config: TEST_POLICIES.luxplus,
      effective_from: null,
      effective_to: null,
      basis: 'W24 PostgreSQL fixture',
    },
  );
  if (r.status !== 'committed') throw new Error(JSON.stringify(r));
}

/** `set_parameter` global de `luxplus_discount_rate` (Admin); `effectiveFrom` nulo = vigência imediata pelo banco. */
export async function publishDiscount(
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
       VALUES ($1, 'luxplus_discount_rate', NULL, $2, NULL, $3, NULL, 'admin', 'Ata Luxtory W24 (teste)', now(), $4, $5)`,
        [id, value, effectiveFrom, c.admin.userId, op],
      );
      return id;
    },
  );
}

/** Intenção das versões vigentes agora e o preço calculado pelo banco (a única regra de preço). */
export async function luxplusTerms(db: Queryable, home: string, nights: readonly string[]) {
  const { rows } = await db.query<{ intent: LuxplusIntent; prl: string; amount: string | null }>(
    `WITH price AS (
      SELECT sum(prl.amount_minor)::bigint AS total, jsonb_agg(prl.id ORDER BY d.day) AS ids
      FROM unnest($4::date[]) AS d(day) CROSS JOIN LATERAL app.prl_at($1,d.day,clock_timestamp()) prl
    ), intent AS (
      SELECT jsonb_build_object('version',1,'second_home_id',$1::uuid,'checkin',$2::text,'checkout',$3::text,
          'parameter_ids',(SELECT jsonb_object_agg(v.key,v.id)
                             FROM app.parameter_at('luxplus_discount_rate',NULL,clock_timestamp()) v),
          'policy_id',(SELECT p.id FROM app.commercial_policy_at('luxplus',clock_timestamp()) p),
          'prl_ids',price.ids) AS intent, price.total
      FROM price
    )
    SELECT intent, total::text AS prl, app.luxplus_intent_price(intent)::text AS amount FROM intent`,
    [home, nights[0], addDays(nights.at(-1)!, 1), nights],
  );
  return rows[0]!;
}

export interface PayOptions {
  /** Valor cobrado (padrão: o preço das versões); `intent` substitui a intenção gravada. */
  readonly amount?: string;
  readonly intent?: LuxplusIntent;
  readonly key?: string;
  /** `false` deixa o pagamento `pending`, antes do PSP. */
  readonly approve?: boolean;
  /** Second Home das noites (padrão: a do detentor da fixture). */
  readonly home?: string;
}

/** Pagamento `luxplus` da party, aberto pelo papel da aplicação e aprovado pelo PSP fake (TECH-080). */
export async function payLuxplus(
  f: RequestFixture,
  titular: CreditTitular,
  nights: readonly string[],
  options: PayOptions = {},
): Promise<LuxplusPayment> {
  const client = await connect(f.c.h.database.appUrl);
  try {
    const terms = await luxplusTerms(client, options.home ?? f.holder.homeId, nights);
    const intent = options.intent ?? terms.intent;
    const amount = options.amount ?? terms.amount!;
    const id = randomUUID();
    const key = options.key ?? randomUUID();
    await client.query(
      `INSERT INTO app.payment(id,payer_party_id,created_by_user_id,purpose,amount_minor,currency,provider,
        idempotency_key,request_hash,state,luxplus_intent)
        VALUES($1,$2,$3,'luxplus',$4,'BRL',$5,$6,repeat('0',64),'pending',$7)`,
      [id, titular.partyId, titular.userId, amount, f.gateway.provider, key, intent],
    );
    if (options.approve !== false) {
      const charge = await f.gateway.createCharge({
        idempotencyKey: id,
        amountMinor: BigInt(amount),
        currency: 'BRL',
      });
      await applyCharge(f.store, id, charge);
    }
    return { id, key, intent, amount, prl: terms.prl };
  } finally {
    await client.end();
  }
}

export async function luxplusOperation(
  client: Queryable,
  actor: CreditTitular,
  home: string,
  key: string,
): Promise<string> {
  const op = randomUUID();
  await client.query(
    `INSERT INTO app.operation(id,command,actor_user_id,acting_party_id,role,second_home_id,
      idempotency_key,correlation_id,authorization_ref,state,created_at,updated_at)
      VALUES($1,'buy_luxplus',$2,$3,'titular',$4,$5,$1::uuid::text,$6,'pending',now(),now())`,
    [op, actor.userId, actor.partyId, home, key, `holding:${actor.holdingId}`],
  );
  return op;
}

/** Snapshot das versões vigentes em `resolved_at` (o resolvedor `EconomicTerms`): noites, desconto e política. */
export async function recordLuxplusSnapshot(
  client: Queryable,
  op: string,
  home: string,
  nights: readonly string[],
): Promise<void> {
  await client.query(
    `INSERT INTO app.economic_snapshot(operation_id,resolved_at) VALUES($1,clock_timestamp())`,
    [op],
  );
  await client.query(
    `INSERT INTO app.economic_snapshot_parameter (operation_id,parameter_key,parameter_id)
      SELECT s.operation_id,'luxplus_discount_rate',p.id FROM app.economic_snapshot s
      CROSS JOIN LATERAL app.parameter_at('luxplus_discount_rate',NULL,s.resolved_at) p WHERE s.operation_id=$1`,
    [op],
  );
  await client.query(
    `INSERT INTO app.economic_snapshot_policy(operation_id,policy_id)
      SELECT s.operation_id,p.id FROM app.economic_snapshot s
      CROSS JOIN LATERAL app.commercial_policy_at('luxplus',s.resolved_at) p WHERE s.operation_id=$1`,
    [op],
  );
  await client.query(
    `INSERT INTO app.economic_snapshot_night(operation_id,second_home_id,stay_date,prl_id)
      SELECT s.operation_id,$2,d.day,p.id FROM app.economic_snapshot s
      CROSS JOIN unnest($3::date[]) d(day) CROSS JOIN LATERAL app.prl_at($2,d.day,s.resolved_at) p
      WHERE s.operation_id=$1`,
    [op, home, nights],
  );
}

export async function openLuxplusBooking(
  client: Queryable,
  op: string,
  titular: CreditTitular,
  home: string,
  nights: readonly string[],
): Promise<string> {
  const booking = randomUUID();
  await client.query(
    `INSERT INTO app.booking(id,second_home_id,channel,party_id,checkin_date,checkout_date,state,opened_by_operation)
      VALUES($1,$2,'luxplus',$3,$4,$5,'confirmed',$6)`,
    [booking, home, titular.partyId, nights[0], addDays(nights.at(-1)!, 1), op],
  );
  return booking;
}

export async function occupyLuxplus(
  client: Queryable,
  op: string,
  booking: string,
  home: string,
  nights: readonly string[],
): Promise<void> {
  for (const night of nights)
    await client.query(
      `INSERT INTO app.date_occupancy(id,second_home_id,stay_date,booking_id,channel,custody_id,opened_by_operation)
        SELECT gen_random_uuid(),second_home_id,stay_date,$3,'luxplus',id,$4
        FROM app.date_custody WHERE second_home_id=$1 AND stay_date=$2 AND closed_at IS NULL`,
      [home, night, booking, op],
    );
}

/** Snapshot, reserva e ocupações de `buy_luxplus` na transação de `client` (sem o settlement). */
export async function prepareLuxplus(
  client: Queryable,
  titular: CreditTitular,
  home: string,
  nights: readonly string[],
  key: string,
  options: { operationId?: string; occupy?: boolean } = {},
) {
  const op = options.operationId ?? (await luxplusOperation(client, titular, home, key));
  await recordLuxplusSnapshot(client, op, home, nights);
  const booking = await openLuxplusBooking(client, op, titular, home, nights);
  if (options.occupy !== false) await occupyLuxplus(client, op, booking, home, nights);
  return { op, booking };
}

export async function settleLuxplus(
  client: Queryable,
  op: string,
  payment: Pick<LuxplusPayment, 'id' | 'amount'>,
  amount: string = payment.amount,
): Promise<void> {
  await client.query(
    `INSERT INTO app.settlement(id,operation_id,kind,amount_minor,currency,payment_id)
      VALUES(gen_random_uuid(),$1,'luxplus',$2,'BRL',$3)`,
    [op, amount, payment.id],
  );
}

export function commitLuxplus(client: Queryable, op: string) {
  return client
    .query("UPDATE app.operation SET state='committed' WHERE id=$1", [op])
    .then(() => client.query('COMMIT'));
}

/** Compra completa e confirmada numa conexão própria. */
export async function buyLuxplus(
  f: RequestFixture,
  titular: CreditTitular,
  nights: readonly string[],
  payment: LuxplusPayment,
) {
  const client = await connect(f.c.h.database.appUrl);
  try {
    await client.query('BEGIN');
    const purchase = await prepareLuxplus(client, titular, f.holder.homeId, nights, payment.key);
    await settleLuxplus(client, purchase.op, payment);
    await commitLuxplus(client, purchase.op);
    return purchase;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}
