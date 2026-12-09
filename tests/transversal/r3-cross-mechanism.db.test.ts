import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createParameterHandlers } from '@/features/admin/parameters';
import { productionLuxplusFlow } from '@/features/booking/presentation/luxplus-production';
import { createAcceptRequestProductionHandler } from '@/features/luxchange';
import { productionDirectFlow } from '@/features/luxchange/presentation/direct-production';
import { addDays } from '../features/booking/booking-support';
import { activate } from '../features/booking/lifecycle-support';
import { publishLuxplusPolicy } from '../features/booking/luxplus-support';
import { adminRentalRunner, confirmInput } from '../features/booking/rental-confirm-support';
import {
  TEST_COMMISSION,
  offerRow,
  ownerOffer,
  publishCommission,
  publishRentalPolicy,
  rentalRunner,
} from '../features/booking/rental-offer-support';
import {
  creditsHarness,
  lotRow,
  originate,
  TEST_VALIDITY_MONTHS,
  type CreditsHarness,
  type CreditTitular,
} from '../features/credits/credits-support';
import { publishDirectPolicy } from '../features/luxchange/direct-support';
import { depositRunner, expectedCredits } from '../features/luxchange/luxchange-support';
import {
  feeFor,
  newRequester,
  pricedNights,
  requestFixture,
  sendRequest,
  type RequestFixture,
} from '../features/luxchange/request-support';
import { fundRequestCredits } from '../features/luxchange/w22-support';
import { staffRunner } from '../features/pricing/pricing-support';

/**
 * W26/E1 — provas transversais do R3 sobre PostgreSQL real, pelos commands e fluxos de produção já aprovados
 * (depósito W20, aceite W22, Direct W23, Luxplus W24, oferta e confirmação da locação W25). Nenhum mecanismo novo.
 * Plano: `docs/plan/w26-fechamento-r3.md` §3.1, §3.2 e §5.
 */

type Queryable = Pick<pg.Client | pg.Pool, 'query'>;

const source = { AUTH_MODE: 'test', COMMAND_MAX_ATTEMPTS: '3', COMMAND_LOCK_TIMEOUT_MS: '10000' };

/**
 * Benefícios econômicos ligados a uma noite, com a operação de origem. Só lê; não decide compatibilidade.
 * Operações da noite = as que abriram custódia ou ocupação nela. Natureza: `credits_originated` (lote originado),
 * `credits_consumed` (débito do saldo de quem compra, não é originação) ou o `kind` do settlement.
 * `party` = titular do lote ou beneficiário do settlement (`null` = Luxtory).
 */
interface NightBenefit {
  readonly command: string;
  readonly nature: string;
  readonly party: string | null;
  readonly amount: string;
}

async function nightBenefits(
  db: Queryable,
  homeId: string,
  night: string,
): Promise<NightBenefit[]> {
  const { rows } = await db.query<NightBenefit>(
    `WITH ops AS (
       SELECT opened_by_operation AS id FROM app.date_custody WHERE second_home_id = $1 AND stay_date = $2::date
       UNION
       SELECT opened_by_operation FROM app.date_occupancy WHERE second_home_id = $1 AND stay_date = $2::date
     ), benefits AS (
       SELECT l.origin_operation_id AS op, 'credits_originated' AS nature, l.party_id AS party,
              trim_scale(l.quantity)::text AS amount
         FROM app.credit_lot l WHERE l.origin_operation_id IN (SELECT id FROM ops)
       UNION ALL
       SELECT e.operation_id, 'credits_consumed', l.party_id, trim_scale(sum(e.quantity))::text
         FROM app.credit_entry e JOIN app.credit_lot l ON l.id = e.lot_id
        WHERE e.operation_id IN (SELECT id FROM ops) AND e.movement = 'consume'
        GROUP BY e.operation_id, l.party_id
       UNION ALL
       SELECT s.operation_id, s.kind, s.beneficiary_party_id, s.amount_minor::text
         FROM app.settlement s WHERE s.operation_id IN (SELECT id FROM ops)
     )
     SELECT o.command, b.nature, b.party::text AS party, b.amount
       FROM benefits b JOIN app.operation o ON o.id = b.op
      ORDER BY o.created_at, b.nature`,
    [homeId, night],
  );
  return rows;
}

/** Custódia ativa da noite, com a operação que a abriu. */
async function activeCustody(db: Queryable, homeId: string, night: string) {
  const { rows } = await db.query<{
    id: string;
    holder_kind: string;
    purpose: string | null;
    inventory_origin: string | null;
    authorization_ref: string | null;
    command: string;
  }>(
    `SELECT c.id, c.holder_kind, c.purpose, c.inventory_origin, c.authorization_ref, o.command
       FROM app.date_custody c JOIN app.operation o ON o.id = c.opened_by_operation
      WHERE c.second_home_id = $1 AND c.stay_date = $2::date AND c.closed_at IS NULL`,
    [homeId, night],
  );
  return rows[0] ?? null;
}

/** Ocupação ativa da noite: canal e custódia apontada. */
async function activeOccupancy(db: Queryable, homeId: string, night: string) {
  const { rows } = await db.query<{ channel: string; custody_id: string }>(
    `SELECT channel, custody_id FROM app.date_occupancy
      WHERE second_home_id = $1 AND stay_date = $2::date AND released_at IS NULL`,
    [homeId, night],
  );
  return rows[0] ?? null;
}

/** Tudo o que a party recebeu em qualquer operação: lotes originados e settlements a seu favor. */
async function receivedBy(db: Queryable, partyId: string) {
  const { rows } = await db.query<{ lots: string[] | null; settlements: string[] | null }>(
    `SELECT (SELECT array_agg(id::text ORDER BY id) FROM app.credit_lot WHERE party_id = $1) AS lots,
            (SELECT array_agg(id::text ORDER BY id) FROM app.settlement WHERE beneficiary_party_id = $1) AS settlements`,
    [partyId],
  );
  return rows[0]!;
}

type Outcome = { status: string; code?: string; result?: unknown };
function committed(outcome: Outcome) {
  if (outcome.status !== 'committed')
    throw new Error(`expected commit: ${JSON.stringify(outcome)}`);
  return outcome.result as { offer_id: string; second_home_id: string; booking_id: string };
}

describe('W26/E1 — R3: unicidade econômica e base registrada', () => {
  let c: CreditsHarness;
  let f: RequestFixture;
  let holder: CreditTitular;
  const pool = () => c.h.database.pool;

  beforeAll(async () => {
    c = await creditsHarness();
    f = await requestFixture(c);
    holder = f.holder;
    await activate(c.h, 'luxchange_deposit', 'luxplus', 'rental_external');
    await publishDirectPolicy(f);
    await publishLuxplusPolicy(f);
    await publishRentalPolicy(c);
    await publishCommission(c, TEST_COMMISSION);
    const discount = await staffRunner(c.h).as(
      { ...c.admin, role: 'admin' },
      createParameterHandlers().setParameter,
      {
        second_home_id: null,
        key: 'luxplus_discount_rate',
        value: '0',
        effective_from: null,
        effective_to: null,
        basis: 'Ata Luxtory W26 (teste)',
      },
    );
    if (discount.status !== 'committed') throw new Error(JSON.stringify(discount));
  }, 300_000);
  afterAll(async () => {
    await c?.h.close();
  });

  /** Depósito do detentor pelo command real da W20 (uma noite, Créditos = PRL × multiplicador). */
  function deposit(night: string, prl: bigint) {
    return depositRunner(
      f,
      holder,
    )({
      second_home_id: holder.homeId,
      nights: [night],
      expected_night_credits: [expectedCredits(prl)],
      expected_credits: expectedCredits(prl),
      expected_validity_months: TEST_VALIDITY_MONTHS,
    });
  }

  function period(buyer: CreditTitular, night: string) {
    return {
      party_id: buyer.partyId,
      second_home_id: holder.homeId,
      checkin: night,
      checkout: addDays(night, 1),
    };
  }

  const runtime = () => ({
    source,
    log: c.h.log,
    gateway: f.gateway,
    afterCommit: () => undefined,
    afterResponse: () => undefined,
  });

  /** Compra Luxplus pelo fluxo de produção da W24: prévia → pagamento (PSP fake) → confirmação explícita. */
  async function buyLuxplus(buyer: CreditTitular, night: string) {
    const flow = productionLuxplusFlow(
      c.h.db,
      { userId: buyer.userId, assurance: 'aal1' },
      runtime(),
    );
    const input = {
      party_id: buyer.partyId,
      review: await flow.quote(buyer.userId, period(buyer, night)),
    };
    const key = randomUUID();
    await flow.pay(buyer.userId, key, input);
    return { input, result: await flow.confirm(buyer.userId, key, input, randomUUID()) };
  }

  /** Direct pelo fluxo de produção da W23: prévia → Fee (PSP fake) → confirmação explícita. */
  async function buyDirect(buyer: CreditTitular, night: string) {
    const flow = productionDirectFlow(
      c.h.db,
      { userId: buyer.userId, assurance: 'aal1' },
      runtime(),
    );
    const input = {
      party_id: buyer.partyId,
      review: await flow.quote(buyer.userId, period(buyer, night)),
    };
    const key = randomUUID();
    await flow.pay(buyer.userId, key, input);
    return { input, result: await flow.confirm(buyer.userId, key, input, randomUUID()) };
  }

  async function offer(titular: CreditTitular, night: string) {
    return rentalRunner(c, titular).authorize(
      await ownerOffer(c, titular, night, addDays(night, 1)),
    );
  }

  const confirmRental = (o: { offer_id: string; second_home_id: string }) =>
    adminRentalRunner(c).confirm(confirmInput(o));

  // Apuração da locação de confirmInput (bruto 60.000, retido 6.664) com comissão 0,1875, HALF_UP (W25/D1).
  const RENTAL = { commission: '10001', titularNet: '43335' } as const;

  describe('[REQ-073] benefícios compatíveis e incompatíveis por etapa da cadeia (BR-270)', () => {
    it('[REQ-073][REQ-070] cessão → Luxplus: Créditos do depósito ao cedente e receita Luxplus da compra; nenhuma nova remuneração ao cedente', async () => {
      const [night] = await pricedNights(f, [7_000n]);
      const deposited = committed(await deposit(night!, 7_000n)) as unknown as { lot_id: string };
      const buyer = await newRequester(f);
      const cedente = await receivedBy(pool(), holder.partyId);

      const bought = await buyLuxplus(buyer, night!);
      expect(bought.result).toMatchObject({ state: 'confirmed' });

      // Originação na cessão + utilização posterior pela Luxtory: dois benefícios compatíveis, operações distintas.
      expect(await nightBenefits(pool(), holder.homeId, night!)).toEqual([
        {
          command: 'deposit_capacity',
          nature: 'credits_originated',
          party: holder.partyId,
          amount: expectedCredits(7_000n),
        },
        {
          command: 'buy_luxplus',
          nature: 'luxplus',
          party: null,
          amount: bought.input.review.amount_minor,
        },
      ]);
      // O lote do cedente segue intacto: a compra não consome, não reverte nem complementa seus Créditos.
      expect(await lotRow(pool(), deposited.lot_id)).toMatchObject({
        available: expectedCredits(7_000n),
        consumed: '0',
      });
      // Nem por outra operação: nenhum lote ou settlement novo a favor do cedente (BR-203, BR-245).
      expect(await receivedBy(pool(), holder.partyId)).toEqual(cedente);
    });

    it('[REQ-073] cessão → Direct: Créditos do depósito ao cedente; o Direct só consome Créditos do comprador e gera o Fee', async () => {
      const [night] = await pricedNights(f, [1_000n]);
      committed(await deposit(night!, 1_000n));
      const buyer = await newRequester(f);
      const lot = await originate(c, '200', { titular: buyer });
      const cedente = await receivedBy(pool(), holder.partyId);

      const bought = await buyDirect(buyer, night!);
      expect(bought.result).toMatchObject({ state: 'confirmed' });

      expect(await nightBenefits(pool(), holder.homeId, night!)).toEqual([
        {
          command: 'deposit_capacity',
          nature: 'credits_originated',
          party: holder.partyId,
          amount: expectedCredits(1_000n),
        },
        {
          command: 'create_direct',
          nature: 'credits_consumed',
          party: buyer.partyId,
          amount: expectedCredits(1_000n),
        },
        {
          command: 'create_direct',
          nature: 'luxchange_fee',
          party: null,
          amount: (await feeFor(f, 1_000n)).toString(),
        },
      ]);
      expect(await lotRow(pool(), lot)).toMatchObject({ available: '100', consumed: '100' });
      expect(await receivedBy(pool(), holder.partyId)).toEqual(cedente);
    });

    it('[REQ-073][REQ-042] locação × depósito: oferta é exposição (o depósito fecha a oferta); locação confirmada é compromisso (o depósito é recusado)', async () => {
      // Exposição → compromisso: a noite carrega só os Créditos da cessão.
      const [exposed, rented] = await pricedNights(f, [7_000n, 7_000n]);
      const open = committed(await offer(holder, exposed!));
      committed(await deposit(exposed!, 7_000n));
      expect(await offerRow(pool(), open.offer_id)).toMatchObject({
        state: 'closed',
        reason: 'capacity_unavailable',
      });
      expect(await confirmRental(open)).toMatchObject({
        status: 'rejected',
        code: 'ERR_CAPACITY_UNAVAILABLE',
      });
      expect(await nightBenefits(pool(), holder.homeId, exposed!)).toEqual([
        {
          command: 'deposit_capacity',
          nature: 'credits_originated',
          party: holder.partyId,
          amount: expectedCredits(7_000n),
        },
      ]);

      // Compromisso → cessão: a noite carrega só a locação (líquido do Titular + comissão do mesmo ato).
      const confirmed = committed(await offer(holder, rented!));
      committed(await confirmRental(confirmed));
      expect(await deposit(rented!, 7_000n)).toMatchObject({
        status: 'rejected',
        code: 'ERR_CAPACITY_UNAVAILABLE',
      });
      expect(await nightBenefits(pool(), holder.homeId, rented!)).toEqual([
        { command: 'confirm_rental', nature: 'rental', party: null, amount: RENTAL.commission },
        {
          command: 'confirm_rental',
          nature: 'titular_net',
          party: holder.partyId,
          amount: RENTAL.titularNet,
        },
      ]);
    });

    it('[REQ-073][REQ-042] locação × aceite: aceite cede a noite e fecha a oferta; locação confirmada encerra a Request e estorna seu Fee', async () => {
      async function pendingRequest() {
        const requester = await newRequester(f);
        const lotId = await fundRequestCredits(f, requester, '500');
        const [night] = await pricedNights(f, [5_000n]);
        const sent = await sendRequest(f, {
          requester,
          holder,
          nights: [night!],
          holds: [{ lotId, quantity: '500' }],
        });
        const open = committed(await offer(holder, night!));
        return { requester, night: night!, sent, open };
      }
      const accept = (requestId: string) =>
        rentalRunner(c, holder).run(createAcceptRequestProductionHandler(c.h.db), {
          request_id: requestId,
          party_id: holder.partyId,
          expected_credits: '500',
        });

      // Aceite primeiro: cessão com Créditos ao cedente, débito da Garantia do solicitante e Fee apurado.
      const a = await pendingRequest();
      committed(await accept(a.sent.requestId));
      expect(await confirmRental(a.open)).toMatchObject({
        status: 'rejected',
        code: 'ERR_CAPACITY_UNAVAILABLE',
      });
      expect(await nightBenefits(pool(), holder.homeId, a.night)).toEqual([
        {
          command: 'accept_request',
          nature: 'credits_consumed',
          party: a.requester.partyId,
          amount: '500',
        },
        {
          command: 'accept_request',
          nature: 'credits_originated',
          party: holder.partyId,
          amount: '500',
        },
        {
          command: 'accept_request',
          nature: 'luxchange_fee',
          party: null,
          amount: (await feeFor(f, 5_000n)).toString(),
        },
      ]);

      // Locação primeiro: a Request é encerrada; o aceite já não a encontra; o Fee dela é estornado, não apurado.
      const b = await pendingRequest();
      committed(await confirmRental(b.open));
      // Causa da recusa seguinte: a própria confirmação encerrou a Request por perda da capacidade (TECH-024).
      const closed = await pool().query(
        `SELECT r.state, r.closure_reason, o.command
           FROM app.luxchange_request r JOIN app.operation o ON o.id = r.closed_by_operation
          WHERE r.id = $1`,
        [b.sent.requestId],
      );
      expect(closed.rows).toEqual([
        {
          state: 'cancelled_pre_accept',
          closure_reason: 'capacity_unavailable',
          command: 'confirm_rental',
        },
      ]);
      expect(await accept(b.sent.requestId)).toMatchObject({
        status: 'rejected',
        code: 'ERR_STATE_TRANSITION',
      });
      expect(await nightBenefits(pool(), holder.homeId, b.night)).toEqual([
        { command: 'confirm_rental', nature: 'rental', party: null, amount: RENTAL.commission },
        {
          command: 'confirm_rental',
          nature: 'titular_net',
          party: holder.partyId,
          amount: RENTAL.titularNet,
        },
      ]);
      const { rows } = await pool().query(
        `SELECT (SELECT count(*)::int FROM app.fee_charge_reversal v WHERE v.fee_charge_id = f.id) AS reversals,
                (SELECT count(*)::int FROM app.settlement s WHERE s.fee_charge_id = f.id) AS settlements
           FROM app.fee_charge f JOIN app.luxchange_request r ON r.operation_id = f.operation_id
          WHERE r.id = $1`,
        [b.sent.requestId],
      );
      expect(rows).toEqual([{ reversals: 1, settlements: 0 }]);
    });
  });

  describe('[REQ-102] exposição e comercialização só com direito, autorização e base registrada (BR-375)', () => {
    it('[REQ-102] oferta e locação: sem holding na Second Home ou sem custódia própria, recusa; com base, oferta e locação apontam a custódia do Owner', async () => {
      const [base, ceded] = await pricedNights(f, [7_000n, 7_000n]);
      const stranger = await newRequester(f);

      // Sem direito: outra party com Membership vigente e termos aceitos, mas sem holding nesta Second Home.
      expect(
        await rentalRunner(c, stranger).authorize({
          ...(await ownerOffer(c, holder, base!, addDays(base!, 1))),
        }),
      ).toMatchObject({ status: 'rejected', code: 'ERR_PERMISSION' });
      // Sem base: mesma party, mesmos termos, noite gêmea cuja custódia já é do Inventário Luxtory.
      committed(await deposit(ceded!, 7_000n));
      expect(await offer(holder, ceded!)).toMatchObject({
        status: 'rejected',
        code: 'ERR_CAPACITY_UNAVAILABLE',
      });

      // Controle positivo: a mesma noite, pelo Owner, com a custódia `owner` registrada.
      const custody = await activeCustody(pool(), holder.homeId, base!);
      expect(custody).toMatchObject({ holder_kind: 'owner' });
      const open = committed(await offer(holder, base!));
      const { rows } = await pool().query<{ custody_id: string }>(
        'SELECT custody_id FROM app.rental_offer_night WHERE offer_id = $1',
        [open.offer_id],
      );
      expect(rows).toEqual([{ custody_id: custody!.id }]);
      committed(await confirmRental(open));
      expect(await activeOccupancy(pool(), holder.homeId, base!)).toEqual({
        channel: 'rental_external',
        custody_id: custody!.id,
      });
      expect(await activeCustody(pool(), holder.homeId, base!)).toMatchObject({ id: custody!.id });
    });

    it('[REQ-102] Inventário: Luxplus e Direct recusam a noite ainda do Owner; depois do depósito, a ocupação aponta a custódia aberta por ele', async () => {
      const [luxplusNight, directNight] = await pricedNights(f, [1_000n, 1_000n]);
      const buyer = await newRequester(f);
      await originate(c, '200', { titular: buyer });
      const owned = async (night: string) =>
        expect(await activeCustody(pool(), holder.homeId, night)).toMatchObject({
          holder_kind: 'owner',
        });

      // Sem base: noite em custódia `owner`, fora do Inventário Luxtory (nenhuma das origens do INV-3).
      await owned(luxplusNight!);
      await expect(buyLuxplus(buyer, luxplusNight!)).rejects.toMatchObject({
        code: 'ERR_CAPACITY_UNAVAILABLE',
      });
      await owned(directNight!);
      await expect(buyDirect(buyer, directNight!)).rejects.toMatchObject({
        code: 'ERR_CAPACITY_UNAVAILABLE',
      });

      // Controle positivo: só a base muda (depósito do Owner); mesmas noites, mesmo comprador, mesmos termos.
      for (const [night, buy, channel] of [
        [luxplusNight!, buyLuxplus, 'luxplus'],
        [directNight!, buyDirect, 'luxchange_direct'],
      ] as const) {
        committed(await deposit(night, 1_000n));
        const custody = await activeCustody(pool(), holder.homeId, night);
        expect(custody).toMatchObject({
          holder_kind: 'luxtory',
          purpose: 'inventory',
          command: 'deposit_capacity',
          authorization_ref: expect.any(String),
        });
        expect(custody!.inventory_origin).not.toBeNull();
        expect((await buy(buyer, night)).result).toMatchObject({ state: 'confirmed' });
        expect(await activeOccupancy(pool(), holder.homeId, night)).toEqual({
          channel,
          custody_id: custody!.id,
        });
      }
    });
  });

  it('[INV] as seis invariantes seguem vazias depois de todas as cadeias', async () => {
    const { rows } = await pool().query(
      `SELECT invariant FROM app.booking_invariant_breaches()
       UNION ALL SELECT invariant FROM app.billing_invariant_breaches()
       UNION ALL SELECT invariant FROM app.credit_invariant_breaches()
       UNION ALL SELECT invariant FROM app.luxchange_invariant_breaches()
       UNION ALL SELECT invariant FROM app.inventory_invariant_breaches()
       UNION ALL SELECT invariant FROM app.use_right_invariant_breaches()`,
    );
    expect(rows).toEqual([]);
  });
});
