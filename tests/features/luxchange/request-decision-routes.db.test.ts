import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { POST as acceptPost } from '@/app/v1/luxchange/requests/[requestId]/accept/route';
import { POST as rejectPost } from '@/app/v1/luxchange/requests/[requestId]/reject/route';
import {
  issueTestToken,
  TEST_SESSION_COOKIE,
} from '@/features/identity/infrastructure/auth/test-auth-gateway';
import { createTitularCommandRoute } from '@/features/identity';
import { createAcceptRequestProductionHandler } from '@/features/luxchange/presentation/request-handlers';
import {
  acceptRequest,
  createAcceptRequestRoute,
  createRejectRequestRoute,
  rejectRequest,
} from '@/features/luxchange/presentation/request-routes';
import { createHoldingDirectory } from '@/features/ownership';
import { withRoute, type ErrorCode } from '@/features/platform';
import { captureLogger } from '../../support/capture-logger';
import { responseValidator, schemaValidator } from '../../support/openapi';
import { activate, deactivate } from '../booking/lifecycle-support';
import {
  creditsHarness,
  reactivate,
  suspend,
  type CreditsHarness,
  type CreditTitular,
} from '../credits/credits-support';
import { requestApp } from './request-app-support';
import {
  ageRequest,
  newRequester,
  pricedNights,
  requestFixture,
  requestRow,
  type RequestFixture,
} from './request-support';
import { fundRequestCredits } from './w22-support';

const ORIGIN = 'http://127.0.0.1:3100';
const clock = { now: () => new Date() };
const source = { AUTH_MODE: 'test', COMMAND_MAX_ATTEMPTS: '3', COMMAND_LOCK_TIMEOUT_MS: '5000' };
const capabilities = ['credits', 'payments', 'luxchange_deposit', 'luxchange_exchange'] as const;
const validError = schemaValidator('Error');
const validReceipt = responseValidator('/luxchange/requests/{requestId}/accept', 'post', 201);
const validRejection = responseValidator('/luxchange/requests/{requestId}/reject', 'post', 200);
type Decision = 'accept' | 'reject';

describe('W22 E3-A — rotas de decisão da Request', () => {
  let c: CreditsHarness;
  let f: RequestFixture;
  let app: ReturnType<typeof requestApp>;
  const pool = () => c.h.database.pool;

  beforeAll(async () => {
    c = await creditsHarness();
    f = await requestFixture(c);
    await activate(c.h, 'luxchange_deposit');
    app = requestApp(f);
  }, 240_000);
  afterAll(async () => c?.h.close());
  afterEach(async () => {
    const { rows } = await pool().query(`SELECT invariant FROM app.luxchange_invariant_breaches()
      UNION ALL SELECT invariant FROM app.booking_invariant_breaches()
      UNION ALL SELECT invariant FROM app.credit_invariant_breaches()
      UNION ALL SELECT invariant FROM app.billing_invariant_breaches()`);
    expect(rows).toEqual([]);
  });

  async function sent(nights: readonly string[]) {
    const requester = await newRequester(f);
    await fundRequestCredits(f, requester, '500');
    const { outcome, paymentId } = await app.quoteAndSend(requester, app.shape(requester, nights));
    if (outcome.status !== 'committed') throw new Error(`send failed: ${outcome.code}`);
    return { requester, id: outcome.result.request_id, paymentId };
  }

  const headers = (actor: Pick<CreditTitular, 'userId'>, key: string = randomUUID()) => ({
    host: '127.0.0.1:3100',
    origin: ORIGIN,
    'content-type': 'application/json',
    cookie: `${TEST_SESSION_COOKIE}=${issueTestToken(actor.userId, 'aal1', clock)}`,
    'idempotency-key': key,
  });

  function http() {
    const tasks: (() => Promise<void>)[] = [];
    const afterCommit = vi.fn();
    const log = captureLogger().logger;
    const processRefund = vi.fn(app.flow(f.holder).processRefund);
    const deps = {
      source,
      clock,
      database: () => c.h.db,
      flow: () => ({ ...app.flow(f.holder), processRefund }),
      afterResponse: (task: () => Promise<void>) => void tasks.push(task),
      afterCommit,
    };
    const routes = {
      accept: withRoute(createAcceptRequestRoute(deps), log),
      reject: withRoute(createRejectRequestRoute(deps), log),
    };
    const post = (
      action: Decision,
      id: string,
      body: unknown,
      requestHeaders: Record<string, string> = headers(f.holder),
    ) =>
      routes[action](
        new Request(`${ORIGIN}/v1/luxchange/requests/${id}/${action}`, {
          method: 'POST',
          headers: requestHeaders,
          body: JSON.stringify(body),
        }),
      );
    const drain = async () => {
      while (tasks.length > 0) await tasks.shift()!();
    };
    return { tasks, afterCommit, post, drain, processRefund };
  }

  const forHolder = (action: Decision) =>
    action === 'accept'
      ? { party_id: f.holder.partyId, expected_credits: '500' }
      : { party_id: f.holder.partyId };

  async function refused(response: Response, status: number, code: ErrorCode) {
    expect(response.status).toBe(status);
    const body: unknown = await response.json();
    expect(validError(body), JSON.stringify(validError.errors)).toBe(true);
    expect(body).toEqual({
      code,
      message: expect.any(String),
      correlation_id: response.headers.get('x-correlation-id'),
    });
    expect(response.headers.has('idempotency-replayed')).toBe(false);
    return body;
  }

  async function refunds(paymentId: string) {
    const { rows } = await pool().query<{ id: string; state: string }>(
      'SELECT id, state FROM app.refund WHERE payment_id = $1',
      [paymentId],
    );
    return rows;
  }

  async function persisted(key: string) {
    const { rows } = await pool().query<{
      operation_id: string;
      outcome: string;
      response: { result?: unknown };
    }>(
      'SELECT operation_id, outcome, response FROM app.idempotency_record WHERE idempotency_key = $1',
      [key],
    );
    return rows;
  }

  it('[TECH-056] projeta somente o resultado público no HTTP, preservando o original pós-COMMIT', async () => {
    const { id } = await sent(await pricedNights(f, [5_000n]));
    const afterOutcome = vi.fn();
    const afterCommit = vi.fn();
    const route = withRoute(
      createTitularCommandRoute({
        source,
        clock,
        database: () => c.h.db,
        handler: () => createAcceptRequestProductionHandler(c.h.db),
        holdings: createHoldingDirectory,
        successStatus: 201,
        includePartyId: true,
        maxBodyBytes: 1024,
        pathInput: () => ({ request_id: id }),
        projectResult: (result) => ({ request_id: result.receipt.request_id }),
        afterOutcome,
        afterCommit,
      }),
      captureLogger().logger,
    );
    const key = randomUUID();
    const post = () =>
      route(
        new Request(`${ORIGIN}/v1/luxchange/requests/${id}/accept`, {
          method: 'POST',
          headers: headers(f.holder, key),
          body: JSON.stringify({ party_id: f.holder.partyId, expected_credits: '500' }),
        }),
      );

    const first = await post();
    expect(first.status).toBe(201);
    expect(await first.json()).toEqual({ request_id: id });
    const replay = await post();
    expect(replay.status).toBe(201);
    expect(replay.headers.get('idempotency-replayed')).toBe('true');
    expect(replay.headers.get('cache-control')).toBe('no-store');
    expect(await replay.json()).toEqual({ request_id: id });
    expect(afterCommit).toHaveBeenCalledTimes(1);
    expect(afterOutcome.mock.calls.map(([outcome]) => outcome)).toEqual(
      [false, true].map((replayed) =>
        expect.objectContaining({
          replayed,
          result: { receipt: expect.objectContaining({ request_id: id }), refund_ids: [] },
        }),
      ),
    );
  });

  it('[TECH-056] os exports POST montam as duas rotas da W22', () => {
    expect(acceptPost).toBe(acceptRequest);
    expect(rejectPost).toBe(rejectRequest);
  });

  it('[REQ-061][REQ-063][REQ-064][TECH-056][TECH-080] aceite publica só o comprovante e processa o estorno concorrente uma vez', async () => {
    const nights = await pricedNights(f, [5_000n]);
    const winner = await sent(nights);
    const rival = await sent(nights);
    const api = http();
    const key = randomUUID();
    const requestHeaders = headers(f.holder, key);
    const originalCalls = f.gateway.calls.refunds;
    const first = await api.post(
      'accept',
      winner.id.toUpperCase(),
      forHolder('accept'),
      requestHeaders,
    );
    expect(first.status).toBe(201);
    expect(first.headers.get('cache-control')).toBe('no-store');
    expect(first.headers.has('idempotency-replayed')).toBe(false);
    expect(first.headers.get('x-correlation-id')).toBeTruthy();
    const serialized = await first.text();
    const body: unknown = JSON.parse(serialized);
    const { rows } = await pool().query<{
      booking_id: string;
      lot_id: string;
      credits: string;
      originated_at: string;
      expires_at: string;
    }>(
      `SELECT b.id AS booking_id, l.id AS lot_id, trim_scale(l.quantity)::text AS credits,
              to_char(l.originated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS originated_at,
              to_char(l.expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS expires_at
         FROM app.luxchange_request r
         JOIN app.booking b ON b.opened_by_operation = r.closed_by_operation
           AND b.channel = 'luxchange_request' AND b.party_id = r.requester_party_id
         JOIN app.credit_lot l ON l.origin_operation_id = r.closed_by_operation
           AND l.party_id = r.holder_party_id
        WHERE r.id = $1 AND r.state = 'accepted'`,
      [winner.id],
    );
    expect(rows).toHaveLength(1);
    const { booking_id, ...holder_lot } = rows[0]!;
    expect(validReceipt(body), JSON.stringify(validReceipt.errors)).toBe(true);
    expect(body).toEqual({
      request_id: winner.id,
      state: 'accepted',
      booking_id,
      nights,
      holder_lot,
    });
    const [refund] = await refunds(rival.paymentId);
    expect(await refunds(rival.paymentId)).toEqual([{ id: expect.any(String), state: 'pending' }]);
    expect(await refunds(winner.paymentId)).toEqual([]);
    const recorded = await persisted(key);
    expect(recorded).toEqual([
      {
        operation_id: expect.any(String),
        outcome: 'committed',
        response: { result: { receipt: body, refund_ids: [refund!.id] } },
      },
    ]);
    for (const privateId of [
      refund!.id,
      rival.id,
      rival.requester.partyId,
      winner.requester.partyId,
      winner.requester.userId,
      recorded[0]!.operation_id,
    ]) {
      expect(serialized).not.toContain(privateId);
    }
    expect(api.tasks).toHaveLength(1);
    expect(api.processRefund).not.toHaveBeenCalled();
    expect(f.gateway.calls.refunds).toBe(originalCalls);

    const replay = await api.post('accept', winner.id, forHolder('accept'), requestHeaders);
    expect(replay.status).toBe(201);
    expect(replay.headers.get('idempotency-replayed')).toBe('true');
    expect(replay.headers.get('cache-control')).toBe('no-store');
    expect(await replay.text()).toBe(serialized);
    await refused(
      await api.post(
        'accept',
        winner.id,
        { ...forHolder('accept'), expected_credits: '500.1' },
        requestHeaders,
      ),
      409,
      'ERR_IDEMPOTENCY_CONFLICT',
    );
    await refused(
      await api.post('accept', rival.id, forHolder('accept')),
      409,
      'ERR_CONCURRENT_CONFIRMATION',
    );
    await refused(
      await api.post('reject', rival.id, forHolder('reject')),
      409,
      'ERR_STATE_TRANSITION',
    );
    expect(api.tasks).toHaveLength(1);
    expect(api.afterCommit).toHaveBeenCalledTimes(1);
    await api.drain();
    expect(api.processRefund.mock.calls).toEqual([[refund!.id]]);
    expect(f.gateway.calls.refunds).toBe(originalCalls + 1);
    expect(await refunds(rival.paymentId)).toEqual([{ id: refund!.id, state: 'succeeded' }]);
    expect(await persisted(key)).toEqual(recorded);
    const { rows: effects } = await pool().query(
      `SELECT (SELECT count(*)::int FROM app.outbox WHERE operation_id = $1) AS events,
              (SELECT count(*)::int FROM app.audit_log WHERE operation_id = $1) AS audits`,
      [recorded[0]!.operation_id],
    );
    expect(effects).toEqual([{ events: 2, audits: 2 }]);
  });

  it('[REQ-061][PD-006][TECH-080] recusa suspensa com K4–K7 fechadas e estorno só após commit novo', async () => {
    const { id, paymentId } = await sent(await pricedNights(f, [5_000n]));
    const api = http();
    const key = randomUUID();
    const requestHeaders = headers(f.holder, key);
    const originalCalls = f.gateway.calls.refunds;
    await suspend(c, f.holder.partyId);
    await deactivate(c.h, ...capabilities);
    try {
      const first = await api.post(
        'reject',
        id,
        { party_id: f.holder.partyId.toUpperCase() },
        requestHeaders,
      );
      expect(first.status).toBe(200);
      expect(first.headers.get('cache-control')).toBe('no-store');
      expect(first.headers.has('idempotency-replayed')).toBe(false);
      const serialized = await first.text();
      const body: unknown = JSON.parse(serialized);
      expect(validRejection(body), JSON.stringify(validRejection.errors)).toBe(true);
      expect(body).toEqual({ state: 'declined' });
      const [refund] = await refunds(paymentId);
      expect(await refunds(paymentId)).toEqual([{ id: expect.any(String), state: 'pending' }]);
      expect(await persisted(key)).toEqual([
        expect.objectContaining({
          outcome: 'committed',
          response: {
            result: expect.objectContaining({ refund_id: refund!.id, guarantee_released: '500' }),
          },
        }),
      ]);
      expect(api.processRefund).not.toHaveBeenCalled();
      expect(f.gateway.calls.refunds).toBe(originalCalls);
      const replay = await api.post('reject', id, forHolder('reject'), requestHeaders);
      expect(replay.status).toBe(200);
      expect(replay.headers.get('idempotency-replayed')).toBe('true');
      expect(replay.headers.get('cache-control')).toBe('no-store');
      expect(await replay.text()).toBe(serialized);
      for (const action of ['accept', 'reject'] as const)
        await refused(await api.post(action, id, forHolder(action)), 409, 'ERR_STATE_TRANSITION');
      expect(api.tasks).toHaveLength(1);
      expect(api.afterCommit).toHaveBeenCalledTimes(1);
      await api.drain();
      expect(api.processRefund.mock.calls).toEqual([[refund!.id]]);
      expect(f.gateway.calls.refunds).toBe(originalCalls + 1);
      expect(await refunds(paymentId)).toEqual([{ id: refund!.id, state: 'succeeded' }]);
    } finally {
      await activate(c.h, ...capabilities);
      await reactivate(c, f.holder.partyId);
    }
  });

  it('[REQ-061][TECH-051] somente o detentor decide e Request alheia equivale a inexistente', async () => {
    const { requester, id } = await sent(await pricedNights(f, [5_000n]));
    const outsider = await newRequester(f);
    const api = http();
    for (const action of ['accept', 'reject'] as const) {
      const body = forHolder(action);
      const missing = randomUUID();
      for (const actor of [requester, outsider]) {
        const ownBody = { ...body, party_id: actor.partyId };
        const call = (target: string) =>
          api.post(action, target, ownBody, { ...headers(actor), 'x-correlation-id': 'same-404' });
        expect(await refused(await call(id), 404, 'ERR_NOT_FOUND')).toEqual(
          await refused(await call(missing), 404, 'ERR_NOT_FOUND'),
        );
      }
      await refused(await api.post(action, id, body, headers(outsider)), 403, 'ERR_PERMISSION');
      await refused(
        await api.post(action, missing, body, headers(outsider)),
        403,
        'ERR_PERMISSION',
      );
    }
    expect(await requestRow(pool(), id)).toMatchObject({ state: 'pending' });
    expect(api.tasks).toEqual([]);
    expect(api.afterCommit).not.toHaveBeenCalled();
  });

  it('[TECH-056][TECH-100] valida sessão, origem, chave, caminho e corpo fechado', async () => {
    const api = http();
    const id = randomUUID();
    for (const action of ['accept', 'reject'] as const) {
      const body = forHolder(action);
      const anonymous: Record<string, string> = headers(f.holder);
      delete anonymous.cookie;
      await refused(await api.post(action, id, body, anonymous), 401, 'ERR_UNAUTHENTICATED');
      await refused(
        await api.post(action, id, body, { ...headers(f.holder), origin: 'https://example.test' }),
        403,
        'ERR_PERMISSION',
      );
      await refused(await api.post(action, 'invalid', body), 400, 'ERR_VALIDATION');
      await refused(await api.post(action, id, body, headers(f.holder, '')), 400, 'ERR_VALIDATION');
      for (const invalid of [
        null,
        { ...body, party_id: 'invalid' },
        { ...body, request_id: id },
        { ...body, extra: true },
      ])
        await refused(await api.post(action, id, invalid), 400, 'ERR_VALIDATION');
      await refused(await api.post(action, id, 'a'.repeat(65_537)), 413, 'ERR_PAYLOAD_TOO_LARGE');
      await refused(
        await api.post(action, id, body, { ...headers(f.holder), 'content-type': 'text/plain' }),
        415,
        'ERR_UNSUPPORTED_MEDIA_TYPE',
      );
    }
    for (const invalid of [
      undefined,
      500,
      '0',
      '0500',
      '500.00',
      '0.0000000000001',
      '1000000000000000',
    ]) {
      const body = { ...forHolder('accept'), expected_credits: invalid };
      expect(schemaValidator('LuxchangeRequestAccept')(body)).toBe(false);
      await refused(await api.post('accept', id, body), 400, 'ERR_VALIDATION');
    }
    expect(api.tasks).toEqual([]);
    expect(api.afterCommit).not.toHaveBeenCalled();
  });

  it('[REQ-064][TECH-056] aceite com capabilities fechadas não grava; Membership e termos são revalidados', async () => {
    const { requester, id, paymentId } = await sent(await pricedNights(f, [5_000n]));
    const api = http();
    const key = randomUUID();
    await deactivate(c.h, ...capabilities);
    try {
      await refused(
        await api.post('accept', id, forHolder('accept'), headers(f.holder, key)),
        503,
        'ERR_UNAVAILABLE',
      );
      expect(await persisted(key)).toEqual([]);
      expect(
        (await pool().query('SELECT id FROM app.operation WHERE idempotency_key = $1', [key])).rows,
      ).toEqual([]);
    } finally {
      await activate(c.h, ...capabilities);
    }
    await refused(
      await api.post('accept', id, {
        ...forHolder('accept'),
        expected_credits: '500.000000000001',
      }),
      409,
      'ERR_REQUEST_TERMS_CHANGED',
    );
    // Suspension after send makes this Request ineligible even after reactivation.
    await suspend(c, requester.partyId);
    await refused(
      await api.post('accept', id, forHolder('accept')),
      422,
      'ERR_MEMBERSHIP_INELIGIBLE',
    );
    expect(await requestRow(pool(), id)).toMatchObject({ state: 'pending' });
    expect(await refunds(paymentId)).toEqual([]);
    expect(api.tasks).toEqual([]);
    expect(api.afterCommit).not.toHaveBeenCalled();
  });

  it('[PD-006][TECH-044] aceite recusa vencida ou retirada e a recusa materializa a expiração', async () => {
    const expired = await sent(await pricedNights(f, [5_000n]));
    const withdrawn = await sent(await pricedNights(f, [5_000n]));
    await ageRequest(f, expired.id);
    expect(await app.withdraw(withdrawn.requester, withdrawn.id)).toMatchObject({
      status: 'committed',
    });
    const api = http();
    for (const id of [expired.id, withdrawn.id])
      await refused(await api.post('accept', id, forHolder('accept')), 409, 'ERR_STATE_TRANSITION');
    await refused(
      await api.post('reject', withdrawn.id, forHolder('reject')),
      409,
      'ERR_STATE_TRANSITION',
    );
    expect(api.tasks).toEqual([]);
    const closed = await api.post('reject', expired.id, forHolder('reject'));
    expect(closed.status).toBe(200);
    const body: unknown = await closed.json();
    expect(validRejection(body)).toBe(true);
    expect(body).toEqual({ state: 'expired' });
    expect(await requestRow(pool(), expired.id)).toMatchObject({ state: 'expired' });
    expect(api.tasks).toHaveLength(1);
    await api.drain();
  });

  it('[INV-2][TECH-080] falha no COMMIT desfaz a decisão e o estorno sem acionar o PSP', async () => {
    const { id, paymentId } = await sent(await pricedNights(f, [5_000n]));
    const api = http();
    const key = randomUUID();
    const originalCalls = f.gateway.calls.refunds;
    // Banco isolado deste spec. O trigger só roda no COMMIT, depois de o handler produzir o resultado interno.
    await pool()
      .query(`CREATE FUNCTION app.e3a_refund_commit_failure() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'E3-A forced rollback' USING ERRCODE = '23514'; END $$;
      CREATE CONSTRAINT TRIGGER e3a_refund_commit_failure AFTER INSERT ON app.refund
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.e3a_refund_commit_failure()`);
    try {
      await refused(
        await api.post('reject', id, forHolder('reject'), headers(f.holder, key)),
        500,
        'ERR_INTERNAL',
      );
    } finally {
      await pool().query(`DROP TRIGGER e3a_refund_commit_failure ON app.refund;
        DROP FUNCTION app.e3a_refund_commit_failure()`);
    }
    expect(await requestRow(pool(), id)).toMatchObject({ state: 'pending' });
    expect(await refunds(paymentId)).toEqual([]);
    expect(await persisted(key)).toEqual([]);
    expect(api.tasks).toEqual([]);
    expect(api.afterCommit).not.toHaveBeenCalled();
    expect(api.processRefund).not.toHaveBeenCalled();
    expect(f.gateway.calls.refunds).toBe(originalCalls);
  });
});
