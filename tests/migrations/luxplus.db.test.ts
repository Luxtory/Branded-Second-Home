import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createReconcilePaymentHandler, reconcilePayment } from '@/features/billing';
import { activate, connect, deactivate, openOperation } from '../features/booking/lifecycle-support';
import {
  buyLuxplus,
  commitLuxplus,
  luxplusOperation,
  luxplusTerms,
  occupyLuxplus,
  openLuxplusBooking,
  payLuxplus,
  prepareLuxplus,
  publishDiscount,
  publishLuxplusPolicy,
  recordLuxplusSnapshot,
  settleLuxplus,
  type LuxplusIntent,
  type LuxplusPayment,
} from '../features/booking/luxplus-support';
import { asUser } from '../features/calendar/luxtory-selection-support';
import {
  creditsHarness,
  lotRow,
  originate,
  reactivate,
  suspend,
  systemExecutor,
  TEST_VALIDITY_MONTHS,
  type CreditsHarness,
} from '../features/credits/credits-support';
import {
  chargeDirect,
  commitDirect,
  debit,
  depositNights,
  directTerms,
  inventoryNights,
  payDirect,
  prepareDirect,
  publishDirectPolicy,
} from '../features/luxchange/direct-support';
import { depositRunner } from '../features/luxchange/luxchange-support';
import {
  closeRequest,
  newRequester,
  pricedNights,
  requestFixture,
  requestRow,
  sendRequest,
  type RequestFixture,
} from '../features/luxchange/request-support';
import { writeAcceptance } from '../features/luxchange/w22-support';
import { publishParameter } from '../features/billing/billing-support';
import { migrationDown } from '../support/catalog-snapshot';
import { waitForLockWaiter } from '../support/platform-fixtures';

const W24 = '20261203182031_luxplus_integrity';
const constraint = (name: string) => ({ constraint: name });
const settled = <T>(promise: Promise<T>) =>
  promise.then(
    () => undefined,
    (error: unknown) => error,
  );

describe('W24/E1 [REQ-070][REQ-066][CONC-7] — Luxplus no PostgreSQL', () => {
  let c: CreditsHarness;
  let f: RequestFixture;
  const pool = () => c.h.database.pool;

  /** Transação descartável do papel da aplicação. */
  async function inTx<T>(work: (client: pg.Client) => Promise<T>): Promise<T> {
    const client = await connect(c.h.database.appUrl);
    try {
      await client.query('BEGIN');
      return await work(client);
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      await client.end();
    }
  }

  async function refundsOf(paymentId: string) {
    const { rows } = await pool().query<{ state: string; amount_minor: string }>(
      'SELECT state, amount_minor::text FROM app.refund WHERE payment_id=$1 ORDER BY created_at',
      [paymentId],
    );
    return rows;
  }

  async function effectsOf(op: string) {
    const { rows } = await pool().query<{ bookings: number; occupancies: number; settlements: number }>(
      `SELECT (SELECT count(*)::int FROM app.booking WHERE opened_by_operation=$1) AS bookings,
              (SELECT count(*)::int FROM app.date_occupancy WHERE opened_by_operation=$1) AS occupancies,
              (SELECT count(*)::int FROM app.settlement WHERE operation_id=$1) AS settlements`,
      [op],
    );
    return rows[0]!;
  }

  function reconcileDeps() {
    const executor = systemExecutor(c);
    const handler = createReconcilePaymentHandler({ store: f.store });
    return {
      store: f.store,
      gateway: f.gateway,
      log: f.log.logger,
      execute: (request: Parameters<typeof executor.execute>[1]) =>
        executor.execute(handler, request),
    };
  }

  /** Estorno pelo command `reconciliation` gravado direto (sem PSP), na transação de `client`. */
  async function openRefund(client: pg.Client, payment: Pick<LuxplusPayment, 'id' | 'amount'>) {
    const op = await openOperation(client, 'reconciliation', { kind: 'system' });
    await client.query(
      `INSERT INTO app.refund (id, payment_id, operation_id, amount_minor, currency, state)
       VALUES ($1, $2, $3, $4, 'BRL', 'pending')`,
      [randomUUID(), payment.id, op, payment.amount],
    );
    return op;
  }

  async function invariants() {
    const { rows } = await pool().query<{ breach: string }>(
      `SELECT invariant || ':' || detail AS breach FROM app.booking_invariant_breaches()
       UNION ALL SELECT invariant || ':' || detail FROM app.billing_invariant_breaches()`,
    );
    return rows.map((row) => row.breach);
  }

  beforeAll(async () => {
    c = await creditsHarness();
    f = await requestFixture(c);
    await activate(c.h, 'luxchange_deposit', 'luxplus');
    await publishDirectPolicy(f);
    await publishLuxplusPolicy(f);
  }, 240_000);

  afterAll(async () => {
    await c?.h.close();
  });

  it('[TECH-001][D2] desconto ausente bloqueia; só [0, 1) canônico é publicável; as demais chaves não mudam', async () => {
    const actor = await newRequester(f);
    const nights = await inventoryNights(f, [1000n]);
    const terms = await luxplusTerms(pool(), f.holder.homeId, nights);
    expect(terms.amount).toBeNull();
    await expect(payLuxplus(f, actor, nights, { amount: '1000' })).rejects.toMatchObject(
      constraint('billing_payment_luxplus_intent'),
    );
    await inTx(async (client) => {
      const op = await luxplusOperation(client, actor, f.holder.homeId, randomUUID());
      await recordLuxplusSnapshot(client, op, f.holder.homeId, nights);
      await expect(
        openLuxplusBooking(client, op, actor, f.holder.homeId, nights),
      ).rejects.toMatchObject(constraint('luxplus_revision'));
    });

    for (const invalid of ['1', '1.0', '1.5', '-0.1', '0.10', '0.0', '0.1234567', '.5', 'x'])
      await expect(publishDiscount(c, invalid)).rejects.toMatchObject(
        constraint('parameter_discount_value'),
      );
    await expect(publishParameter(c, 'luxchange_fee_rate', '0')).rejects.toMatchObject(
      constraint('parameter_rate_value'),
    );
    await publishDiscount(c, '0');
    await publishDiscount(c, '0.999999');
    await publishDiscount(c, '0.15');
    expect((await luxplusTerms(pool(), f.holder.homeId, nights)).amount).toBe('850');
  });

  it('[TECH-033][BR-243] preço = HALF_UP(PRL total × (1 − desconto)), um arredondamento só, zero publicado = PRL', async () => {
    // O preço não depende da custódia: noites com PRL publicado bastam para a regra do banco.
    const price = async (amounts: readonly bigint[]) =>
      (await luxplusTerms(pool(), f.holder.homeId, await pricedNights(f, amounts))).amount;
    try {
      await publishDiscount(c, '0.5');
      expect(await price([1001n])).toBe('501'); // 500,5 → 501 (HALF_UP)
      expect(await price([1001n, 1001n])).toBe('1001'); // por noite daria 501 + 501
      await publishDiscount(c, '0.333333');
      expect(await price([333n, 334n])).toBe('445'); // 667 × 0,666667 = 444,666889
      await publishDiscount(c, '0');
      const actor = await newRequester(f);
      const nights = await inventoryNights(f, [1230n]);
      for (const amount of ['1229', '1231'])
        await expect(payLuxplus(f, actor, nights, { amount })).rejects.toMatchObject(
          constraint('billing_payment_luxplus_amount'),
        );
      const p = await payLuxplus(f, actor, nights);
      expect(p.amount).toBe('1230');
      const { op } = await buyLuxplus(f, actor, nights, p);
      const { rows } = await pool().query(
        'SELECT amount_minor::text, beneficiary_party_id FROM app.settlement WHERE operation_id=$1',
        [op],
      );
      expect(rows).toEqual([{ amount_minor: '1230', beneficiary_party_id: null }]);
    } finally {
      await publishDiscount(c, '0.15');
    }
  });

  it('[REQ-070][BR-241][BR-245] confirma reserva, ocupações, snapshot e settlement sem tocar custódia, Créditos ou cedente', async () => {
    const actor = await newRequester(f);
    const lot = await originate(c, '100', { titular: actor });
    const nights = await inventoryNights(f, Array<bigint>(15).fill(200n));
    const custodies = async () =>
      (
        await pool().query(
          `SELECT id FROM app.date_custody WHERE second_home_id=$1 AND stay_date = ANY($2::date[])
             AND closed_at IS NULL ORDER BY stay_date`,
          [f.holder.homeId, nights],
        )
      ).rows;
    const holderLots = async () =>
      (
        await pool().query(
          'SELECT count(*)::int AS n, coalesce(sum(quantity),0)::text AS q FROM app.credit_lot WHERE party_id=$1',
          [f.holder.partyId],
        )
      ).rows[0];
    const before = { custodies: await custodies(), holder: await holderLots() };
    const p = await payLuxplus(f, actor, nights);
    expect(p.amount).toBe('2550'); // 3000 × 0,85
    const { op, booking } = await buyLuxplus(f, actor, nights, p);

    const b = await pool().query(
      'SELECT channel, party_id, holding_id, stake_id, state FROM app.booking WHERE id=$1',
      [booking],
    );
    expect(b.rows).toEqual([
      { channel: 'luxplus', party_id: actor.partyId, holding_id: null, stake_id: null, state: 'confirmed' },
    ]);
    const o = await pool().query(
      `SELECT o.stay_date::text, c.holder_kind, c.purpose FROM app.date_occupancy o
         JOIN app.date_custody c ON c.id = o.custody_id WHERE o.booking_id=$1 ORDER BY o.stay_date`,
      [booking],
    );
    expect(o.rows.map((row) => row.stay_date)).toEqual(nights);
    expect(new Set(o.rows.map((row) => `${row.holder_kind}/${row.purpose}`))).toEqual(
      new Set(['luxtory/inventory']),
    );
    const s = await pool().query(
      `SELECT (SELECT count(*)::int FROM app.economic_snapshot_night WHERE operation_id=$1) AS nights,
              (SELECT array_agg(parameter_key) FROM app.economic_snapshot_parameter WHERE operation_id=$1) AS keys,
              (SELECT count(*)::int FROM app.economic_snapshot_policy WHERE operation_id=$1) AS policies,
              (SELECT json_agg(json_build_object('kind',kind,'payment',payment_id,'amount',amount_minor::text))
                 FROM app.settlement WHERE operation_id=$1) AS settlements`,
      [op],
    );
    expect(s.rows[0]).toEqual({
      nights: 15,
      keys: ['luxplus_discount_rate'],
      policies: 1,
      settlements: [{ kind: 'luxplus', payment: p.id, amount: '2550' }],
    });
    expect(await custodies()).toEqual(before.custodies);
    expect(await holderLots()).toEqual(before.holder);
    expect(await lotRow(pool(), lot)).toMatchObject({ available: '100', held: '0', consumed: '0' });
    expect(await invariants()).toEqual([]);
    const read = (userId: string) =>
      asUser(c.h.database.url, userId, 'SELECT id FROM app.booking WHERE id=$1', [booking]);
    await expect(read(actor.userId)).resolves.toEqual([{ id: booking }]);
    await expect(read(f.holder.userId)).resolves.toEqual([]);
  });

  it('[TECH-080] intenção canônica, exclusiva da finalidade Luxplus e imutável', async () => {
    const nights = await inventoryNights(f, [1000n]);
    const p = await payLuxplus(f, c.titular, nights);
    // Intenção Direct estruturalmente válida: a recusa vem da exclusividade do ramo Luxplus.
    const { intent: directIntent } = await directTerms(pool(), f.holder.homeId, nights);
    const insert = (purpose: string, luxplus: unknown, direct: unknown = null) =>
      inTx((client) =>
        client.query(
          `INSERT INTO app.payment (id,payer_party_id,created_by_user_id,purpose,amount_minor,currency,provider,
             idempotency_key,request_hash,state,luxplus_intent,direct_intent)
           VALUES ($1,$2,$3,$4,$5,'BRL','fake',$6,repeat('0',64),'pending',$7,$8)`,
          [randomUUID(), c.titular.partyId, c.titular.userId, purpose, p.amount, randomUUID(), luxplus, direct],
        ),
      );
    for (const [purpose, intent, direct] of [
      ['luxplus', { version: 1 }, null],
      ['luxplus', null, null],
      ['luxchange_fee', p.intent, null],
      ['luxplus', p.intent, directIntent],
      ['luxplus', { ...p.intent, prl_ids: [...p.intent.prl_ids, randomUUID()] }, null],
    ] as const)
      await expect(insert(purpose, intent, direct)).rejects.toMatchObject(
        constraint('billing_payment_luxplus_intent'),
      );
    // Estrutura válida, mas a política nomeada não é `luxplus`: sem preço, nada é cobrado.
    await expect(
      insert('luxplus', { ...p.intent, policy_id: directIntent.policy_id }),
    ).rejects.toMatchObject(constraint('billing_payment_luxplus_amount'));
    const app = await connect(c.h.database.appUrl);
    try {
      await expect(
        app.query('UPDATE app.payment SET luxplus_intent=NULL WHERE id=$1', [p.id]),
      ).rejects.toMatchObject({ code: '42501' });
    } finally {
      await app.end();
    }
    await expect(
      pool().query(`UPDATE app.payment SET luxplus_intent='{}'::jsonb WHERE id=$1`, [p.id]),
    ).rejects.toMatchObject(constraint('billing_payment_immutable'));
  });

  it('[D3] recusa pagamento de outra party, tentativa, finalidade, valor ou versão — mesmo com totais iguais', async () => {
    const actor = await newRequester(f);
    const other = await newRequester(f);
    const nights = await inventoryNights(f, [1000n]);
    const p = await payLuxplus(f, actor, nights);
    const foreign = await payLuxplus(f, other, nights);
    const twin = await payLuxplus(f, actor, await inventoryNights(f, [1000n]));
    const pending = await payLuxplus(f, actor, nights, { approve: false });
    const direct = await payDirect(f, actor, nights);
    const cases: readonly (readonly [string, Pick<LuxplusPayment, 'id' | 'amount'>, string?])[] = [
      [p.key, foreign],
      [randomUUID(), p],
      [direct.key, { id: direct.id, amount: p.amount }],
      [p.key, p, String(BigInt(p.amount) - 1n)],
      [twin.key, twin], // outras noites, mesmo preço
      [pending.key, pending], // ainda não aprovado
    ];
    for (const [key, payment, amount] of cases)
      await inTx(async (client) => {
        const { op } = await prepareLuxplus(client, actor, f.holder.homeId, nights, key);
        await expect(settleLuxplus(client, op, payment, amount)).rejects.toMatchObject(
          constraint('luxplus_payment_binding'),
        );
      });
    // Um pagamento Luxplus nunca vincula Fee de Request ou Direct.
    await inTx(async (client) => {
      const d = await prepareDirect(client, actor, f.holder.homeId, nights, direct.key);
      await expect(
        chargeDirect(client, d.op, { ...direct, id: p.id }, false),
      ).rejects.toMatchObject(constraint('payment_mismatch'));
    });
    await publishDiscount(c, '0.15');
    expect((await luxplusTerms(pool(), f.holder.homeId, nights)).amount).toBe(p.amount);
    await inTx(async (client) => {
      const { op } = await prepareLuxplus(client, actor, f.holder.homeId, nights, p.key);
      await expect(settleLuxplus(client, op, p)).rejects.toMatchObject(
        constraint('luxplus_payment_binding'),
      );
    });
  });

  it('[TECH-054] efeitos só na transação do snapshot; parciais, isolados ou antecipados não chegam ao COMMIT', async () => {
    const actor = await newRequester(f);
    const nights = await inventoryNights(f, [1000n]);
    const p = await payLuxplus(f, actor, nights);
    const home = f.holder.homeId;
    const client = await connect(c.h.database.appUrl);
    const rollback = () => client.query('ROLLBACK');
    try {
      await client.query('BEGIN');
      let op = await luxplusOperation(client, actor, home, p.key);
      await expect(commitLuxplus(client, op)).rejects.toMatchObject(constraint('luxplus_transaction'));
      await rollback();

      await client.query('BEGIN');
      op = await luxplusOperation(client, actor, home, p.key);
      await expect(openLuxplusBooking(client, op, actor, home, nights)).rejects.toMatchObject(
        constraint('luxplus_transaction'),
      );
      await rollback();

      await client.query('BEGIN');
      op = await luxplusOperation(client, actor, home, p.key);
      await expect(settleLuxplus(client, op, p)).rejects.toMatchObject(
        constraint('luxplus_transaction'),
      );
      await rollback();

      // Snapshot gravado numa subtransação não é a transação corrente (identidade, não tempo).
      await client.query('BEGIN');
      op = await luxplusOperation(client, actor, home, p.key);
      await client.query('SAVEPOINT s');
      await client.query(
        'INSERT INTO app.economic_snapshot(operation_id,resolved_at) VALUES($1,clock_timestamp())',
        [op],
      );
      await client.query('RELEASE SAVEPOINT s');
      await expect(openLuxplusBooking(client, op, actor, home, nights)).rejects.toMatchObject(
        constraint('luxplus_transaction'),
      );
      await rollback();

      await client.query('BEGIN');
      op = await luxplusOperation(client, actor, home, p.key);
      await recordLuxplusSnapshot(client, op, home, nights);
      await expect(settleLuxplus(client, op, p)).rejects.toMatchObject(constraint('luxplus_booking'));
      await rollback();

      // A reserva é da party que age, nunca de outra.
      await client.query('BEGIN');
      op = await luxplusOperation(client, actor, home, p.key);
      await recordLuxplusSnapshot(client, op, home, nights);
      await expect(openLuxplusBooking(client, op, c.titular, home, nights)).rejects.toMatchObject(
        constraint('luxplus_booking'),
      );
      await rollback();

      await client.query('BEGIN');
      op = await luxplusOperation(client, actor, home, p.key);
      await recordLuxplusSnapshot(client, op, home, nights);
      await expect(
        client.query('SET CONSTRAINTS app.economic_snapshot_operation_constraint IMMEDIATE'),
      ).rejects.toMatchObject(constraint('luxplus_booking'));
      await rollback();

      const commits: readonly (readonly [string, (op: string) => Promise<unknown>])[] = [
        ['luxplus_booking', async () => undefined],
        ['luxplus_finance', async (o) => {
          const booking = await openLuxplusBooking(client, o, actor, home, nights);
          await occupyLuxplus(client, o, booking, home, nights);
        }],
        ['luxplus_occupancies', async (o) => {
          await openLuxplusBooking(client, o, actor, home, nights);
          await settleLuxplus(client, o, p);
        }],
      ];
      for (const [failure, write] of commits) {
        await client.query('BEGIN');
        op = await luxplusOperation(client, actor, home, p.key);
        await recordLuxplusSnapshot(client, op, home, nights);
        await write(op);
        await expect(commitLuxplus(client, op)).rejects.toMatchObject(constraint(failure));
        expect(await effectsOf(op)).toEqual({ bookings: 0, occupancies: 0, settlements: 0 });
      }

      // Tudo gravado, mas a operação ficou pendente: o COMMIT da transação também falha.
      await client.query('BEGIN');
      const pending = await prepareLuxplus(client, actor, home, nights, p.key);
      await settleLuxplus(client, pending.op, p);
      await expect(client.query('COMMIT')).rejects.toMatchObject(constraint('luxplus_booking'));
      expect(await effectsOf(pending.op)).toEqual({ bookings: 0, occupancies: 0, settlements: 0 });
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      await client.end();
    }
    expect(await refundsOf(p.id)).toEqual([]);
  });

  it('[TECH-083] o dono do schema não contorna o settlement Luxplus; categoria só pela compra', async () => {
    const actor = await newRequester(f);
    const nights = await inventoryNights(f, [1000n]);
    const p = await payLuxplus(f, actor, nights);
    const owner = await pool().connect();
    try {
      await owner.query('BEGIN');
      const { op } = await prepareLuxplus(owner, actor, f.holder.homeId, nights, p.key);
      await expect(
        settleLuxplus(owner, op, p, String(BigInt(p.amount) + 1n)),
      ).rejects.toMatchObject(constraint('luxplus_payment_binding'));
      await owner.query('ROLLBACK');
      await owner.query('BEGIN');
      const direct = await openOperation(owner, 'create_direct', { kind: 'titular', titular: actor });
      await expect(settleLuxplus(owner, direct, p)).rejects.toMatchObject(
        constraint('luxplus_settlement'),
      );
    } finally {
      await owner.query('ROLLBACK');
      owner.release();
    }
  });

  it('[TECH-023][BR-241] noite fora do Inventário recusa; buy_luxplus não debita Créditos nem cobra Fee', async () => {
    const actor = await newRequester(f);
    const lot = await originate(c, '100', { titular: actor });
    const owned = await pricedNights(f, [1000n]);
    const p = await payLuxplus(f, actor, owned);
    await inTx(async (client) => {
      await expect(
        prepareLuxplus(client, actor, f.holder.homeId, owned, p.key),
      ).rejects.toMatchObject(constraint('custody_occupancy_matrix'));
    });
    const nights = await inventoryNights(f, [1000n]);
    const q = await payLuxplus(f, actor, nights);
    await inTx(async (client) => {
      const { op } = await prepareLuxplus(client, actor, f.holder.homeId, nights, q.key);
      await expect(debit(client, op, lot, '1')).rejects.toMatchObject(
        constraint('credit_entry_mechanism'),
      );
    });
    await inTx(async (client) => {
      const { op } = await prepareLuxplus(client, actor, f.holder.homeId, nights, q.key);
      await expect(
        client.query(
          `INSERT INTO app.fee_charge(id,operation_id,payment_id,payer_party_id,prl_total_minor,amount_minor,currency)
           VALUES (gen_random_uuid(),$1,$2,$3,1000,$4,'BRL')`,
          [op, q.id, actor.partyId, q.amount],
        ),
      ).rejects.toMatchObject(constraint('billing_fee_charge_origin'));
    });
  });

  it('[ADR-0035 §8] K8 e K5 fecham as escritas novas; K4 e K7 não são exigidas', async () => {
    const actor = await newRequester(f);
    const nights = await inventoryNights(f, [1000n]);
    const p = await payLuxplus(f, actor, nights);
    try {
      await deactivate(c.h, 'luxplus');
      await expect(payLuxplus(f, actor, nights)).rejects.toMatchObject(
        constraint('luxplus_not_activated'),
      );
      await inTx(async (client) => {
        await expect(
          prepareLuxplus(client, actor, f.holder.homeId, nights, p.key),
        ).rejects.toMatchObject(constraint('luxplus_not_activated'));
      });
      await activate(c.h, 'luxplus');
      await deactivate(c.h, 'payments');
      await expect(payLuxplus(f, actor, nights)).rejects.toMatchObject(
        constraint('payments_not_activated'),
      );
      await activate(c.h, 'payments');
      await deactivate(c.h, 'credits', 'luxchange_exchange');
      await buyLuxplus(f, actor, nights, p);
    } finally {
      await activate(c.h, 'luxplus', 'payments', 'credits', 'luxchange_exchange');
    }
  });

  it('[TECH-101] compra confirmada nunca é estornada; aprovado sem desfecho é estornado e não confirma depois', async () => {
    const actor = await newRequester(f);
    const nights = await inventoryNights(f, [1000n]);
    const confirmed = await payLuxplus(f, actor, nights);
    await buyLuxplus(f, actor, nights, confirmed);
    await settled(reconcilePayment(reconcileDeps(), confirmed.id, randomUUID()));
    expect(await refundsOf(confirmed.id)).toEqual([]);
    await inTx(async (client) => {
      await expect(openRefund(client, confirmed)).rejects.toMatchObject(
        constraint('billing_refund_bound_payment'),
      );
    });

    // Capacidade perdida após a aprovação: outra party confirma antes; a conciliação devolve o valor.
    const other = await newRequester(f);
    const lost = await inventoryNights(f, [1000n]);
    const orphan = await payLuxplus(f, actor, lost);
    await buyLuxplus(f, other, lost, await payLuxplus(f, other, lost));
    await inTx(async (client) => {
      await expect(
        prepareLuxplus(client, actor, f.holder.homeId, lost, orphan.key),
      ).rejects.toMatchObject(constraint('uq_occupancy_active'));
    });
    const refund = await reconcilePayment(reconcileDeps(), orphan.id, randomUUID());
    expect(refund?.state).toBe('succeeded');
    expect(await refundsOf(orphan.id)).toEqual([{ state: 'succeeded', amount_minor: orphan.amount }]);
    await inTx(async (client) => {
      const { op } = await prepareLuxplus(client, actor, f.holder.homeId, lost, orphan.key, {
        occupy: false,
      });
      await expect(settleLuxplus(client, op, orphan)).rejects.toMatchObject(
        constraint('payment_refunded'),
      );
    });
    expect(await invariants()).toEqual([]);
  });

  it.each(['estorno primeiro', 'confirmação primeiro'] as const)(
    '[TECH-053 classe 8] confirmação × estorno: %s vence e exclui o outro',
    async (order) => {
      const actor = await newRequester(f);
      const nights = await inventoryNights(f, [1000n]);
      const p = await payLuxplus(f, actor, nights);
      const buyer = await connect(c.h.database.appUrl);
      const reconciler = await connect(c.h.database.appUrl);
      try {
        await buyer.query('BEGIN');
        await reconciler.query('BEGIN');
        const { op } = await prepareLuxplus(buyer, actor, f.holder.homeId, nights, p.key);
        if (order === 'estorno primeiro') {
          const refundOp = await openRefund(reconciler, p);
          const racing = settled(settleLuxplus(buyer, op, p));
          await waitForLockWaiter(pool());
          await reconciler.query("UPDATE app.operation SET state='committed' WHERE id=$1", [refundOp]);
          await reconciler.query('COMMIT');
          expect(await racing).toMatchObject(constraint('payment_refunded'));
          expect(await refundsOf(p.id)).toEqual([{ state: 'pending', amount_minor: p.amount }]);
        } else {
          await settleLuxplus(buyer, op, p);
          const racing = settled(openRefund(reconciler, p));
          await waitForLockWaiter(pool());
          await commitLuxplus(buyer, op);
          expect(await racing).toMatchObject(constraint('billing_refund_bound_payment'));
          expect(await effectsOf(op)).toEqual({ bookings: 1, occupancies: 1, settlements: 1 });
          expect(await refundsOf(p.id)).toEqual([]);
        }
      } finally {
        await buyer.query('ROLLBACK');
        await reconciler.query('ROLLBACK');
        await buyer.end();
        await reconciler.end();
      }
    },
  );

  it.each(['outra party', 'mesmo pagamento'] as const)(
    '[TECH-053 classe 5] Luxplus × Luxplus (%s): um vencedor',
    async (family) => {
      const actor = await newRequester(f);
      const other = family === 'outra party' ? await newRequester(f) : actor;
      const nights = await inventoryNights(f, [1000n, 1000n]);
      const p = await payLuxplus(f, actor, nights);
      const q = family === 'outra party' ? await payLuxplus(f, other, nights) : p;
      const winner = await connect(c.h.database.appUrl);
      const loser = await connect(c.h.database.appUrl);
      try {
        await winner.query('BEGIN');
        await loser.query('BEGIN');
        const first = await prepareLuxplus(winner, actor, f.holder.homeId, nights, p.key);
        await settleLuxplus(winner, first.op, p);
        // O perdedor grava o settlement antes das ocupações: a unicidade do pagamento também barra a repetição.
        const racing = settled(
          prepareLuxplus(loser, other, f.holder.homeId, nights, q.key, {
            occupy: family === 'outra party',
          }).then((second) => settleLuxplus(loser, second.op, q)),
        );
        await waitForLockWaiter(pool());
        await commitLuxplus(winner, first.op);
        expect(await racing).toMatchObject(
          constraint(family === 'outra party' ? 'uq_occupancy_active' : 'conflict_payment_settlement'),
        );
      } finally {
        await winner.query('ROLLBACK');
        await loser.query('ROLLBACK');
        await winner.end();
        await loser.end();
      }
      if (family === 'outra party') {
        const refund = await reconcilePayment(reconcileDeps(), q.id, randomUUID());
        expect(refund?.state).toBe('succeeded');
      }
    },
  );

  it.each(['Direct primeiro', 'Luxplus primeiro'] as const)(
    '[CONC-7][REQ-066] Luxplus × Direct (%s): uma confirmação; o perdedor não grava efeito',
    async (order) => {
      const directActor = await newRequester(f);
      const lot = await originate(c, '100', { titular: directActor });
      const luxplusActor = await newRequester(f);
      const nights = await inventoryNights(f, [1000n]);
      const d = await payDirect(f, directActor, nights);
      const p = await payLuxplus(f, luxplusActor, nights);
      const direct = await connect(c.h.database.appUrl);
      const luxplus = await connect(c.h.database.appUrl);
      try {
        await direct.query('BEGIN');
        await luxplus.query('BEGIN');
        if (order === 'Direct primeiro') {
          const first = await prepareDirect(direct, directActor, f.holder.homeId, nights, d.key);
          await debit(direct, first.op, lot, '100');
          await chargeDirect(direct, first.op, d);
          const racing = settled(prepareLuxplus(luxplus, luxplusActor, f.holder.homeId, nights, p.key));
          await waitForLockWaiter(pool());
          await commitDirect(direct, first.op);
          expect(await racing).toMatchObject(constraint('uq_occupancy_active'));
          expect(await lotRow(pool(), lot)).toMatchObject({ consumed: '100' });
        } else {
          const first = await prepareLuxplus(luxplus, luxplusActor, f.holder.homeId, nights, p.key);
          await settleLuxplus(luxplus, first.op, p);
          const racing = settled(
            prepareDirect(direct, directActor, f.holder.homeId, nights, d.key).then(async (second) => {
              await debit(direct, second.op, lot, '100');
              await chargeDirect(direct, second.op, d);
            }),
          );
          await waitForLockWaiter(pool());
          await commitLuxplus(luxplus, first.op);
          expect(await racing).toMatchObject(constraint('uq_occupancy_active'));
          expect(await lotRow(pool(), lot)).toMatchObject({ available: '100', consumed: '0' });
          const fees = await pool().query('SELECT 1 FROM app.fee_charge WHERE payment_id=$1', [d.id]);
          expect(fees.rows).toEqual([]);
        }
        const occupied = await pool().query(
          `SELECT channel FROM app.date_occupancy WHERE second_home_id=$1 AND stay_date=$2 AND released_at IS NULL`,
          [f.holder.homeId, nights[0]],
        );
        expect(occupied.rows).toEqual([
          { channel: order === 'Direct primeiro' ? 'luxchange_direct' : 'luxplus' },
        ]);
      } finally {
        await direct.query('ROLLBACK');
        await luxplus.query('ROLLBACK');
        await direct.end();
        await luxplus.end();
      }
    },
  );

  it('[TECH-051] suspensão concorrente espera o COMMIT da compra; Membership suspenso recusa', async () => {
    const actor = await newRequester(f);
    const nights = await inventoryNights(f, [1000n]);
    const p = await payLuxplus(f, actor, nights);
    const buyer = await connect(c.h.database.appUrl);
    try {
      await buyer.query('BEGIN');
      const { op } = await prepareLuxplus(buyer, actor, f.holder.homeId, nights, p.key);
      await settleLuxplus(buyer, op, p);
      const suspension = suspend(c, actor.partyId);
      await waitForLockWaiter(pool());
      await commitLuxplus(buyer, op);
      await suspension;
      expect(await effectsOf(op)).toEqual({ bookings: 1, occupancies: 1, settlements: 1 });
    } finally {
      await buyer.query('ROLLBACK');
      await buyer.end();
    }
    const next = await inventoryNights(f, [1000n]);
    try {
      const q = await payLuxplus(f, actor, next);
      await inTx(async (client) => {
        await expect(
          prepareLuxplus(client, actor, f.holder.homeId, next, q.key),
        ).rejects.toMatchObject(constraint('luxplus_membership_ineligible'));
      });
    } finally {
      await reactivate(c, actor.partyId);
    }
  });

  it('[D3] publicação concorrente espera a compra; versão agendada que entra em vigor exige nova revisão', async () => {
    const actor = await newRequester(f);
    const nights = await inventoryNights(f, [1000n]);
    const p = await payLuxplus(f, actor, nights);
    const buyer = await connect(c.h.database.appUrl);
    try {
      await buyer.query('BEGIN');
      const { op } = await prepareLuxplus(buyer, actor, f.holder.homeId, nights, p.key);
      await settleLuxplus(buyer, op, p);
      const publication = publishDiscount(c, '0.15');
      await waitForLockWaiter(pool());
      await commitLuxplus(buyer, op);
      await publication;
      expect(await effectsOf(op)).toEqual({ bookings: 1, occupancies: 1, settlements: 1 });
    } finally {
      await buyer.query('ROLLBACK');
      await buyer.end();
    }

    const next = await inventoryNights(f, [1000n]);
    const q = await payLuxplus(f, actor, next);
    const { rows } = await pool().query<{ at: Date }>(
      "SELECT clock_timestamp() + interval '2 seconds' AS at",
    );
    await publishDiscount(c, '0.2', rows[0]!.at);
    await inTx(async (client) => {
      const op = await luxplusOperation(client, actor, f.holder.homeId, q.key);
      await recordLuxplusSnapshot(client, op, f.holder.homeId, next);
      await wait(Math.max(0, rows[0]!.at.getTime() - Date.now() + 300));
      await expect(
        openLuxplusBooking(client, op, actor, f.holder.homeId, next),
      ).rejects.toMatchObject(constraint('luxplus_revision'));
    });
    await publishDiscount(c, '0.15');
  });

  it('[C0b §4] Request nunca é enviada sobre Inventário e já está inaceitável quando o Luxplus compra a noite depositada', async () => {
    const requester = await newRequester(f);
    const held = await originate(c, '100', { titular: requester });
    const inventory = await inventoryNights(f, [1000n]);
    await expect(
      sendRequest(f, { requester, nights: inventory, holds: [{ lotId: held, quantity: '100' }] }),
    ).rejects.toMatchObject(constraint('custody_request_source'));

    const nights = await pricedNights(f, [1000n]);
    const sent = await sendRequest(f, {
      requester,
      nights,
      holds: [{ lotId: held, quantity: '100' }],
    });
    const reason = async () =>
      (
        await pool().query(
          'SELECT (app.luxchange_request_closure_reason($1)).*',
          [sent.requestId],
        )
      ).rows[0];
    expect(await reason()).toMatchObject({ reason: null });
    await depositNights(f, nights, [1000n]);
    const { rows: custody } = await pool().query<{ custody_id: string }>(
      'SELECT custody_id FROM app.luxchange_request_night WHERE request_id=$1',
      [sent.requestId],
    );
    const evidence = { reason: 'capacity_unavailable', evidence_kind: 'custody', evidence_id: custody[0]!.custody_id };
    expect(await reason()).toEqual(evidence);

    const buyer = await newRequester(f);
    await buyLuxplus(f, buyer, nights, await payLuxplus(f, buyer, nights));
    expect(await reason()).toEqual(evidence);
    expect(await requestRow(pool(), sent.requestId)).toMatchObject({ state: 'pending' });

    const holder = await connect(c.h.database.appUrl);
    try {
      await holder.query('BEGIN');
      const op = await openOperation(holder, 'accept_request', { kind: 'titular', titular: f.holder });
      await expect(writeAcceptance(holder, op, sent)).rejects.toMatchObject(
        constraint('luxchange_request_accept_ineligible'),
      );
    } finally {
      await holder.query('ROLLBACK');
      await holder.end();
    }
    const closing = await closeRequest(f, sent, 'close_ineligible_request');
    expect(await requestRow(pool(), sent.requestId)).toMatchObject({
      state: 'cancelled_pre_accept',
      closure_reason: 'capacity_unavailable',
    });
    const t = await pool().query(
      'SELECT evidence_kind, evidence_id FROM app.luxchange_request_transition WHERE operation_id=$1',
      [closing],
    );
    expect(t.rows).toEqual([{ evidence_kind: 'custody', evidence_id: custody[0]!.custody_id }]);
    expect(await lotRow(pool(), held)).toMatchObject({ held: '0', available: '100' });
    expect(await refundsOf(sent.paymentId)).toEqual([
      expect.objectContaining({ state: 'pending' }),
    ]);
  });

  it('[C0b §4] Request aceita primeiro mantém a noite; o Luxplus que esperou não grava efeito', async () => {
    const requester = await newRequester(f);
    const lot = await originate(c, '100', { titular: requester });
    const buyer = await newRequester(f);
    const nights = await pricedNights(f, [1000n]);
    const sent = await sendRequest(f, { requester, nights, holds: [{ lotId: lot, quantity: '100' }] });
    const p = await payLuxplus(f, buyer, nights);
    const holder = await connect(c.h.database.appUrl);
    const luxplus = await connect(c.h.database.appUrl);
    try {
      await holder.query('BEGIN');
      const op = await openOperation(holder, 'accept_request', { kind: 'titular', titular: f.holder });
      await writeAcceptance(holder, op, sent);
      await luxplus.query('BEGIN');
      const racing = settled(prepareLuxplus(luxplus, buyer, f.holder.homeId, nights, p.key));
      await waitForLockWaiter(pool());
      await holder.query("UPDATE app.operation SET state='committed' WHERE id=$1", [op]);
      await holder.query('COMMIT');
      expect(await racing).toMatchObject(constraint('uq_occupancy_active'));
      expect(await requestRow(pool(), sent.requestId)).toMatchObject({ state: 'accepted' });
    } finally {
      await holder.query('ROLLBACK');
      await luxplus.query('ROLLBACK');
      await holder.end();
      await luxplus.end();
    }
  });

  it('[C0b §4][PD-012] noite comprometida como complemento não é Inventário nem pode ser depositada enquanto aceitável', async () => {
    const requester = await newRequester(f);
    const lot = await originate(c, '300', { titular: requester });
    const offered = await pricedNights(f, [2000n], requester.homeId);
    const sent = await sendRequest(f, {
      requester,
      nights: await pricedNights(f, [5000n]),
      complement: [
        { kind: 'owner_night', holdingId: requester.holdingId, homeId: requester.homeId, nights: offered },
      ],
      holds: [{ lotId: lot, quantity: '300' }],
    });
    const buyer = await newRequester(f);
    const p = await payLuxplus(f, buyer, offered, { home: requester.homeId });
    await inTx(async (client) => {
      await expect(
        prepareLuxplus(client, buyer, requester.homeId, offered, p.key),
      ).rejects.toMatchObject(constraint('custody_occupancy_matrix'));
    });
    const deposit = await depositRunner(f, requester)({
      second_home_id: requester.homeId,
      nights: offered,
      expected_night_credits: ['200'],
      expected_credits: '200',
      expected_validity_months: TEST_VALIDITY_MONTHS,
    });
    expect(deposit).toMatchObject({ status: 'rejected', code: 'ERR_CAPACITY_UNAVAILABLE' });
    expect(await requestRow(pool(), sent.requestId)).toMatchObject({ state: 'pending' });
  });

  it('[P-11] reserva Luxplus só avança no tempo: cancelamento recusado', async () => {
    const actor = await newRequester(f);
    const nights = await inventoryNights(f, [1000n]);
    const { booking } = await buyLuxplus(f, actor, nights, await payLuxplus(f, actor, nights));
    await inTx(async (client) => {
      const op = await openOperation(client, 'cancel_own_use_booking', { kind: 'titular', titular: actor });
      await expect(
        client.query(
          `INSERT INTO app.booking_state_transition (id, booking_id, operation_id, kind, from_state, to_state)
           VALUES (gen_random_uuid(), $1, $2, 'cancellation', 'confirmed', 'cancelled')`,
          [booking, op],
        ),
      ).rejects.toMatchObject(constraint('luxplus_booking_transition'));
    });
  });

  it('[REQ-070][TECH-083] invariantes acusam adulteração feita fora dos gatilhos', async () => {
    const actor = await newRequester(f);
    const nights = await inventoryNights(f, [1000n]);
    const p = await payLuxplus(f, actor, nights);
    await buyLuxplus(f, actor, nights, p);
    expect(await invariants()).toEqual([]);
    const owner = await pool().connect();
    try {
      await owner.query('BEGIN');
      await owner.query('SET LOCAL session_replication_role = replica');
      const op = await openOperation(owner, 'reconciliation', { kind: 'system' });
      await owner.query(
        `INSERT INTO app.refund (id, payment_id, operation_id, amount_minor, currency, state, created_at)
         VALUES (gen_random_uuid(), $1, $2, $3, 'BRL', 'pending', now())`,
        [p.id, op, p.amount],
      );
      const { rows } = await owner.query<{ invariant: string }>(
        `SELECT invariant FROM app.booking_invariant_breaches()
         UNION ALL SELECT invariant FROM app.billing_invariant_breaches() ORDER BY 1`,
      );
      expect(rows.map((row) => row.invariant)).toEqual([
        'REQ-070/luxplus',
        'TECH-083/luxplus_settlement_payment',
      ]);
    } finally {
      await owner.query('ROLLBACK');
      owner.release();
    }
    expect(await invariants()).toEqual([]);
  });

  it('[TECH-110] down recusa descartar fatos Luxplus persistidos e os preserva', async () => {
    const actor = await newRequester(f);
    const nights = await inventoryNights(f, [1000n]);
    const p = await payLuxplus(f, actor, nights, { approve: false });
    await expect(pool().query(await migrationDown(W24))).rejects.toMatchObject(
      constraint('luxplus_rollback'),
    );
    const { rows } = await pool().query<{ luxplus_intent: LuxplusIntent }>(
      'SELECT luxplus_intent FROM app.payment WHERE id=$1',
      [p.id],
    );
    expect(rows).toEqual([{ luxplus_intent: p.intent }]);
  });
});
