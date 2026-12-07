import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { withRoute, type Database } from '@/features/platform';
import {
  issueTestToken,
  TEST_SESSION_COOKIE,
} from '@/features/identity/infrastructure/auth/test-auth-gateway';
import { createConfirmRentalRoute } from '@/features/booking/presentation/rental-offer-routes';
import { captureLogger } from '../../support/capture-logger';
import { appDatabase } from '../../support/platform-fixtures';
import { STAFF_USER } from '../../support/identity-fixtures';
import { createTestDatabase, type TestDatabase } from '../../support/test-database';

// Só a fronteira de request do Next é simulada; Auth, guard, executor, handler e PostgreSQL são reais.
vi.mock('next/headers', () => ({
  cookies: () => Promise.resolve({ getAll: () => [], set: vi.fn() }),
  headers: () => Promise.resolve(new Headers()),
}));

const ORIGIN = 'http://127.0.0.1:3100';
const clock = { now: () => new Date() };
const source = { AUTH_MODE: 'test', COMMAND_MAX_ATTEMPTS: '1', COMMAND_LOCK_TIMEOUT_MS: '1000' };

/**
 * W25/E4: a rota REST Admin da confirmação com a K9 `rental_external` fechada responde 503 `ERR_UNAVAILABLE`
 * (contrato `confirmRental`, runbook W25 item 2), como as rotas do Titular — nunca 500 —, e nada é gravado.
 */
describe('W25/E4 — POST /v1/admin/rental-offers/{offerId}/confirm com K9 fechada', () => {
  let database: TestDatabase;
  let db: Database;

  beforeAll(async () => {
    database = await createTestDatabase();
    db = appDatabase(database.appUrl);
    await database.pool.query('INSERT INTO auth.users (id) VALUES ($1)', [STAFF_USER]);
    await database.pool.query("SELECT app.assign_staff_role($1, 'admin', 'Ata')", [STAFF_USER]);
  });
  beforeEach(() => {
    for (const [key, value] of Object.entries(source)) vi.stubEnv(key, value);
    vi.stubEnv('VERCEL_ENV', '');
    vi.stubEnv('DATABASE_URL', database.appUrl);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  afterAll(async () => {
    await db.destroy();
    await database.drop();
  });

  const counts = async () =>
    (
      await database.pool.query(`SELECT
        (SELECT count(*)::int FROM app.operation) AS operations,
        (SELECT count(*)::int FROM app.idempotency_record) AS idempotency,
        (SELECT count(*)::int FROM app.audit_log) AS audit,
        (SELECT count(*)::int FROM app.outbox) AS outbox,
        (SELECT count(*)::int FROM app.rental_contract) AS contracts,
        (SELECT count(*)::int FROM app.settlement) AS settlements`)
    ).rows[0];

  it('[TECH-001][REQ-041] K9 fechada → 503 ERR_UNAVAILABLE sem nenhum efeito persistido', async () => {
    const capture = captureLogger();
    const route = withRoute(
      createConfirmRentalRoute({ source, clock, database: () => db, afterCommit: vi.fn() }),
      capture.logger,
    );
    const offerId = randomUUID();
    const before = await counts();
    const response = await route(
      new Request(`${ORIGIN}/v1/admin/rental-offers/${offerId}/confirm`, {
        method: 'POST',
        headers: {
          host: '127.0.0.1:3100',
          origin: ORIGIN,
          'content-type': 'application/json',
          'idempotency-key': randomUUID(),
          cookie: `${TEST_SESSION_COOKIE}=${issueTestToken(STAFF_USER, 'aal2', clock)}`,
        },
        body: JSON.stringify({
          second_home_id: randomUUID(),
          channel: 'canal-sintetico',
          external_reference: 'RES-W25-E4-0001',
          authorization_ref: 'Acordo sintetico W25 E4',
          gross_amount_minor: '100000',
          channel_retained_amount_minor: '0',
          currency: 'BRL',
        }),
      }),
      { params: Promise.resolve({ offerId }) },
    );
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({ code: 'ERR_UNAVAILABLE' });
    expect(await counts()).toEqual(before);
  });
});
