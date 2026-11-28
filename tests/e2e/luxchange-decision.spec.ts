import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import type { QueryResultRow } from 'pg';
import { withClient } from '../../scripts/lib/pg.mjs';
import { luxchangePaths } from '../../src/features/luxchange/paths';
import {
  E2E_ACQUISITION_DATABASE_FILE,
  publishE2eRequestParameters,
  seedE2eSoonCoOwnerBooking,
  setE2eLuxchangeRequest,
  validateE2eAcquisitionDatabase,
} from '../support/e2e-acquisition-database.mjs';
import { signIn, STAFF_EMAIL, TEST_CODE } from './support/auth';
import {
  addDays,
  civilToday,
  FLOW_TIMEOUT_MS,
  formalizedCoOwner,
  formalizedOwner,
  gate,
  job,
  MOBILE,
  post,
  titularFor,
  uniqueEmail,
} from './support/own-use';
import { collectConsoleErrors, expectAccessible } from './support/ui';

const PAYMENTS = 'http://127.0.0.1:3103';
const NO_GATEWAY = 'http://127.0.0.1:3100';
const DESKTOP = { width: 1440, height: 900 };
const POLICY = {
  cancellation: [
    { min_notice_hours: 0, effects: { capacity: 'return_to_origin', credits: '0', fee: '0' } },
  ],
  no_show: { capacity: 'return_to_origin', credits: '0', fee: '0' },
  exception: { capacity: 'return_to_origin', credits: '1', fee: '1' },
};
let previousBreaches: readonly QueryResultRow[];
const br = (date: string) => date.split('-').reverse().join('/');
const formatInstant = (iso: string, timezone: string) =>
  new Intl.DateTimeFormat('pt-BR', {
    timeZone: timezone,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso));

test.use({ ...MOBILE, baseURL: PAYMENTS });

test.beforeAll(async () => {
  previousBreaches = await invariantBreaches();
  await setE2eLuxchangeRequest(true);
  await publishE2eRequestParameters({
    credit_multiplier: 10,
    credit_validity_months: 24,
    luxchange_fee_rate: '0.12',
    luxchange_fee_minimum: 9876,
    request_deadline_hours: 24,
  });
});
test.afterAll(async () => setE2eLuxchangeRequest(false));

function fixtureUrl() {
  const fixture: { ownerUrl: string } = JSON.parse(
    readFileSync(E2E_ACQUISITION_DATABASE_FILE, 'utf8'),
  );
  return validateE2eAcquisitionDatabase(fixture.ownerUrl);
}

async function rows<T extends QueryResultRow>(sql: string, values: string[] = []) {
  return withClient(fixtureUrl(), async (db) => (await db.query<T>(sql, values)).rows);
}

/** Record the suspension with its trigger and history, before delivery of any Membership event. */
async function suspendBeforeOutbox(partyId: string) {
  const operation = randomUUID();
  await withClient(fixtureUrl(), async (db) => {
    await db.query('BEGIN');
    await db.query(
      `
      INSERT INTO app.operation (id, command, actor_user_id, role, idempotency_key, correlation_id,
        authorization_ref, state, created_at, updated_at)
      SELECT $1::uuid, 'suspend_membership', user_id, 'admin', $1::uuid::text, $1::uuid::text,
        'staff_role:' || id, 'pending', now(), now()
      FROM app.staff_role WHERE role = 'admin' AND revoked_at IS NULL ORDER BY granted_at LIMIT 1`,
      [operation],
    );
    const change = await db.query(
      `
      UPDATE app.membership SET state = 'suspended', basis = 'Suspensão sintética W22', operation_id = $2
      WHERE party_id = $1 AND state = 'active'`,
      [partyId, operation],
    );
    expect(change.rowCount).toBe(1);
    await db.query("UPDATE app.operation SET state = 'committed' WHERE id = $1", [operation]);
    await db.query('COMMIT');
  });
}

const fact = (page: Page, label: string) =>
  page
    .locator('.lx-booking__fact')
    .filter({ has: page.locator('dt').getByText(label, { exact: true }) })
    .locator('dd');
const summary = (page: Page) => page.locator('aside[aria-labelledby="solicitacao-resumo"]');
const received = (page: Page) => page.locator('section[aria-labelledby="solicitacoes-recebidas"]');
const interact = (control: Locator, touch: boolean) => (touch ? control.tap() : control.click());

async function night(scope: Locator, date: string, touch: boolean) {
  await expect(scope.locator('.lx-calendar__title').first()).toBeVisible();
  const day = scope.locator(`button[data-date="${date}"]`);
  for (let month = 0; month < 14 && (await day.count()) === 0; month++)
    await interact(scope.getByRole('button', { name: 'Próximo mês' }), touch);
  await interact(day, touch);
}

async function publishPolicy(admin: Page) {
  await post(admin, '/v1/admin/policies', {
    mechanism: 'luxchange_request',
    config: POLICY,
    effective_from: null,
    effective_to: null,
    basis: 'Ata sintética W22',
  });
}

async function activateMember(admin: Page, partyId: string) {
  await post(admin, `/v1/admin/parties/${partyId}/membership/activate`, {
    basis: 'Adesão sintética W22',
  });
}

async function prices(admin: Page, home: string, fares: Readonly<Record<string, string>>) {
  await post(admin, '/v1/admin/prl', {
    second_home_id: home,
    nights: Object.entries(fares).map(([stay_date, amount_minor]) => ({ stay_date, amount_minor })),
    effective_from: null,
    basis: 'Ata sintética W22',
  });
}

async function fund(requester: Page, party: string, home: string, date: string) {
  await post(requester, '/v1/luxchange/deposits', {
    party_id: party,
    second_home_id: home,
    nights: [date],
    expected_night_credits: ['500'],
    expected_credits: '500',
    expected_validity_months: 24,
  });
}

async function submitRequest(
  requester: Page,
  homeLabel: string,
  wanted: string,
  selectComplement: () => Promise<void>,
  touch: boolean,
) {
  await requester.goto(luxchangePaths.newRequest);
  await interact(requester.getByRole('link', { name: homeLabel, exact: true }), touch);
  await night(requester.locator('section[aria-labelledby="solicitacao-datas"]'), wanted, touch);
  await selectComplement();
  const review = summary(requester);
  await interact(review.getByRole('button', { name: 'Ver prévia' }), touch);
  await expect(fact(requester, 'Créditos em Garantia')).toContainText('200 Créditos');
  await review.getByLabel(/Li e aceito a política comercial/).check();
  await review.getByLabel(/Aceito comprometer/).check();
  await interact(review.getByRole('button', { name: 'Pagar a Taxa e enviar' }), touch);
  await expect(requester).toHaveURL(/\/solicitacoes\/[0-9a-f-]{36}\?enviada=1$/);
  await expect(fact(requester, 'Situação')).toHaveText('Aguardando resposta');
  await expect(fact(requester, 'Créditos em Garantia')).toContainText('200 Créditos');
  return new URL(requester.url()).pathname.split('/').at(-1)!;
}

async function openReceived(holder: Page, label: string, touch: boolean, capture?: string) {
  await holder.goto(luxchangePaths.requests);
  const entry = received(holder).getByRole('link', { name: new RegExp(label) });
  await expect(entry).toBeVisible();
  if (capture !== undefined) await gate(holder, [], capture);
  await interact(entry, touch);
  await expect(
    holder.getByRole('heading', { name: 'Solicitação recebida', exact: true }),
  ).toBeVisible();
}

async function holderWithTwoParties(
  admin: Page,
  browser: Browser,
  holderId: string,
  otherId: string,
) {
  const email = uniqueEmail('membro-solicitado');
  const invite = (party: string) =>
    post(admin, `/v1/admin/parties/${party}/delegations`, {
      email,
      basis: 'Convite sintético W22',
    });
  await invite(holderId);
  const context = await browser.newContext({ ...MOBILE, baseURL: PAYMENTS });
  const page = await context.newPage();
  await page.goto('/titular/ativar');
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Código do convite').fill(TEST_CODE);
  await page.getByRole('button', { name: 'Continuar' }).tap();
  await expect(page).toHaveURL(/\/titular$/);
  await page.getByRole('button', { name: 'Ativar representação' }).tap();
  await expect(page.getByRole('status')).toContainText('Representação ativada.');
  await invite(otherId);
  await page.reload();
  await page.getByRole('button', { name: 'Ativar representação' }).tap();
  await expect(page.getByRole('status')).toContainText('Representação ativada.');
  return { page, context };
}

async function decide(
  page: Page,
  requestId: string,
  action: 'accept' | 'reject',
  partyId: string,
  key: string = randomUUID(),
) {
  return page.request.post(luxchangePaths.requestDecision(requestId, action), {
    headers: { origin: new URL(page.url()).origin, 'idempotency-key': key },
    data:
      action === 'accept' ? { party_id: partyId, expected_credits: '500' } : { party_id: partyId },
  });
}

function invariantBreaches() {
  return rows(`SELECT invariant, lot_id AS object_id, detail FROM app.credit_invariant_breaches()
    UNION ALL SELECT invariant, second_home_id, detail FROM app.booking_invariant_breaches()
    UNION ALL SELECT invariant, operation_id, detail FROM app.luxchange_invariant_breaches()
    ORDER BY 1, 2, 3`);
}

async function expectInvariants() {
  // The full project also includes W17's deliberately synthetic historical ledger.
  // The focused run starts with an empty baseline; neither W22 case may introduce a breach.
  await test.info().attach('baseline-invariants', {
    body: JSON.stringify(previousBreaches),
    contentType: 'application/json',
  });
  expect(await invariantBreaches()).toEqual(previousBreaches);
}

async function useRight(booking: string) {
  return rows(
    `SELECT x.exercise_year, x.bucket, x.consumed, x.remaining FROM app.use_right_balance x
    JOIN app.booking b ON b.stake_id = x.stake_id WHERE b.id = $1 ORDER BY x.exercise_year, x.bucket`,
    [booking],
  );
}

async function expectTarget(control: Locator) {
  const box = await control.boundingBox();
  expect(box?.width).toBeGreaterThanOrEqual(44);
  expect(box?.height).toBeGreaterThanOrEqual(44);
}

async function expectNewPageReflow(page: Page) {
  const original = page.viewportSize()!;
  const sizes = await page.evaluate(() => {
    const root = document.documentElement;
    const normal = parseFloat(getComputedStyle(root).fontSize);
    root.style.setProperty('font-size', '200%', 'important');
    return [normal, parseFloat(getComputedStyle(root).fontSize)];
  });
  expect(sizes[1]).toBeCloseTo(sizes[0]! * 2, 1);
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        ),
      )
      .toBe(0);
  }
  await page.evaluate(() => document.documentElement.style.removeProperty('font-size'));
  await page.setViewportSize(original);
}

test('[REQ-061][REQ-063][REQ-064][REQ-096][PD-012] Owner aceita por toque e o complemento Co-Owner é cedido', async ({
  page: admin,
  browser,
}) => {
  test.setTimeout(FLOW_TIMEOUT_MS * 2);
  const suffix = randomUUID().slice(0, 6);
  const destinationLabel = `Second Home W22 destino ${suffix}`;
  const ownLabel = `Second Home W22 particular ${suffix}`;
  const { home, acquirer: holderId } = await formalizedOwner(admin, destinationLabel);
  await admin.context().clearCookies();
  const own = await formalizedCoOwner(admin, ownLabel);
  const requesterId = own.acquirers[0]!;
  await publishPolicy(admin);
  await activateMember(admin, holderId);
  await activateMember(admin, requesterId);
  const { titular: requester } = await titularFor(admin, browser, requesterId);
  const { page: holder, context } = await holderWithTwoParties(
    admin,
    browser,
    holderId,
    own.acquirers[1]!,
  );
  const requesterErrors = collectConsoleErrors(requester);
  const holderErrors = collectConsoleErrors(holder);
  holder.on('pageerror', (error) => holderErrors.push(error.message));
  requester.on('pageerror', (error) => requesterErrors.push(error.message));
  const wanted = addDays(civilToday(), 24);
  const offered = await seedE2eSoonCoOwnerBooking(own.home, requesterId, 35, 2);
  const deposit = await seedE2eSoonCoOwnerBooking(own.home, requesterId, 48);
  await prices(admin, home, { [wanted]: '5000' });
  await prices(admin, own.home, {
    [offered.checkin]: '1500',
    [addDays(offered.checkin, 1)]: '1500',
    [deposit.checkin]: '5000',
  });
  await fund(requester, requesterId, own.home, deposit.checkin);
  const before = await useRight(offered.bookingId);
  expect(before.length).toBeGreaterThan(0);
  const id = await submitRequest(
    requester,
    destinationLabel,
    wanted,
    async () => {
      await requester
        .getByRole('group', { name: ownLabel })
        .getByRole('checkbox', { name: /Reserva de .*2 noites/ })
        .check();
    },
    true,
  );
  const detail = luxchangePaths.receivedRequest(id);

  for (const action of ['accept', 'reject'] as const)
    expect((await decide(requester, id, action, requesterId)).status()).toBe(404);
  // Another member, whose verified session belongs to neither party, gets no details.
  const { titular: outsider } = await titularFor(admin, browser, own.acquirers[1]!);
  await outsider.goto(detail);
  await expect(
    outsider.getByRole('heading', { name: 'Solicitação recebida', exact: true }),
  ).toHaveCount(0);
  await expect(outsider.getByRole('button', { name: 'Revisar aceite' })).toHaveCount(0);

  await openReceived(holder, destinationLabel, true, 'w22-01-recebidas');
  const [sent] = await rows<{ expires_at: Date; timezone: string }>(
    `SELECT r.expires_at, s.timezone
      FROM app.luxchange_request r JOIN app.second_home s ON s.id = r.second_home_id WHERE r.id = $1`,
    [id],
  );
  await expect(fact(holder, 'Datas')).toContainText(br(wanted));
  await expect(fact(holder, 'Datas')).toContainText(br(addDays(wanted, 1)));
  await expect(fact(holder, 'Datas')).toContainText('1 noite');
  const deadline = fact(holder, 'Prazo para resposta').locator('time');
  expect(Date.parse((await deadline.getAttribute('datetime'))!)).toBe(sent!.expires_at.getTime());
  const localDeadline = new Intl.DateTimeFormat('pt-BR', {
    timeZone: sent!.timezone,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    timeZoneName: 'shortOffset',
  }).format(sent!.expires_at);
  await expect(deadline).toHaveText(localDeadline);
  await expect(fact(holder, 'Créditos que você receberá')).toHaveText('500 Créditos');
  await expect(fact(holder, 'Validade dos Créditos')).toHaveText('24 meses a partir do aceite');
  await expect(holder.locator('main')).not.toContainText(ownLabel);
  await expect(holder.locator('main')).not.toContainText(
    /Créditos em Garantia|R\$|\bcota\b|\bdiárias?\b/i,
  );
  await expectNewPageReflow(holder);

  const stale = await context.newPage();
  await stale.goto(detail);
  await stale.getByRole('button', { name: 'Revisar aceite' }).click();
  await holder.getByRole('button', { name: 'Revisar aceite' }).tap();
  const confirm = holder.getByRole('button', { name: 'Aceitar e ceder as datas' });
  await expect(holder.locator('p[tabindex="-1"]', { hasText: 'Ao confirmar' })).toBeFocused();
  await expectTarget(confirm);
  await gate(holder, holderErrors, 'w22-02-revisao-aceite');

  const url = luxchangePaths.requestDecision(id, 'accept');
  let releases!: () => void;
  const barrier = new Promise<void>((resolve) => {
    releases = resolve;
  });
  let posts = 0;
  await holder.route(`**${url}`, async (route) => {
    posts++;
    await barrier;
    await route.continue();
  });
  const accepted = holder.waitForResponse(
    (response) => response.url().endsWith(url) && response.request().method() === 'POST',
  );
  try {
    await confirm.scrollIntoViewIfNeeded();
    const box = (await confirm.boundingBox())!;
    await holder.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await holder.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await expect(holder.getByRole('status').filter({ hasText: 'Enviando decisão' })).toBeVisible();
    await expect(confirm).toHaveCount(0);
    expect(posts).toBe(1);
    await expectAccessible(holder, holderErrors);
  } finally {
    releases();
  }
  const response = await accepted;
  expect(response.status()).toBe(201);
  const key = response.request().headers()['idempotency-key']!;
  expect(response.request().postDataJSON()).toEqual({
    party_id: holderId,
    expected_credits: '500',
  });
  const body = (await response.json()) as { holder_lot: { lot_id: string; expires_at: string } };
  expect(body).toEqual({
    request_id: id,
    state: 'accepted',
    booking_id: expect.any(String),
    nights: [wanted],
    holder_lot: {
      lot_id: expect.any(String),
      credits: '500',
      originated_at: expect.any(String),
      expires_at: expect.any(String),
    },
  });
  const replay = await decide(holder, id, 'accept', holderId, key);
  expect(replay.headers()['idempotency-replayed']).toBe('true');
  expect(await replay.json()).toEqual(body);
  expect(posts).toBe(1);
  await expect(fact(holder, 'Situação')).toHaveText('Aceita');
  await expect(fact(holder, 'Créditos recebidos')).toHaveText('500 Créditos');
  await expect(fact(holder, 'Créditos válidos até')).toHaveText(
    formatInstant(body.holder_lot.expires_at, sent!.timezone),
  );
  await gate(holder, holderErrors, 'w22-03-aceite-concluido');

  const conflict = stale.waitForResponse(
    (reply) => reply.url().endsWith(url) && reply.status() === 409,
  );
  await stale.getByRole('button', { name: 'Aceitar e ceder as datas' }).click();
  expect(await (await conflict).json()).toMatchObject({ code: 'ERR_STATE_TRANSITION' });
  await expect(fact(stale, 'Situação')).toHaveText('Aceita');
  await expect(stale.getByRole('status').filter({ hasText: 'Solicitação aceita.' })).toHaveCount(0);

  const [effects] = await rows(
    `SELECT r.state, trim_scale(r.complement_excess)::text AS excess,
      b.holding_id, b.channel, b.party_id, b.state AS booking_state, b.id AS booking_id, o.acting_party_id,
      (SELECT trim_scale(sum(e.quantity))::text FROM app.credit_entry e
        WHERE e.operation_id = o.id AND e.movement = 'consume' AND e.from_bucket = 'held') AS guarantee,
      (SELECT trim_scale(sum(e.quantity))::text FROM app.credit_entry e
        WHERE e.operation_id = o.id AND e.movement = 'consume' AND e.from_bucket = 'available') AS complement,
      (SELECT count(*)::int FROM app.luxchange_request_transition t WHERE t.request_id = r.id AND t.to_state = 'accepted') AS acceptances,
      (SELECT count(*)::int FROM app.credit_lot l WHERE l.origin_operation_id = o.id) AS lots,
      (SELECT count(*)::int FROM app.audit_log a WHERE a.operation_id = o.id AND a.object_id = r.id::text) AS audits,
      (SELECT amount_minor::text FROM app.settlement s WHERE s.operation_id = o.id AND s.kind = 'luxchange_fee') AS fee
    FROM app.luxchange_request r JOIN app.operation o ON o.id = r.closed_by_operation
    JOIN app.booking b ON b.opened_by_operation = o.id WHERE r.id = $1`,
    [id],
  );
  expect(effects).toMatchObject({
    state: 'accepted',
    channel: 'luxchange_request',
    party_id: requesterId,
    holding_id: null,
    booking_state: 'confirmed',
    acting_party_id: holderId,
    acceptances: 1,
    lots: 2,
    audits: 1,
    fee: '9876',
  });
  expect(await useRight(offered.bookingId)).toEqual(before);
  expect(await rows(`SELECT state FROM app.booking WHERE id = $1`, [offered.bookingId])).toEqual([
    { state: 'cancelled' },
  ]);
  await requester.goto(luxchangePaths.request(id));
  await expect(
    requester.getByRole('heading', { name: 'Reserva Luxchange', exact: true }),
  ).toBeVisible();
  await expect(fact(requester, 'Situação da reserva')).toHaveText('Confirmada');
  await expect(fact(requester, 'Créditos da Garantia consumidos')).toHaveText(
    `${effects!.guarantee} Créditos`,
  );
  await expect(fact(requester, 'Créditos do complemento consumidos')).toHaveText(
    `${effects!.complement} Créditos`,
  );
  expect(effects!.excess).toBe('0');
  await expect(fact(requester, 'Excedente creditado no aceite')).toHaveCount(0);
  await expect(fact(requester, 'Taxa de intermediação definitiva')).toHaveText('R$ 98,76');
  await expect(requester.locator(`a[href="/titular/reservas/${effects!.booking_id}"]`)).toHaveCount(
    0,
  );
  await gate(requester, requesterErrors, 'w22-04-reserva-luxchange');
  await requester.goto(`/titular/reservas/${offered.bookingId}`);
  const cession = requester.getByRole('region', { name: 'Cessão ao Luxchange' });
  await expect(cession).toContainText('no aceite da solicitação');
  await expect(cession).toContainText('Datas do Direito de Uso desta Ação permanecem consumidas');
  await expect(cession).not.toContainText('depósito');
  await expect(
    requester.getByRole('link', { name: 'Ver a solicitação Luxchange' }),
  ).toHaveAttribute('href', luxchangePaths.request(id));
  await gate(requester, requesterErrors, 'w22-05-reserva-cedida');

  for (const [page, party, label, errors, capture] of [
    [
      holder,
      holderId,
      'Cessão das datas solicitadas pelo Luxchange',
      holderErrors,
      'w22-06-carteira-detentor',
    ],
    [
      requester,
      requesterId,
      'Datas cedidas como complemento no Luxchange',
      requesterErrors,
      'w22-07-carteira-solicitante',
    ],
  ] as const) {
    await page.goto(luxchangePaths.walletFor(party));
    await expect(page.getByText(label, { exact: true })).toBeVisible();
    await gate(page, errors, capture);
  }
  await job(admin, 'outbox');
  await holder.goto('/titular/notificacoes');
  await expect(holder.getByText('Cessão confirmada', { exact: true }).first()).toBeVisible();
  await expect(holder.locator('main')).not.toContainText('Garantia consumida');
  await requester.goto('/titular/notificacoes');
  await expect(requester.getByText('Solicitação aceita', { exact: true }).first()).toBeVisible();
  await expect(requester.locator('main')).toContainText('Garantia consumida');

  const [delegation] = await rows<{ id: string }>(
    `SELECT id FROM app.party_delegation WHERE party_id = $1 AND state = 'active'`,
    [holderId],
  );
  await post(admin, `/v1/admin/party-delegations/${delegation!.id}/revoke`, {
    revocation_basis: 'Revogação sintética W22',
  });
  await holder.goto(detail);
  await expect(
    holder.getByRole('heading', { name: 'Solicitação recebida', exact: true }),
  ).toHaveCount(0);
  expect((await decide(holder, id, 'accept', holderId, key)).status()).toBe(403);
  await expectInvariants();
});

test('[REQ-061][PD-006][REQ-096] Co-Owner recusa com Membership suspenso e Taxa em processamento', async ({
  page: admin,
  browser,
}) => {
  test.setTimeout(FLOW_TIMEOUT_MS * 2);
  const suffix = randomUUID().slice(0, 6);
  const label = `Second Home W22 recusa ${suffix}`;
  const holderHome = await formalizedCoOwner(admin, label);
  const holderId = holderHome.acquirers[0]!;
  await admin.context().clearCookies();
  const own = await formalizedOwner(admin, `Second Home W22 lastro ${suffix}`);
  await publishPolicy(admin);
  await activateMember(admin, holderId);
  await activateMember(admin, own.acquirer);
  const { titular: requester } = await titularFor(admin, browser, own.acquirer);
  // Both existing Next servers share the disposable database. This one has no gateway, so the committed refund stays pending.
  const noGatewayContext = await browser.newContext({ ...MOBILE, baseURL: NO_GATEWAY });
  const noGatewayAdmin = await noGatewayContext.newPage();
  await signIn(noGatewayAdmin, STAFF_EMAIL);
  await expect(noGatewayAdmin).toHaveURL(/\/admin$/);
  const { titular: holder } = await titularFor(noGatewayAdmin, browser, holderId);
  await holder.setViewportSize(DESKTOP);
  await requester.setViewportSize(DESKTOP);
  const holderErrors = collectConsoleErrors(holder);
  const requesterErrors = collectConsoleErrors(requester);
  const capacity = await seedE2eSoonCoOwnerBooking(holderHome.home, holderId, 24);
  const ownNight = addDays(civilToday(), 38);
  const depositNight = addDays(civilToday(), 19);
  await prices(admin, holderHome.home, { [capacity.checkin]: '5000' });
  await prices(admin, own.home, { [ownNight]: '3000', [depositNight]: '5000' });
  await fund(requester, own.acquirer, own.home, depositNight);
  const id = await submitRequest(
    requester,
    label,
    capacity.checkin,
    () =>
      night(
        requester.locator('section[aria-labelledby="solicitacao-complemento-titulo"]'),
        ownNight,
        false,
      ),
    false,
  );
  await openReceived(holder, label, false);
  await expect(holder.getByText(/cede a reserva inteira/)).toBeVisible();
  await suspendBeforeOutbox(holderId);
  await setE2eLuxchangeRequest(false);
  await holder.reload();
  await expect(holder.getByRole('button', { name: 'Revisar aceite' })).toHaveCount(0);
  const reject = holder.getByRole('button', { name: 'Recusar', exact: true });
  await expectTarget(reject);
  await reject.focus();
  await expect(reject).toBeFocused();
  await reject.press('Enter');
  await expect(
    holder.getByText('Ao confirmar a recusa, a solicitação não será confirmada.'),
  ).toBeFocused();
  await holder.keyboard.press('Tab');
  const confirm = holder.getByRole('button', { name: 'Confirmar recusa' });
  await expectTarget(confirm);
  await expect(confirm).toBeFocused();
  expect(await confirm.evaluate((element) => element.matches(':focus-visible'))).toBe(true);
  await expect(holder.locator('main textarea')).toHaveCount(0);
  await gate(holder, holderErrors, 'w22-08-confirmar-recusa');
  const reply = holder.waitForResponse((response) =>
    response.url().endsWith(luxchangePaths.requestDecision(id, 'reject')),
  );
  await confirm.press('Enter');
  const declined = await reply;
  expect(declined.status()).toBe(200);
  expect(await declined.json()).toEqual({ state: 'declined' });
  await expect(fact(holder, 'Situação')).toHaveText('Recusada');
  await gate(holder, holderErrors, 'w22-09-recusa-concluida');
  await requester.goto(luxchangePaths.request(id));
  await expect(fact(requester, 'Situação')).toHaveText('Recusada');
  await expect(fact(requester, 'Garantia liberada para a Carteira')).toHaveText('200 Créditos');
  await expect(fact(requester, 'Datas anteriormente comprometidas — liberadas')).toContainText(
    br(ownNight),
  );
  await expect(fact(requester, 'Devolução integral da Taxa')).toHaveText(
    'Solicitada — em processamento',
  );
  await expect(requester.locator('main')).not.toContainText(
    /Concluída|Taxa de intermediação definitiva/,
  );
  await gate(requester, requesterErrors, 'w22-10-estorno-pendente');
  expect(
    await rows(
      `SELECT r.state, r.closure_reason,
      (SELECT count(*)::int FROM app.booking b WHERE b.opened_by_operation = o.id) AS bookings,
      (SELECT count(*)::int FROM app.luxchange_request_transition t WHERE t.request_id = r.id) AS transitions,
      (SELECT trim_scale(sum(e.quantity))::text FROM app.credit_entry e WHERE e.operation_id = o.id AND e.movement = 'release') AS released,
      (SELECT array_agg(u.state) FROM app.luxchange_request_complement_unit u WHERE u.request_id = r.id) AS commitments,
      (SELECT count(*)::int FROM app.audit_log a WHERE a.operation_id = o.id AND a.object_id = r.id::text) AS audits,
      (SELECT count(*)::int FROM app.fee_charge_reversal v WHERE v.operation_id = o.id AND v.fee_charge_id = f.id) AS reversals,
      (SELECT array_agg(x.state) FROM app.refund x WHERE x.operation_id = o.id AND x.payment_id = f.payment_id) AS refunds,
      (SELECT bool_and(x.amount_minor = f.amount_minor) FROM app.refund x
        WHERE x.operation_id = o.id AND x.payment_id = f.payment_id) AS full_refund
    FROM app.luxchange_request r JOIN app.operation o ON o.id = r.closed_by_operation
    JOIN app.fee_charge f ON f.operation_id = r.operation_id WHERE r.id = $1`,
      [id],
    ),
  ).toEqual([
    {
      state: 'declined',
      closure_reason: 'declined',
      bookings: 0,
      transitions: 1,
      released: '200',
      commitments: ['released'],
      audits: 1,
      reversals: 1,
      refunds: ['pending'],
      full_refund: true,
    },
  ]);
  expect(await rows(`SELECT state FROM app.booking WHERE id = $1`, [capacity.bookingId])).toEqual([
    { state: 'confirmed' },
  ]);
  await expectInvariants();
});
