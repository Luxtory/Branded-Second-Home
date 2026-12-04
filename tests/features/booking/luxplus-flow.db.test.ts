import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createParameterHandlers } from '@/features/admin/parameters';
import {
  createFakePaymentGateway,
  createReconcilePaymentHandler,
  handlePaymentWebhook,
  runReconciliation,
  type PaymentGateway,
} from '@/features/billing';
import {
  issueTestToken,
  TEST_SESSION_COOKIE,
} from '@/features/identity/infrastructure/auth/test-auth-gateway';
import type {
  LuxplusAttemptInput,
  LuxplusReview,
} from '@/features/booking/application/luxplus-quote';
import { productionLuxplusFlow } from '@/features/booking/presentation/luxplus-production';
import { createLuxplusRoute } from '@/features/booking/presentation/luxplus-routes';
import { productionDirectFlow } from '@/features/luxchange/presentation/direct-production';
import { createDirectRoute } from '@/features/luxchange/presentation/direct-routes';
import { systemClock, withRoute } from '@/features/platform';
import { captureLogger } from '../../support/capture-logger';
import { responseValidator } from '../../support/openapi';
import { waitForLockWaiter } from '../../support/platform-fixtures';
import { addDays } from './booking-support';
import { activate, connect, deactivate, openOperation } from './lifecycle-support';
import { publishLuxplusPolicy } from './luxplus-support';
import {
  creditsHarness,
  lotRow,
  originate,
  suspend,
  systemExecutor,
  type CreditTitular,
  type CreditsHarness,
} from '../credits/credits-support';
import { staffRunner } from '../pricing/pricing-support';
import { depositNights, inventoryNights, publishDirectPolicy } from '../luxchange/direct-support';
import {
  closeRequest,
  newRequester,
  pricedNights,
  requestFixture,
  requestRow,
  sendRequest,
  type RequestFixture,
} from '../luxchange/request-support';
import { writeAcceptance } from '../luxchange/w22-support';

const source = { AUTH_MODE: 'test', COMMAND_MAX_ATTEMPTS: '3', COMMAND_LOCK_TIMEOUT_MS: '10000' };
const origin = 'http://127.0.0.1:3100';
const secret = 'luxplus-flow-test-secret';
type Route = 'preview' | 'payment' | 'confirm';
const PATHS = {
  preview: '/luxplus/purchases/preview',
  payment: '/luxplus/purchases/payment',
  confirm: '/luxplus/purchases',
} as const;

describe('[REQ-070][REQ-066][CONC-7] W24/E2 — Luxplus: contratos, command, Billing e recuperação', () => {
  let c: CreditsHarness;
  let f: RequestFixture;
  const pool = () => c.h.database.pool;
  const parameters = createParameterHandlers();

  beforeAll(async () => {
    c = await creditsHarness();
    f = await requestFixture(c);
    await activate(c.h, 'luxchange_deposit', 'luxplus');
    await publishDirectPolicy(f);
    await publishLuxplusPolicy(f);
  }, 240_000);
  afterAll(async () => c?.h.close());
  afterEach(async () => {
    const { rows } = await pool().query(`SELECT invariant FROM app.luxchange_invariant_breaches()
      UNION ALL SELECT invariant FROM app.booking_invariant_breaches()
      UNION ALL SELECT invariant FROM app.credit_invariant_breaches()
      UNION ALL SELECT invariant FROM app.billing_invariant_breaches()`);
    expect(rows).toEqual([]);
  });

  /** `set_parameter` real do Admin (guard de staff, executor, gatilhos do banco). */
  function setDiscount(value: string) {
    return staffRunner(c.h).as({ ...c.admin, role: 'admin' }, parameters.setParameter, {
      second_home_id: null,
      key: 'luxplus_discount_rate',
      value,
      effective_from: null,
      effective_to: null,
      basis: 'Ata Luxtory W24 (teste)',
    });
  }

  function session(actor: CreditTitular) {
    return {
      origin,
      host: '127.0.0.1:3100',
      'content-type': 'application/json',
      cookie: `${TEST_SESSION_COOKIE}=${issueTestToken(actor.userId, 'aal1', systemClock)}`,
    };
  }

  function http(actor: CreditTitular, gateway: PaymentGateway = f.gateway) {
    const tasks: (() => Promise<void>)[] = [];
    const afterCommit = vi.fn();
    const routeLog = captureLogger().logger;
    const flow = (db: typeof c.h.db, s: { userId: string; assurance: 'aal1' | 'aal2' }) =>
      productionLuxplusFlow(db, s, {
        source,
        gateway,
        log: c.h.log,
        afterCommit,
        afterResponse: (task) => void tasks.push(task),
      });
    const post = (action: Route, body: unknown, key: string = randomUUID()) =>
      withRoute(
        createLuxplusRoute(action, {
          database: () => c.h.db,
          source,
          flow,
          quota: async () => ({ status: 'allowed' }),
        }),
        routeLog,
      )(
        new Request(`${origin}/v1${PATHS[action]}`, {
          method: 'POST',
          headers: { ...session(actor), 'idempotency-key': key },
          body: JSON.stringify(body),
        }),
      );
    const ok = async (action: Route, body: unknown, key?: string) => {
      const response = await post(action, body, key);
      const data = await response.json();
      const validate = responseValidator(PATHS[action], 'post', 200);
      expect(response.status, JSON.stringify(data)).toBe(200);
      expect(validate(data), JSON.stringify(validate.errors)).toBe(true);
      return data;
    };
    const period = (nights: readonly string[]) => ({
      party_id: actor.partyId,
      second_home_id: f.holder.homeId,
      checkin: nights[0]!,
      checkout: addDays(nights.at(-1)!, 1),
    });
    const review = async (nights: readonly string[]): Promise<LuxplusAttemptInput> => ({
      party_id: actor.partyId,
      review: (await ok('preview', period(nights))) as LuxplusReview,
    });
    async function drain() {
      while (tasks.length > 0) await tasks.shift()!();
    }
    return { afterCommit, post, ok, review, period, drain };
  }

  async function refused(response: Response, status: number, code: string) {
    const data = await response.json();
    expect(response.status, JSON.stringify(data)).toBe(status);
    expect(data).toMatchObject({ code, correlation_id: response.headers.get('x-correlation-id') });
    return data as { message: string };
  }

  function job(gateway: PaymentGateway, graceSeconds = 60) {
    const store = f.store;
    return runReconciliation(
      {
        store,
        gateway,
        log: c.h.log,
        graceSeconds,
        timeBudgetMs: 20_000,
        alert: { raise: vi.fn() },
        monotonicMs: Date.now,
        execute: (request) =>
          systemExecutor(c).execute(createReconcilePaymentHandler({ store }), request),
      },
      { correlationId: randomUUID() },
    );
  }

  /** The job's `reconciliation` command for one payment, through the system executor. */
  function reconcileNow(paymentId: string) {
    return systemExecutor(c).execute(createReconcilePaymentHandler({ store: f.store }), {
      actor: { kind: 'system', job: 'reconciliation' },
      idempotencyKey: `reconciliation:refund:${paymentId}:${randomUUID()}`,
      correlationId: randomUUID(),
      input: { payment_id: paymentId },
    });
  }

  async function agePayment(id: string, column: 'created_at' | 'resolved_at') {
    // The application cannot alter these values. Advance the fixture past the configured grace.
    await pool().query(`ALTER TABLE app.payment DISABLE TRIGGER USER`);
    try {
      await pool().query(
        `UPDATE app.payment SET ${column} = now() - interval '2 minutes' WHERE id = $1`,
        [id],
      );
    } finally {
      await pool().query('ALTER TABLE app.payment ENABLE TRIGGER USER');
    }
  }

  async function effects(paymentId: string) {
    return (
      await pool().query(
        `SELECT
      (SELECT count(*)::int FROM app.settlement WHERE payment_id=$1 AND kind='luxplus') AS settlements,
      (SELECT count(*)::int FROM app.booking b JOIN app.settlement s ON s.operation_id=b.opened_by_operation
        WHERE s.payment_id=$1 AND b.channel='luxplus') AS bookings,
      (SELECT count(*)::int FROM app.fee_charge WHERE payment_id=$1) AS fees,
      (SELECT array_agg(state ORDER BY created_at, id) FROM app.refund WHERE payment_id=$1) AS refunds`,
        [paymentId],
      )
    ).rows[0];
  }

  function webhook(
    gateway: ReturnType<typeof createFakePaymentGateway>,
    event: Parameters<typeof gateway.signEvent>[0],
  ) {
    const payload = gateway.signEvent(event, systemClock.now());
    return handlePaymentWebhook(
      { store: f.store, gateway, clock: systemClock, log: c.h.log },
      { provider: gateway.provider, rawBody: payload.body, headers: payload.headers },
    );
  }

  it('[TECH-001][D2] desconto ausente bloqueia; Admin publica 0 só nesta chave; preço = HALF_UP(PRL × (1 − d))', async () => {
    const buyer = await newRequester(f);
    const h = http(buyer);
    const nights = await inventoryNights(f, [1230n]);
    const charges = f.gateway.calls.charges;
    await refused(await h.post('preview', h.period(nights)), 422, 'ERR_PARAMETER_MISSING');

    for (const invalid of ['1', '1.5', '-0.1', '0.10'])
      expect(await setDiscount(invalid), invalid).toMatchObject({
        status: 'rejected',
        code: 'ERR_VALIDATION',
      });
    expect((await setDiscount('0')).status).toBe('committed');
    const zero = await h.review(nights);
    expect(zero.review).toMatchObject({
      prl_total_minor: '1230',
      discount_rate: '0',
      discount_minor: '0',
      amount_minor: '1230',
      currency: 'BRL',
    });
    // The zero exception is the discount key's alone (BR-361 keeps the other keys positive).
    expect(
      await staffRunner(c.h).as({ ...c.admin, role: 'admin' }, parameters.setParameter, {
        second_home_id: null,
        key: 'luxchange_fee_rate',
        value: '0',
        effective_from: null,
        effective_to: null,
        basis: 'Ata Luxtory W24 (teste)',
      }),
    ).toMatchObject({ status: 'rejected', code: 'ERR_VALIDATION' });

    expect((await setDiscount('0.15')).status).toBe('committed');
    const priced = await h.review(nights);
    // 1230 × 0.85 = 1045.5 → 1046: one rounding, half away from zero, computed by the database.
    expect(priced.review).toMatchObject({
      prl_total_minor: '1230',
      discount_rate: '0.15',
      discount_minor: '184',
      amount_minor: '1046',
    });
    expect(priced.review.revision.parameter_ids.luxplus_discount_rate).not.toBe(
      zero.review.revision.parameter_ids.luxplus_discount_rate,
    );
    expect(f.gateway.calls.charges).toBe(charges);
  });

  it('[REQ-070][TECH-083] confirma no mesmo COMMIT, retoma o resultado e a conciliação nunca estorna a compra', async () => {
    const buyer = await newRequester(f);
    const lot = await originate(c, '100', { titular: buyer });
    const h = http(buyer);
    const key = randomUUID();
    const nights = await inventoryNights(f, [1000n, 2000n]);
    const input = await h.review(nights);
    const charges = f.gateway.calls.charges;
    const p = await h.ok('payment', input, key);
    expect(p).toMatchObject({ state: 'awaiting_confirmation', payment_state: 'approved' });
    expect(p.booking_id).toBeUndefined();
    expect(await effects(p.payment_id)).toEqual({
      settlements: 0,
      bookings: 0,
      fees: 0,
      refunds: null,
    });

    const result = await h.ok('confirm', input, key);
    expect(result).toMatchObject({ state: 'confirmed', booking_id: expect.any(String) });
    expect(await h.ok('payment', input, key)).toEqual(result);
    expect(await h.ok('confirm', input, key)).toEqual(result);
    expect(h.afterCommit).toHaveBeenCalledTimes(1);
    expect(f.gateway.calls.charges - charges).toBe(1);
    expect(await effects(p.payment_id)).toEqual({
      settlements: 1,
      bookings: 1,
      fees: 0,
      refunds: null,
    });
    const { rows } = await pool().query(
      `SELECT app.luxplus_snapshot_intent(b) AS revision, b.party_id, b.holding_id, b.state,
        (SELECT count(*)::int FROM app.date_occupancy o WHERE o.booking_id=b.id AND o.channel='luxplus') AS nights,
        (SELECT count(*)::int FROM app.outbox WHERE event_type='booking.luxplus_confirmed'
          AND operation_id=b.opened_by_operation) AS events,
        (SELECT count(*)::int FROM app.credit_entry WHERE operation_id=b.opened_by_operation) AS credits,
        (SELECT count(*)::int FROM app.date_custody WHERE opened_by_operation=b.opened_by_operation) AS custodies,
        (SELECT amount_minor::text FROM app.settlement WHERE operation_id=b.opened_by_operation) AS settled
       FROM app.booking b WHERE b.id=$1`,
      [result.booking_id],
    );
    expect(rows).toEqual([
      {
        revision: input.review.revision,
        party_id: buyer.partyId,
        holding_id: null,
        state: 'confirmed',
        nights: 2,
        events: 1,
        credits: 0,
        custodies: 0,
        settled: input.review.amount_minor,
      },
    ]);
    expect(await lotRow(pool(), lot)).toMatchObject({ available: '100', consumed: '0' });

    // Priority proof: the confirmed purchase is a legitimate link, never an orphan payment.
    await agePayment(p.payment_id, 'resolved_at');
    expect(await f.store.paymentsNeedingRefund(0)).not.toContain(p.payment_id);
    expect((await f.store.reconciliationSummary(0)).approvedWithoutOutcome).toBe(0);
    const locked = await c.h.db
      .transaction()
      .execute((tx) => f.store.lockPayment(tx, p.payment_id));
    expect(locked).toMatchObject({
      feeCharge: null,
      luxplusSettlement: { id: expect.any(String) },
    });
    expect(await reconcileNow(p.payment_id)).toMatchObject({
      status: 'rejected',
      code: 'ERR_STATE_TRANSITION',
    });
    expect(await effects(p.payment_id)).toMatchObject({ settlements: 1, refunds: null });
  });

  it.each(['luxplus', 'payments'] as const)(
    '[ADR-0035 §8] com a capability %s fechada, prévia e pagamento respondem 503 sem PSP e nada é gravado',
    async (capability) => {
      const buyer = await newRequester(f);
      const h = http(buyer);
      const nights = await inventoryNights(f, [1000n]);
      const input = await h.review(nights);
      const facts = async () =>
        (
          await pool().query(`SELECT
          (SELECT count(*)::int FROM app.payment) AS payments,
          (SELECT count(*)::int FROM app.booking) AS bookings,
          (SELECT count(*)::int FROM app.settlement) AS settlements,
          (SELECT count(*)::int FROM app.operation) AS operations`)
        ).rows[0];
      const before = await facts();
      const charges = f.gateway.calls.charges;
      await deactivate(c.h, capability);
      try {
        const key = randomUUID();
        await refused(await h.post('preview', h.period(nights)), 503, 'ERR_UNAVAILABLE');
        await refused(await h.post('payment', input, key), 503, 'ERR_UNAVAILABLE');
        await refused(await h.post('confirm', input, key), 404, 'ERR_NOT_FOUND');
      } finally {
        await activate(c.h, capability);
      }
      expect(f.gateway.calls.charges).toBe(charges);
      expect(await facts()).toEqual(before);
    },
  );

  it('[ADR-006] mesma chave e corpo retomam a tentativa; corpo, party, autor ou chave de outro fluxo nunca a reutilizam', async () => {
    const buyer = await newRequester(f);
    const other = await newRequester(f);
    const h = http(buyer);
    const k = randomUUID();
    const a = await h.review(await inventoryNights(f, [1000n]));
    const b = await h.review(await inventoryNights(f, [1000n]));
    expect(a.review.amount_minor).toBe(b.review.amount_minor);
    const charges = f.gateway.calls.charges;
    const attempts = await Promise.all([h.ok('payment', a, k), h.ok('payment', a, k)]);
    expect(attempts.every((attempt) => attempt.payment_id === attempts[0].payment_id)).toBe(true);
    await refused(await h.post('payment', b, k), 409, 'ERR_IDEMPOTENCY_CONFLICT');
    await refused(await h.post('confirm', b, k), 409, 'ERR_IDEMPOTENCY_CONFLICT');
    await refused(
      await h.post('confirm', { ...a, party_id: other.partyId }, k),
      403,
      'ERR_PERMISSION',
    );
    // Another user's key space never reaches this payment (IDOR).
    await refused(
      await http(other).post('confirm', { ...a, party_id: other.partyId }, k),
      404,
      'ERR_NOT_FOUND',
    );
    expect(f.gateway.calls.charges - charges).toBe(1);
    expect(await effects(attempts[0].payment_id)).toMatchObject({ bookings: 0, refunds: null });

    // A key already used by a Direct attempt is a conflict, never a Luxplus payment.
    const directKey = randomUUID();
    const lot = await originate(c, '200', { titular: buyer });
    const directNights = await inventoryNights(f, [1000n]);
    const directHttp = (body: unknown, action: 'preview' | 'fee-payment') =>
      withRoute(
        createDirectRoute(action, {
          database: () => c.h.db,
          source,
          quota: async () => ({ status: 'allowed' }),
          flow: (db, s) =>
            productionDirectFlow(db, s, {
              source,
              gateway: f.gateway,
              log: c.h.log,
              afterCommit: vi.fn(),
              afterResponse: vi.fn(),
            }),
        }),
        captureLogger().logger,
      )(
        new Request(`${origin}/v1/luxchange/direct/${action}`, {
          method: 'POST',
          headers: { ...session(buyer), 'idempotency-key': directKey },
          body: JSON.stringify(body),
        }),
      );
    const directReview = await (await directHttp(h.period(directNights), 'preview')).json();
    const paid = await directHttp({ party_id: buyer.partyId, review: directReview }, 'fee-payment');
    expect(paid.status).toBe(200);
    const c2 = await h.review(await inventoryNights(f, [1000n]));
    await refused(await h.post('payment', c2, directKey), 409, 'ERR_IDEMPOTENCY_CONFLICT');
    expect(await lotRow(pool(), lot)).toMatchObject({ available: '200' });
  });

  it('[D3] revisão antiga recusa antes do PSP mesmo com o mesmo total; após aprovação, recupera sem repricing', async () => {
    const buyer = await newRequester(f);
    const gateway = createFakePaymentGateway({
      webhookSecret: secret,
      refundStatus: () => 'pending',
    });
    const h = http(buyer, gateway);
    const nights = await inventoryNights(f, [1000n]);
    const stale = await h.review(nights);
    expect((await setDiscount(stale.review.discount_rate)).status).toBe('committed');
    const current = await h.review(nights);
    expect(current.review.amount_minor).toBe(stale.review.amount_minor);
    expect(current.review.revision.parameter_ids).not.toEqual(stale.review.revision.parameter_ids);
    const staleKey = randomUUID();
    await refused(await h.post('payment', stale, staleKey), 409, 'ERR_LUXPLUS_TERMS_CHANGED');
    expect(await f.store.findLuxplusAttempt(buyer.userId, staleKey)).toBeNull();
    expect(gateway.calls.charges).toBe(0);

    const k = randomUUID();
    const p = await h.ok('payment', current, k);
    await publishLuxplusPolicy(f);
    expect(await h.ok('confirm', current, k)).toMatchObject({
      state: 'financial_recovery',
      recovery: 'requested',
      code: 'ERR_LUXPLUS_TERMS_CHANGED',
    });
    await h.drain();
    expect(await h.ok('payment', current, k)).toMatchObject({ recovery: 'pending' });
    const refund = (
      await pool().query('SELECT id FROM app.refund WHERE payment_id=$1', [p.payment_id])
    ).rows[0].id;
    expect(
      await webhook(gateway, {
        id: randomUUID(),
        type: 'refund.succeeded',
        refund,
        provider_refund: null,
      }),
    ).toBe('applied');
    expect(await h.ok('confirm', current, k)).toMatchObject({ recovery: 'succeeded' });
    expect(await effects(p.payment_id)).toEqual({
      settlements: 0,
      bookings: 0,
      fees: 0,
      refunds: ['succeeded'],
    });
    expect(gateway.calls.charges).toBe(1);
  });

  it('[TECH-080] pagamento pendente nunca confirma; webhook repetido ou invertido só resolve o Billing', async () => {
    const buyer = await newRequester(f);
    const gateway = createFakePaymentGateway({
      webhookSecret: secret,
      chargeStatus: () => 'pending',
    });
    const h = http(buyer, gateway);
    const k = randomUUID();
    const a = await h.review(await inventoryNights(f, [1000n]));
    const payment = await h.ok('payment', a, k);
    expect(payment.state).toBe('payment_pending');
    expect(await h.ok('confirm', a, k)).toEqual(payment);
    const ref = (await f.store.findPayment(payment.payment_id))!.providerPaymentId!;
    gateway.settle(ref, 'approved');
    const event = { id: randomUUID(), type: 'payment.approved', payment: ref } as const;
    expect(await webhook(gateway, event)).toBe('applied');
    expect(await webhook(gateway, event)).toBe('duplicate');
    expect(await webhook(gateway, { ...event, id: randomUUID(), type: 'payment.failed' })).toBe(
      'no_change',
    );
    expect(await effects(payment.payment_id)).toMatchObject({ bookings: 0, settlements: 0 });
    expect(await h.ok('payment', a, k)).toMatchObject({ state: 'awaiting_confirmation' });
    expect(await h.ok('confirm', a, k)).toMatchObject({ state: 'confirmed' });
    expect(gateway.calls.charges).toBe(1);
  });

  it('[TECH-101] resposta perdida é recuperada pela chave; aprovado sem retorno é estornado uma vez após a carência', async () => {
    const buyer = await newRequester(f);
    const gateway = createFakePaymentGateway({ webhookSecret: secret });
    const flaky = {
      ...gateway,
      async createCharge(input: Parameters<PaymentGateway['createCharge']>[0]) {
        await gateway.createCharge(input);
        throw new Error('timeout after provider approval');
      },
    };
    const h = http(buyer, flaky);
    const k = randomUUID();
    const a = await h.review(await inventoryNights(f, [1000n]));
    const p = await h.ok('payment', a, k);
    expect(p.state).toBe('payment_pending');
    expect(await h.ok('payment', a, k)).toEqual(p);
    expect((await job(gateway)).confirmed).toBe(0);
    await agePayment(p.payment_id, 'created_at');
    expect((await job(gateway)).confirmed).toBe(1);
    expect(await h.ok('payment', a, k)).toMatchObject({ state: 'awaiting_confirmation' });
    expect((await job(gateway)).refunds_opened).toBe(0);
    await agePayment(p.payment_id, 'resolved_at');
    expect(await f.store.paymentsNeedingRefund(60)).toContain(p.payment_id);
    await Promise.all([job(gateway), job(gateway)]);
    expect(await h.ok('confirm', a, k)).toMatchObject({
      state: 'financial_recovery',
      recovery: 'succeeded',
    });
    expect(await effects(p.payment_id)).toEqual({
      settlements: 0,
      bookings: 0,
      fees: 0,
      refunds: ['succeeded'],
    });
    expect(gateway.calls.charges).toBe(1);

    // The PSP never received this one: reconciliation queries by key and never creates a charge.
    const lost = createFakePaymentGateway({ webhookSecret: secret });
    const offline = {
      ...lost,
      async createCharge() {
        throw new Error('network before submission');
      },
    };
    const o = http(buyer, offline);
    const key = randomUUID();
    const input = await o.review(await inventoryNights(f, [1000n]));
    const pending = await o.ok('payment', input, key);
    await agePayment(pending.payment_id, 'created_at');
    await job(lost);
    expect(await o.ok('payment', input, key)).toEqual(pending);
    expect(lost.calls.charges).toBe(0);
  });

  it.each(['capacity', 'membership'] as const)(
    '[ADR-008] perda de %s entre cobrança e confirmação recupera o pagamento sem efeito',
    async (loss) => {
      const buyer = await newRequester(f);
      const h = http(buyer);
      const k = randomUUID();
      const a = await h.review(await inventoryNights(f, [1000n]));
      const p = await h.ok('payment', a, k);
      if (loss === 'membership') await suspend(c, buyer.partyId);
      else {
        // Luxplus × Luxplus: a rival buys the same night first.
        const rival = await newRequester(f);
        const r = http(rival);
        const rKey = randomUUID();
        const rInput = { ...a, party_id: rival.partyId };
        await r.ok('payment', rInput, rKey);
        expect((await r.ok('confirm', rInput, rKey)).state).toBe('confirmed');
      }
      expect(await h.ok('confirm', a, k)).toMatchObject({
        state: 'financial_recovery',
        code: loss === 'capacity' ? 'ERR_CAPACITY_UNAVAILABLE' : 'ERR_MEMBERSHIP_INELIGIBLE',
      });
      await h.drain();
      expect(await effects(p.payment_id)).toEqual({
        settlements: 0,
        bookings: 0,
        fees: 0,
        refunds: ['succeeded'],
      });
    },
  );

  it.each(['confirm', 'refund'] as const)(
    '[TECH-053] confirmação × estorno serializados pela trava do pagamento, com %s primeiro',
    async (winner) => {
      const buyer = await newRequester(f);
      const gateway = createFakePaymentGateway({ webhookSecret: secret });
      const h = http(buyer, gateway);
      const key = randomUUID();
      const a = await h.review(await inventoryNights(f, [1000n]));
      const p = await h.ok('payment', a, key);
      await agePayment(p.payment_id, 'resolved_at');
      const fence = await connect(c.h.database.appUrl);
      const confirm = () => h.ok('confirm', a, key);
      const refund = () => job(gateway);
      const [first, second] = winner === 'confirm' ? [confirm, refund] : [refund, confirm];
      try {
        await fence.query('BEGIN');
        await fence.query('SELECT id FROM app.payment WHERE id=$1 FOR UPDATE', [p.payment_id]);
        const firstWaiter = first();
        await waitForLockWaiter(pool());
        const secondWaiter = second();
        await fence.query('COMMIT');
        await Promise.all([firstWaiter, secondWaiter]);
        await h.drain();
        expect(await effects(p.payment_id)).toEqual(
          winner === 'confirm'
            ? { settlements: 1, bookings: 1, fees: 0, refunds: null }
            : { settlements: 0, bookings: 0, fees: 0, refunds: ['succeeded'] },
        );
        // Whatever won, a later run changes nothing.
        expect(await reconcileNow(p.payment_id)).toMatchObject({
          status: 'rejected',
          code: 'ERR_STATE_TRANSITION',
        });
        expect(await f.store.paymentsNeedingRefund(0)).not.toContain(p.payment_id);
      } finally {
        await fence.query('ROLLBACK');
        await fence.end();
      }
    },
  );

  it.each(['Direct primeiro', 'Luxplus primeiro'] as const)(
    '[CONC-7][REQ-066] Luxplus × Direct com commands completos (%s): uma confirmação; Créditos e Fee intactos',
    async (order) => {
      const buyer = await newRequester(f);
      const member = await newRequester(f);
      const lot = await originate(c, '200', { titular: member });
      const nights = await inventoryNights(f, [1000n]);
      const lux = http(buyer);
      const luxKey = randomUUID();
      const luxInput = await lux.review(nights);
      const lp = await lux.ok('payment', luxInput, luxKey);

      const tasks: (() => Promise<void>)[] = [];
      const direct = (action: 'preview' | 'fee-payment' | 'confirm', body: unknown, key: string) =>
        withRoute(
          createDirectRoute(action, {
            database: () => c.h.db,
            source,
            quota: async () => ({ status: 'allowed' }),
            flow: (db, s) =>
              productionDirectFlow(db, s, {
                source,
                gateway: f.gateway,
                log: c.h.log,
                afterCommit: vi.fn(),
                afterResponse: (task) => void tasks.push(task),
              }),
          }),
          captureLogger().logger,
        )(
          new Request(`${origin}/v1/luxchange/direct${action === 'confirm' ? '' : `/${action}`}`, {
            method: 'POST',
            headers: { ...session(member), 'idempotency-key': key },
            body: JSON.stringify(body),
          }),
        ).then((response) => response.json());
      const dKey = randomUUID();
      const dInput = {
        party_id: member.partyId,
        review: await direct(
          'preview',
          { ...lux.period(nights), party_id: member.partyId },
          randomUUID(),
        ),
      };
      const dp = await direct('fee-payment', dInput, dKey);
      expect(dp.state).toBe('awaiting_confirmation');

      if (order === 'Direct primeiro') {
        expect(await direct('confirm', dInput, dKey)).toMatchObject({ state: 'confirmed' });
        expect(await lux.ok('confirm', luxInput, luxKey)).toMatchObject({
          state: 'financial_recovery',
          code: 'ERR_CAPACITY_UNAVAILABLE',
        });
        await lux.drain();
        expect(await effects(lp.payment_id)).toMatchObject({
          settlements: 0,
          refunds: ['succeeded'],
        });
        expect(await lotRow(pool(), lot)).toMatchObject({ available: '100', consumed: '100' });
      } else {
        expect(await lux.ok('confirm', luxInput, luxKey)).toMatchObject({ state: 'confirmed' });
        expect(await direct('confirm', dInput, dKey)).toMatchObject({
          state: 'financial_recovery',
          code: 'ERR_CAPACITY_UNAVAILABLE',
        });
        while (tasks.length > 0) await tasks.shift()!();
        expect(await effects(lp.payment_id)).toMatchObject({ settlements: 1, refunds: null });
        expect(await lotRow(pool(), lot)).toMatchObject({ available: '200', consumed: '0' });
        const fee = await pool().query(
          `SELECT (SELECT count(*)::int FROM app.fee_charge WHERE payment_id=$1) AS fees,
                  (SELECT array_agg(state) FROM app.refund WHERE payment_id=$1) AS refunds`,
          [dp.payment_id],
        );
        expect(fee.rows).toEqual([{ fees: 0, refunds: ['succeeded'] }]);
      }
      const { rows } = await pool().query(
        `SELECT count(*)::int AS n FROM app.date_occupancy
          WHERE second_home_id=$1 AND stay_date=$2 AND released_at IS NULL`,
        [f.holder.homeId, nights[0]],
      );
      expect(rows).toEqual([{ n: 1 }]);
    },
  );

  it('[C0b §4] Request pendente já está inaceitável quando o Luxplus compra a noite depositada; a Taxa dela segue vinculada', async () => {
    const requester = await newRequester(f);
    const held = await originate(c, '100', { titular: requester });
    const nights = await pricedNights(f, [1000n]);
    const sent = await sendRequest(f, {
      requester,
      nights,
      holds: [{ lotId: held, quantity: '100' }],
    });
    await depositNights(f, nights, [1000n]);
    const reason = async () =>
      (
        await pool().query('SELECT (app.luxchange_request_closure_reason($1)).reason', [
          sent.requestId,
        ])
      ).rows[0].reason;
    expect(await reason()).toBe('capacity_unavailable');

    const buyer = await newRequester(f);
    const h = http(buyer);
    const k = randomUUID();
    const input = await h.review(nights);
    await h.ok('payment', input, k);
    expect(await h.ok('confirm', input, k)).toMatchObject({ state: 'confirmed' });
    expect(await requestRow(pool(), sent.requestId)).toMatchObject({ state: 'pending' });
    // The Request's Fee payment keeps its own link: reconciliation does not touch it.
    await agePayment(sent.paymentId, 'resolved_at');
    expect(await f.store.paymentsNeedingRefund(0)).not.toContain(sent.paymentId);

    const holder = await connect(c.h.database.appUrl);
    try {
      await holder.query('BEGIN');
      const op = await openOperation(holder, 'accept_request', {
        kind: 'titular',
        titular: f.holder,
      });
      await expect(writeAcceptance(holder, op, sent)).rejects.toMatchObject({
        constraint: 'luxchange_request_accept_ineligible',
      });
    } finally {
      await holder.query('ROLLBACK');
      await holder.end();
    }
    await closeRequest(f, sent, 'close_ineligible_request');
    expect(await requestRow(pool(), sent.requestId)).toMatchObject({
      state: 'cancelled_pre_accept',
      closure_reason: 'capacity_unavailable',
    });
    expect(await lotRow(pool(), held)).toMatchObject({ held: '0', available: '100' });
  });
});
