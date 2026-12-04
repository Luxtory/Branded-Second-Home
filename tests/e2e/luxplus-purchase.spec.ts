import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test, type Locator, type Page, type Response } from '@playwright/test';
import { withClient } from '../../scripts/lib/pg.mjs';
import {
  canonicalLuxplusIntent,
  type LuxplusIntent,
} from '../../src/features/billing/domain/luxplus-intent';
import type { LuxplusReview } from '../../src/features/booking/application/luxplus-quote';
import {
  E2E_ACQUISITION_DATABASE_FILE,
  publishE2eRequestParameters,
  setE2eLuxchangeRequest,
  setE2eLuxplus,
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

// W24 E3 (REQ-070, REQ-066, REQ-096, REQ-097, ADR-0009): Titular real, PostgreSQL descartável, PSP fake.
const LUXPLUS = '/titular/luxplus';
const CONFIRM_API = '/v1/luxplus/purchases';
const PAY_API = `${CONFIRM_API}/payment`;
const PREVIEW_API = `${CONFIRM_API}/preview`;
const NOTIFICATION = 'Reserva Luxplus confirmada';
const R = 'return_to_origin';
const POLICY = {
  cancellation: [{ min_notice_hours: 0, effects: { capacity: R, money: '0' } }],
  no_show: { capacity: R, money: '0' },
  exception: { capacity: R, money: '1' },
};
const MOBILE_WIDTH = MOBILE.viewport.width;
const DESKTOP = { width: 1440, height: 900 };

type Period = { party_id: string; second_home_id: string; checkin: string; checkout: string };

const periodFor = (
  party: string,
  home: string,
  checkin: string,
  checkout = addDays(checkin, 1),
) => ({
  party_id: party,
  second_home_id: home,
  checkin,
  checkout,
});

const startPath = (party: string, home?: string) =>
  `${LUXPLUS}?${new URLSearchParams({ party, ...(home === undefined ? {} : { casa: home }) })}`;

function reviewPath(period: Period, key?: string) {
  const params = new URLSearchParams({
    party: period.party_id,
    casa: period.second_home_id,
    entrada: period.checkin,
    saida: period.checkout,
  });
  if (key !== undefined) params.set('tentativa', key);
  return `${LUXPLUS}/revisao?${params}`;
}

function disposableDatabase() {
  const config = JSON.parse(readFileSync(E2E_ACQUISITION_DATABASE_FILE, 'utf8')) as {
    ownerUrl?: string;
  };
  return validateE2eAcquisitionDatabase(config.ownerUrl);
}

// Resposta do provedor perdida antes de existir referência: `pending` com a mesma intenção e o hash do Billing.
async function seedPending(period: Period, review: LuxplusReview, key: string) {
  await withClient(disposableDatabase(), async (client) => {
    const { rows } = await client.query<{ user_id: string }>(
      `SELECT user_id FROM app.party_delegation
       WHERE party_id = $1 AND state = 'active' AND valid_until IS NULL`,
      [period.party_id],
    );
    expect(rows).toHaveLength(1);
    const userId = rows[0]!.user_id;
    const intent = review.revision as LuxplusIntent;
    const hash = createHash('sha256')
      .update(
        JSON.stringify([
          'luxplus',
          period.party_id,
          review.amount_minor,
          review.currency,
          userId,
          key,
          canonicalLuxplusIntent(intent),
        ]),
      )
      .digest('hex');
    await client.query(
      `INSERT INTO app.payment (id, payer_party_id, created_by_user_id, purpose, amount_minor,
        currency, provider, idempotency_key, request_hash, state, created_at, luxplus_intent)
       VALUES ($1, $2, $3, 'luxplus', $4, 'BRL', 'fake', $5, $6, 'pending', now(), $7::jsonb)`,
      [randomUUID(), period.party_id, userId, review.amount_minor, key, hash, intent],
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

async function luxplusBookings(period: Period) {
  return withClient(disposableDatabase(), async (client) => {
    const { rows } = await client.query<{ id: string; state: string }>(
      `SELECT b.id, b.state FROM app.booking b
       WHERE b.party_id = $1 AND b.second_home_id = $2 AND b.channel = 'luxplus'
         AND b.checkin_date = $3 AND b.checkout_date = $4`,
      [period.party_id, period.second_home_id, period.checkin, period.checkout],
    );
    return rows;
  });
}

async function publishPrl(admin: Page, home: string, dates: string[], amount: string) {
  await post(admin, '/v1/admin/prl', {
    second_home_id: home,
    nights: dates.map((stay_date) => ({ stay_date, amount_minor: amount })),
    effective_from: null,
    basis: 'Ata sintética W24 E3',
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

/** Desconto global pela tela do Admin (W16; W24 E2: `0` aceito só nesta chave). */
async function openDiscountForm(admin: Page) {
  await admin.goto('/admin/parametros');
  const discount = admin.locator('section#luxplus_discount_rate');
  await discount.getByText('Publicar nova versão').tap();
  return discount;
}

async function reviewDiscount(discount: Locator, value: string) {
  await discount.getByLabel('Desconto (%)', { exact: true }).fill(value);
  await discount.getByLabel('Início da vigência (opcional)').fill('');
  await discount.getByLabel('Base registrada').fill('Ata sintética W24 E3');
  await discount.getByRole('button', { name: 'Revisar versão' }).tap();
}

async function publishDiscount(admin: Page, value: string, shown: string) {
  const discount = await openDiscountForm(admin);
  await reviewDiscount(discount, value);
  await expect(discount).toContainText('Revisão antes de confirmar');
  await discount.getByRole('button', { name: 'Confirmar publicação' }).tap();
  await expect(admin.getByRole('status')).toContainText('Versão publicada: Desconto do Luxplus');
  await expect(admin.locator('section#luxplus_discount_rate')).toContainText(shown);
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

const attemptKey = (page: Page) => {
  const key = new URL(page.url()).searchParams.get('tentativa');
  expect(key).toMatch(/^[0-9a-f-]{36}$/);
  return key!;
};

function apiResponse(page: Page, path: string): Promise<Response> {
  return page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === path && response.request().method() === 'POST',
  );
}

async function acceptAndPay(page: Page, amount: string) {
  await page.getByRole('checkbox', { name: /Li e aceito a política comercial/ }).check();
  await page.getByRole('button', { name: `Pagar ${amount}` }).tap();
}

async function pressPay(page: Page, amount: string) {
  const response = apiResponse(page, PAY_API);
  await acceptAndPay(page, amount);
  return response;
}

async function expectRejectedRead(page: Page, path: string) {
  await page.goto(path);
  // Next may stream the shell before rendering its notFound boundary.
  await expect(page.getByText(/página não encontrada|404/i).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Confirmar reserva' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Pagar / })).toHaveCount(0);
  await expect(page.getByText('Número da reserva', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Preço pago', { exact: true })).toHaveCount(0);
}

test.describe('W24 E3 — Luxplus', () => {
  test.use({ ...MOBILE, baseURL: 'http://127.0.0.1:3103' });

  test.beforeAll(async () => {
    await setE2eLuxchangeRequest(true);
    await setE2eLuxplus(true);
    await publishE2eRequestParameters({ credit_multiplier: 10, credit_validity_months: 24 });
  });

  test.afterAll(async () => {
    await setE2eLuxplus(false);
    await setE2eLuxchangeRequest(false);
  });

  test('[REQ-070][REQ-066][REQ-096][REQ-097] desconto no Admin, revisão, pagamento, retomada, confirmação, recibo e recuperação', async ({
    page: admin,
    browser,
  }) => {
    test.setTimeout(FLOW_TIMEOUT_MS * 2);
    const suffix = randomUUID().slice(0, 6);
    const funding = await formalizedOwner(admin, `Second Home W24 Titular ${suffix}`);
    await admin.context().clearCookies();
    const targetLabel = `Second Home W24 Luxplus ${suffix}`;
    const target = await formalizedOwner(admin, targetLabel);
    await post(admin, '/v1/admin/policies', {
      mechanism: 'luxplus',
      config: POLICY,
      effective_from: null,
      effective_to: null,
      basis: 'Ata sintética W24 E3',
    });
    for (const party of [funding.acquirer, target.acquirer]) {
      await post(admin, `/v1/admin/parties/${party}/membership/activate`, {
        basis: 'Membership sintético W24 E3',
      });
    }

    const today = civilToday();
    const inventory = Array.from({ length: 16 }, (_, index) => addDays(today, 20 + index));
    const exclusiveCheckout = addDays(inventory.at(-1)!, 1);
    const outside = addDays(today, 45);
    await publishPrl(admin, target.home, [...inventory, exclusiveCheckout, outside], '1000');
    const adminErrors = collectConsoleErrors(admin);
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
    const long = periodFor(funding.acquirer, target.home, inventory[0]!, exclusiveCheckout);
    const first = periodFor(funding.acquirer, target.home, inventory[5]!);
    const pending = periodFor(funding.acquirer, target.home, inventory[7]!);
    const contested = periodFor(funding.acquirer, target.home, inventory[9]!);
    try {
      await deposit(other, target.acquirer, target.home, inventory, 100);

      await test.step('Admin: desconto inválido recusado, zero explícito publicado, outras chaves preservadas', async () => {
        const discount = await openDiscountForm(admin);
        await expect(discount).toContainText('Ausente');
        for (const invalid of ['100', '-1', '12,34567', 'dez']) {
          await reviewDiscount(discount, invalid);
          await expect(
            discount.getByText('Informe um percentual de 0 a menos de 100 no formato indicado.'),
          ).toBeVisible();
          await expect(discount.getByRole('button', { name: 'Confirmar publicação' })).toHaveCount(
            0,
          );
        }
        await reviewDiscount(discount, '0');
        await expect(discount).toContainText('Revisão antes de confirmar');
        await discount.getByRole('button', { name: 'Confirmar publicação' }).tap();
        await expect(admin.getByRole('status')).toContainText(
          'Versão publicada: Desconto do Luxplus',
        );
        await expect(admin.locator('section#luxplus_discount_rate')).toContainText('0%');
        // O zero continua recusado nas demais chaves (BR-361).
        const fee = admin.locator('section#luxchange_fee_rate');
        await fee.getByText('Publicar nova versão').tap();
        await fee.getByLabel('Percentual (%)', { exact: true }).fill('0');
        await fee.getByLabel('Base registrada').fill('Ata sintética W24 E3');
        await fee.getByRole('button', { name: 'Revisar versão' }).tap();
        await expect(fee.getByText('Informe um valor positivo no formato indicado.')).toBeVisible();
        await expect(fee.getByRole('button', { name: 'Confirmar publicação' })).toHaveCount(0);
        expect(admin.viewportSize()?.width).toBe(MOBILE_WIDTH);
        await gate(admin, adminErrors, 'w24-01-luxplus-desconto-admin');
      });

      await test.step('calendário, 16 noites sem limite de 14, desconto zero e noite fora do Inventário', async () => {
        await member.goto('/titular');
        await member.getByRole('link', { name: 'Ver Luxplus' }).tap();
        await member.getByRole('link', { name: targetLabel }).tap();
        await expect(member).toHaveURL((url) => url.searchParams.get('casa') === target.home);
        expect(member.viewportSize()?.width).toBe(MOBILE_WIDTH);
        await gate(member, errors, 'w24-02-luxplus-calendario');
        const start = await showDate(member, long.checkin);
        await expect(start).toHaveAttribute('aria-label', /Noite disponível/);
        await start.focus();
        await start.press('ArrowRight');
        await expect(member.locator(`[data-date="${addDays(long.checkin, 1)}"]`)).toBeFocused();
        await start.tap();
        const end = await showDate(member, exclusiveCheckout);
        await expect(end).toHaveAttribute('aria-label', /Disponível apenas para saída/);
        await end.tap();
        await member.getByRole('link', { name: 'Revisar período' }).tap();
        await expect(member.getByRole('heading', { name: 'Revise sua estadia' })).toBeVisible();
        await expect(fact(member, 'Noites')).toHaveText('16');
        await expect(fact(member, 'PRL do período')).toHaveText('R$ 160,00');
        await expect(fact(member, 'Desconto Luxplus')).toHaveText('0%');
        await expect(fact(member, 'Valor economizado')).toHaveText('R$ 0,00');
        await expect(fact(member, 'Preço final')).toHaveText('R$ 160,00');
        await expect(member.locator('main')).not.toContainText('Créditos');
        const policy = member.getByRole('checkbox', { name: /Li e aceito a política comercial/ });
        await expect(policy).toHaveAttribute('required', '');
        await expect(member.getByRole('button', { name: 'Pagar R$ 160,00' })).toBeVisible();
        await gate(member, errors, 'w24-03-luxplus-revisao');

        await member.goto(reviewPath(periodFor(funding.acquirer, target.home, outside)));
        await expect(
          member.getByText(
            'Escolha um período composto apenas de noites disponíveis no Inventário Luxtory.',
          ),
        ).toBeVisible();
        await expect(member.getByRole('button', { name: /^Pagar / })).toHaveCount(0);
      });

      let detail = '';
      await test.step('nova versão do desconto exige nova revisão; resposta perdida; confirmação só após COMMIT', async () => {
        await member.goto(reviewPath(first));
        await expect(fact(member, 'Preço final')).toHaveText('R$ 10,00');
        await publishDiscount(admin, '12,55', '12,55%');
        const rejected = await pressPay(member, 'R$ 10,00');
        expect(await rejected.json()).toMatchObject({ code: 'ERR_LUXPLUS_TERMS_CHANGED' });
        const staleKey = attemptKey(member);
        expect(await paymentRows(staleKey)).toHaveLength(0);
        await member.getByRole('link', { name: 'Revisar condições atuais' }).tap();
        // HALF_UP só no total: R$ 10,00 × (1 − 12,55%) = R$ 8,745 → R$ 8,75.
        await expect(fact(member, 'Desconto Luxplus')).toHaveText('12,55%');
        await expect(fact(member, 'Valor economizado')).toHaveText('R$ 1,25');
        await expect(fact(member, 'Preço final')).toHaveText('R$ 8,75');
        const policy = member.getByRole('checkbox', { name: /Li e aceito a política comercial/ });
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
        await acceptAndPay(member, 'R$ 8,75');
        await expect(
          member.getByRole('alert').filter({ hasText: 'A resposta não chegou.' }),
        ).toBeVisible();
        const interruptedKey = attemptKey(member);
        expect(interruptedKey).toBe(lostKey);
        expect(interruptedKey).not.toBe(staleKey);
        expect(await paymentRows(interruptedKey)).toHaveLength(0);
        await member.getByRole('link', { name: 'Consultar situação' }).tap();
        expect(attemptKey(member)).toBe(interruptedKey);

        const paid = await pressPay(member, 'R$ 8,75');
        expect(await paid.json()).toMatchObject({ state: 'awaiting_confirmation' });
        const key = attemptKey(member);
        expect(key).toBe(interruptedKey);
        expect(paid.request().headers()['idempotency-key']).toBe(interruptedKey);
        const awaiting = member.getByText('Pagamento aprovado, aguardando confirmação', {
          exact: true,
        });
        await expect(awaiting).toBeVisible();
        await expect(member.getByText('Reserva confirmada', { exact: true })).toHaveCount(0);
        expect(await luxplusBookings(first)).toHaveLength(0);

        await member.reload();
        expect(attemptKey(member)).toBe(key);
        await expect(awaiting).toBeVisible();
        await expect(member.getByRole('button', { name: /^Pagar / })).toHaveCount(0);
        expect(await paymentRows(key)).toHaveLength(1);
        const confirming = apiResponse(member, CONFIRM_API);
        await member.getByRole('button', { name: 'Confirmar reserva' }).tap();
        expect((await confirming).ok()).toBe(true);
        await expect(member.getByText('Reserva confirmada', { exact: true })).toBeVisible();
        const bookingId = await fact(member, 'Número da reserva').innerText();
        expect(await luxplusBookings(first)).toEqual([{ id: bookingId, state: 'confirmed' }]);
        expect(await paymentRows(key)).toHaveLength(1);
        await expect(fact(member, 'Preço pago')).toHaveText('R$ 8,75');
        await expect(fact(member, 'Desconto aplicado')).toHaveText('12,55% · R$ 1,25');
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
        await gate(member, errors, 'w24-04-luxplus-confirmado');
      });

      await test.step('reserva no Booking, notificação única e isolamento entre parties', async () => {
        await member.goto('/titular/reservas');
        await member.locator(`a[href="${detail}"]`).click();
        await expect(member.getByText('Luxplus', { exact: true })).toBeVisible();
        await expect(member.locator('main')).toContainText(targetLabel);
        await expect(member.getByRole('heading', { name: 'Compra Luxplus' })).toBeVisible();
        await expect(fact(member, 'Preço pago')).toHaveText('R$ 8,75');
        await expect(fact(member, 'Desconto aplicado')).toHaveText('12,55% · R$ 1,25');
        await expect(member.getByRole('link', { name: /cancelamento/i })).toHaveCount(0);
        await gate(member, errors, 'w24-05-luxplus-reserva');

        await job(admin, 'outbox');
        await job(admin, 'outbox');
        await member.goto('/titular/notificacoes');
        await expect(member.getByText(NOTIFICATION, { exact: true })).toHaveCount(1);
        await job(admin, 'outbox');
        await member.reload();
        await expect(member.getByText(NOTIFICATION, { exact: true })).toHaveCount(1);
        await other.goto('/titular/notificacoes');
        await expect(other.getByText(NOTIFICATION, { exact: true })).toHaveCount(0);
        await expectRejectedRead(other, detail);
        await expectRejectedRead(other, startPath(funding.acquirer, target.home));
      });

      await test.step('pagamento pendente retomado com a mesma chave, sem nova cobrança, a 1440 px', async () => {
        await member.setViewportSize(DESKTOP);
        const key = randomUUID();
        const preview = (await post(member, PREVIEW_API, pending)) as unknown as LuxplusReview;
        await seedPending(pending, preview, key);
        const writes: string[] = [];
        const countWrites = (request: { url(): string; method(): string }) => {
          if (request.method() === 'POST' && request.url().includes(CONFIRM_API))
            writes.push(request.url());
        };
        member.on('request', countWrites);
        try {
          await member.goto(LUXPLUS);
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
          await expect(member.getByRole('button', { name: /^Pagar / })).toHaveCount(0);
          await expect(member.getByRole('button', { name: 'Confirmar reserva' })).toHaveCount(0);
          await gate(member, errors, 'w24-06-luxplus-pendente');
          expect(writes).toEqual([]);
          expect(await paymentRows(key)).toEqual([
            {
              payment_state: 'pending',
              provider_payment_id: null,
              refund_state: null,
              provider_refund_id: null,
            },
          ]);
          await expectRejectedRead(other, reviewPath(pending, key));
          await expectRejectedRead(
            other,
            reviewPath({ ...pending, party_id: target.acquirer }, key),
          );
        } finally {
          member.off('request', countWrites);
        }
      });

      await test.step('noite perdida depois do pagamento: recuperação e estorno só após o PSP', async () => {
        await member.goto(reviewPath(contested));
        expect(await (await pressPay(member, 'R$ 8,75')).json()).toMatchObject({
          state: 'awaiting_confirmation',
        });
        const key = attemptKey(member);
        const winner = { ...contested, party_id: target.acquirer };
        const review = (await post(other, PREVIEW_API, winner)) as unknown as LuxplusReview;
        const headers = { origin: new URL(other.url()).origin, 'idempotency-key': randomUUID() };
        const data = { party_id: target.acquirer, review };
        const winningPayment = await other.request.post(PAY_API, { headers, data });
        expect(await winningPayment.json()).toMatchObject({ state: 'awaiting_confirmation' });
        const winningBooking = await other.request.post(CONFIRM_API, { headers, data });
        expect(await winningBooking.json()).toMatchObject({ state: 'confirmed' });

        const recovery = apiResponse(member, CONFIRM_API);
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
        expect(await luxplusBookings(contested)).toHaveLength(0);
        expect(await luxplusBookings(winner)).toHaveLength(1);
        await expect.poll(async () => (await paymentRows(key))[0]?.refund_state).toBe('succeeded');
        await member.getByRole('link', { name: 'Consultar situação' }).click();
        await expect(member.getByText('Estorno concluído', { exact: true })).toBeVisible();
        await expect(member.getByText('Reserva confirmada', { exact: true })).toHaveCount(0);
        expect((await paymentRows(key))[0]).toMatchObject({
          provider_refund_id: expect.any(String),
        });
        await gate(member, errors, 'w24-07-luxplus-recuperado');
      });
    } finally {
      await memberContext.close();
      await otherContext.close();
    }
  });
});
