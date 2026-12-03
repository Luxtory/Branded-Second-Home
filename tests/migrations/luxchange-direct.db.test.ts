import { setTimeout as wait } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { activate, connect, openOperation } from '../features/booking/lifecycle-support';
import {
  ageLot,
  creditsHarness,
  insertEntry,
  lotRow,
  monthsAgo,
  originate,
  TEST_VALIDITY_MONTHS,
  type CreditsHarness,
} from '../features/credits/credits-support';
import {
  chargeDirect,
  commitDirect,
  debit,
  depositNights,
  directOperation,
  inventoryNights,
  payDirect,
  prepareDirect,
  publishDirectPolicy,
} from '../features/luxchange/direct-support';
import {
  newRequester,
  pricedNights,
  requestFixture,
  requestRow,
  sendGuaranteedRequest,
  sendRequest,
  writeClosing,
  type RequestFixture,
} from '../features/luxchange/request-support';
import { waitForLockWaiter } from '../support/platform-fixtures';
import { publishParameter } from '../features/billing/billing-support';
import { migrationDown } from '../support/catalog-snapshot';
import { asUser } from '../features/calendar/luxtory-selection-support';
import { writeAcceptance } from '../features/luxchange/w22-support';

describe('W23/E1 [REQ-065] — Luxchange Direct no PostgreSQL', () => {
  let c: CreditsHarness;
  let f: RequestFixture;
  const constraint = (name: string) => ({ constraint: name });

  beforeAll(async () => {
    c = await creditsHarness();
    f = await requestFixture(c);
    await activate(c.h, 'luxchange_deposit');
    await publishDirectPolicy(f);
  }, 240_000);

  afterAll(async () => {
    await c?.h.close();
  });

  it('recusa fechar uma operação sem o snapshot da própria transação', async () => {
    const client = await connect(c.h.database.appUrl);
    try {
      await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
      const id = await openOperation(client, 'create_direct', {
        kind: 'titular',
        titular: c.titular,
      });
      await expect(
        client.query("UPDATE app.operation SET state = 'committed' WHERE id = $1", [id]),
      ).rejects.toMatchObject({ constraint: 'luxchange_direct_transaction' });
    } finally {
      await client.query('ROLLBACK');
      await client.end();
    }
  });

  it('recusa débito e settlement isolados e reverte o snapshot gravado sozinho', async () => {
    const actor = await newRequester(f);
    const lot = await originate(c, '100', { titular: actor });
    const client = await connect(c.h.database.appUrl);
    try {
      await client.query('BEGIN');
      const debitOp = await directOperation(client, actor, f.holder.homeId, randomUUID());
      await expect(debit(client, debitOp, lot, '1')).rejects.toMatchObject(
        constraint('luxchange_direct_transaction'),
      );
      await client.query('ROLLBACK');

      await client.query('BEGIN');
      const settlementOp = await directOperation(client, actor, f.holder.homeId, randomUUID());
      await expect(
        client.query(
          `INSERT INTO app.settlement(id,operation_id,kind,amount_minor,currency,fee_charge_id)
         VALUES(gen_random_uuid(),$1,'luxchange_fee',9876,'BRL',gen_random_uuid())`,
          [settlementOp],
        ),
      ).rejects.toMatchObject(constraint('luxchange_direct_transaction'));
      await client.query('ROLLBACK');

      await client.query('BEGIN');
      const snapshotOp = await directOperation(client, actor, f.holder.homeId, randomUUID());
      await client.query(
        'INSERT INTO app.economic_snapshot(operation_id,resolved_at) VALUES($1,clock_timestamp())',
        [snapshotOp],
      );
      await expect(commitDirect(client, snapshotOp)).rejects.toMatchObject(
        constraint('luxchange_direct_booking'),
      );
      expect(
        (await client.query('SELECT 1 FROM app.operation WHERE id=$1', [snapshotOp])).rows,
      ).toEqual([]);
    } finally {
      await client.query('ROLLBACK');
      await client.end();
    }
  });

  it('recusa intenção Direct sem revisão completa', async () => {
    const client = await connect(c.h.database.appUrl);
    try {
      await expect(
        client.query(
          `INSERT INTO app.payment
             (id,payer_party_id,created_by_user_id,purpose,amount_minor,currency,provider,
              idempotency_key,request_hash,state,direct_intent)
           VALUES ($1,$2,$3,'luxchange_fee',9876,'BRL','fake',$4,repeat('0',64),'pending',$5)`,
          [randomUUID(), c.titular.partyId, c.titular.userId, randomUUID(), { version: 1 }],
        ),
      ).rejects.toMatchObject({ constraint: 'billing_payment_direct_intent' });
    } finally {
      await client.end();
    }
  });

  it('preserva o JSONB e recusa alteração de intenção por ambos os papéis', async () => {
    const nights = await inventoryNights(f, [1000n]);
    const p = await payDirect(f, c.titular, nights);
    const db = await connect(c.h.database.appUrl);
    try {
      const row = await db.query(
        'SELECT direct_intent, request_hash FROM app.payment WHERE id=$1',
        [p.id],
      );
      expect(row.rows[0]).toEqual({ direct_intent: p.intent, request_hash: '0'.repeat(64) });
      await expect(
        db.query('UPDATE app.payment SET direct_intent=NULL WHERE id=$1', [p.id]),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(
        c.h.database.pool.query('UPDATE app.payment SET direct_intent=NULL WHERE id=$1', [p.id]),
      ).rejects.toMatchObject(constraint('billing_payment_immutable'));
    } finally {
      await db.end();
    }
  });

  it('recusa pagamento Request no Direct e pagamento Direct na Request', async () => {
    const nights = await inventoryNights(f, [1000n]);
    const legacy = await payDirect(f, c.titular, nights, true);
    const client = await connect(c.h.database.appUrl);
    try {
      await client.query('BEGIN');
      const d = await prepareDirect(client, c.titular, f.holder.homeId, nights, legacy.key);
      await expect(chargeDirect(client, d.op, legacy)).rejects.toMatchObject(
        constraint('billing_payment_direct_binding'),
      );
    } finally {
      await client.query('ROLLBACK');
      await client.end();
    }
    const direct = await payDirect(f, c.titular, nights);
    const requestNights = await pricedNights(f, [1000n]);
    await expect(
      sendRequest(f, { nights: requestNights, paymentId: direct.id, holds: [] }),
    ).rejects.toMatchObject(constraint('billing_payment_direct_binding'));
  });

  it('separa noites com preço igual, tentativas e versões com totais iguais', async () => {
    const a = await inventoryNights(f, [1000n]);
    const b = await inventoryNights(f, [1000n]);
    const p = await payDirect(f, c.titular, a);
    const client = await connect(c.h.database.appUrl);
    try {
      for (const [nights, key] of [
        [b, p.key],
        [a, randomUUID()],
      ] as const) {
        await client.query('BEGIN');
        const d = await prepareDirect(client, c.titular, f.holder.homeId, nights, key);
        await expect(chargeDirect(client, d.op, p)).rejects.toMatchObject(
          constraint('billing_payment_direct_binding'),
        );
        await client.query('ROLLBACK');
      }
      await publishParameter(c, 'luxchange_fee_rate', '0.12');
      await client.query('BEGIN');
      const d = await prepareDirect(client, c.titular, f.holder.homeId, a, p.key);
      await expect(chargeDirect(client, d.op, p)).rejects.toMatchObject(
        constraint('billing_payment_direct_binding'),
      );
    } finally {
      await client.query('ROLLBACK');
      await client.end();
    }
  });

  it('prova FEFO por validade, originação e ID e exige débito integral da própria party', async () => {
    const actor = await newRequester(f);
    const lapsed = await originate(c, '40', { titular: actor });
    const tied = [
      await originate(c, '40', { titular: actor }),
      await originate(c, '40', { titular: actor }),
    ];
    const newer = await originate(c, '40', { titular: actor });
    const [first, second] = tied.sort() as [string, string];
    const older = new Date(Date.UTC(new Date().getUTCFullYear() - 1, 7, 30));
    await ageLot(c.h, lapsed, monthsAgo(TEST_VALIDITY_MONTHS, 4));
    await ageLot(c.h, first, older);
    await ageLot(c.h, second, older);
    await ageLot(c.h, newer, new Date(older.getTime() + 86_400_000));
    expect((await lotRow(c.h.database.pool, first)).expires_at).toEqual(
      (await lotRow(c.h.database.pool, newer)).expires_at,
    );
    const foreign = await originate(c, '40');
    const nights = await inventoryNights(f, [1000n]);
    const pay = await payDirect(f, actor, nights);
    const client = await connect(c.h.database.appUrl);
    try {
      for (const [lot, failure] of [
        [lapsed, 'credits_lot_expired'],
        [second, 'credit_direct_fefo'],
        [newer, 'credit_direct_fefo'],
        [foreign, 'credit_entry_mechanism'],
      ] as const) {
        await client.query('BEGIN');
        const p = await prepareDirect(client, actor, f.holder.homeId, nights, pay.key);
        await expect(debit(client, p.op, lot, '1')).rejects.toMatchObject(constraint(failure));
        await client.query('ROLLBACK');
      }
      await client.query('BEGIN');
      const p = await prepareDirect(client, actor, f.holder.homeId, nights, pay.key);
      await debit(client, p.op, first, '40');
      await debit(client, p.op, second, '40');
      await debit(client, p.op, newer, '20');
      await chargeDirect(client, p.op, pay);
      await commitDirect(client, p.op);
      expect(await lotRow(c.h.database.pool, first)).toMatchObject({
        available: '0',
        consumed: '40',
      });
      expect(await lotRow(c.h.database.pool, second)).toMatchObject({
        available: '0',
        consumed: '40',
      });
      expect(await lotRow(c.h.database.pool, newer)).toMatchObject({
        available: '20',
        consumed: '20',
      });
    } finally {
      await client.query('ROLLBACK');
      await client.end();
    }
  });

  it('rejeita settlement ausente, débito parcial e antecipação da constraint, restaurando a capacidade e o saldo', async () => {
    const actor = await newRequester(f);
    const lot = await originate(c, '100', { titular: actor });
    const nights = await inventoryNights(f, [500n, 500n]);
    const pay = await payDirect(f, actor, nights);
    const client = await connect(c.h.database.appUrl);
    try {
      for (const [quantity, settle, failure] of [
        ['99', true, 'luxchange_direct_debit'],
        ['100', false, 'luxchange_direct_finance'],
      ] as const) {
        await client.query('BEGIN');
        const p = await prepareDirect(client, actor, f.holder.homeId, nights, pay.key);
        await debit(client, p.op, lot, quantity);
        await chargeDirect(client, p.op, pay, settle);
        await expect(commitDirect(client, p.op)).rejects.toMatchObject(constraint(failure));
        const { rows } = await c.h.database.pool.query(
          'SELECT count(*)::integer n FROM app.date_occupancy WHERE opened_by_operation=$1',
          [p.op],
        );
        expect(rows[0]?.n).toBe(0);
        expect(await lotRow(c.h.database.pool, lot)).toMatchObject({
          available: '100',
          consumed: '0',
        });
      }
      await client.query('BEGIN');
      await prepareDirect(client, actor, f.holder.homeId, nights, pay.key);
      await expect(
        client.query('SET CONSTRAINTS app.economic_snapshot_operation_constraint IMMEDIATE'),
      ).rejects.toMatchObject(constraint('luxchange_direct_booking'));
    } finally {
      await client.query('ROLLBACK');
      await client.end();
    }
  });

  it.each(['mesma noite', 'mesmo saldo', 'mesmo pagamento'] as const)(
    'serializa Direct concorrente em %s [CONC-8][CONC-9]',
    async (family) => {
      const actor = await newRequester(f);
      const lot = await originate(c, family === 'mesmo pagamento' ? '200' : '100', {
        titular: actor,
      });
      const other = family === 'mesma noite' ? await newRequester(f) : actor;
      const otherLot =
        family === 'mesma noite' ? await originate(c, '100', { titular: other }) : lot;
      const nights = await inventoryNights(f, [1000n]);
      const otherNights = family === 'mesma noite' ? nights : await inventoryNights(f, [1000n]);
      const p = await payDirect(f, actor, nights);
      const q = family === 'mesmo pagamento' ? p : await payDirect(f, other, otherNights);
      const otherKey = family === 'mesmo pagamento' ? randomUUID() : q.key;
      const winner = await connect(c.h.database.appUrl);
      const loser = await connect(c.h.database.appUrl);
      try {
        await winner.query('BEGIN');
        await loser.query('BEGIN');
        const first = await prepareDirect(winner, actor, f.holder.homeId, nights, p.key);
        await debit(winner, first.op, lot, '100');
        await chargeDirect(winner, first.op, p);
        const racing = prepareDirect(loser, other, f.holder.homeId, otherNights, otherKey)
          .then(async (second) => {
            await debit(loser, second.op, otherLot, '100');
            await chargeDirect(loser, second.op, q);
          })
          .then(
            () => undefined,
            (error: unknown) => error,
          );
        await waitForLockWaiter(c.h.database.pool);
        await commitDirect(winner, first.op);
        const expected = {
          'mesma noite': 'uq_occupancy_active',
          'mesmo saldo': 'credits_available_nonnegative',
          'mesmo pagamento': 'billing_payment_direct_binding',
        };
        expect(await racing).toMatchObject(constraint(expected[family]));
        expect(await lotRow(c.h.database.pool, lot)).toMatchObject({ consumed: '100' });
      } finally {
        await winner.query('ROLLBACK');
        await loser.query('ROLLBACK');
        await winner.end();
        await loser.end();
      }
    },
  );

  it('revarre Request tardia e fecha a rival após mudança real de custódia', async () => {
    const actor = await newRequester(f);
    const requester = actor;
    const held = await originate(c, '100', { titular: requester });
    const nights = await pricedNights(f, [1000n]);
    const p = await payDirect(f, actor, nights);
    const direct = await connect(c.h.database.appUrl);
    try {
      await direct.query('BEGIN');
      let sent: Awaited<ReturnType<typeof sendRequest>> | undefined;
      await expect(
        prepareDirect(direct, actor, f.holder.homeId, nights, p.key, {
          afterDiscovery: async () => {
            sent = await sendRequest(f, {
              requester,
              nights,
              holds: [{ lotId: held, quantity: '100' }],
            });
            await depositNights(f, nights, [1000n]);
          },
        }),
      ).rejects.toMatchObject({ code: '40001' });
      await direct.query('ROLLBACK');
      await direct.query('BEGIN');
      const attempt = await prepareDirect(direct, actor, f.holder.homeId, nights, p.key);
      await expect(writeClosing(direct, attempt.op, sent!)).rejects.toMatchObject(
        constraint('luxchange_direct_credit_order'),
      );
      await direct.query('ROLLBACK');
      await direct.query('BEGIN');
      const negative = await prepareDirect(direct, actor, f.holder.homeId, nights, p.key);
      await expect(debit(direct, negative.op, held, '100')).rejects.toMatchObject(
        constraint('credits_available_nonnegative'),
      );
      await direct.query('ROLLBACK');
      const lot = await originate(c, '100', { titular: actor });
      await direct.query('BEGIN');
      const winner = await prepareDirect(direct, actor, f.holder.homeId, nights, p.key);
      await debit(direct, winner.op, lot, '100');
      await direct.query(
        'SELECT id FROM app.payment WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE',
        [[p.id, sent!.paymentId]],
      );
      await writeClosing(direct, winner.op, sent!);
      await chargeDirect(direct, winner.op, p);
      await commitDirect(direct, winner.op);
      expect(await requestRow(c.h.database.pool, sent!.requestId)).toMatchObject({
        state: 'cancelled_pre_accept',
        closure_reason: 'capacity_unavailable',
      });
      expect(await lotRow(c.h.database.pool, held)).toMatchObject({ held: '0', available: '100' });
      const refund = await c.h.database.pool.query(
        'SELECT state FROM app.refund WHERE payment_id=$1',
        [sent!.paymentId],
      );
      expect(refund.rows).toEqual([{ state: 'pending' }]);
    } finally {
      await direct.query('ROLLBACK');
      await direct.end();
    }
  });

  it.each(['reversal', 'release'] as const)(
    'relê saldo zero que volta a available por %s concorrente',
    async (kind) => {
      const actor = await newRequester(f);
      const first = await originate(c, '100', { titular: actor });
      const later = await originate(c, '100', { titular: actor });
      const nights = await inventoryNights(f, [1000n]);
      const p = await payDirect(f, actor, nights);
      const direct = await connect(c.h.database.appUrl);
      const reverse = await connect(c.h.database.appUrl);
      try {
        let op: string;
        if (kind === 'reversal') {
          await direct.query('BEGIN');
          const initial = await prepareDirect(direct, actor, f.holder.homeId, nights, p.key);
          const parent = await debit(direct, initial.op, first, '100');
          await chargeDirect(direct, initial.op, p);
          await commitDirect(direct, initial.op);

          await reverse.query('BEGIN');
          op = await openOperation(reverse, 'reverse_credit', { kind: 'admin', admin: c.admin });
          await insertEntry(reverse, op, {
            lotId: first,
            movement: 'reverse',
            from: 'consumed',
            to: 'available',
            quantity: '100',
            parent,
            basis: 'W23 synthetic concurrency test',
          });
        } else {
          const request = await sendGuaranteedRequest(f, first, '100', actor);
          await reverse.query('BEGIN');
          op = await openOperation(reverse, 'withdraw_request', {
            kind: 'titular',
            titular: actor,
          });
          await writeClosing(reverse, op, request);
        }
        const next = await inventoryNights(f, [1000n]);
        const q = await payDirect(f, actor, next);
        await direct.query('BEGIN');
        const d = await prepareDirect(direct, actor, f.holder.homeId, next, q.key);
        const racing = debit(direct, d.op, later, '100').then(
          () => undefined,
          (error: unknown) => error,
        );
        await waitForLockWaiter(c.h.database.pool);
        await reverse.query("UPDATE app.operation SET state='committed' WHERE id=$1", [op]);
        await reverse.query('COMMIT');
        expect(await racing).toMatchObject(constraint('credit_direct_fefo'));
        expect(await lotRow(c.h.database.pool, first)).toMatchObject({
          held: '0',
          consumed: '0',
          available: '100',
        });
      } finally {
        await direct.query('ROLLBACK');
        await reverse.query('ROLLBACK');
        await direct.end();
        await reverse.end();
      }
    },
  );

  it('recusa lote que vence enquanto o Direct espera a trava de classe 7', async () => {
    const actor = await newRequester(f);
    const lot = await originate(c, '100', { titular: actor });
    const nights = await inventoryNights(f, [1000n]);
    const payment = await payDirect(f, actor, nights);
    const locker = await connect(c.h.database.appUrl);
    const direct = await connect(c.h.database.appUrl);
    try {
      await locker.query('BEGIN');
      await direct.query('BEGIN');
      const d = await prepareDirect(direct, actor, f.holder.homeId, nights, payment.key);
      const { rows } = await c.h.database.pool.query<{ origin: Date }>(
        `SELECT ((clock_timestamp() + interval '2 seconds') AT TIME ZONE 'UTC' - interval '18 months') AT TIME ZONE 'UTC' AS origin`,
      );
      await ageLot(c.h, lot, rows[0]!.origin);
      await locker.query('SELECT id FROM app.credit_lot WHERE id=$1 FOR UPDATE', [lot]);
      const race = debit(direct, d.op, lot, '100').then(
        () => undefined,
        (error: unknown) => error,
      );
      await waitForLockWaiter(c.h.database.pool);
      const { expires_at } = await lotRow(c.h.database.pool, lot);
      await wait(Math.max(0, expires_at.getTime() - Date.now() + 30));
      await locker.query('COMMIT');
      expect(await race).toMatchObject(constraint('credits_lot_expired'));
      expect(await lotRow(c.h.database.pool, lot)).toMatchObject({
        consumed: '0',
        available: '100',
      });
    } finally {
      await locker.query('ROLLBACK');
      await direct.query('ROLLBACK');
      await locker.end();
      await direct.end();
    }
  });

  it('a Request aceita primeiro mantém a noite e o Direct que esperou não gera efeitos', async () => {
    const requester = await newRequester(f);
    const lot = await originate(c, '100', { titular: requester });
    const actor = await newRequester(f);
    const nights = await pricedNights(f, [1000n]);
    const sent = await sendRequest(f, {
      requester,
      nights,
      holds: [{ lotId: lot, quantity: '100' }],
    });
    const p = await payDirect(f, actor, nights);
    const holder = await connect(c.h.database.appUrl);
    const direct = await connect(c.h.database.appUrl);
    try {
      await holder.query('BEGIN');
      const op = await openOperation(holder, 'accept_request', {
        kind: 'titular',
        titular: f.holder,
      });
      await writeAcceptance(holder, op, sent);
      await direct.query('BEGIN');
      const race = prepareDirect(direct, actor, f.holder.homeId, nights, p.key).then(
        () => undefined,
        (error: unknown) => error,
      );
      await waitForLockWaiter(c.h.database.pool);
      await holder.query("UPDATE app.operation SET state='committed' WHERE id=$1", [op]);
      await holder.query('COMMIT');
      expect(await race).toMatchObject(constraint('uq_occupancy_active'));
      expect(await requestRow(c.h.database.pool, sent.requestId)).toMatchObject({
        state: 'accepted',
      });
      expect(await lotRow(c.h.database.pool, lot)).toMatchObject({ held: '0', consumed: '100' });
    } finally {
      await holder.query('ROLLBACK');
      await direct.query('ROLLBACK');
      await holder.end();
      await direct.end();
    }
  });

  it('vincula o período inteiro acima de 14 noites e protege a leitura por party', async () => {
    const actor = await newRequester(f);
    const lot = await originate(c, '150', { titular: actor });
    const nights = await inventoryNights(f, Array<bigint>(15).fill(100n));
    const p = await payDirect(f, actor, nights);
    const client = await connect(c.h.database.appUrl);
    try {
      await client.query('BEGIN');
      const d = await prepareDirect(client, actor, f.holder.homeId, nights, p.key);
      await debit(client, d.op, lot, '150');
      await chargeDirect(client, d.op, p);
      await commitDirect(client, d.op);
      const { rows } = await c.h.database.pool.query(
        'SELECT stay_date::text FROM app.date_occupancy WHERE booking_id=$1 ORDER BY stay_date',
        [d.booking],
      );
      expect(rows.map((r) => r.stay_date)).toEqual(nights);
      const read = (userId: string) =>
        asUser(c.h.database.url, userId, 'SELECT id FROM app.booking WHERE id=$1', [d.booking]);
      await expect(read(actor.userId)).resolves.toEqual([{ id: d.booking }]);
      await expect(read(f.holder.userId)).resolves.toEqual([]);
    } finally {
      await client.query('ROLLBACK');
      await client.end();
    }
  });

  it('o índice comum de ocupação também barra uma fixture Luxplus sobre a noite Direct', async () => {
    const actor = await newRequester(f);
    const lot = await originate(c, '100', { titular: actor });
    const nights = await inventoryNights(f, [1000n]);
    const payment = await payDirect(f, actor, nights);
    const app = await connect(c.h.database.appUrl);
    const owner = await c.h.database.pool.connect();
    try {
      await app.query('BEGIN');
      const d = await prepareDirect(app, actor, f.holder.homeId, nights, payment.key);
      await debit(app, d.op, lot, '100');
      await chargeDirect(app, d.op, payment);
      await commitDirect(app, d.op);
      await owner.query('BEGIN');
      const fixture = await openOperation(owner, 'create_luxplus', {
        kind: 'titular',
        titular: actor,
      });
      await expect(
        owner.query(
          `INSERT INTO app.date_occupancy(id,second_home_id,stay_date,booking_id,channel,custody_id,opened_by_operation)
         SELECT gen_random_uuid(),second_home_id,stay_date,booking_id,'luxplus',custody_id,$2
         FROM app.date_occupancy WHERE booking_id=$1`,
          [d.booking, fixture],
        ),
      ).rejects.toMatchObject(constraint('uq_occupancy_active'));
    } finally {
      await app.query('ROLLBACK');
      await owner.query('ROLLBACK');
      await app.end();
      owner.release();
    }
  });

  it('protege down com intenção persistida, preservando seu contexto', async () => {
    const nights = await inventoryNights(f, [1000n]);
    const payment = await payDirect(f, c.titular, nights);
    const down = await migrationDown('20261129175502_luxchange_direct_integrity');
    await expect(c.h.database.pool.query(down)).rejects.toMatchObject(
      constraint('luxchange_direct_rollback'),
    );
    const p = await c.h.database.pool.query('SELECT direct_intent FROM app.payment WHERE id=$1', [
      payment.id,
    ]);
    expect(p.rows).toEqual([{ direct_intent: payment.intent }]);
  });
});
