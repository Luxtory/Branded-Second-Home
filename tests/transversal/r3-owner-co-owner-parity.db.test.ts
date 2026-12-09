import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createParameterHandlers } from '@/features/admin/parameters';
import { productionLuxplusFlow } from '@/features/booking/presentation/luxplus-production';
import { createAcceptRequestProductionHandler } from '@/features/luxchange';
import { productionDirectFlow } from '@/features/luxchange/presentation/direct-production';
import type { CommandOutcome } from '@/features/platform';
import { addDays } from '../features/booking/booking-support';
import { activate, bookNow } from '../features/booking/lifecycle-support';
import { publishLuxplusPolicy } from '../features/booking/luxplus-support';
import { adminRentalRunner, confirmInput } from '../features/booking/rental-confirm-support';
import {
  TEST_COMMISSION,
  acceptedTerms,
  ownerOffer,
  publishCommission,
  publishRentalPolicy,
  rentalRunner,
} from '../features/booking/rental-offer-support';
import {
  creditsHarness,
  originate,
  TEST_VALIDITY_MONTHS,
  type CreditsHarness,
  type CreditTitular,
} from '../features/credits/credits-support';
import { activateMembership } from '../features/identity/membership-support';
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
import { nightBenefits, type NightBenefit } from './night-benefits';

/**
 * W26/E2 — paridade econômica Owner × Co-Owner (REQ-103, BR-376, TECH-064) sobre PostgreSQL real, pelos commands e
 * fluxos de produção já aprovados. Entradas equivalentes (mesmo PRL, mesma política, mesmos parâmetros, mesmo bruto e
 * retido, mesmo Membership): o resultado econômico é igual; as diferenças expressas no `01` (origem da capacidade
 * elegível, Direito de Uso consumido) são afirmadas, não neutralizadas. Plano: `docs/plan/w26-fechamento-r3.md` §3.3.
 */

type Queryable = Pick<pg.Client | pg.Pool, 'query'>;

const source = { AUTH_MODE: 'test', COMMAND_MAX_ATTEMPTS: '3', COMMAND_LOCK_TIMEOUT_MS: '10000' };

function committed<R>(outcome: CommandOutcome<R>): { operationId: string; result: R } {
  if (outcome.status !== 'committed')
    throw new Error(`expected commit: ${JSON.stringify(outcome)}`);
  return { operationId: outcome.operationId, result: outcome.result };
}

/** Benefícios da noite com as parties trocadas pelo papel: o que se compara entre modalidades é o resultado. */
function byRole(
  benefits: readonly NightBenefit[],
  roles: Readonly<Record<string, string>>,
): NightBenefit[] {
  return benefits.map((b) => ({
    ...b,
    party: b.party === null ? null : (roles[b.party] ?? b.party),
  }));
}

/** Versões de política e de parâmetro congeladas no snapshot econômico da operação (as condições comerciais). */
async function snapshotTerms(db: Queryable, operationId: string) {
  const { rows } = await db.query<{ policies: string[] | null; parameters: string[] | null }>(
    `SELECT (SELECT array_agg(policy_id::text ORDER BY policy_id) FROM app.economic_snapshot_policy
              WHERE operation_id = $1) AS policies,
            (SELECT array_agg(parameter_key || '=' || parameter_id ORDER BY parameter_key)
               FROM app.economic_snapshot_parameter WHERE operation_id = $1) AS parameters`,
    [operationId],
  );
  const terms = rows[0]!;
  // Sem snapshot, a comparação entre modalidades seria vazia: falha cedo.
  if (terms.policies === null && terms.parameters === null)
    throw new Error(`operation ${operationId} has no economic snapshot`);
  return terms;
}

/** Custódia que a operação encerrou na noite: a origem da capacidade elegível (diferença expressa por modalidade). */
async function closedCustody(db: Queryable, operationId: string) {
  const { rows } = await db.query<{
    holder_kind: string;
    basis: string | null;
    stake_id: string | null;
  }>(`SELECT holder_kind, basis, stake_id FROM app.date_custody WHERE closed_by_operation = $1`, [
    operationId,
  ]);
  return rows;
}

/** Quantos lotes e settlements a party já recebeu, em qualquer operação. */
async function receivedCount(db: Queryable, partyId: string) {
  const { rows } = await db.query<{ lots: number; settlements: number }>(
    `SELECT (SELECT count(*)::int FROM app.credit_lot WHERE party_id = $1) AS lots,
            (SELECT count(*)::int FROM app.settlement WHERE beneficiary_party_id = $1) AS settlements`,
    [partyId],
  );
  return rows[0]!;
}

/** Movimentos do Direito de Uso da Ação (o dia cedido segue consumido: nenhuma restauração). */
async function stakeLedger(db: Queryable, stakeId: string) {
  const { rows } = await db.query<{ movement: string; n: number }>(
    `SELECT movement, count(*)::int AS n FROM app.use_right_ledger WHERE stake_id = $1
      GROUP BY movement ORDER BY movement`,
    [stakeId],
  );
  return rows;
}

/** Saldo do lote (sem identificadores nem instantes): o que se compara entre modalidades. */
async function balance(db: Queryable, lotId: string) {
  const { rows } = await db.query(
    `SELECT quantity::text, held::text, consumed::text, available::text FROM app.credit_lot WHERE id = $1`,
    [lotId],
  );
  return rows[0];
}

/** Reserva de uso próprio cedida pela operação (`cancelled` por `cession`). */
async function cededBooking(db: Queryable, bookingId: string) {
  const { rows } = await db.query<{ state: string; kind: string; operation_id: string }>(
    `SELECT b.state, t.kind, t.operation_id FROM app.booking b
       JOIN app.booking_state_transition t ON t.id = b.last_transition_id WHERE b.id = $1`,
    [bookingId],
  );
  return rows[0]!;
}

describe('W26/E2 — R3: paridade econômica Owner × Co-Owner', () => {
  let c: CreditsHarness;
  let f: RequestFixture;
  let owner: CreditTitular;
  const pool = () => c.h.database.pool;

  beforeAll(async () => {
    c = await creditsHarness();
    f = await requestFixture(c);
    owner = f.holder;
    await activate(
      c.h,
      'luxchange_deposit',
      'own_use_booking',
      'own_use_lifecycle',
      'luxplus',
      'rental_external',
    );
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

  /** Co-Owner numa Second Home própria de cada teste (saldo de Direito de Uso isolado), com o mesmo Membership. */
  async function coOwner(): Promise<CreditTitular> {
    const scenario = await c.h.coOwnerScenario();
    const titular = scenario.titulares[0]!;
    await activateMembership(c.h.database.appUrl, c.admin, titular.partyId);
    return { ...titular, homeId: scenario.homeId };
  }

  /** Reserva inteira de uma noite pelo command real de uso próprio (W12): a capacidade elegível do Co-Owner. */
  const reserve = (co: CreditTitular, night: string) =>
    bookNow(c.h, co, co.homeId, night, addDays(night, 1));

  function deposit(titular: CreditTitular, night: string, prl: bigint) {
    return depositRunner(
      f,
      titular,
    )({
      second_home_id: titular.homeId,
      nights: [night],
      expected_night_credits: [expectedCredits(prl)],
      expected_credits: expectedCredits(prl),
      expected_validity_months: TEST_VALIDITY_MONTHS,
    });
  }

  const runtime = () => ({
    source,
    log: c.h.log,
    gateway: f.gateway,
    afterCommit: () => undefined,
    afterResponse: () => undefined,
  });

  const period = (buyer: CreditTitular, night: string) => ({
    party_id: buyer.partyId,
    second_home_id: owner.homeId,
    checkin: night,
    checkout: addDays(night, 1),
  });

  /** Operação que abriu a reserva confirmada pelo fluxo de compra. */
  async function bookingOperation(bookingId: string) {
    const { rows } = await pool().query<{ id: string }>(
      'SELECT opened_by_operation AS id FROM app.booking WHERE id = $1',
      [bookingId],
    );
    return rows[0]!.id;
  }

  describe('[REQ-103] mesmas condições comerciais, mesmo resultado; diferenças expressas do 01 preservadas (BR-376)', () => {
    it('[REQ-103][TECH-064] depósito: mesmo PRL, multiplicador e validade → mesmos Créditos; Owner cede capacidade própria, Co-Owner a reserva com o dia consumido', async () => {
      const co = await coOwner();
      const [ownerNight] = await pricedNights(f, [7_000n]);
      const [coNight] = await pricedNights(f, [7_000n], co.homeId);
      const booking = await reserve(co, coNight!);
      const ledger = await stakeLedger(pool(), co.stakeId!);

      const o = committed(await deposit(owner, ownerNight!, 7_000n));
      const k = committed(await deposit(co, coNight!, 7_000n));

      // Mesmo resultado econômico: um lote de 700 Créditos ao cedente, com a mesma validade.
      const benefits = [
        {
          command: 'deposit_capacity',
          nature: 'credits_originated',
          party: 'cedente',
          amount: expectedCredits(7_000n),
        },
      ];
      expect(
        byRole(await nightBenefits(pool(), owner.homeId, ownerNight!), {
          [owner.partyId]: 'cedente',
        }),
      ).toEqual(benefits);
      expect(
        byRole(await nightBenefits(pool(), co.homeId, coNight!), { [co.partyId]: 'cedente' }),
      ).toEqual(benefits);
      const lot = async (id: string) =>
        (
          await pool().query(
            `SELECT trim_scale(quantity)::text AS quantity, origin_command,
                    age(expires_at, originated_at)::text AS validity
               FROM app.credit_lot WHERE id = $1`,
            [id],
          )
        ).rows[0];
      expect(await lot(k.result.lot_id)).toEqual(await lot(o.result.lot_id));
      expect(await snapshotTerms(pool(), k.operationId)).toEqual(
        await snapshotTerms(pool(), o.operationId),
      );

      // Diferença expressa (REQ-060, BR-151): origem da capacidade e Direito de Uso.
      expect(await closedCustody(pool(), o.operationId)).toEqual([
        { holder_kind: 'owner', basis: null, stake_id: null },
      ]);
      expect(o.result.ceded_bookings).toEqual([]);
      expect(await closedCustody(pool(), k.operationId)).toEqual([
        { holder_kind: 'use_right', basis: 'reserved_right', stake_id: co.stakeId },
      ]);
      expect(k.result.ceded_bookings).toEqual([booking]);
      expect(await cededBooking(pool(), booking)).toEqual({
        state: 'cancelled',
        kind: 'cession',
        operation_id: k.operationId,
      });
      expect(await stakeLedger(pool(), co.stakeId!)).toEqual(ledger);
      expect(ledger).toContainEqual({ movement: 'consume', n: 1 });
    });

    it('[REQ-103][TECH-064] aceite: mesma Request (PRL, Garantia, Fee) → mesmos Créditos ao cedente e mesmos débitos e Fee do solicitante; só a origem da custódia muda', async () => {
      const co = await coOwner();

      async function acceptAs(holder: CreditTitular, withBooking: boolean) {
        const requester = await newRequester(f);
        const lotId = await fundRequestCredits(f, requester, '500');
        const [night] = await pricedNights(f, [5_000n], holder.homeId);
        const booking = withBooking ? await reserve(holder, night!) : undefined;
        const ledger = withBooking ? await stakeLedger(pool(), holder.stakeId!) : null;
        const sent = await sendRequest(f, {
          requester,
          holder,
          nights: [night!],
          holderBookingId: booking,
          holds: [{ lotId, quantity: '500' }],
        });
        const before = await receivedCount(pool(), holder.partyId);
        const accepted = committed(
          await rentalRunner(c, holder).run(createAcceptRequestProductionHandler(c.h.db), {
            request_id: sent.requestId,
            party_id: holder.partyId,
            expected_credits: '500',
          }),
        );
        return {
          accepted,
          sent,
          booking,
          ledger: {
            atBooking: ledger,
            now: withBooking ? await stakeLedger(pool(), holder.stakeId!) : null,
          },
          lotId,
          gained: await receivedCount(pool(), holder.partyId).then((now) => ({
            lots: now.lots - before.lots,
            settlements: now.settlements - before.settlements,
          })),
          benefits: byRole(await nightBenefits(pool(), holder.homeId, night!), {
            [holder.partyId]: 'cedente',
            [requester.partyId]: 'solicitante',
          }),
        };
      }

      const o = await acceptAs(owner, false);
      const k = await acceptAs(co, true);

      const fee = (await feeFor(f, 5_000n)).toString();
      const benefits = [
        {
          command: 'accept_request',
          nature: 'credits_consumed',
          party: 'solicitante',
          amount: '500',
        },
        {
          command: 'accept_request',
          nature: 'credits_originated',
          party: 'cedente',
          amount: '500',
        },
        { command: 'accept_request', nature: 'luxchange_fee', party: null, amount: fee },
      ];
      expect(o.benefits).toEqual(benefits);
      expect(k.benefits).toEqual(benefits);
      // Nenhuma concessão adicional ao cedente, em qualquer operação: só o lote do aceite.
      expect(o.gained).toEqual({ lots: 1, settlements: 0 });
      expect(k.gained).toEqual({ lots: 1, settlements: 0 });
      expect(await balance(pool(), k.lotId)).toEqual(await balance(pool(), o.lotId));
      // Condições equivalentes: os termos da Request ficam no snapshot do envio, que o aceite lê (não grava outro).
      expect(await snapshotTerms(pool(), k.sent.operationId)).toEqual(
        await snapshotTerms(pool(), o.sent.operationId),
      );

      // Diferença expressa: a capacidade cedida vem da custódia `owner` ou da reserva da própria Ação.
      expect(await closedCustody(pool(), o.accepted.operationId)).toEqual([
        { holder_kind: 'owner', basis: null, stake_id: null },
      ]);
      expect(await closedCustody(pool(), k.accepted.operationId)).toEqual([
        { holder_kind: 'use_right', basis: 'reserved_right', stake_id: co.stakeId },
      ]);
      expect(await cededBooking(pool(), k.booking!)).toMatchObject({
        state: 'cancelled',
        kind: 'cession',
      });
      expect(k.ledger.now).toEqual(k.ledger.atBooking);
      expect(k.ledger.now).toContainEqual({ movement: 'consume', n: 1 });
    });

    it('[REQ-103][TECH-064] locação: mesmo bruto, retido e comissão → mesmos `titular_net` e `rental`; Co-Owner só com a reserva inteira, dia consumido, sem Créditos', async () => {
      const co = await coOwner();
      const [ownerNight] = f.freshNights(1);
      const [coNight] = f.freshNights(1);
      const booking = await reserve(co, coNight!);
      const ledger = await stakeLedger(pool(), co.stakeId!);

      async function rent(titular: CreditTitular, night: string, input: Record<string, unknown>) {
        const offer = committed(await rentalRunner(c, titular).authorize(input));
        const before = await receivedCount(pool(), titular.partyId);
        const confirmed = committed(await adminRentalRunner(c).confirm(confirmInput(offer.result)));
        const now = await receivedCount(pool(), titular.partyId);
        return {
          confirmed,
          gained: {
            lots: now.lots - before.lots,
            settlements: now.settlements - before.settlements,
          },
          benefits: byRole(await nightBenefits(pool(), titular.homeId, night), {
            [titular.partyId]: 'titular',
          }),
        };
      }

      const o = await rent(
        owner,
        ownerNight!,
        await ownerOffer(c, owner, ownerNight!, addDays(ownerNight!, 1)),
      );
      const k = await rent(co, coNight!, {
        second_home_id: co.homeId,
        checkin: coNight!,
        checkout: addDays(coNight!, 1),
        booking_id: booking,
        ...(await acceptedTerms(c)),
      });

      // Mesma apuração (BR-260): repasse 53.336, comissão 10.001 (HALF_UP), líquido 43.335.
      const amounts = { remittance_minor: '53336', commission_minor: '10001', net_minor: '43335' };
      expect(o.confirmed.result).toMatchObject(amounts);
      expect(k.confirmed.result).toMatchObject(amounts);
      const benefits = [
        { command: 'confirm_rental', nature: 'rental', party: null, amount: '10001' },
        { command: 'confirm_rental', nature: 'titular_net', party: 'titular', amount: '43335' },
      ];
      expect(o.benefits).toEqual(benefits);
      expect(k.benefits).toEqual(benefits);
      // Nenhuma originação de Créditos na locação, para nenhuma das modalidades (REQ-072).
      expect(o.gained).toEqual({ lots: 0, settlements: 1 });
      expect(k.gained).toEqual({ lots: 0, settlements: 1 });
      expect(await snapshotTerms(pool(), k.confirmed.operationId)).toEqual(
        await snapshotTerms(pool(), o.confirmed.operationId),
      );

      // Diferença expressa (REQ-071, D4): Owner aluga noite própria livre; Co-Owner, a reserva inteira da Ação.
      expect(await closedCustody(pool(), o.confirmed.operationId)).toEqual([]);
      expect(await cededBooking(pool(), booking)).toEqual({
        state: 'cancelled',
        kind: 'cession',
        operation_id: k.confirmed.operationId,
      });
      expect(await stakeLedger(pool(), co.stakeId!)).toEqual(ledger);
      expect(ledger).toContainEqual({ movement: 'consume', n: 1 });
    });

    it('[REQ-103][TECH-064] comprador Direct e Luxplus: Owner e Co-Owner no mesmo Membership pagam o mesmo preço e Fee e consomem os mesmos Créditos', async () => {
      const ownerBuyer = await newRequester(f);
      const coBuyer = await coOwner();
      const nights = await pricedNights(f, [1_000n, 1_000n, 1_000n, 1_000n]);
      for (const night of nights) committed(await deposit(owner, night, 1_000n));
      const lots = {
        [ownerBuyer.partyId]: await originate(c, '200', { titular: ownerBuyer }),
        [coBuyer.partyId]: await originate(c, '200', { titular: coBuyer }),
      };

      /** Fluxos de produção W23 e W24: prévia → pagamento no PSP fake → confirmação explícita. */
      async function direct(buyer: CreditTitular, night: string) {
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
        return {
          review: input.review,
          result: await flow.confirm(buyer.userId, key, input, randomUUID()),
        };
      }
      async function luxplus(buyer: CreditTitular, night: string) {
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
        return {
          review: input.review,
          result: await flow.confirm(buyer.userId, key, input, randomUUID()),
        };
      }

      /** Resultado econômico da compra visto pelo comprador, sem o que é da noite (datas e PRLs). */
      async function buy(
        purchase: typeof direct | typeof luxplus,
        buyer: CreditTitular,
        night: string,
      ) {
        const { review, result } = await purchase(buyer, night);
        if (result.state !== 'confirmed') throw new Error(`expected confirmed: ${result.state}`);
        const { checkin, checkout, prl_ids, ...revision } = review.revision;
        expect([checkin, checkout, prl_ids.length]).toEqual([night, addDays(night, 1), 1]);
        return {
          terms: { ...review, revision },
          snapshot: await snapshotTerms(pool(), await bookingOperation(result.booking_id)),
          lot: await balance(pool(), lots[buyer.partyId]!),
          benefits: byRole(await nightBenefits(pool(), owner.homeId, night), {
            [owner.partyId]: 'cedente',
            [buyer.partyId]: 'comprador',
          }),
        };
      }

      const cession = {
        command: 'deposit_capacity',
        nature: 'credits_originated',
        party: 'cedente',
        amount: '100',
      };
      const directOwner = await buy(direct, ownerBuyer, nights[0]!);
      const directCo = await buy(direct, coBuyer, nights[1]!);
      expect(directCo).toEqual(directOwner);
      expect(directOwner.benefits).toEqual([
        cession,
        { command: 'create_direct', nature: 'credits_consumed', party: 'comprador', amount: '100' },
        {
          command: 'create_direct',
          nature: 'luxchange_fee',
          party: null,
          amount: (await feeFor(f, 1_000n)).toString(),
        },
      ]);
      expect(directOwner.lot).toMatchObject({ available: '100', consumed: '100' });

      const luxplusOwner = await buy(luxplus, ownerBuyer, nights[2]!);
      const luxplusCo = await buy(luxplus, coBuyer, nights[3]!);
      expect(luxplusCo).toEqual(luxplusOwner);
      expect(luxplusOwner.benefits).toEqual([
        cession,
        { command: 'buy_luxplus', nature: 'luxplus', party: null, amount: '1000' },
      ]);
      // Luxplus é pago em dinheiro: o saldo de Créditos do comprador não muda.
      expect(luxplusOwner.lot).toMatchObject({ available: '100', consumed: '100' });
    });
  });

  it('[INV] as seis invariantes seguem vazias depois de todas as comparações', async () => {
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
