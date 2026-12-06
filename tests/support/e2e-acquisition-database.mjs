// Disposable local/CI runbook fixture only. Never reads DATABASE_URL or contacts a deployed database.
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { withClient } from '../../scripts/lib/pg.mjs';
import { scramVerifier } from '../../scripts/lib/scram.mjs';
export const E2E_ACQUISITION_DATABASE_FILE = 'reports/e2e-acquisition-db.json';

/** @param {unknown} value @param {Readonly<Record<string, string | undefined>>} [source] */
export function validateE2eAcquisitionDatabase(value, source = process.env) {
  if (source.VERCEL || source.VERCEL_ENV) throw new Error('E2E fixture is local/CI only');
  if (typeof value !== 'string') throw new Error('Missing disposable E2E database');
  const url = new URL(value);
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:')
    throw new Error('Invalid E2E database protocol');
  if (
    !['127.0.0.1', '[::1]'].includes(url.hostname) ||
    url.pathname !== '/luxtory_e2e' ||
    !url.port ||
    url.username !== 'postgres' ||
    !['', '?sslmode=disable'].includes(url.search)
  )
    throw new Error('Refusing non-disposable E2E database');
  return url.toString();
}

/** Existing W7 API creates a valid encrypted synthetic party first. This invokes the owner-only runbook locally. */
export async function registerE2eInstitution(partyId) {
  const source = process.env;
  if (source.VERCEL || source.VERCEL_ENV) throw new Error('E2E fixture is local/CI only');
  if (!/^[0-9a-f-]{36}$/i.test(partyId)) throw new Error('Invalid fixture party id');
  const config = JSON.parse(readFileSync(E2E_ACQUISITION_DATABASE_FILE, 'utf8'));
  const url = validateE2eAcquisitionDatabase(config.ownerUrl);
  await withClient(url, (client) =>
    client.query('SELECT app.register_luxtory_legal_identity($1,$2)', [
      partyId,
      'Synthetic W8 E2E institutional act',
    ]),
  );
}

/**
 * A identidade jurídica da Luxtory é única no ambiente: o primeiro spec a chegar a registra com a sua party e os demais
 * recebem essa mesma party (corrida entre workers resolvida pela chave primária). Use a party devolvida.
 */
export async function ensureE2eInstitution(partyId) {
  const source = process.env;
  if (source.VERCEL || source.VERCEL_ENV) throw new Error('E2E fixture is local/CI only');
  if (!/^[0-9a-f-]{36}$/i.test(partyId)) throw new Error('Invalid fixture party id');
  const config = JSON.parse(readFileSync(E2E_ACQUISITION_DATABASE_FILE, 'utf8'));
  const url = validateE2eAcquisitionDatabase(config.ownerUrl);
  return withClient(url, async (client) => {
    try {
      await client.query('SELECT app.register_luxtory_legal_identity($1,$2)', [
        partyId,
        'Synthetic W8 E2E institutional act',
      ]);
      return partyId;
    } catch (error) {
      if (error?.code !== '23505') throw error;
    }
    const { rows } = await client.query('SELECT party_id FROM app.luxtory_legal_identity');
    return rows[0].party_id;
  });
}

/**
 * Ativação das reservas de uso próprio (ADR-0026) só no banco descartável do E2E: liga para provar a confirmação na
 * interface real e desliga em seguida. Nunca em Production (a validação recusa qualquer banco não descartável).
 */
export async function setE2eOwnUseBooking(open) {
  const source = process.env;
  if (source.VERCEL || source.VERCEL_ENV) throw new Error('E2E fixture is local/CI only');
  const config = JSON.parse(readFileSync(E2E_ACQUISITION_DATABASE_FILE, 'utf8'));
  const url = validateE2eAcquisitionDatabase(config.ownerUrl);
  await withClient(url, (client) =>
    client.query(
      open
        ? `INSERT INTO app.capability_activation VALUES ('own_use_booking', now(), 'e2e:fixture')
           ON CONFLICT DO NOTHING`
        : `DELETE FROM app.capability_activation WHERE capability = 'own_use_booking'`,
    ),
  );
}

function disposableOwnerUrl() {
  const source = process.env;
  if (source.VERCEL || source.VERCEL_ENV) throw new Error('E2E fixture is local/CI only');
  const config = JSON.parse(readFileSync(E2E_ACQUISITION_DATABASE_FILE, 'utf8'));
  return validateE2eAcquisitionDatabase(config.ownerUrl);
}

/**
 * K2 (`own_use_lifecycle`, ADR-0027 §5) só no banco descartável do E2E (W13 E4b): liga para provar os atos do ciclo na
 * interface real e desliga em seguida. Nunca em Production (a validação recusa qualquer banco não descartável).
 */
export async function setE2eOwnUseLifecycle(open) {
  const url = disposableOwnerUrl();
  await withClient(url, (client) =>
    client.query(
      open
        ? `INSERT INTO app.capability_activation VALUES ('own_use_lifecycle', now(), 'e2e:fixture')
           ON CONFLICT DO NOTHING`
        : `DELETE FROM app.capability_activation WHERE capability = 'own_use_lifecycle'`,
    ),
  );
}

/**
 * Autorização independente pelo programa do workflow da E5 (`scripts/booking-authorizer.mjs`), com o login real do papel
 * autorizador, só no banco descartável: a função deriva o escopo dos fatos e confere o esperado da solicitação. A senha
 * é temporária (só o verificador SCRAM chega ao servidor, como no runbook) e volta a NULL depois.
 */
const runAuthorizer = promisify(execFile);
const AUTHORIZER_PASSWORD_BYTES = 24;
const AUTHORIZED = /^result=authorized\nauthorization_id=([0-9a-f-]{36})\n$/;
let syntheticRun = 0;

export async function authorizeE2eBookingAction(requestId) {
  if (!/^[0-9a-f-]{36}$/i.test(requestId)) throw new Error('Invalid fixture request id');
  const ownerUrl = disposableOwnerUrl();
  const password = randomBytes(AUTHORIZER_PASSWORD_BYTES).toString('base64url');
  const eventDir = await mkdtemp(join(tmpdir(), 'e2e-authorizer-event-'));
  const eventPath = join(eventDir, 'event.json');
  await withClient(ownerUrl, (client) =>
    client.query(
      `ALTER ROLE luxtory_booking_authorizer WITH PASSWORD '${scramVerifier(password)}'`,
    ),
  );
  try {
    const url = new URL(ownerUrl);
    url.username = 'luxtory_booking_authorizer';
    url.password = password;
    url.search = '?sslmode=disable';
    // Como o runner: evento `workflow_dispatch` num arquivo e id do run sintético e único por chamada.
    syntheticRun += 1;
    await writeFile(eventPath, JSON.stringify({ inputs: { action: 'authorize', id: requestId } }));
    const { stdout } = await runAuthorizer(process.execPath, ['scripts/booking-authorizer.mjs'], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH ?? '',
        GITHUB_EVENT_PATH: eventPath,
        GITHUB_RUN_ID: `${Date.now()}${syntheticRun}`,
        GITHUB_RUN_ATTEMPT: '1',
        BOOKING_AUTHORIZER_DATABASE_URL: url.toString(),
      },
    });
    const authorized = AUTHORIZED.exec(stdout);
    if (authorized === null)
      throw new Error(`Authorizer program did not authorize: ${stdout.trim()}`);
    return authorized[1];
  } finally {
    await rm(eventDir, { recursive: true, force: true });
    await withClient(ownerUrl, (client) =>
      client.query('ALTER ROLE luxtory_booking_authorizer WITH PASSWORD NULL'),
    );
  }
}

/**
 * Usuário que representa a party agora (delegação ativa e vigente): o ator da operação histórica do fixture, como o
 * `openOperation` dos testes db — a constraint `operation_actor_check` exige ator em toda operação que não é `system`.
 */
async function activeRepresentative(client, partyId) {
  const { rows } = await client.query(
    `SELECT user_id FROM app.party_delegation
      WHERE party_id = $1 AND state = 'active' AND valid_from <= now() AND (valid_until IS NULL OR valid_until > now())
      ORDER BY activated_at DESC LIMIT 1`,
    [partyId],
  );
  if (rows[0] === undefined) throw new Error('Fixture needs an active representation of the party');
  return rows[0].user_id;
}

/**
 * Estadia do Owner já começada (fato histórico do fixture, W13 E4b): a reserva é gravada pelo dono do schema como se
 * tivesse sido criada antes das noites começarem — a regra de abertura da W12 (noite futura) fica desligada só nesta
 * transação; custódia e ocupação seguem os gatilhos e constraints. Noites: da primeira já iniciada até amanhã.
 */
export async function seedE2eStartedOwnerBooking(homeId) {
  if (!/^[0-9a-f-]{36}$/i.test(homeId)) throw new Error('Invalid fixture home id');
  const url = disposableOwnerUrl();
  return withClient(url, async (client) => {
    await client.query('BEGIN');
    try {
      const { rows: holdings } = await client.query(
        `SELECT h.id, h.party_id FROM app.holding h WHERE h.second_home_id = $1 AND h.role = 'owner'
          AND h.valid_until IS NULL`,
        [homeId],
      );
      const holding = holdings[0];
      const { rows: nights } = await client.query(
        `SELECT stay_date::text AS d FROM app.second_home_date WHERE second_home_id = $1
          AND checkin_at <= now() ORDER BY stay_date DESC LIMIT 1`,
        [homeId],
      );
      if (holding === undefined || nights[0] === undefined)
        throw new Error('Owner fixture needs a started sealed night');
      const checkin = nights[0].d;
      const { rows: out } = await client.query(
        `SELECT ($1::date + 2)::text AS checkout, gen_random_uuid() AS id, gen_random_uuid() AS op`,
        [checkin],
      );
      const { checkout, id, op } = out[0];
      const actor = await activeRepresentative(client, holding.party_id);
      await client.query(
        `INSERT INTO app.operation (id, command, actor_user_id, acting_party_id, role, idempotency_key, correlation_id,
           authorization_ref, state, created_at, updated_at)
         VALUES ($1, 'create_own_use_booking', $5, $2, 'titular', $3, $3, $4, 'pending', now(), now())`,
        [op, holding.party_id, `e2e:${op}`, `holding:${holding.id}`, actor],
      );
      await client.query('ALTER TABLE app.booking DISABLE TRIGGER booking_open');
      await client.query(
        `INSERT INTO app.booking (id, second_home_id, channel, holding_id, stake_id, checkin_date, checkout_date, state,
           opened_by_operation, confirmed_at)
         VALUES ($1, $2, 'own_use', $3, NULL, $4, $5, 'confirmed', $6, now() - interval '30 days')`,
        [id, homeId, holding.id, checkin, checkout, op],
      );
      await client.query(
        `INSERT INTO app.date_occupancy (id, second_home_id, stay_date, booking_id, channel, custody_id, stake_id,
           opened_by_operation)
         SELECT gen_random_uuid(), c.second_home_id, c.stay_date, $1, 'own_use', c.id, NULL, $2
           FROM app.date_custody c
          WHERE c.second_home_id = $3 AND c.stay_date >= $4::date AND c.stay_date < $5::date AND c.closed_at IS NULL`,
        [id, op, homeId, checkin, checkout],
      );
      await client.query('SET CONSTRAINTS ALL IMMEDIATE');
      await client.query('ALTER TABLE app.booking ENABLE TRIGGER booking_open');
      await client.query(`UPDATE app.operation SET state = 'committed' WHERE id = $1`, [op]);
      await client.query('COMMIT');
      return { bookingId: id, checkin, checkout };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
  });
}

/**
 * Reserva futura de Co-Owner (fato do fixture): no cenário parcial do E2E a janela desta
 * Ação abre meses à frente, então a interface não reserva noite próxima. Mesmo SQL do fixture histórico dos testes db
 * (`historicBooking`): regra de abertura e de movimento do ledger desligadas só nesta transação do dono; custódia
 * `reserved_right`, consumo e ocupação gravados e conferidos pelas constraints. Primeira noite livre a partir de
 * `fromOffset` dias; `nights` noites consecutivas livres. A W13 limita a antecedência do primeiro check-in.
 */
export async function seedE2eSoonCoOwnerBooking(
  homeId,
  partyId,
  fromOffset = 3,
  nights = 1,
  { maxHoursUntilCheckin = /** @type {number | null} */ (null) } = {},
) {
  if (!/^[0-9a-f-]{36}$/i.test(homeId) || !/^[0-9a-f-]{36}$/i.test(partyId))
    throw new Error('Invalid fixture ids');
  const url = disposableOwnerUrl();
  return withClient(url, async (client) => {
    await client.query('BEGIN');
    try {
      const { rows: holdings } = await client.query(
        `SELECT id, stake_id FROM app.holding WHERE second_home_id = $1 AND party_id = $2 AND valid_until IS NULL`,
        [homeId, partyId],
      );
      const holding = holdings[0];
      // Primeira sequência de `nights` noites seguidas livres (spe_pool) com saldo no bucket de cada uma.
      const { rows: starts } = await client.query(
        `SELECT d.stay_date::text AS d, d.checkin_at FROM app.second_home_date d
         WHERE d.second_home_id = $1 AND d.stay_date >= current_date + $2::int AND d.checkin_at > now()
           AND ($5::int IS NULL OR d.checkin_at < now() + make_interval(hours => $5::int))
           AND (SELECT count(*) FROM app.second_home_date n
                  JOIN app.date_custody c ON c.second_home_id = n.second_home_id AND c.stay_date = n.stay_date
                                         AND c.closed_at IS NULL AND c.holder_kind = 'spe_pool'
                  JOIN app.use_right_balance b ON b.stake_id = $3 AND b.exercise_year = n.exercise_year
                                              AND b.bucket = CASE WHEN n.is_leap_day THEN 'leap' ELSE n.season END
                                              AND b.remaining >= $4
                 WHERE n.second_home_id = d.second_home_id AND n.stay_date >= d.stay_date
                   AND n.stay_date < d.stay_date + $4::int) = $4
         ORDER BY d.stay_date LIMIT 1`,
        [homeId, fromOffset, holding?.stake_id ?? null, nights, maxHoursUntilCheckin],
      );
      if (holding === undefined || starts[0] === undefined)
        throw new Error(
          `Co-Owner fixture needs ${nights} free sealed night(s) with balance from day ${fromOffset}` +
            (maxHoursUntilCheckin === null
              ? ''
              : ` and check-in within ${maxHoursUntilCheckin} hours`),
        );
      const { d: checkin, checkin_at: checkinAt } = starts[0];
      const { rows: out } = await client.query(
        `SELECT ($1::date + $2::int)::text AS checkout, gen_random_uuid() AS id, gen_random_uuid() AS op`,
        [checkin, nights],
      );
      const { checkout, id, op } = out[0];
      await client.query(
        `INSERT INTO app.operation (id, command, actor_user_id, acting_party_id, role, idempotency_key, correlation_id,
           authorization_ref, state, created_at, updated_at)
         VALUES ($1, 'create_own_use_booking', $5, $2, 'titular', $3, $3, $4, 'pending', now(), now())`,
        [
          op,
          partyId,
          `e2e:${op}`,
          `holding:${holding.id}`,
          await activeRepresentative(client, partyId),
        ],
      );
      await client.query('ALTER TABLE app.booking DISABLE TRIGGER booking_open');
      await client.query(
        'ALTER TABLE app.use_right_ledger DISABLE TRIGGER use_right_ledger_movement',
      );
      await client.query(
        `INSERT INTO app.booking (id, second_home_id, channel, holding_id, stake_id, checkin_date, checkout_date, state,
           opened_by_operation, confirmed_at)
         VALUES ($1, $2, 'own_use', $3, $4, $5, $6, 'confirmed', $7, now())`,
        [id, homeId, holding.id, holding.stake_id, checkin, checkout, op],
      );
      for (let night = 0; night < nights; night += 1) {
        const { rows: day } = await client.query(`SELECT ($1::date + $2::int)::text AS d`, [
          checkin,
          night,
        ]);
        const stay = day[0].d;
        const { rows: closed } = await client.query(
          `UPDATE app.date_custody SET closed_at = now(), closed_by_operation = $3
            WHERE second_home_id = $1 AND stay_date = $2 AND closed_at IS NULL RETURNING id`,
          [homeId, stay, op],
        );
        await client.query(
          `INSERT INTO app.date_custody (id, second_home_id, stay_date, holder_kind, stake_id, basis, parent_custody_id,
             opened_by_operation)
           VALUES (gen_random_uuid(), $1, $2, 'use_right', $3, 'reserved_right', $4, $5)`,
          [homeId, stay, holding.stake_id, closed[0].id, op],
        );
        await client.query(
          `INSERT INTO app.use_right_ledger (id, second_home_id, acquisition_id, stake_id, exercise_year, bucket,
             movement, quantity, stay_date, operation_id, created_at)
           SELECT gen_random_uuid(), d.second_home_id, a.id, $3, d.exercise_year,
                  CASE WHEN d.is_leap_day THEN 'leap' ELSE d.season END, 'consume', 1, d.stay_date, $4, now()
             FROM app.second_home_date d JOIN app.acquisition a ON a.second_home_id = d.second_home_id
            WHERE d.second_home_id = $1 AND d.stay_date = $2`,
          [homeId, stay, holding.stake_id, op],
        );
        await client.query(
          `INSERT INTO app.date_occupancy (id, second_home_id, stay_date, booking_id, channel, custody_id, stake_id,
             opened_by_operation)
           SELECT gen_random_uuid(), $1, $2, $3, 'own_use', c.id, $4, $5
             FROM app.date_custody c WHERE c.second_home_id = $1 AND c.stay_date = $2 AND c.closed_at IS NULL`,
          [homeId, stay, id, holding.stake_id, op],
        );
      }
      await client.query('SET CONSTRAINTS ALL IMMEDIATE');
      await client.query(
        'ALTER TABLE app.use_right_ledger ENABLE TRIGGER use_right_ledger_movement',
      );
      await client.query('ALTER TABLE app.booking ENABLE TRIGGER booking_open');
      await client.query(`UPDATE app.operation SET state = 'committed' WHERE id = $1`, [op]);
      await client.query('COMMIT');
      return { bookingId: id, checkin, checkout, checkinAt };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
  });
}

/**
 * As variações dos avisos do ciclo na central real (W13 E4b, evidência renderizada): grava, só no banco descartável,
 * um evento já entregue por variação e a notificação do destinatário com os campos do consumidor da E3 — o mesmo
 * formato de `app.notification`, sem contrato novo. `second_home_id` e `booking_id` reais (Second Home e link válidos).
 */
export async function seedE2eNotifications(partyId, homeId, bookingId, variants) {
  if (![partyId, homeId, bookingId].every((id) => /^[0-9a-f-]{36}$/i.test(id)))
    throw new Error('Invalid fixture ids');
  const url = disposableOwnerUrl();
  return withClient(url, async (client) => {
    await client.query('BEGIN');
    try {
      const { rows } = await client.query('SELECT gen_random_uuid() AS op');
      const { op } = rows[0];
      await client.query(
        `INSERT INTO app.operation (id, command, actor_user_id, acting_party_id, role, idempotency_key, correlation_id,
           authorization_ref, state, created_at, updated_at)
         VALUES ($1, 'e2e_notification_fixture', NULL, NULL, 'system', $2, $2, 'system:e2e-fixture', 'pending', now(),
           now())`,
        [op, `e2e:${op}`],
      );
      for (const [index, { kind, data }] of variants.entries()) {
        const payload = { ...data, second_home_id: homeId, booking_id: bookingId };
        // Ordem estável na central (mais recente primeiro): a primeira variação fica no topo.
        await client.query(
          `WITH event AS (
             INSERT INTO app.outbox (id, operation_id, event_type, dedup_key, payload, occurred_at, delivered_at)
             VALUES (gen_random_uuid(), $1, $2, 'e2e:' || gen_random_uuid(), $3, now(), now())
             RETURNING id)
           INSERT INTO app.notification (id, event_id, recipient_party_id, kind, data, created_at)
           SELECT gen_random_uuid(), event.id, $4, $2, $3, now() - make_interval(secs => $5) FROM event`,
          [op, kind, payload, partyId, index],
        );
      }
      await client.query(`UPDATE app.operation SET state = 'committed' WHERE id = $1`, [op]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
  });
}

/** Avisos do destinatário marcados como lidos (a central não marca leitura; W13 E4b, ponto 8). */
export async function countReadE2eNotifications(partyId) {
  if (!/^[0-9a-f-]{36}$/i.test(partyId)) throw new Error('Invalid fixture id');
  const url = disposableOwnerUrl();
  return withClient(url, async (client) => {
    const { rows } = await client.query(
      `SELECT count(*)::int AS read FROM app.notification WHERE recipient_party_id = $1 AND read_at IS NOT NULL`,
      [partyId],
    );
    return rows[0].read;
  });
}

/**
 * K3 (`luxtory_selection`, ADR-0030 §2) só no banco descartável do E2E (W14 E4): liga para provar a seleção Luxtory na
 * interface real e desliga em seguida. Nunca em Production (a validação recusa qualquer banco não descartável).
 */
export async function setE2eLuxtorySelection(open) {
  const url = disposableOwnerUrl();
  await withClient(url, (client) =>
    client.query(
      open
        ? `INSERT INTO app.capability_activation VALUES ('luxtory_selection', now(), 'e2e:fixture')
           ON CONFLICT DO NOTHING`
        : `DELETE FROM app.capability_activation WHERE capability = 'luxtory_selection'`,
    ),
  );
}

/**
 * Fato histórico do fixture (W14 E4, padrão W13 E4b): a formalização é recuada para que a janela N+1 da Luxtory do
 * exercício seguinte já tenha aberto (base = 15/09 do ano anterior). Só no banco descartável; a imutabilidade da
 * aquisição fica desligada só nesta transação do dono.
 */
export async function backdateE2eFormalization(homeId, days = 180) {
  const url = disposableOwnerUrl();
  await withClient(url, async (client) => {
    await client.query('BEGIN');
    try {
      await client.query('SET LOCAL session_replication_role = replica');
      await client.query(
        `UPDATE app.acquisition SET formalized_at = formalized_at - make_interval(days => $2::int)
          WHERE second_home_id = $1`,
        [homeId, days],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  });
}

/** Primeira sequência de `count` noites futuras seguidas, ainda `spe_pool`, da categoria no exercício (só leitura). */
export async function freeE2eNights(homeId, year, season, count) {
  const url = disposableOwnerUrl();
  return withClient(url, async (client) => {
    const { rows } = await client.query(
      `SELECT d.stay_date::text AS stay_date FROM app.second_home_date d
        WHERE d.second_home_id = $1 AND d.exercise_year = $2 AND d.checkin_at > now() + interval '2 days'
          AND (SELECT count(*) FROM app.second_home_date e
                 JOIN app.date_custody c ON c.second_home_id = e.second_home_id AND c.stay_date = e.stay_date
                                        AND c.closed_at IS NULL AND c.holder_kind = 'spe_pool'
                WHERE e.second_home_id = d.second_home_id AND e.stay_date >= d.stay_date
                  AND e.stay_date < d.stay_date + $4::int AND e.season = $3 AND NOT e.is_leap_day) = $4
        ORDER BY d.stay_date LIMIT 1`,
      [homeId, year, season, count],
    );
    if (rows[0] === undefined) throw new Error(`no ${count} free ${season} nights in ${year}`);
    return rows[0].stay_date;
  });
}

/**
 * Super Admin próprio do E2E da W16 (banco descartável): usuário de teste com o mesmo id derivado do e-mail que a
 * autenticação de teste usa (tests/support/e2e-server.mjs) e a atribuição `super_admin` pelo caminho do runbook. O staff
 * compartilhado continua só Admin, sem interferir nos specs paralelos.
 * @param {string} email
 */
export async function ensureE2eSuperAdmin(email) {
  const hex = createHash('sha256').update(email.trim().toLowerCase()).digest('hex');
  const userId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
  await withClient(disposableOwnerUrl(), async (client) => {
    await client.query('INSERT INTO auth.users (id) VALUES ($1) ON CONFLICT DO NOTHING', [userId]);
    const { rows } = await client.query(
      `SELECT 1 FROM app.staff_role WHERE user_id = $1 AND role = 'super_admin' AND revoked_at IS NULL`,
      [userId],
    );
    if (rows.length === 0)
      await client.query(`SELECT app.assign_staff_role($1, 'super_admin', 'E2E W16')`, [userId]);
  });
}

/**
 * K4 (`credits`, ADR-0033 §8) só no banco descartável do E2E (W17): liga apenas para o job `expire_credit_lots` registrar a
 * expiração na interface real e desliga em seguida. Nunca em Production (a validação recusa qualquer banco não
 * descartável).
 */
export async function setE2eCredits(open) {
  const url = disposableOwnerUrl();
  await withClient(url, (client) =>
    client.query(
      open
        ? `INSERT INTO app.capability_activation VALUES ('credits', now(), 'e2e:fixture')
           ON CONFLICT DO NOTHING`
        : `DELETE FROM app.capability_activation WHERE capability = 'credits'`,
    ),
  );
}

/**
 * K4 (`credits`) e K6 (`luxchange_deposit`, ADR-0036 §7) só no banco descartável do E2E (W20): ligam para a jornada real
 * do depósito e desligam no fim. Nunca em Production (a validação recusa qualquer banco não descartável).
 */
export async function setE2eLuxchangeDeposit(open) {
  const url = disposableOwnerUrl();
  await withClient(url, (client) =>
    client.query(
      open
        ? `INSERT INTO app.capability_activation VALUES ('credits', now(), 'e2e:fixture'),
             ('luxchange_deposit', now(), 'e2e:fixture') ON CONFLICT DO NOTHING`
        : `DELETE FROM app.capability_activation WHERE capability IN ('credits', 'luxchange_deposit')`,
    ),
  );
}

/**
 * Multiplicador e validade publicados agora (fato do fixture, W20), só no banco descartável: versões globais gravadas
 * pelo dono do schema com os gatilhos desligados só nesta transação, com operação `set_parameter` do Admin do E2E — as
 * constraints de valor e de vigência continuam valendo. O E2E da W20 roda depois dos demais (projeto `chrome-luxchange`),
 * então nenhum outro espera esses parâmetros "Ausentes".
 */
export async function publishE2eDepositParameters(multiplier, validityMonths) {
  const url = disposableOwnerUrl();
  await withClient(url, async (client) => {
    await client.query('BEGIN');
    try {
      await client.query('SET LOCAL session_replication_role = replica');
      const { rows } = await client.query(
        `SELECT id, user_id FROM app.staff_role WHERE role = 'admin' AND revoked_at IS NULL
          ORDER BY granted_at LIMIT 1`,
      );
      const staff = rows[0];
      if (staff === undefined) throw new Error('Fixture needs an active Admin');
      for (const [key, value] of [
        ['credit_multiplier', String(multiplier)],
        ['credit_validity_months', String(validityMonths)],
      ]) {
        const { rows: ops } = await client.query(
          `INSERT INTO app.operation (id, command, actor_user_id, acting_party_id, role, idempotency_key,
             correlation_id, authorization_ref, state, created_at, updated_at)
           SELECT g.id, 'set_parameter', $1, NULL, 'admin', 'e2e:' || g.id, 'e2e:' || g.id, $2, 'committed', now(),
                  now()
             FROM (SELECT gen_random_uuid() AS id) g RETURNING id`,
          [staff.user_id, `staff_role:${staff.id}`],
        );
        await client.query(
          `INSERT INTO app.parameter (id, key, second_home_id, value, currency, effective_from, effective_to,
             authority, authorization_ref, created_at, created_by, operation_id)
           VALUES (gen_random_uuid(), $1, NULL, $2, NULL, clock_timestamp(), NULL, 'admin', 'Ata sintética W20 E2E',
                   now(), $3, $4)`,
          [key, value, staff.user_id, ops[0].id],
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
  });
}

/**
 * K4, K5, K6 e K7 (`credits`, `payments`, `luxchange_deposit`, `luxchange_exchange`; ADR-0037 §10) só no banco
 * descartável do E2E (W21): ligam para a jornada real da Request e desligam no fim. Nunca em Production (a validação
 * recusa qualquer banco não descartável).
 */
export async function setE2eLuxchangeRequest(open) {
  const url = disposableOwnerUrl();
  await withClient(url, (client) =>
    client.query(
      open
        ? `INSERT INTO app.capability_activation VALUES ('credits', now(), 'e2e:fixture'),
             ('payments', now(), 'e2e:fixture'), ('luxchange_deposit', now(), 'e2e:fixture'),
             ('luxchange_exchange', now(), 'e2e:fixture') ON CONFLICT DO NOTHING`
        : `DELETE FROM app.capability_activation
            WHERE capability IN ('credits', 'payments', 'luxchange_deposit', 'luxchange_exchange')`,
    ),
  );
}

/**
 * K5 e K8 (`payments`, `luxplus`; W24) só no banco descartável do E2E: ligam para a jornada real do Luxplus e, ao
 * fechar, saem só as linhas desta wave (K5 continua com quem a abriu, como `setE2eLuxchangeRequest`). Nunca em
 * Production (a validação recusa qualquer banco não descartável).
 */
export async function setE2eLuxplus(open) {
  const url = disposableOwnerUrl();
  await withClient(url, (client) =>
    client.query(
      open
        ? `INSERT INTO app.capability_activation VALUES ('payments', now(), 'e2e:fixture'),
             ('luxplus', now(), 'e2e:fixture') ON CONFLICT DO NOTHING`
        : `DELETE FROM app.capability_activation WHERE capability = 'luxplus'`,
    ),
  );
}

/**
 * Parâmetros da Request publicados agora (fato do fixture, W21), só no banco descartável, pelo mesmo caminho de
 * `publishE2eDepositParameters`: multiplicador, validade, Taxa de intermediação (percentual e mínimo em centavos) e prazo
 * de resposta em horas. Versões novas: o spec não depende do que os anteriores publicaram.
 */
export async function publishE2eRequestParameters(values) {
  const url = disposableOwnerUrl();
  await withClient(url, async (client) => {
    await client.query('BEGIN');
    try {
      await client.query('SET LOCAL session_replication_role = replica');
      const { rows } = await client.query(
        `SELECT id, user_id FROM app.staff_role WHERE role = 'admin' AND revoked_at IS NULL
          ORDER BY granted_at LIMIT 1`,
      );
      const staff = rows[0];
      if (staff === undefined) throw new Error('Fixture needs an active Admin');
      for (const [key, value] of Object.entries(values)) {
        const { rows: ops } = await client.query(
          `INSERT INTO app.operation (id, command, actor_user_id, acting_party_id, role, idempotency_key,
             correlation_id, authorization_ref, state, created_at, updated_at)
           SELECT g.id, 'set_parameter', $1, NULL, 'admin', 'e2e:' || g.id, 'e2e:' || g.id, $2, 'committed', now(),
                  now()
             FROM (SELECT gen_random_uuid() AS id) g RETURNING id`,
          [staff.user_id, `staff_role:${staff.id}`],
        );
        await client.query(
          `INSERT INTO app.parameter (id, key, second_home_id, value, currency, effective_from, effective_to,
             authority, authorization_ref, created_at, created_by, operation_id)
           VALUES (gen_random_uuid(), $1, NULL, $2, $3, clock_timestamp(), NULL, 'admin', 'Ata sintética W21 E2E',
                   now(), $4, $5)`,
          [
            key,
            String(value),
            key === 'luxchange_fee_minimum' ? 'BRL' : null,
            staff.user_id,
            ops[0].id,
          ],
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
  });
}

const E2E_DAY = "interval '1 day'";

/**
 * Carteira com histórico (fato do fixture, W17): nenhuma jornada origina ou gasta Créditos antes da W20–W23, então os
 * lotes e movimentos são gravados pelo dono do schema com os gatilhos desligados só nesta transação
 * (`session_replication_role = replica`), já com os buckets que o gatilho do ledger produziria — as constraints de lote e
 * de movimento continuam valendo. Sem parâmetro global de validade (o E2E da W16 exige a validade "Ausente"): as datas
 * são do fixture. Lotes da party:
 *  - A: depósito, 120, originado há 60 dias, válido por mais 300; 20 em Garantia (envio de Request) e 22 consumos de 0,5
 *    (Direct) → 89 disponíveis;
 *  - B: Créditos ao cedente no aceite, 40,5, vencido há 10 dias e expirado pelo job;
 *  - C: depósito, 12,25, vencido há 1 dia e ainda não registrado pelo job (TECH-044: já é Expirado).
 * Extrato: 27 movimentos (duas páginas de 20).
 */
export async function seedE2eCredits(partyId) {
  if (!/^[0-9a-f-]{36}$/i.test(partyId)) throw new Error('Invalid fixture party id');
  const url = disposableOwnerUrl();
  return withClient(url, async (client) => {
    await client.query('BEGIN');
    try {
      const lots = await seedCreditHistory(client, partyId);
      await client.query('COMMIT');
      return lots;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
  });
}

/**
 * SQL do histórico da Carteira, dentro da transação aberta pelo chamador com o dono do schema. Separado da conexão para
 * que um teste `db` prove que o histórico respeita os invariantes do ledger (`app.credit_invariant_breaches()`).
 */
export async function seedCreditHistory(client, partyId) {
  await client.query('SET LOCAL session_replication_role = replica');
  const actor = await activeRepresentative(client, partyId);
  const operation = async (command, at, system = false) => {
    const { rows } = await client.query(
      `INSERT INTO app.operation (id, command, actor_user_id, acting_party_id, role, idempotency_key,
         correlation_id, authorization_ref, state, created_at, updated_at)
       SELECT g.id, $1, $2, $3, $4, 'e2e:' || g.id, 'e2e:' || g.id, $5, 'committed', ${at}, ${at}
         FROM (SELECT gen_random_uuid() AS id) g RETURNING id`,
      [
        command,
        system ? null : actor,
        system ? null : partyId,
        system ? 'system' : 'titular',
        system ? 'system:job' : `party:${partyId}`,
      ],
    );
    return rows[0].id;
  };
  const lot = async (command, quantity, originatedDays, expiresDays, buckets) => {
    const op = await operation(command, `now() - ${originatedDays} * ${E2E_DAY}`);
    const { rows } = await client.query(
      `INSERT INTO app.credit_lot (id, party_id, quantity, held, consumed, expired, originated_at, expires_at,
         origin_operation_id, origin_command)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, now() - $6 * ${E2E_DAY}, now() + $7 * ${E2E_DAY}, $8, $9)
       RETURNING id`,
      [
        partyId,
        quantity,
        buckets.held,
        buckets.consumed,
        buckets.expired,
        originatedDays,
        expiresDays,
        op,
        command,
      ],
    );
    await entry(
      rows[0].id,
      op,
      command,
      'originate',
      'external',
      'available',
      quantity,
      originatedDays,
    );
    return rows[0].id;
  };
  const entry = async (
    lotId,
    op,
    command,
    movement,
    from,
    to,
    quantity,
    daysAgo,
    parent = null,
  ) => {
    const { rows } = await client.query(
      `INSERT INTO app.credit_entry (id, lot_id, operation_id, command, movement, from_bucket, to_bucket, quantity,
         parent_entry_id, created_at)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, now() - $9 * ${E2E_DAY}) RETURNING id`,
      [lotId, op, command, movement, from, to, quantity, parent, daysAgo],
    );
    return rows[0].id;
  };
  const lotA = await lot('deposit_capacity', '120', 60, 300, {
    held: '20',
    consumed: '11',
    expired: '0',
  });
  const hold = await operation('send_request', `now() - 5 * ${E2E_DAY}`);
  await entry(lotA, hold, 'send_request', 'hold', 'available', 'held', '20', 5);
  for (let index = 0; index < 22; index += 1) {
    const daysAgo = 50 - index * 2;
    const direct = await operation('create_direct', `now() - ${daysAgo} * ${E2E_DAY}`);
    await entry(lotA, direct, 'create_direct', 'consume', 'available', 'consumed', '0.5', daysAgo);
  }
  // This wallet projection seed has no accepted Request. Acceptance origins are covered by the database tests.
  const lotB = await lot('deposit_capacity', '40.5', 740, -10, {
    held: '0',
    consumed: '0',
    expired: '40.5',
  });
  const expiry = await operation('expire_credit_lots', `now() - 9 * ${E2E_DAY}`, true);
  await entry(lotB, expiry, 'expire_credit_lots', 'expire', 'available', 'expired', '40.5', 9);
  const lotC = await lot('deposit_capacity', '12.25', 731, -1, {
    held: '0',
    consumed: '0',
    expired: '0',
  });
  return { lotA, lotB, lotC };
}

/**
 * K9 `rental_external` (W25/E3) só no banco descartável do E2E: liga para a jornada real de oferta e confirmação e, ao
 * fechar, remove só a própria linha. Nunca em Production (a validação recusa qualquer banco não descartável).
 */
export async function setE2eRentalExternal(open) {
  const url = disposableOwnerUrl();
  await withClient(url, (client) =>
    client.query(
      open
        ? `INSERT INTO app.capability_activation VALUES ('rental_external', now(), 'e2e:fixture')
             ON CONFLICT DO NOTHING`
        : `DELETE FROM app.capability_activation WHERE capability = 'rental_external'`,
    ),
  );
}
