import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { applyCharge } from '@/features/billing/application/payments';
import { addDays } from '../booking/booking-support';
import { connect } from '../booking/lifecycle-support';
import { insertEntry, TEST_VALIDITY_MONTHS, type CreditTitular } from '../credits/credits-support';
import { createPolicyHandlers } from '@/features/pricing/policies';
import { staffRunner } from '../pricing/pricing-support';
import { TEST_POLICIES } from '../pricing/policy-fixtures';
import { depositRunner } from './luxchange-support';
import { pricedNights, prlForCredits, type RequestFixture } from './request-support';

type Queryable = Pick<pg.Client, 'query'>;

export interface DirectIntent {
  readonly version: 1;
  readonly second_home_id: string;
  readonly checkin: string;
  readonly checkout: string;
  readonly credits: string;
  readonly policy_id: string;
  readonly parameter_ids: Record<string, string>;
  readonly prl_ids: readonly string[];
}

export interface DirectPayment {
  readonly id: string;
  readonly key: string;
  readonly intent: DirectIntent;
  readonly amount: string;
  readonly prl: string;
}

export async function publishDirectPolicy(f: RequestFixture) {
  const r = await staffRunner(f.c.h).as(
    { ...f.c.admin, role: 'admin' },
    createPolicyHandlers().publishPolicy,
    {
      mechanism: 'luxchange_direct',
      config: TEST_POLICIES.luxchange_direct,
      effective_from: null,
      effective_to: null,
      basis: 'W23 PostgreSQL fixture',
    },
  );
  if (r.status !== 'committed') throw new Error(JSON.stringify(r));
}

export async function inventoryNights(f: RequestFixture, amounts: readonly bigint[]) {
  const nights = await pricedNights(f, amounts);
  await depositNights(f, nights, amounts);
  return nights;
}

export async function depositNights(
  f: RequestFixture,
  nights: readonly string[],
  amounts: readonly bigint[],
) {
  const credits = amounts.map((amount) => ((amount * BigInt(f.multiplier)) / 100n).toString());
  const r = await depositRunner(
    f,
    f.holder,
  )({
    second_home_id: f.holder.homeId,
    nights,
    expected_night_credits: credits,
    expected_credits: credits.reduce((sum, q) => sum + BigInt(q), 0n).toString(),
    expected_validity_months: TEST_VALIDITY_MONTHS,
  });
  if (r.status !== 'committed') throw new Error(JSON.stringify(r));
}

export async function directTerms(db: Queryable, home: string, nights: readonly string[]) {
  const checkin = nights[0]!;
  const checkout = addDays(nights.at(-1)!, 1);
  const { rows } = await db.query<{ intent: DirectIntent; prl: string; amount: string }>(
    `WITH price AS (
      SELECT sum(prl.amount_minor)::bigint AS total, jsonb_agg(prl.id ORDER BY d.day) AS ids
      FROM unnest($4::date[]) AS d(day) CROSS JOIN LATERAL app.prl_at($1,d.day,clock_timestamp()) prl
    ), params AS (
      SELECT jsonb_object_agg(k.name,v.id) AS ids, jsonb_object_agg(k.name,v.value) AS vals
      FROM unnest(ARRAY['credit_multiplier','luxchange_fee_minimum','luxchange_fee_rate']) k(name)
      CROSS JOIN LATERAL app.parameter_at(k.name,NULL,clock_timestamp()) v
    )
    SELECT jsonb_build_object('version',1,'second_home_id',$1::uuid,'checkin',$2::text,'checkout',$3::text,
        'credits',app.luxchange_night_credits(price.total,params.vals->>'credit_multiplier')::text,
        'parameter_ids',params.ids,'policy_id',p.id,'prl_ids',price.ids) AS intent,
      price.total::text AS prl, greatest(round(price.total*(params.vals->>'luxchange_fee_rate')::numeric),
        (params.vals->>'luxchange_fee_minimum')::numeric)::text AS amount
    FROM price, params, app.commercial_policy_at('luxchange_direct',clock_timestamp()) p`,
    [home, checkin, checkout, nights],
  );
  return rows[0]!;
}

export async function payDirect(
  f: RequestFixture,
  titular: CreditTitular,
  nights: readonly string[],
  legacy = false,
  gateway = f.gateway,
): Promise<DirectPayment> {
  const client = await connect(f.c.h.database.appUrl);
  try {
    const terms = await directTerms(client, f.holder.homeId, nights);
    const id = randomUUID();
    const key = randomUUID();
    await client.query(
      `INSERT INTO app.payment(id,payer_party_id,created_by_user_id,purpose,amount_minor,currency,provider,
        idempotency_key,request_hash,state,direct_intent)
        VALUES($1,$2,$3,'luxchange_fee',$4,'BRL',$7,$5,repeat('0',64),'pending',$6)`,
      [
        id,
        titular.partyId,
        titular.userId,
        terms.amount,
        key,
        legacy ? null : terms.intent,
        gateway.provider,
      ],
    );
    const charge = await gateway.createCharge({
      idempotencyKey: id,
      amountMinor: BigInt(terms.amount),
      currency: 'BRL',
    });
    await applyCharge(f.store, id, charge);
    return { ...terms, id, key };
  } finally {
    await client.end();
  }
}

export async function directOperation(
  client: Queryable,
  actor: CreditTitular,
  home: string,
  key: string,
) {
  const op = randomUUID();
  await client.query(
    `INSERT INTO app.operation(id,command,actor_user_id,acting_party_id,role,second_home_id,
      idempotency_key,correlation_id,authorization_ref,state,created_at,updated_at)
      VALUES($1,'create_direct',$2,$3,'titular',$4,$5,$1::uuid::text,$6,'pending',now(),now())`,
    [op, actor.userId, actor.partyId, home, key, `holding:${actor.holdingId}`],
  );
  return op;
}

export async function prepareDirect(
  client: Queryable,
  titular: CreditTitular,
  home: string,
  nights: readonly string[],
  key: string,
  options: {
    afterDiscovery?: () => Promise<void>;
    lockMembership?: () => Promise<void>;
    operationId?: string;
  } = {},
) {
  const op = options.operationId ?? (await directOperation(client, titular, home, key));
  const checkin = nights[0]!;
  const checkout = addDays(nights.at(-1)!, 1);
  const { rows: candidates } = await client.query<{ request_id: string }>(
    'SELECT request_id FROM app.direct_pending_requests($1,$2,$3) ORDER BY request_id',
    [home, checkin, checkout],
  );
  const reqs = candidates.map((candidate) => candidate.request_id);
  await options.afterDiscovery?.();
  await client.query(
    'SELECT id FROM app.luxchange_request WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE',
    [reqs],
  );
  if (options.lockMembership) await options.lockMembership();
  else await client.query('SELECT app.lock_direct_membership($1)', [titular.partyId]);
  for (const night of nights)
    await client.query('SELECT app.lock_night($1,$2,false)', [home, night]);
  await client.query('SELECT app.direct_rescan($1,$2,$3,$4)', [home, checkin, checkout, reqs]);
  await client.query(
    `INSERT INTO app.economic_snapshot(operation_id,resolved_at) VALUES($1,clock_timestamp())`,
    [op],
  );
  await client.query(
    `INSERT INTO app.economic_snapshot_parameter (operation_id,parameter_key,parameter_id)
      SELECT s.operation_id,k.name,p.id FROM app.economic_snapshot s
      CROSS JOIN unnest(ARRAY['credit_multiplier','luxchange_fee_minimum','luxchange_fee_rate']) k(name)
      CROSS JOIN LATERAL app.parameter_at(k.name,NULL,s.resolved_at) p
      WHERE s.operation_id=$1`,
    [op],
  );
  await client.query(
    `INSERT INTO app.economic_snapshot_policy(operation_id,policy_id)
      SELECT s.operation_id,p.id FROM app.economic_snapshot s
      CROSS JOIN LATERAL app.commercial_policy_at('luxchange_direct',s.resolved_at) p
      WHERE s.operation_id=$1`,
    [op],
  );
  await client.query(
    `INSERT INTO app.economic_snapshot_night(operation_id,second_home_id,stay_date,prl_id)
      SELECT s.operation_id,$2,d.day,p.id FROM app.economic_snapshot s
      CROSS JOIN unnest($3::date[]) d(day) CROSS JOIN LATERAL app.prl_at($2,d.day,s.resolved_at) p
      WHERE s.operation_id=$1`,
    [op, home, nights],
  );
  const booking = randomUUID();
  await client.query(
    `INSERT INTO app.booking(id,second_home_id,channel,party_id,checkin_date,checkout_date,state,opened_by_operation)
      VALUES($1,$2,'luxchange_direct',$3,$4,$5,'confirmed',$6)`,
    [booking, home, titular.partyId, checkin, checkout, op],
  );
  for (const night of nights) {
    await client.query(
      `INSERT INTO app.date_occupancy(id,second_home_id,stay_date,booking_id,channel,custody_id,opened_by_operation)
        SELECT gen_random_uuid(),second_home_id,stay_date,$3,'luxchange_direct',id,$4
        FROM app.date_custody WHERE second_home_id=$1 AND stay_date=$2 AND closed_at IS NULL`,
      [home, night, booking, op],
    );
  }
  return { op, booking };
}

export async function debit(client: Queryable, op: string, lotId: string, quantity: string) {
  return insertEntry(client, op, {
    lotId,
    quantity,
    movement: 'consume',
    from: 'available',
    to: 'consumed',
  });
}

export async function chargeDirect(client: Queryable, op: string, p: DirectPayment, settle = true) {
  const fee = randomUUID();
  await client.query(
    `INSERT INTO app.fee_charge(id,operation_id,payment_id,payer_party_id,prl_total_minor,amount_minor,currency)
      SELECT $1,id,$3,acting_party_id,$4,$5,'BRL' FROM app.operation WHERE id=$2`,
    [fee, op, p.id, p.prl, p.amount],
  );
  if (settle) {
    await client.query(
      `INSERT INTO app.settlement(id,operation_id,kind,amount_minor,currency,fee_charge_id)
        VALUES(gen_random_uuid(),$1,'luxchange_fee',$2,'BRL',$3)`,
      [op, p.amount, fee],
    );
  }
}

export function commitDirect(client: Queryable, op: string) {
  return client
    .query("UPDATE app.operation SET state='committed' WHERE id=$1", [op])
    .then(() => client.query('COMMIT'));
}

// A fixture de consumo das waves anteriores agora confirma todos os efeitos de um Direct.
export async function debitWithDirect(
  f: RequestFixture,
  actor: CreditTitular,
  lot: string,
  quantity: string,
  options: { required?: string; movement?: 'consume' | 'hold' } = {},
) {
  const nights = await inventoryNights(f, [prlForCredits(f, options.required ?? quantity)]);
  const payment = await payDirect(f, actor, nights);
  const client = await connect(f.c.h.database.appUrl);
  try {
    await client.query('BEGIN');
    const direct = await prepareDirect(client, actor, f.holder.homeId, nights, payment.key);
    const movement = options.movement ?? 'consume';
    const id = await insertEntry(client, direct.op, {
      lotId: lot,
      movement,
      quantity,
      from: 'available',
      to: movement === 'consume' ? 'consumed' : 'held',
    });
    await chargeDirect(client, direct.op, payment);
    await commitDirect(client, direct.op);
    return id;
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    await client.end();
  }
}
