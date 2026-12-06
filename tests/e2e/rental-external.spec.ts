import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import {
  publishE2eRequestParameters,
  setE2eRentalExternal,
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

// W25/E3 (REQ-041, REQ-042, REQ-043, REQ-097, PD-009, ADR-0009): Titular e Admin reais, PostgreSQL descartável, valores
// sintéticos. A comissão de teste é arbitrária (nenhum valor real é publicado).
const RENTAL = '/titular/locacao';
const ADMIN_RENTALS = '/admin/locacoes';
const R = 'return_to_origin';
const POLICY = {
  cancellation: [{ min_notice_hours: 0, effects: { capacity: R, money: '0', remuneration: '1' } }],
  no_show: { capacity: R, money: '0', remuneration: '0.5' },
  exception: { capacity: R, money: '1', remuneration: '0' },
};
const DESKTOP = { width: 1440, height: 900 };

async function showDate(page: Page, date: string) {
  await expect(page.getByRole('heading', { name: 'Escolha suas datas' })).toBeVisible();
  const day = page.locator(`button[data-date="${date}"]`);
  for (let step = 0; step < 13 && (await day.count()) === 0; step += 1)
    await page.getByRole('button', { name: 'Próximo mês' }).click();
  await expect(day).toBeVisible();
  return day;
}

const fact = (page: Page, label: string) =>
  page
    .locator('.lx-booking__fact')
    .filter({ has: page.getByText(label, { exact: true }) })
    .locator('dd');

async function offerOwnerNights(page: Page, homeLabel: string, checkin: string, checkout: string) {
  await page.goto(RENTAL);
  await page.getByRole('link', { name: homeLabel }).tap();
  await (await showDate(page, checkin)).tap();
  await (await showDate(page, checkout)).tap();
  await page.getByRole('link', { name: 'Revisar período' }).tap();
  await expect(page.getByRole('heading', { level: 1, name: 'Revise a oferta' })).toBeVisible();
}

async function acceptAndOffer(page: Page) {
  await page.getByRole('checkbox', { name: /Li e aceito a política comercial/ }).check();
  await page.getByRole('checkbox', { name: /Li e aceito a comissão de 18,75%/ }).check();
  await page.getByRole('button', { name: 'Ofertar para locação externa' }).tap();
  await expect(page.getByRole('status')).toContainText('Oferta registrada.');
}

test.describe('W25/E3 — locação externa', () => {
  test.use(MOBILE);

  test.afterAll(async () => {
    await setE2eRentalExternal(false);
  });

  test('[REQ-041][REQ-042][REQ-043][REQ-097] K9 fechada sem anúncio; oferta Owner, isolamento, retirada, confirmação Admin com apuração do servidor e aviso', async ({
    page: admin,
    browser,
  }) => {
    test.setTimeout(FLOW_TIMEOUT_MS * 2);
    const suffix = randomUUID().slice(0, 6);
    const label = `Second Home W25 Locação ${suffix}`;
    const owner = await formalizedOwner(admin, label);
    await admin.context().clearCookies();
    const other = await formalizedOwner(admin, `Second Home W25 Outra ${suffix}`);
    await post(admin, '/v1/admin/policies', {
      mechanism: 'rental_external',
      config: POLICY,
      effective_from: null,
      effective_to: null,
      basis: 'Ata sintética W25 E3',
    });
    await publishE2eRequestParameters({ rental_commission_rate: '0.1875' });
    for (const party of [owner.acquirer, other.acquirer])
      await post(admin, `/v1/admin/parties/${party}/membership/activate`, {
        basis: 'Membership sintético W25 E3',
      });
    const adminErrors = collectConsoleErrors(admin);
    const { titular, context } = await titularFor(admin, browser, owner.acquirer);
    const { titular: intruder, context: intruderContext } = await titularFor(
      admin,
      browser,
      other.acquirer,
    );
    const errors = collectConsoleErrors(titular);
    const today = civilToday();
    const checkin = addDays(today, 20);
    const checkout = addDays(today, 22);
    const withdrawIn = addDays(today, 30);
    try {
      await test.step('K9 fechada: nada anunciado na Área do Titular; a rota informa indisponível', async () => {
        await setE2eRentalExternal(false);
        await titular.goto('/titular');
        await expect(titular.getByRole('heading', { name: 'Locação externa' })).toHaveCount(0);
        await titular.goto(RENTAL);
        await expect(
          titular.getByText('A locação externa está indisponível no momento.'),
        ).toBeVisible();
        await expect(titular.getByRole('link', { name: label })).toHaveCount(0);
        await setE2eRentalExternal(true);
      });

      await test.step('Titular: calendário Owner, revisão com política e comissão vigentes, oferta', async () => {
        await titular.goto('/titular');
        await titular.getByRole('link', { name: 'Ver locação externa' }).tap();
        await expect(
          titular.getByRole('heading', { level: 1, name: 'Locação externa' }),
        ).toBeVisible();
        await expect(titular.getByText('Nenhuma oferta registrada.')).toBeVisible();
        await gate(titular, errors, 'w25-01-locacao-inicio');
        await offerOwnerNights(titular, label, checkin, checkout);
        await expect(fact(titular, 'Noites')).toHaveText('2');
        await expect(titular.getByText('18,75% sobre o valor repassado pelo canal')).toBeVisible();
        await gate(titular, errors, 'w25-02-locacao-revisao');
        // Sem os aceites a oferta não sai (validação do navegador e da action).
        await titular.getByRole('button', { name: 'Ofertar para locação externa' }).tap();
        await expect(titular).toHaveURL(/\/titular\/locacao\/revisao/);
        await acceptAndOffer(titular);
        const offers = titular.getByRole('list', { name: 'Suas ofertas' });
        await expect(offers).toContainText(label);
        await expect(offers).toContainText('Ofertada');
        await gate(titular, errors, 'w25-03-locacao-ofertada');
      });

      await test.step('isolamento: outra pessoa representada não lê as ofertas nem a revisão', async () => {
        const party = owner.acquirer;
        await intruder.goto(`${RENTAL}?party=${party}`);
        await expect(intruder.getByText(/página não encontrada|404/i).first()).toBeVisible();
        await expect(intruder.getByText(label)).toHaveCount(0);
        await intruder.goto(
          `${RENTAL}/revisao?${new URLSearchParams({ party, casa: owner.home, entrada: checkin, saida: checkout })}`,
        );
        await expect(intruder.getByText(/página não encontrada|404/i).first()).toBeVisible();
        await expect(
          intruder.getByRole('button', { name: 'Ofertar para locação externa' }),
        ).toHaveCount(0);
      });

      await test.step('Titular: retirada com retorno claro', async () => {
        await offerOwnerNights(titular, label, withdrawIn, addDays(withdrawIn, 1));
        await acceptAndOffer(titular);
        const item = titular.locator('.lx-record-list__item').filter({ hasText: '1 noite' });
        await item.getByRole('button', { name: 'Retirar oferta' }).tap();
        await expect(titular.getByRole('status')).toContainText('Oferta retirada.');
        await expect(
          titular.locator('.lx-record-list__item').filter({ hasText: '1 noite' }),
        ).toContainText('Retirada · Retirada por você.');
      });

      await test.step('Admin: lista segura, recusa por campo e confirmação com apuração do servidor', async () => {
        await admin.goto(ADMIN_RENTALS);
        await expect(
          admin.getByRole('heading', { level: 1, name: 'Locações externas' }),
        ).toBeVisible();
        const list = admin.getByRole('list', { name: 'Ofertas abertas' });
        await expect(list).toContainText(`${label} · Owner`);
        await gate(admin, adminErrors, 'w25-04-locacoes-admin');
        await list.getByRole('link', { name: `${label} · Owner` }).tap();
        const form = admin.getByRole('form', { name: 'Confirmar locação' });
        await form.getByLabel('Código do canal').fill('Canal Teste');
        await form.getByLabel('Referência da reserva no canal').fill('locatario@example.com');
        await form.getByLabel('Base registrada').fill('Extrato sintético W25 E3');
        await form.getByLabel('Total pago ao canal (R$)').fill('600,00');
        await form.getByLabel('Valor retido pelo canal (R$)').fill('600,00');
        await form.getByRole('button', { name: 'Confirmar locação' }).tap();
        await expect(form.getByRole('alert')).toContainText('Revise os campos destacados.');
        await expect(admin.getByText('Informe um código de canal válido.')).toBeVisible();
        await expect(
          admin.getByText('Informe uma referência válida, sem dado pessoal.'),
        ).toBeVisible();
        await expect(
          admin.getByText('Informe um valor menor que o total, com até duas casas decimais.'),
        ).toBeVisible();
        await gate(admin, adminErrors, 'w25-05-locacao-confirmacao-recusa');
        await form.getByLabel('Código do canal').fill('canal-teste');
        await form.getByLabel('Referência da reserva no canal').fill(`W25-E3-${suffix}`);
        await form.getByLabel('Valor retido pelo canal (R$)').fill('66,64');
        await form.getByRole('button', { name: 'Confirmar locação' }).tap();
        await expect(admin.getByRole('status')).toContainText('Locação confirmada.');
        // Repasse 533,36; × 18,75% = 100,005 → HALF_UP 100,01; líquido 433,35 (apurado e gravado pelo servidor).
        await expect(fact(admin, 'Total pago ao canal')).toHaveText('R$ 600,00');
        await expect(fact(admin, 'Retido pelo canal')).toHaveText('R$ 66,64');
        await expect(fact(admin, 'Valor repassado')).toHaveText('R$ 533,36');
        await expect(fact(admin, 'Comissão da Luxtory')).toHaveText('R$ 100,01');
        await expect(fact(admin, 'Valor do Titular')).toHaveText('R$ 433,35');
        await expect(admin.getByRole('form', { name: 'Confirmar locação' })).toHaveCount(0);
        await gate(admin, adminErrors, 'w25-06-locacao-confirmada-admin');
        await admin.setViewportSize(DESKTOP);
        await gate(admin, adminErrors, 'w25-07-locacao-confirmada-admin-desktop');
        await admin.goto(ADMIN_RENTALS);
        await expect(admin.getByText(label)).toHaveCount(0);
      });

      await test.step('Titular: estado confirmado e aviso depois do COMMIT', async () => {
        await job(admin, 'outbox');
        await titular.goto(RENTAL);
        await expect(titular.getByRole('list', { name: 'Suas ofertas' })).toContainText(
          'Locação confirmada · Locação confirmada pela Luxtory.',
        );
        await titular.goto('/titular/notificacoes');
        await expect(titular.getByText('Locação externa confirmada').first()).toBeVisible();
        await gate(titular, errors, 'w25-08-locacao-aviso');
        await titular.setViewportSize(DESKTOP);
        await titular.goto(RENTAL);
        await gate(titular, errors, 'w25-09-locacao-desktop');
      });
    } finally {
      await context.close();
      await intruderContext.close();
    }
  });
});
