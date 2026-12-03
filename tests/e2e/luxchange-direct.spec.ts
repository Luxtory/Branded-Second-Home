import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test, type Page, type Response } from '@playwright/test';
import { withClient } from '../../scripts/lib/pg.mjs';
import { canonicalIntent } from '../../src/features/billing/domain/direct-intent';
import type { DirectReview } from '../../src/features/luxchange/application/direct-quote';
import {
  E2E_ACQUISITION_DATABASE_FILE,
  publishE2eRequestParameters,
  setE2eLuxchangeRequest,
  validateE2eAcquisitionDatabase,
} from '../support/e2e-acquisition-database.mjs';
import {
  addDays,
  civilToday,
  FLOW_TIMEOUT_MS,
  formalizedOwner,
  gate,
  job,
  MOBILE,
  post,
  titularFor,
} from './support/own-use';
import { collectConsoleErrors } from './support/ui';

// W23 E3 (REQ-065, REQ-096, REQ-097, ADR-0009): Titular real, PostgreSQL descartável, PSP fake.
const DIRECT = '/titular/luxchange/direct';
const ATTEMPT_API = '/v1/luxchange/direct';
const PAY_API = `${ATTEMPT_API}/fee-payment`;
const NOTIFICATION = 'Reserva Luxchange Direct confirmada';
const POLICY = {
  cancellation: [
    { min_notice_hours: 0, effects: { capacity: 'return_to_origin', credits: '0', fee: '0' } },
  ],
  no_show: { capacity: 'return_to_origin', credits: '0', fee: '0' },
  exception: { capacity: 'return_to_origin', credits: '1', fee: '1' },
};
const MOBILE_WIDTH = MOBILE.viewport.width;
const DESKTOP = { width: 1440, height: 900 };

type Period = {
  party_id: string;
  second_home_id: string;
  checkin: string;
  checkout: string;
};

function periodFor(party: string, home: string, checkin: string, checkout = addDays(checkin, 1)) {
  return { party_id: party, second_home_id: home, checkin, checkout };
}

function directPath(party: string, home: string) {
  return `${DIRECT}?${new URLSearchParams({ party, casa: home })}`;
}

function reviewPath(period: Period, key?: string) {
  const params = new URLSearchParams({
    party: period.party_id,
    casa: period.second_home_id,
    entrada: period.checkin,
    saida: period.checkout,
  });
  if (key !== undefined) params.set('tentativa', key);
  return `${DIRECT}/revisao?${params}`;
}

function disposableDatabase() {
  const config = JSON.parse(readFileSync(E2E_ACQUISITION_DATABASE_FILE, 'utf8')) as {
    ownerUrl?: string;
  };
  return validateE2eAcquisitionDatabase(config.ownerUrl);
}

// Simulate the provider losing a response before a reference was persisted. Keep billing triggers active.
async function seedPending(period: Period, review: DirectReview, key: string) {
  await withClient(disposableDatabase(), async (client) => {
    const { rows } = await client.query<{ user_id: string }>(
      `SELECT user_id FROM app.party_delegation
       WHERE party_id = $1 AND state = 'active' AND valid_until IS NULL`,
      [period.party_id],
    );
    expect(rows).toHaveLength(1);
    const userId = rows[0]!.user_id;
    const hash = createHash('sha256')
      .update(
        JSON.stringify([
          'luxchange_fee',
          period.party_id,
          review.fee_amount_minor,
          review.fee_currency,
          userId,
          key,
          canonicalIntent(review.revision),
        ]),
      )
      .digest('hex');
    await client.query(
      `INSERT INTO app.payment (id, payer_party_id, created_by_user_id, purpose, amount_minor,
        currency, provider, idempotency_key, request_hash, state, created_at, direct_intent)
       VALUES ($1, $2, $3, 'luxchange_fee', $4, 'BRL', 'fake', $5, $6, 'pending', now(), $7::jsonb)`,
      [randomUUID(), period.party_id, userId, review.fee_amount_minor, key, hash, review.revision],
    );
  });
}

async function paymentRows(key: string) {
  return withClient(disposableDatabase(), async (client) => {
    const { rows } = await client.query<{
      payment_state: string;
      provider_payment_id: string | null;
      refund_state: string | null;
      provider_refund_id: string | null;
    }>(
      `SELECT p.state AS payment_state, p.provider_payment_id, r.state AS refund_state,
              r.provider_refund_id
       FROM app.payment p LEFT JOIN app.refund r ON r.payment_id = p.id
       WHERE p.idempotency_key = $1`,
      [key],
    );
    return rows;
  });
}

async function directBookingRows(period: Period) {
  return withClient(disposableDatabase(), async (client) => {
    const { rows } = await client.query<{ id: string; state: string }>(
      `SELECT b.id, b.state FROM app.booking b
       WHERE b.party_id = $1 AND b.second_home_id = $2 AND b.channel = 'luxchange_direct'
         AND b.checkin_date = $3 AND b.checkout_date = $4`,
      [period.party_id, period.second_home_id, period.checkin, period.checkout],
    );
    return rows;
  });
}

async function publishPolicy(admin: Page) {
  await post(admin, '/v1/admin/policies', {
    mechanism: 'luxchange_direct',
    config: POLICY,
    effective_from: null,
    effective_to: null,
    basis: 'Ata sintética W23 E3',
  });
}

async function publishPrl(admin: Page, home: string, dates: string[], amount: string) {
  await post(admin, '/v1/admin/prl', {
    second_home_id: home,
    nights: dates.map((stay_date) => ({ stay_date, amount_minor: amount })),
    effective_from: null,
    basis: 'Ata sintética W23 E3',
  });
}

async function deposit(member: Page, party: string, home: string, nights: string[], units: number) {
  await post(member, '/v1/luxchange/deposits', {
    party_id: party,
    second_home_id: home,
    nights,
    expected_night_credits: nights.map(() => String(units)),
    expected_credits: String(units * nights.length),
    expected_validity_months: 24,
  });
}

// Replay a deposit made with enough notice, then restore the sealed check-in before opening Direct.
async function depositAlreadyInInventory(member: Page, party: string, home: string, night: string) {
  async function shiftCheckin(days: number) {
    await withClient(disposableDatabase(), async (client) => {
      await client.query('BEGIN');
      await client.query('SET LOCAL session_replication_role = replica');
      const updated = await client.query(
        `UPDATE app.second_home_date SET checkin_at = checkin_at + make_interval(days => $3::int)
         WHERE second_home_id = $1 AND stay_date = $2`,
        [home, night, days],
      );
      expect(updated.rowCount).toBe(1);
      await client.query('COMMIT');
    });
  }

  await shiftCheckin(14);
  try {
    await deposit(member, party, home, [night], 100);
  } finally {
    await shiftCheckin(-14);
  }
}

async function showDate(page: Page, date: string) {
  await expect(page.getByRole('heading', { name: 'Escolha suas datas' })).toBeVisible();
  const day = page.locator(`button[data-date="${date}"]`);
  for (let step = 0; step < 13 && (await day.count()) === 0; step += 1) {
    await page.getByRole('button', { name: 'Próximo mês' }).click();
  }
  await expect(day).toBeVisible();
  return day;
}

const fact = (page: Page, label: string) =>
  page
    .locator('.lx-booking__fact')
    .filter({ has: page.getByText(label, { exact: true }) })
    .locator('dd');

const walletBalance = (page: Page, label: string) =>
  page
    .locator('section[aria-labelledby="carteira-saldo"] .lx-evidence__item')
    .filter({ has: page.getByText(label, { exact: true }) })
    .locator('dd');

const attemptKey = (page: Page) => {
  const key = new URL(page.url()).searchParams.get('tentativa');
  expect(key).toMatch(/^[0-9a-f-]{36}$/);
  return key!;
};

function directResponse(page: Page, path: string): Promise<Response> {
  return page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === path && response.request().method() === 'POST',
  );
}

async function acceptAndPay(page: Page) {
  await page.getByRole('checkbox', { name: /Li e aceito a política comercial/ }).check();
  await page.getByRole('button', { name: 'Pagar Taxa de intercâmbio' }).tap();
}

async function pressPay(page: Page) {
  const response = directResponse(page, PAY_API);
  await acceptAndPay(page);
  return response;
}

async function expectRejectedRead(page: Page, path: string) {
  await page.goto(path);
  // Next may stream the shell before rendering its notFound boundary.
  await expect(page.getByText(/página não encontrada|404/i).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Confirmar reserva' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Pagar Taxa de intercâmbio' })).toHaveCount(0);
  await expect(page.getByText('Identificador da reserva', { exact: true })).toHaveCount(0);
}

test.describe('W23 E3 — Luxchange Direct', () => {
  test.use({ ...MOBILE, baseURL: 'http://127.0.0.1:3103' });

  test.beforeAll(async () => {
    await setE2eLuxchangeRequest(true);
    await publishE2eRequestParameters({
      credit_multiplier: 10,
      credit_validity_months: 24,
      luxchange_fee_rate: '0.12',
      luxchange_fee_minimum: 9876,
      request_deadline_hours: 24,
    });
  });

  test.afterAll(async () => {
    await setE2eLuxchangeRequest(false);
  });

  test('[REQ-065][REQ-096][REQ-097] revisão, pagamento, retomada, confirmação e recuperação da Fee', async ({
    page: admin,
    browser,
  }) => {
    test.setTimeout(FLOW_TIMEOUT_MS * 2);
    const suffix = randomUUID().slice(0, 6);
    const funding = await formalizedOwner(admin, `Second Home W23 Titular ${suffix}`);
    await admin.context().clearCookies();
    const targetLabel = `Second Home W23 Direct ${suffix}`;
    const target = await formalizedOwner(admin, targetLabel);
    await publishPolicy(admin);
    for (const party of [funding.acquirer, target.acquirer]) {
      await post(admin, `/v1/admin/parties/${party}/membership/activate`, {
        basis: 'Membership sintético W23 E3',
      });
    }

    const today = civilToday();
    const inventory = Array.from({ length: 16 }, (_, index) => addDays(today, 20 + index));
    const nearNight = addDays(today, 5);
    const exclusiveCheckout = addDays(inventory.at(-1)!, 1);
    const mixedCheckout = addDays(exclusiveCheckout, 1);
    const sourceNight = addDays(today, 45);
    await publishPrl(admin, target.home, [nearNight, ...inventory, exclusiveCheckout], '1000');
    await publishPrl(admin, funding.home, [sourceNight], '50000');
    const { titular: member, context: memberContext } = await titularFor(
      admin,
      browser,
      funding.acquirer,
    );
    const { titular: other, context: otherContext } = await titularFor(
      admin,
      browser,
      target.acquirer,
    );
    const errors = collectConsoleErrors(member);
    const first = periodFor(funding.acquirer, target.home, nearNight);
    const long = periodFor(funding.acquirer, target.home, inventory[0]!, exclusiveCheckout);
    const interrupted = periodFor(funding.acquirer, target.home, inventory[2]!);
    const contested = periodFor(funding.acquirer, target.home, inventory[3]!);
    try {
      await deposit(member, funding.acquirer, funding.home, [sourceNight], 5000);
      await deposit(other, target.acquirer, target.home, inventory, 100);
      await depositAlreadyInInventory(other, target.acquirer, target.home, nearNight);

      await test.step('calendário, período misto recusado e saída exclusiva em 16 noites', async () => {
        await member.goto('/titular');
        await member.getByRole('link', { name: 'Ver Luxchange Direct' }).tap();
        await member.getByRole('link', { name: targetLabel }).tap();
        await expect(member).toHaveURL((url) => url.searchParams.get('casa') === target.home);
        expect(member.viewportSize()?.width).toBe(MOBILE_WIDTH);
        await gate(member, errors, 'w23-01-direct-calendario');
        const start = await showDate(member, long.checkin);
        await expect(start).toHaveAttribute('aria-label', /Noite disponível/);
        await start.focus();
        await start.press('ArrowRight');
        const following = member.locator(`[data-date="${addDays(long.checkin, 1)}"]`);
        await expect(following).toBeFocused();
        await following.press('ArrowLeft');
        await expect(start).toBeFocused();
        await start.tap();
        await expect(
          member.getByText(/dia de saída não conta como noite de hospedagem/),
        ).toBeVisible();
        const end = await showDate(member, exclusiveCheckout);
        await expect(end).toHaveAttribute('aria-label', /Disponível apenas para saída/);
        await end.tap();
        await expect(end).toHaveAttribute('aria-label', /Data de saída selecionada/);
        await expect(end).toHaveAttribute('aria-pressed', 'true');
        await member.getByRole('link', { name: 'Revisar período' }).tap();
        await expect(fact(member, 'Noites')).toHaveText('16');
        await expect(fact(member, 'Créditos necessários')).toHaveText('1.600');

        await member.goto(reviewPath({ ...long, checkout: mixedCheckout }));
        await expect(
          member.getByText('Escolha um período composto apenas de noites disponíveis.'),
        ).toBeVisible();
        await expect(member.getByRole('button', { name: 'Pagar Taxa de intercâmbio' })).toHaveCount(
          0,
        );
      });

      let detail = '';
      await test.step('revisão de uma noite, termos atualizados e confirmação só após COMMIT', async () => {
        await member.goto(directPath(funding.acquirer, target.home));
        await (await showDate(member, first.checkin)).tap();
        await (await showDate(member, first.checkout)).tap();
        await member.getByRole('link', { name: 'Revisar período' }).tap();
        await expect(member.getByRole('heading', { name: 'Revise sua estadia' })).toBeVisible();
        await expect(fact(member, 'Noites')).toHaveText('1');
        await expect(fact(member, 'Créditos necessários')).toHaveText('100');
        await expect(fact(member, 'Saldo disponível')).toHaveText('5.000');
        await expect(fact(member, 'Créditos a consumir na confirmação')).toHaveText('100');
        await expect(fact(member, 'Taxa de intercâmbio')).toHaveText('R$ 98,76');
        await expect(member.locator('main')).not.toContainText('R$ 10,00');
        const policy = member.getByRole('checkbox', { name: /Li e aceito a política comercial/ });
        await expect(policy).not.toBeChecked();
        await expect(policy).toHaveAttribute('required', '');
        await gate(member, errors, 'w23-02-direct-revisao');

        // Nova versão econômica com os mesmos valores requer nova aceitação antes de chegar ao PSP.
        await publishPolicy(admin);
        const rejected = await pressPay(member);
        expect(await rejected.json()).toMatchObject({ code: 'ERR_DIRECT_TERMS_CHANGED' });
        const staleKey = attemptKey(member);
        expect(await paymentRows(staleKey)).toHaveLength(0);
        await member.getByRole('link', { name: 'Revisar condições atuais' }).tap();
        await expect(policy).not.toBeChecked();

        let lostKey: string | undefined;
        await member.route(
          `**${PAY_API}`,
          async (route) => {
            lostKey = route.request().headers()['idempotency-key'];
            await route.abort('connectionreset');
          },
          { times: 1 },
        );
        await acceptAndPay(member);
        await expect(
          member.getByRole('alert').filter({ hasText: 'A resposta não chegou.' }),
        ).toBeVisible();
        const interruptedKey = attemptKey(member);
        expect(interruptedKey).toBe(lostKey);
        expect(interruptedKey).not.toBe(staleKey);
        expect(await paymentRows(interruptedKey)).toHaveLength(0);
        await member.getByRole('link', { name: 'Consultar situação' }).tap();
        expect(attemptKey(member)).toBe(interruptedKey);
        expect(await paymentRows(interruptedKey)).toHaveLength(0);
        await expect(policy).not.toBeChecked();

        const paid = await pressPay(member);
        expect(await paid.json()).toMatchObject({ state: 'awaiting_confirmation' });
        const key = attemptKey(member);
        expect(key).toBe(interruptedKey);
        expect(paid.request().headers()['idempotency-key']).toBe(interruptedKey);
        await expect(member.getByText('Pagamento aprovado', { exact: true })).toBeVisible();
        await expect(member.getByText('Reserva confirmada', { exact: true })).toHaveCount(0);
        expect(await directBookingRows(first)).toHaveLength(0);

        await member.reload();
        expect(attemptKey(member)).toBe(key);
        await expect(member.getByText('Pagamento aprovado', { exact: true })).toBeVisible();
        expect(await paymentRows(key)).toHaveLength(1);
        const confirming = directResponse(member, ATTEMPT_API);
        await member.getByRole('button', { name: 'Confirmar reserva' }).tap();
        expect((await confirming).ok()).toBe(true);
        await expect(member.getByText('Reserva confirmada', { exact: true })).toBeVisible();
        const bookingId = await fact(member, 'Identificador da reserva').innerText();
        expect(await directBookingRows(first)).toEqual([{ id: bookingId, state: 'confirmed' }]);
        await expect(fact(member, 'Créditos consumidos')).toHaveText('100');
        await expect(fact(member, 'Taxa de intercâmbio')).toHaveText('R$ 98,76');
        detail = (await member
          .getByRole('link', { name: 'Ver detalhe da reserva' })
          .getAttribute('href'))!;
        expect(detail).toContain(`/titular/reservas/${bookingId}`);
        // Chrome registra o 409 esperado da revisão antiga e o reset provocado no POST pago.
        for (let index = errors.length - 1; index >= 0; index -= 1) {
          const error = errors[index]!;
          if (error.endsWith(PAY_API) && /409|ERR_CONNECTION_RESET/.test(error))
            errors.splice(index, 1);
        }
        await gate(member, errors, 'w23-03-direct-confirmado');
      });

      await test.step('Carteira, detalhe, notificações e isolamento de representação', async () => {
        await member.getByRole('link', { name: 'Ver na Carteira' }).tap();
        await expect(walletBalance(member, 'Disponível')).toHaveText('4.900 Créditos');
        await expect(walletBalance(member, 'Consumido')).toHaveText('100 Créditos');
        await member.goto('/titular/reservas');
        await member.locator(`a[href="${detail}"]`).click();
        await expect(member.getByText('Luxchange Direct', { exact: true })).toBeVisible();
        await expect(member.locator('main')).toContainText(targetLabel);
        await gate(member, errors, 'w23-04-direct-reserva');

        await job(admin, 'outbox');
        await job(admin, 'outbox');
        await member.goto('/titular/notificacoes');
        await expect(member.getByText(NOTIFICATION, { exact: true })).toHaveCount(1);
        await other.goto('/titular/notificacoes');
        await expect(other.getByText(NOTIFICATION, { exact: true })).toHaveCount(0);
        await expectRejectedRead(other, detail);
        await expectRejectedRead(other, directPath(funding.acquirer, target.home));
      });

      await test.step('pagamento pendente retomado com a mesma chave, a 1440 px', async () => {
        await member.setViewportSize(DESKTOP);
        const key = randomUUID();
        const preview = (await post(
          member,
          `${ATTEMPT_API}/preview`,
          interrupted,
        )) as unknown as DirectReview;
        await seedPending(interrupted, preview, key);
        const writes: string[] = [];
        const countWrites = (request: { url(): string; method(): string }) => {
          if (request.method() === 'POST' && request.url().includes(ATTEMPT_API))
            writes.push(request.url());
        };
        member.on('request', countWrites);
        try {
          await member.goto(DIRECT);
          await member.getByRole('link', { name: 'Consultar última tentativa' }).click();
          expect(attemptKey(member)).toBe(key);
          await expect(
            member.getByText('Pagamento em processamento', { exact: true }),
          ).toBeVisible();
          await member.getByRole('link', { name: 'Consultar situação' }).click();
          await expect(
            member.getByText('Pagamento em processamento', { exact: true }),
          ).toBeVisible();
          expect(attemptKey(member)).toBe(key);
          await expect(
            member.getByRole('button', { name: 'Pagar Taxa de intercâmbio' }),
          ).toHaveCount(0);
          await expect(member.getByRole('button', { name: 'Confirmar reserva' })).toHaveCount(0);
          await gate(member, errors, 'w23-05-direct-pendente');
          expect(writes).toEqual([]);
          expect(await paymentRows(key)).toEqual([
            {
              payment_state: 'pending',
              provider_payment_id: null,
              refund_state: null,
              provider_refund_id: null,
            },
          ]);
          await expectRejectedRead(other, reviewPath(interrupted, key));
          await expectRejectedRead(
            other,
            reviewPath({ ...interrupted, party_id: target.acquirer }, key),
          );
        } finally {
          member.off('request', countWrites);
        }
      });

      await test.step('capacidade perdida depois do pagamento e devolução comprovada pelo PSP fake', async () => {
        await member.goto(reviewPath(contested));
        expect(await (await pressPay(member)).json()).toMatchObject({
          state: 'awaiting_confirmation',
        });
        const key = attemptKey(member);
        const otherPeriod = { ...contested, party_id: target.acquirer };
        const review = (await post(
          other,
          `${ATTEMPT_API}/preview`,
          otherPeriod,
        )) as unknown as DirectReview;
        const headers = { origin: new URL(other.url()).origin, 'idempotency-key': randomUUID() };
        const data = { party_id: target.acquirer, review };
        const winningPayment = await other.request.post(PAY_API, { headers, data });
        expect(await winningPayment.json()).toMatchObject({ state: 'awaiting_confirmation' });
        const winningBooking = await other.request.post(ATTEMPT_API, { headers, data });
        expect(await winningBooking.json()).toMatchObject({ state: 'confirmed' });

        const recovery = directResponse(member, ATTEMPT_API);
        await member.getByRole('button', { name: 'Confirmar reserva' }).click();
        expect(await (await recovery).json()).toMatchObject({
          state: 'financial_recovery',
          recovery: 'requested',
        });
        await expect(
          member.getByText('Recuperação financeira solicitada', { exact: true }),
        ).toBeVisible();
        await expect(member.getByText('Reserva confirmada', { exact: true })).toHaveCount(0);
        await expect(member.getByText('Estorno concluído', { exact: true })).toHaveCount(0);
        expect(await directBookingRows(contested)).toHaveLength(0);
        expect(await directBookingRows(otherPeriod)).toHaveLength(1);
        await expect.poll(async () => (await paymentRows(key))[0]?.refund_state).toBe('succeeded');
        await member.getByRole('link', { name: 'Consultar situação' }).click();
        await expect(member.getByText('Estorno concluído', { exact: true })).toBeVisible();
        expect((await paymentRows(key))[0]).toMatchObject({
          provider_refund_id: expect.any(String),
        });
        await gate(member, errors, 'w23-06-direct-recuperado');
      });
    } finally {
      await memberContext.close();
      await otherContext.close();
    }
  });
});
