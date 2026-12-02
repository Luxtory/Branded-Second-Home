import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createFakePaymentGateway,
  createReconcilePaymentHandler,
  handlePaymentWebhook,
  initiatePayment,
  runReconciliation,
  type PaymentGateway,
} from '@/features/billing';
import { createTitularRouteExecutor } from '@/features/identity';
import { createHoldingDirectory } from '@/features/ownership';
import {
  issueTestToken,
  TEST_SESSION_COOKIE,
} from '@/features/identity/infrastructure/auth/test-auth-gateway';
import { createDirectHandler } from '@/features/luxchange/application/create-direct';
import {
  quoteDirect,
  type DirectAttemptInput,
  type DirectReview,
} from '@/features/luxchange/application/direct-quote';
import {
  directDependencies,
  productionDirectFlow,
} from '@/features/luxchange/presentation/direct-production';
import { createDirectRoute } from '@/features/luxchange/presentation/direct-routes';
import { systemClock, withRoute } from '@/features/platform';
import { captureLogger } from '../../support/capture-logger';
import { responseValidator } from '../../support/openapi';
import { waitForLockWaiter } from '../../support/platform-fixtures';
import { publishParameter } from '../billing/billing-support';
import { addDays } from '../booking/booking-support';
import { activate, connect, deactivate } from '../booking/lifecycle-support';
import {
  creditsHarness,
  lotRow,
  originate,
  suspend,
  TEST_VALIDITY_MONTHS,
  systemExecutor,
  type CreditTitular,
  type CreditsHarness,
} from '../credits/credits-support';
import {
  depositNights,
  directTerms,
  inventoryNights,
  payDirect,
  publishDirectPolicy,
} from './direct-support';
import { depositRunner } from './luxchange-support';
import {
  newRequester,
  pricedNights,
  requestFixture,
  requestRow,
  sendRequest,
  type RequestFixture,
} from './request-support';

const source = { AUTH_MODE: 'test', COMMAND_MAX_ATTEMPTS: '3', COMMAND_LOCK_TIMEOUT_MS: '10000' };
const origin = 'http://127.0.0.1:3100';
const secret = 'direct-flow-test-secret';

describe('[REQ-065][INV-2][INV-6] W23/E2 — application and Billing', () => {
  let c: CreditsHarness;
  let f: RequestFixture;
  const pool = () => c.h.database.pool;

  beforeAll(async () => {
    c = await creditsHarness();
    f = await requestFixture(c);
    await activate(c.h, 'luxchange_deposit');
    await publishDirectPolicy(f);
  }, 240_000);
  afterAll(async () => c?.h.close());
  afterEach(async () => {
    const { rows } = await pool().query(`SELECT invariant FROM app.luxchange_invariant_breaches()
      UNION ALL SELECT invariant FROM app.booking_invariant_breaches()
      UNION ALL SELECT invariant FROM app.credit_invariant_breaches()
      UNION ALL SELECT invariant FROM app.billing_invariant_breaches()`);
    expect(rows).toEqual([]);
  });

  function directExecutor(actor: CreditTitular) {
    const executor = createTitularRouteExecutor({
      session: { userId: actor.userId, assurance: 'aal1' },
      database: () => c.h.db,
      holdings: createHoldingDirectory(() => c.h.db),
      clock: systemClock,
      log: c.h.log,
      source,
    });
    return executor;
  }

  async function member(quantity = '100') {
    const actor = await newRequester(f);
    const lot = await originate(c, quantity, { titular: actor });
    return { actor, lot };
  }

  function http(actor: CreditTitular, gateway: PaymentGateway = f.gateway) {
    const tasks: (() => Promise<void>)[] = [];
    const afterCommit = vi.fn();
    const routeLog = captureLogger().logger;
    const flow = (db: typeof c.h.db, session: { userId: string; assurance: 'aal1' | 'aal2' }) =>
      productionDirectFlow(db, session, {
        source,
        gateway,
        log: c.h.log,
        afterCommit,
        afterResponse: (task) => void tasks.push(task),
      });
    const routes = {
      preview: '/luxchange/direct/preview',
      'fee-payment': '/luxchange/direct/fee-payment',
      confirm: '/luxchange/direct',
    } as const;
    const post = (
      action: keyof typeof routes,
      body: unknown,
      key: string = randomUUID(),
      headers?: HeadersInit,
    ) =>
      withRoute(
        createDirectRoute(action, {
          database: () => c.h.db,
          source,
          flow,
          quota: async () => ({ status: 'allowed' }),
        }),
        routeLog,
      )(
        new Request(`${origin}/v1${routes[action]}`, {
          method: 'POST',
          headers: headers ?? {
            origin,
            host: '127.0.0.1:3100',
            'content-type': 'application/json',
            cookie: `${TEST_SESSION_COOKIE}=${issueTestToken(actor.userId, 'aal1', systemClock)}`,
            'idempotency-key': key,
          },
          body: JSON.stringify(body),
        }),
      );
    const ok = async (action: keyof typeof routes, body: unknown, key?: string) => {
      const response = await post(action, body, key);
      const data = await response.json();
      const validate = responseValidator(routes[action], 'post', 200);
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
    const review = async (nights: readonly string[]): Promise<DirectAttemptInput> => ({
      party_id: actor.partyId,
      review: (await ok('preview', period(nights))) as DirectReview,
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

  async function job(gateway: PaymentGateway, graceSeconds = 60) {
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
      (SELECT count(*)::int FROM app.fee_charge WHERE payment_id=$1) AS fees,
      (SELECT count(*)::int FROM app.booking b JOIN app.fee_charge f ON f.operation_id=b.opened_by_operation
        WHERE f.payment_id=$1) AS bookings,
      (SELECT count(*)::int FROM app.settlement s JOIN app.fee_charge f ON f.id=s.fee_charge_id
        WHERE f.payment_id=$1) AS settlements,
      (SELECT array_agg(state ORDER BY created_at, id) FROM app.refund WHERE payment_id=$1) AS refunds`,
        [paymentId],
      )
    ).rows[0];
  }

  it('confirma uma noite, preserva o snapshot e retoma o mesmo resultado', async () => {
    const { actor, lot } = await member('200');
    const h = http(actor);
    const key = randomUUID();
    const nights = await inventoryNights(f, [1000n]);
    const input = await h.review(nights);
    const calls = f.gateway.calls.charges;
    expect(await lotRow(pool(), lot)).toMatchObject({ available: '200', consumed: '0' });
    const p = await h.ok('fee-payment', input, key);
    expect(p).toMatchObject({ state: 'awaiting_confirmation', payment_state: 'approved' });
    expect(p.booking_id).toBeUndefined();
    expect(await effects(p.payment_id)).toEqual({
      fees: 0,
      bookings: 0,
      settlements: 0,
      refunds: null,
    });
    const result = await h.ok('confirm', input, key);
    expect(result).toMatchObject({ state: 'confirmed', booking_id: expect.any(String) });
    expect(await h.ok('fee-payment', input, key)).toEqual(result);
    expect(await h.ok('confirm', input, key)).toEqual(result);
    expect(h.afterCommit).toHaveBeenCalledTimes(1);
    expect(f.gateway.calls.charges - calls).toBe(1);
    expect(await effects(p.payment_id)).toEqual({
      fees: 1,
      bookings: 1,
      settlements: 1,
      refunds: null,
    });
    expect(await lotRow(pool(), lot)).toMatchObject({ available: '100', consumed: '100' });
    const { rows } = await pool().query(
      `SELECT app.direct_snapshot_intent(b) AS revision,
      (SELECT count(*)::int FROM app.outbox WHERE event_type='luxchange.direct_confirmed'
        AND operation_id=b.opened_by_operation) AS events FROM app.booking b WHERE b.id=$1`,
      [result.booking_id],
    );
    expect(rows).toEqual([{ revision: input.review.revision, events: 1 }]);
  });

  it('[ADR-0037] com K4, K5 e K7 fechadas, prévia e pagamento respondem 503 sem PSP e nada é gravado', async () => {
    const { actor, lot } = await member('200');
    const h = http(actor);
    const nights = await inventoryNights(f, [1000n]);
    const input = await h.review(nights);
    const facts = async () =>
      (
        await pool().query(`SELECT
        (SELECT count(*)::int FROM app.payment) AS payments,
        (SELECT count(*)::int FROM app.booking) AS bookings,
        (SELECT count(*)::int FROM app.credit_entry) AS entries,
        (SELECT count(*)::int FROM app.fee_charge) AS fees,
        (SELECT count(*)::int FROM app.economic_snapshot) AS snapshots,
        (SELECT count(*)::int FROM app.operation) AS operations`)
      ).rows[0];
    const before = await facts();
    const charges = f.gateway.calls.charges;
    await deactivate(c.h, 'credits', 'payments', 'luxchange_exchange');
    try {
      const key = randomUUID();
      await refused(await h.post('preview', h.period(nights)), 503, 'ERR_UNAVAILABLE');
      await refused(await h.post('fee-payment', input, key), 503, 'ERR_UNAVAILABLE');
      await refused(await h.post('confirm', input, key), 404, 'ERR_NOT_FOUND');
    } finally {
      await activate(c.h, 'credits', 'payments', 'luxchange_exchange');
    }
    expect(f.gateway.calls.charges).toBe(charges);
    expect(await facts()).toEqual(before);
    expect(await lotRow(pool(), lot)).toMatchObject({ available: '200', consumed: '0' });
  });

  it('rejeita inventário misto, falta de Créditos e faixa superior a 366 antes do PSP', async () => {
    const { actor } = await member('50');
    const h = http(actor);
    const calls = f.gateway.calls.charges;
    const nights = await pricedNights(f, [1000n, 1000n]);
    await depositNights(f, nights.slice(0, 1), [1000n]);
    await refused(await h.post('preview', h.period(nights)), 422, 'ERR_CAPACITY_UNAVAILABLE');
    await refused(
      await h.post('preview', h.period(nights.slice(0, 1))),
      422,
      'ERR_CREDITS_INSUFFICIENT',
    );
    const period = h.period(nights);
    const err = await refused(
      await h.post('preview', {
        ...period,
        checkout: addDays(period.checkin, 367),
      }),
      400,
      'ERR_VALIDATION',
    );
    expect(err.message).toContain('366');
    const valid = await h.review(await inventoryNights(f, [100n]));
    await refused(
      await h.post('fee-payment', {
        ...valid,
        review: {
          ...valid.review,
          revision: {
            ...valid.review.revision,
            checkout: addDays(valid.review.revision.checkin, 367),
          },
        },
      }),
      400,
      'ERR_VALIDATION',
    );
    expect(f.gateway.calls.charges).toBe(calls);
  });

  it('recusa a prévia quando o total de PRL excede o campo de Fee do Direct', async () => {
    const amount = 500_000_000_000_000n;
    const credits = ((amount * BigInt(f.multiplier)) / 100n).toString();
    const { actor } = await member(credits);
    await originate(c, credits, { titular: actor });
    const h = http(actor);
    const calls = f.gateway.calls.charges;
    const nights = await inventoryNights(f, [amount, amount]);
    await refused(await h.post('preview', h.period(nights)), 422, 'ERR_PARAMETER_MISSING');
    const { intent, amount: fee } = await directTerms(pool(), f.holder.homeId, nights);
    await refused(
      await h.post('fee-payment', {
        party_id: actor.partyId,
        review: { revision: intent, fee_amount_minor: fee, fee_currency: 'BRL' },
      }),
      422,
      'ERR_PARAMETER_MISSING',
    );
    expect(f.gateway.calls.charges).toBe(calls);
  });

  it('rejeita mínimo ausente ou inválido vindo da resolução econômica', async () => {
    const { actor } = await member();
    const h = http(actor);
    const nights = await inventoryNights(f, [1000n]);
    const deps = directDependencies(c.h.db);
    const parametersAt = deps.terms.parametersAt;
    for (const invalid of ['absent', 'zero']) {
      await expect(
        c.h.db.transaction().execute((tx) =>
          quoteDirect(
            {
              ...deps,
              terms: {
                ...deps.terms,
                async parametersAt(...args) {
                  const parameters = new Map(await parametersAt(...args));
                  const minimum = parameters.get('luxchange_fee_minimum')!;
                  if (invalid === 'absent') parameters.delete('luxchange_fee_minimum');
                  else parameters.set('luxchange_fee_minimum', { ...minimum, value: '0' });
                  return parameters;
                },
              },
            },
            tx,
            actor.userId,
            h.period(nights),
          ),
        ),
      ).rejects.toMatchObject({ code: 'ERR_PARAMETER_MISSING' });
    }
  });

  it('protege chave, party, autor e período mesmo com Fee idêntico', async () => {
    const { actor } = await member('300');
    const { actor: other } = await member();
    const h = http(actor);
    const k = randomUUID();
    const a = await h.review(await inventoryNights(f, [1000n]));
    const b = await h.review(await inventoryNights(f, [1000n]));
    expect(a.review.fee_amount_minor).toBe(b.review.fee_amount_minor);
    const calls = f.gateway.calls.charges;
    const attempts = await Promise.all([h.ok('fee-payment', a, k), h.ok('fee-payment', a, k)]);
    expect(attempts.every((attempt) => attempt.payment_id === attempts[0].payment_id)).toBe(true);
    await refused(await h.post('fee-payment', b, k), 409, 'ERR_IDEMPOTENCY_CONFLICT');
    await refused(await h.post('confirm', b, k), 409, 'ERR_IDEMPOTENCY_CONFLICT');
    await refused(
      await h.post('confirm', { ...a, party_id: other.partyId }, k),
      403,
      'ERR_PERMISSION',
    );
    await refused(
      await http(other).post('confirm', { ...a, party_id: other.partyId }, k),
      404,
      'ERR_NOT_FOUND',
    );
    expect(f.gateway.calls.charges - calls).toBe(1);
    expect(await effects(attempts[0].payment_id)).toMatchObject({ refunds: null, bookings: 0 });
  });

  it('recusa chave já usada por outro command antes do PSP e recupera colisão posterior', async () => {
    const { actor } = await member('200');
    const h = http(actor);
    const review = await h.review(await inventoryNights(f, [1000n]));
    async function useCommandKey(key: string) {
      const nights = await pricedNights(f, [1000n], actor.homeId);
      const result = await depositRunner(f, actor)(
        {
          second_home_id: actor.homeId,
          nights,
          expected_night_credits: ['100'],
          expected_credits: '100',
          expected_validity_months: TEST_VALIDITY_MONTHS,
        },
        { key },
      );
      expect(result.status).toBe('committed');
    }
    const before = randomUUID();
    await useCommandKey(before);
    const calls = f.gateway.calls.charges;
    await refused(await h.post('fee-payment', review, before), 409, 'ERR_IDEMPOTENCY_CONFLICT');
    expect(await f.store.findDirectAttempt(actor.userId, before)).toBeNull();
    expect(f.gateway.calls.charges).toBe(calls);

    const afterPayment = randomUUID();
    const paid = await h.ok('fee-payment', review, afterPayment);
    await useCommandKey(afterPayment);
    await refused(await h.post('confirm', review, afterPayment), 409, 'ERR_IDEMPOTENCY_CONFLICT');
    await h.drain();
    expect(await h.ok('fee-payment', review, afterPayment)).toMatchObject({
      recovery: 'succeeded',
    });
    expect(await effects(paid.payment_id)).toEqual({
      fees: 0,
      bookings: 0,
      settlements: 0,
      refunds: ['succeeded'],
    });
  });

  it('recusa a revisão antiga antes do PSP mesmo com a mesma fórmula e o mesmo total', async () => {
    const { actor } = await member();
    const h = http(actor);
    const nights = await inventoryNights(f, [1000n]);
    const input = await h.review(nights);
    const calls = f.gateway.calls.charges;
    await publishParameter(c, 'luxchange_fee_rate', '0.12');
    const current = await h.review(nights);
    expect(current.review.fee_amount_minor).toBe(input.review.fee_amount_minor);
    expect(current.review.revision.parameter_ids).not.toEqual(input.review.revision.parameter_ids);
    const key = randomUUID();
    await refused(await h.post('fee-payment', input, key), 409, 'ERR_DIRECT_TERMS_CHANGED');
    expect(await f.store.findDirectAttempt(actor.userId, key)).toBeNull();
    expect(f.gateway.calls.charges).toBe(calls);
  });

  it('recusa versão alterada após aprovação e projeta pedido, pendência e sucesso do PSP', async () => {
    const { actor, lot } = await member();
    const gateway = createFakePaymentGateway({
      webhookSecret: secret,
      refundStatus: () => 'pending',
    });
    const h = http(actor, gateway);
    const k = randomUUID();
    const input = await h.review(await inventoryNights(f, [1000n]));
    const p = await h.ok('fee-payment', input, k);
    await publishDirectPolicy(f);
    expect(await h.ok('confirm', input, k)).toMatchObject({
      state: 'financial_recovery',
      recovery: 'requested',
      code: 'ERR_DIRECT_TERMS_CHANGED',
    });
    await h.drain();
    expect(await h.ok('fee-payment', input, k)).toMatchObject({ recovery: 'pending' });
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
    expect(await h.ok('confirm', input, k)).toMatchObject({ recovery: 'succeeded' });
    expect(await effects(p.payment_id)).toEqual({
      fees: 0,
      bookings: 0,
      settlements: 0,
      refunds: ['succeeded'],
    });
    expect(await lotRow(pool(), lot)).toMatchObject({ available: '100', consumed: '0' });
  });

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

  it('não confirma pagamento pendente e trata webhooks duplicados e atrasados só no Billing', async () => {
    const { actor } = await member();
    const gateway = createFakePaymentGateway({
      webhookSecret: secret,
      chargeStatus: () => 'pending',
    });
    const h = http(actor, gateway);
    const k = randomUUID();
    const a = await h.review(await inventoryNights(f, [1000n]));
    const payment = await h.ok('fee-payment', a, k);
    expect(payment.state).toBe('payment_pending');
    expect(await h.ok('confirm', a, k)).toEqual(payment);
    expect(await h.ok('fee-payment', a, k)).toEqual(payment);
    const ref = (await f.store.findPayment(payment.payment_id))!.providerPaymentId!;
    gateway.settle(ref, 'approved');
    const event = { id: randomUUID(), type: 'payment.approved', payment: ref } as const;
    expect(await webhook(gateway, event)).toBe('applied');
    expect(await webhook(gateway, event)).toBe('duplicate');
    expect(await webhook(gateway, { ...event, id: randomUUID(), type: 'payment.failed' })).toBe(
      'no_change',
    );
    expect(await effects(payment.payment_id)).toMatchObject({ bookings: 0 });
    expect(await h.ok('fee-payment', a, k)).toMatchObject({ state: 'awaiting_confirmation' });
    expect(await h.ok('confirm', a, k)).toMatchObject({ state: 'confirmed' });
    expect(gateway.calls.charges).toBe(1);
  });

  it('recupera resposta perdida após aprovação e devolve pagamento abandonado só após carência', async () => {
    const { actor } = await member();
    const gateway = createFakePaymentGateway({ webhookSecret: secret });
    const flaky = {
      ...gateway,
      async createCharge(input: Parameters<PaymentGateway['createCharge']>[0]) {
        await gateway.createCharge(input);
        throw new Error('timeout after provider approval');
      },
    };
    const h = http(actor, flaky);
    const k = randomUUID();
    const a = await h.review(await inventoryNights(f, [1000n]));
    const p = await h.ok('fee-payment', a, k);
    expect(p.state).toBe('payment_pending');
    expect((await f.store.findPayment(p.payment_id))!.providerPaymentId).toBeNull();
    expect((await job(gateway)).confirmed).toBe(0);
    await agePayment(p.payment_id, 'created_at');
    expect((await job(gateway)).confirmed).toBe(1);
    expect(await h.ok('fee-payment', a, k)).toMatchObject({ state: 'awaiting_confirmation' });
    expect((await job(gateway)).refunds_opened).toBe(0);
    await agePayment(p.payment_id, 'resolved_at');
    await Promise.all([job(gateway), job(gateway)]);
    expect(await h.ok('confirm', a, k)).toMatchObject({
      state: 'financial_recovery',
      recovery: 'succeeded',
    });
    expect(await effects(p.payment_id)).toEqual({
      fees: 0,
      bookings: 0,
      settlements: 0,
      refunds: ['succeeded'],
    });
    expect(gateway.calls.charges).toBe(1);
  });

  it('projeta estorno falho e prova a recuperação pelo job já existente', async () => {
    const { actor } = await member();
    let failOnce = true;
    const gateway = createFakePaymentGateway({
      webhookSecret: secret,
      refundStatus: () => {
        if (!failOnce) return 'succeeded';
        failOnce = false;
        return 'failed';
      },
    });
    const h = http(actor, gateway);
    const k = randomUUID();
    const a = await h.review(await inventoryNights(f, [1000n]));
    const p = await h.ok('fee-payment', a, k);
    await suspend(c, actor.partyId);
    await h.ok('confirm', a, k);
    await h.drain();
    expect(await h.ok('fee-payment', a, k)).toMatchObject({ recovery: 'failed' });
    await agePayment(p.payment_id, 'resolved_at');
    await job(gateway);
    expect(await h.ok('fee-payment', a, k)).toMatchObject({ recovery: 'succeeded' });
    expect(await effects(p.payment_id)).toEqual({
      fees: 0,
      bookings: 0,
      settlements: 0,
      refunds: ['failed', 'succeeded'],
    });
  });

  it('não cria cobrança na conciliação quando o PSP nunca recebeu a tentativa', async () => {
    const { actor } = await member();
    const gateway = createFakePaymentGateway({ webhookSecret: secret });
    const flaky = {
      ...gateway,
      async createCharge() {
        throw new Error('network before submission');
      },
    };
    const h = http(actor, flaky);
    const key = randomUUID();
    const input = await h.review(await inventoryNights(f, [1000n]));
    const p = await h.ok('fee-payment', input, key);
    expect(p.state).toBe('payment_pending');
    await agePayment(p.payment_id, 'created_at');
    await publishDirectPolicy(f);
    await job(gateway);
    expect(await h.ok('fee-payment', input, key)).toEqual(p);
    expect(gateway.calls.charges).toBe(0);
  });

  it('recusa pagamento legado com a mesma chave e preserva o estado da Request', async () => {
    const { actor } = await member();
    const h = http(actor);
    const key = randomUUID();
    const a = await h.review(await inventoryNights(f, [1000n]));
    const legacy = await initiatePayment(
      { store: f.store, log: c.h.log, gateway: f.gateway },
      {
        actorUserId: actor.userId,
        payerPartyId: actor.partyId,
        purpose: 'luxchange_fee',
        currency: 'BRL',
        amountMinor: BigInt(a.review.fee_amount_minor),
        idempotencyKey: key,
      },
    );
    await refused(await h.post('confirm', a, key), 409, 'ERR_IDEMPOTENCY_CONFLICT');
    await refused(await h.post('fee-payment', a, key), 409, 'ERR_IDEMPOTENCY_CONFLICT');
    expect(await effects(legacy.id)).toMatchObject({ bookings: 0, refunds: null });
  });

  it.each(['capacity', 'membership'] as const)(
    'recupera pagamento se perder %s entre cobrança e confirmação',
    async (loss) => {
      const { actor, lot } = await member();
      const h = http(actor);
      const k = randomUUID();
      const a = await h.review(await inventoryNights(f, [1000n]));
      const p = await h.ok('fee-payment', a, k);
      if (loss === 'membership') await suspend(c, actor.partyId);
      else {
        const { actor: rival } = await member();
        const r = http(rival);
        const rKey = randomUUID();
        const rInput = { ...a, party_id: rival.partyId };
        await r.ok('fee-payment', rInput, rKey);
        expect((await r.ok('confirm', rInput, rKey)).state).toBe('confirmed');
      }
      expect(await h.ok('confirm', a, k)).toMatchObject({
        state: 'financial_recovery',
        code: loss === 'capacity' ? 'ERR_CAPACITY_UNAVAILABLE' : 'ERR_MEMBERSHIP_INELIGIBLE',
      });
      await h.drain();
      expect(await effects(p.payment_id)).toEqual({
        fees: 0,
        bookings: 0,
        settlements: 0,
        refunds: ['succeeded'],
      });
      expect(await lotRow(pool(), lot)).toMatchObject({ available: '100', consumed: '0' });
    },
  );

  it.each(['confirm', 'refund'] as const)(
    'serializa confirmação × estorno com %s primeiro',
    async (winner) => {
      const { actor } = await member();
      const gateway = createFakePaymentGateway({ webhookSecret: secret });
      const h = http(actor, gateway);
      const key = randomUUID();
      const a = await h.review(await inventoryNights(f, [1000n]));
      const p = await h.ok('fee-payment', a, key);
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
            ? { fees: 1, bookings: 1, settlements: 1, refunds: null }
            : { fees: 0, bookings: 0, settlements: 0, refunds: ['succeeded'] },
        );
      } finally {
        await fence.query('ROLLBACK');
        await fence.end();
      }
    },
  );

  it('revarre a Request tardia, usa o mesmo pagamento, consome FEFO e libera a Garantia no mesmo commit', async () => {
    const { actor, lot: held } = await member();
    const unheld = await originate(c, '100', { titular: actor });
    const nights = await pricedNights(f, [1000n]);
    const payment = await payDirect(f, actor, nights);
    const calls = f.gateway.calls.charges;
    const deps = directDependencies(c.h.db);
    let sent: Awaited<ReturnType<typeof sendRequest>> | undefined;
    const discover = vi.fn(async (...args: Parameters<typeof deps.store.pendingRequests>) => {
      const before = await deps.store.pendingRequests(...args);
      if (sent === undefined) {
        sent = await sendRequest(f, {
          requester: actor,
          nights,
          holds: [{ lotId: held, quantity: '100' }],
        });
        await depositNights(f, nights, [1000n]);
      }
      return before;
    });
    const command = createDirectHandler({
      ...deps,
      store: { ...deps.store, pendingRequests: discover },
    });
    const executor = directExecutor(actor);
    const outcome = await executor.execute(command, {
      actor: { kind: 'user', userId: actor.userId, actingPartyId: actor.partyId, role: 'titular' },
      idempotencyKey: payment.key,
      correlationId: randomUUID(),
      input: {
        party_id: actor.partyId,
        payment_id: payment.id,
        review: { revision: payment.intent, fee_amount_minor: payment.amount, fee_currency: 'BRL' },
      },
    });
    expect(outcome).toMatchObject({ status: 'committed' });
    expect(discover).toHaveBeenCalledTimes(2);
    expect(f.gateway.calls.charges - calls).toBe(1); // only the competing Request's Fee
    expect(await lotRow(pool(), held)).toMatchObject({
      available: '100',
      consumed: '0',
      held: '0',
    });
    expect(await lotRow(pool(), unheld)).toMatchObject({ available: '0', consumed: '100' });
    expect(await requestRow(pool(), sent!.requestId)).toMatchObject({
      state: 'cancelled_pre_accept',
      closure_reason: 'capacity_unavailable',
    });
    expect(await effects(sent!.paymentId)).toMatchObject({
      bookings: 0,
      settlements: 0,
      refunds: ['pending'],
    });
    expect(await effects(payment.id)).toMatchObject({ bookings: 1, settlements: 1, refunds: null });
  });
  it('preserva a Request quando o Direct só teria saldo após liberar a própria concorrente', async () => {
    const { actor, lot } = await member();
    const h = http(actor);
    const nights = await pricedNights(f, [1000n]);
    const rival = await sendRequest(f, {
      requester: actor,
      nights,
      holds: [{ lotId: lot, quantity: '100' }],
    });
    await depositNights(f, nights, [1000n]);
    const payment = await payDirect(f, actor, nights);
    const input = {
      party_id: actor.partyId,
      review: { revision: payment.intent, fee_amount_minor: payment.amount, fee_currency: 'BRL' },
    };
    expect(await h.ok('confirm', input, payment.key)).toMatchObject({
      state: 'financial_recovery',
      code: 'ERR_CREDITS_INSUFFICIENT',
    });
    await h.drain();
    expect(await effects(payment.id)).toMatchObject({ refunds: ['succeeded'], bookings: 0 });
    expect(await requestRow(pool(), rival.requestId)).toMatchObject({ state: 'pending' });
    expect(await lotRow(pool(), lot)).toMatchObject({ available: '0', consumed: '0', held: '100' });
    expect(await effects(rival.paymentId)).toMatchObject({ refunds: null, fees: 1 });
  });
  it('revalida a holding depois das travas e recusa a abertura se ela encerrou', async () => {
    const { actor, lot } = await member();
    const h = http(actor);
    const input = await h.review(await inventoryNights(f, [1000n]));
    const key = randomUUID();
    const paid = await h.ok('fee-payment', input, key);
    const deps = directDependencies(c.h.db);
    const command = createDirectHandler({
      ...deps,
      store: {
        ...deps.store,
        async lockNight(...args) {
          await deps.store.lockNight(...args);
          const client = await pool().connect();
          try {
            // Model the end of the last holding by the future transfer command.
            await client.query('BEGIN');
            await client.query('ALTER TABLE app.holding DISABLE TRIGGER holding_no_change');
            await client.query(
              'UPDATE app.holding SET valid_until = clock_timestamp() WHERE id = $1',
              [actor.holdingId],
            );
            await client.query('ALTER TABLE app.holding ENABLE TRIGGER holding_no_change');
            await client.query('COMMIT');
          } catch (error) {
            await client.query('ROLLBACK');
            throw error;
          } finally {
            client.release();
          }
        },
      },
    });
    const result = await directExecutor(actor).execute(command, {
      actor: { kind: 'user', userId: actor.userId, actingPartyId: actor.partyId, role: 'titular' },
      idempotencyKey: key,
      correlationId: randomUUID(),
      input: { ...input, payment_id: paid.payment_id },
    });
    expect(result).toMatchObject({ status: 'rejected', code: 'ERR_PERMISSION' });
    expect(await effects(paid.payment_id)).toMatchObject({ bookings: 0, fees: 0 });
    expect(await lotRow(pool(), lot)).toMatchObject({ available: '100', consumed: '0' });
  });
});
