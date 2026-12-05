import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  listRentalOffers,
  rentalOfferTerms,
} from '@/features/booking/presentation/rental-offer-read';
import { createAcceptRequestProductionHandler } from '@/features/luxchange';
import { CapabilityNotActivatedError, withUserRead } from '@/features/platform';
import { activateMembership } from '../identity/membership-support';
import { addDays, bookableStart } from './booking-support';
import { activate, bookNow, cancellationTerms, connect, deactivate } from './lifecycle-support';
import { lifecycleRunner } from './own-use-lifecycle-support';
import {
  creditsHarness,
  reactivate,
  suspend,
  TEST_VALIDITY_MONTHS,
  type CreditsHarness,
  type CreditTitular,
} from '../credits/credits-support';
import { depositRunner, expectedCredits } from '../luxchange/luxchange-support';
import {
  newRequester,
  pricedNights,
  publishNights,
  requestFixture,
  sendRequest,
  type RequestFixture,
} from '../luxchange/request-support';
import { fundRequestCredits } from '../luxchange/w22-support';
import {
  TEST_COMMISSION,
  acceptedTerms,
  capacityFacts,
  invariantBreaches,
  offerRow,
  ownerOffer,
  publishCommission,
  publishRentalPolicy,
  rentalRunner,
} from './rental-offer-support';

type Outcome = Awaited<ReturnType<ReturnType<typeof rentalRunner>['authorize']>>;
const committed = (outcome: Outcome) => {
  if (outcome.status !== 'committed') throw new Error(`expected commit: ${outcome.code}`);
  return outcome.result as Record<string, string>;
};

/**
 * W25/E1 — `authorize_rental` e `withdraw_rental_offer` pelo executor real (TECH-054), com o guard do Titular, a
 * verificação de Membership e os privilégios do `luxtory_app`, sobre PostgreSQL descartável (REQ-041, REQ-042, REQ-071,
 * PD-009; TECH-023, TECH-024 `03` v3.21, TECH-051, TECH-053; plano W25 D3–D5). Os atos incompatíveis (uso próprio W12,
 * cancelamento W13, depósito W20, aceite W22, Membership) rodam pelos commands e fixtures existentes, sem alteração.
 */
describe('W25/E1 — oferta de locação externa (REQ-041, REQ-042, TECH-024)', () => {
  let c: CreditsHarness;
  let f: RequestFixture;
  let owner: CreditTitular;
  let co: CreditTitular;
  let other: CreditTitular;
  const pool = () => c.h.database.pool;

  beforeAll(async () => {
    c = await creditsHarness();
    f = await requestFixture(c);
    owner = c.titular;
    other = f.holder;
    await activate(
      c.h,
      'luxchange_deposit',
      'own_use_booking',
      'own_use_lifecycle',
      'rental_external',
    );
    await publishRentalPolicy(c);
    await publishCommission(c, TEST_COMMISSION);
    const scenario = await c.h.coOwnerScenario();
    const first = scenario.titulares[0]!;
    await activateMembership(c.h.database.appUrl, c.admin, first.partyId);
    co = { ...first, homeId: scenario.homeId };
  }, 300_000);
  afterAll(async () => {
    await c?.h.close();
  });

  it('[REQ-041][TECH-024] Owner: noites livres ofertadas sem alterar custódia, ocupação, reserva, Direito de Uso, Créditos ou settlement', async () => {
    const nights = f.freshNights(3);
    const before = await capacityFacts(pool());
    const outcome = await rentalRunner(c, owner).authorize(
      await ownerOffer(c, owner, nights[0]!, addDays(nights[2]!, 1)),
    );
    const result = committed(outcome);
    expect(result).toMatchObject({
      state: 'open',
      second_home_id: owner.homeId,
      checkin: nights[0],
      checkout: addDays(nights[2]!, 1),
      booking_id: null,
      commission_rate: TEST_COMMISSION,
    });
    expect(await capacityFacts(pool())).toEqual(before);
    expect(await offerRow(pool(), result.offer_id!)).toEqual({
      recorded_state: 'open',
      closure_reason: null,
      state: 'open',
      reason: null,
    });
    const { rows } = await pool().query<{ n: number }>(
      'SELECT count(*)::int AS n FROM app.rental_offer_night WHERE offer_id = $1',
      [result.offer_id],
    );
    expect(rows[0]!.n).toBe(3);

    // Retirada: estado decidido pelo banco, sem efeito; repetir com outra chave → ERR_STATE_TRANSITION.
    const withdrawn = await rentalRunner(c, owner).withdraw(result.offer_id!);
    expect(withdrawn).toMatchObject({
      status: 'committed',
      result: { offer_id: result.offer_id, state: 'withdrawn', reason: 'withdrawn' },
    });
    expect(await capacityFacts(pool())).toEqual(before);
    expect(await rentalRunner(c, owner).withdraw(result.offer_id!)).toMatchObject({
      status: 'rejected',
      code: 'ERR_STATE_TRANSITION',
    });
  });

  it('[REQ-041][D4] Owner inelegível: noite com reserva de uso próprio, Co-Owner informada, termos divergentes', async () => {
    const [night] = f.freshNights(1);
    await bookNow(c.h, owner, owner.homeId, night!, addDays(night!, 1));
    const terms = await acceptedTerms(c);
    const base = { second_home_id: owner.homeId, checkin: night!, checkout: addDays(night!, 1) };
    const runner = rentalRunner(c, owner);
    expect(await runner.authorize({ ...base, ...terms })).toMatchObject({
      status: 'rejected',
      code: 'ERR_CAPACITY_UNAVAILABLE',
    });
    const [free] = f.freshNights(1);
    const freeBase = { second_home_id: owner.homeId, checkin: free!, checkout: addDays(free!, 1) };
    expect(
      await runner.authorize({ ...freeBase, ...terms, booking_id: randomUUID() }),
    ).toMatchObject({ status: 'rejected', code: 'ERR_CAPACITY_UNAVAILABLE' });
    expect(
      await runner.authorize({ ...freeBase, ...terms, policy_id: randomUUID() }),
    ).toMatchObject({ status: 'rejected', code: 'ERR_RENTAL_TERMS_CHANGED' });
    expect(
      await runner.authorize({ ...freeBase, ...terms, commission_rate_parameter_id: randomUUID() }),
    ).toMatchObject({ status: 'rejected', code: 'ERR_RENTAL_TERMS_CHANGED' });
    // Party sem holding na Second Home → ERR_PERMISSION (guard e transação).
    expect(await rentalRunner(c, other).authorize({ ...freeBase, ...terms })).toMatchObject({
      status: 'rejected',
      code: 'ERR_PERMISSION',
    });
  });

  it('[REQ-071][D4] Co-Owner: só a reserva inteira, confirmada, da própria Ação; parcial ou sem reserva → recusa', async () => {
    const checkin = f.freshNights(3)[0]!;
    const bookingId = await bookNow(c.h, co, co.homeId, checkin, addDays(checkin, 3));
    const terms = await acceptedTerms(c);
    const runner = rentalRunner(c, co);
    const base = { second_home_id: co.homeId, ...terms };
    expect(
      await runner.authorize({
        ...base,
        checkin,
        checkout: addDays(checkin, 2),
        booking_id: bookingId,
      }),
    ).toMatchObject({ status: 'rejected', code: 'ERR_CAPACITY_UNAVAILABLE' });
    expect(
      await runner.authorize({ ...base, checkin, checkout: addDays(checkin, 3) }),
    ).toMatchObject({ status: 'rejected', code: 'ERR_CAPACITY_UNAVAILABLE' });
    const before = await capacityFacts(pool());
    const result = committed(
      await runner.authorize({
        ...base,
        checkin,
        checkout: addDays(checkin, 3),
        booking_id: bookingId,
      }),
    );
    expect(result).toMatchObject({ state: 'open', booking_id: bookingId });
    // A reserva segue confirmada e a custódia `reserved_right` intacta: a oferta não cede nada.
    expect(await capacityFacts(pool())).toEqual(before);
    const { rows } = await pool().query<{ state: string }>(
      'SELECT state FROM app.booking WHERE id=$1',
      [bookingId],
    );
    expect(rows[0]!.state).toBe('confirmed');
  });

  it('[TECH-024][D5-a] cancelamento Co-Owner nunca é recusado e fecha a oferta no commit (estado derivado)', async () => {
    const checkin = f.freshNights(2)[0]!;
    const bookingId = await bookNow(c.h, co, co.homeId, checkin, addDays(checkin, 2));
    const offer = committed(
      await rentalRunner(c, co).authorize({
        second_home_id: co.homeId,
        checkin,
        checkout: addDays(checkin, 2),
        booking_id: bookingId,
        ...(await acceptedTerms(c)),
      }),
    );
    const terms = await cancellationTerms(pool(), bookingId);
    const lifecycle = lifecycleRunner(c.h);
    const cancelled = await lifecycle.asTitular(co, lifecycle.handlers.cancelOwnUseBooking, {
      second_home_id: co.homeId,
      booking_id: bookingId,
      expected_cancellation_class: terms.cancellationClass,
      expected_first_affected_date: terms.firstAffectedDate,
    });
    expect(cancelled.status).toBe('committed');
    expect(await offerRow(pool(), offer.offer_id!)).toEqual({
      recorded_state: 'open',
      closure_reason: null,
      state: 'closed',
      reason: 'capacity_unavailable',
    });
    expect(await rentalRunner(c, co).withdraw(offer.offer_id!)).toMatchObject({
      status: 'committed',
      result: { state: 'closed', reason: 'capacity_unavailable' },
    });
    const { rows } = await pool().query<{ evidence_kind: string }>(
      'SELECT evidence_kind FROM app.rental_offer_transition WHERE offer_id=$1',
      [offer.offer_id],
    );
    // O cancelamento devolve a custódia `reserved_right` e registra a transição da reserva; a custódia vem primeiro na
    // ordem fixa do predicado.
    expect(rows[0]!.evidence_kind).toBe('custody');
  });

  it('[TECH-024][D5-a] uso próprio Owner sobre noite ofertada é aceito; a oferta fecha; confirmação futura impedida pelo predicado', async () => {
    const [night] = f.freshNights(1);
    const offer = committed(
      await rentalRunner(c, owner).authorize(
        await ownerOffer(c, owner, night!, addDays(night!, 1)),
      ),
    );
    await bookNow(c.h, owner, owner.homeId, night!, addDays(night!, 1));
    expect(await offerRow(pool(), offer.offer_id!)).toMatchObject({
      recorded_state: 'open',
      state: 'closed',
      reason: 'capacity_unavailable',
    });
    // Prova 5 (a E2 usará a mesma guarda): estado gravado `open` nunca basta.
    const app = await connect(c.h.database.appUrl);
    try {
      await expect(
        app.query('SELECT app.assert_rental_offer_effective($1)', [offer.offer_id]),
      ).rejects.toMatchObject({ constraint: 'rental_offer_not_effective' });
    } finally {
      await app.end();
    }
  });

  it('[TECH-024][D5-a] depósito de noite ofertada é aceito (W20 inalterado) e a oferta fecha pela custódia', async () => {
    const [night] = f.freshNights(1);
    await publishNights(c, owner.homeId, { [night!]: 7_000n });
    const offer = committed(
      await rentalRunner(c, owner).authorize(
        await ownerOffer(c, owner, night!, addDays(night!, 1)),
      ),
    );
    const deposit = await depositRunner(
      { c },
      owner,
    )({
      second_home_id: owner.homeId,
      nights: [night],
      expected_night_credits: [expectedCredits(7_000n)],
      expected_credits: expectedCredits(7_000n),
      expected_validity_months: TEST_VALIDITY_MONTHS,
    });
    expect(deposit.status).toBe('committed');
    expect(await offerRow(pool(), offer.offer_id!)).toMatchObject({
      recorded_state: 'open',
      state: 'closed',
      reason: 'capacity_unavailable',
    });
  });

  it('[TECH-024][CONC-6] aceite de Request sobre a capacidade ofertada não é recusado (W22 inalterado); a oferta fecha', async () => {
    const requester = await newRequester(f);
    const lotId = await fundRequestCredits(f, requester, '500');
    const nights = await pricedNights(f, [5_000n]);
    const offer = committed(
      await rentalRunner(c, other).authorize(
        await ownerOffer(c, other, nights[0]!, addDays(nights[0]!, 1)),
      ),
    );
    const sent = await sendRequest(f, {
      requester,
      holder: other,
      nights,
      holds: [{ lotId, quantity: '500' }],
    });
    const accepted = await rentalRunner(c, other).run(
      createAcceptRequestProductionHandler(c.h.db),
      {
        request_id: sent.requestId,
        party_id: other.partyId,
        expected_credits: '500',
      },
    );
    expect(accepted.status).toBe('committed');
    expect(await offerRow(pool(), offer.offer_id!)).toMatchObject({
      recorded_state: 'open',
      state: 'closed',
      reason: 'capacity_unavailable',
    });
  });

  it('[TECH-024] complemento por datas efetivo não recusa a oferta (exposição sem compromisso)', async () => {
    // Solicitante novo (sem lotes anteriores: a Garantia segue FEFO). N = 500 (PRL 5.000 × 10); P = 200 (PRL 2.000 da
    // noite própria comprometida); G = 300.
    const requester = await newRequester(f);
    const lotId = await fundRequestCredits(f, requester, '300');
    const nights = await pricedNights(f, [5_000n]);
    const [committedNight] = f.freshNights(1);
    await publishNights(c, requester.homeId, { [committedNight!]: 2_000n });
    await sendRequest(f, {
      requester,
      holder: other,
      nights,
      holds: [{ lotId, quantity: '300' }],
      complement: [
        {
          kind: 'owner_night',
          holdingId: requester.holdingId,
          homeId: requester.homeId,
          nights: [committedNight!],
        },
      ],
    });
    const { rows } = await pool().query<{ effective: string | null }>(
      'SELECT app.luxchange_complement_effective($1, $2)::text AS effective',
      [requester.homeId, committedNight],
    );
    expect(rows[0]!.effective).not.toBeNull();
    const offer = await rentalRunner(c, requester).authorize(
      await ownerOffer(c, requester, committedNight!, addDays(committedNight!, 1)),
    );
    expect(offer).toMatchObject({ status: 'committed', result: { state: 'open' } });
  });

  it('[TECH-063][D5-a] suspensão fecha; reativação não ressuscita; nova oferta registra o fechamento e ocupa a vaga (provas 2 e 3)', async () => {
    const nights = f.freshNights(2);
    const checkout = addDays(nights[1]!, 1);
    const first = committed(
      await rentalRunner(c, owner).authorize(await ownerOffer(c, owner, nights[0]!, checkout)),
    );
    await suspend(c, owner.partyId);
    try {
      expect(await offerRow(pool(), first.offer_id!)).toMatchObject({
        state: 'closed',
        reason: 'membership',
      });
      expect(
        await rentalRunner(c, owner).authorize(await ownerOffer(c, owner, nights[0]!, checkout)),
      ).toMatchObject({ status: 'rejected', code: 'ERR_MEMBERSHIP_INELIGIBLE' });
    } finally {
      await reactivate(c, owner.partyId);
    }
    expect(await offerRow(pool(), first.offer_id!)).toMatchObject({
      recorded_state: 'open',
      state: 'closed',
      reason: 'membership',
    });
    const second = committed(
      await rentalRunner(c, owner).authorize(await ownerOffer(c, owner, nights[1]!, checkout)),
    );
    expect(await offerRow(pool(), first.offer_id!)).toEqual({
      recorded_state: 'closed',
      closure_reason: 'membership',
      state: 'closed',
      reason: 'membership',
    });
    expect(await offerRow(pool(), second.offer_id!)).toMatchObject({ state: 'open' });
    const { rows } = await pool().query<{ operation_id: string; evidence_kind: string }>(
      `SELECT t.evidence_kind, t.operation_id FROM app.rental_offer_transition t WHERE t.offer_id = $1`,
      [first.offer_id],
    );
    expect(rows[0]!.evidence_kind).toBe('membership_transition');
  });

  it('[TECH-053][D5-a] oferta × oferta nas mesmas noites: uma vence; a outra recusa (sequencial nas duas ordens e concorrente)', async () => {
    const terms = await acceptedTerms(c);
    // As duas ordens: período maior primeiro e menor primeiro (sobreposição parcial nos dois sentidos). Só o Owner detém
    // as noites, então a ordem que importa é a dos períodos, não a das parties.
    for (const longFirst of [true, false]) {
      const nights = f.freshNights(2);
      const long = {
        second_home_id: owner.homeId,
        checkin: nights[0]!,
        checkout: addDays(nights[1]!, 1),
        ...terms,
      };
      const short = { ...long, checkin: nights[1]! };
      const [first, second] = longFirst ? [long, short] : [short, long];
      expect((await rentalRunner(c, owner).authorize(first)).status).toBe('committed');
      expect(await rentalRunner(c, owner).authorize(second)).toMatchObject({
        status: 'rejected',
        code: 'ERR_CAPACITY_UNAVAILABLE',
      });
    }
    // Concorrência real: uma barreira segura a noite; as duas tentativas esperam juntas e só uma confirma.
    const nights = f.freshNights(2);
    const blocker = await pool().connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `app.second_home_date:${owner.homeId.toLowerCase()}:${nights[1]}`,
      ]);
      const attempts = [
        rentalRunner(c, owner, 3).authorize({
          second_home_id: owner.homeId,
          checkin: nights[0]!,
          checkout: addDays(nights[1]!, 1),
          ...terms,
        }),
        rentalRunner(c, owner, 3).authorize({
          second_home_id: owner.homeId,
          checkin: nights[1]!,
          checkout: addDays(nights[1]!, 1),
          ...terms,
        }),
      ];
      await waitForAdvisoryWaiters(pool(), 2);
      await blocker.query('COMMIT');
      const outcomes = await Promise.all(attempts);
      expect(outcomes.filter((o) => o.status === 'committed')).toHaveLength(1);
      expect(outcomes.filter((o) => o.status === 'rejected')).toEqual([
        expect.objectContaining({ code: 'ERR_CAPACITY_UNAVAILABLE' }),
      ]);
    } finally {
      blocker.release();
    }
  });

  it('[TECH-053] retirada × retirada com chaves diferentes: uma retira, a outra ERR_STATE_TRANSITION', async () => {
    const [night] = f.freshNights(1);
    const offer = committed(
      await rentalRunner(c, owner).authorize(
        await ownerOffer(c, owner, night!, addDays(night!, 1)),
      ),
    );
    const outcomes = await Promise.all([
      rentalRunner(c, owner).withdraw(offer.offer_id!),
      rentalRunner(c, owner).withdraw(offer.offer_id!),
    ]);
    expect(outcomes.map((o) => o.status).sort()).toEqual(['committed', 'rejected']);
    expect(outcomes.find((o) => o.status === 'rejected')).toMatchObject({
      code: 'ERR_STATE_TRANSITION',
    });
    // Mesma chave → replay idêntico.
    const key = randomUUID();
    const [again] = f.freshNights(1);
    const fresh = committed(
      await rentalRunner(c, owner).authorize(
        await ownerOffer(c, owner, again!, addDays(again!, 1)),
      ),
    );
    const one = await rentalRunner(c, owner).withdraw(fresh.offer_id!, key);
    const two = await rentalRunner(c, owner).withdraw(fresh.offer_id!, key);
    expect(two).toMatchObject({
      status: 'committed',
      replayed: true,
      result: (one as { result: unknown }).result,
    });
  });

  it('[TECH-024][D5-a] fato concorrente nas duas ordens: uso próprio nunca é recusado; a oferta nunca fica efetiva sobre noite ocupada', async () => {
    for (const offerFirst of [true, false]) {
      const [night] = f.freshNights(1);
      const input = await ownerOffer(c, owner, night!, addDays(night!, 1));
      if (offerFirst) {
        committed(await rentalRunner(c, owner).authorize(input));
        await bookNow(c.h, owner, owner.homeId, night!, addDays(night!, 1));
      } else {
        await bookNow(c.h, owner, owner.homeId, night!, addDays(night!, 1));
        expect(await rentalRunner(c, owner).authorize(input)).toMatchObject({
          code: 'ERR_CAPACITY_UNAVAILABLE',
        });
      }
      const { rows } = await pool().query<{ effective: number }>(
        `SELECT count(*)::int AS effective FROM app.rental_offer_night n
           JOIN app.rental_offer o ON o.id = n.offer_id, app.rental_offer_effective_state(o.id) s
          WHERE n.second_home_id = $1 AND n.stay_date = $2 AND s.state = 'open'`,
        [owner.homeId, night],
      );
      expect(rows[0]!.effective).toBe(0);
    }
  });

  it('[PD-009][D3] nova versão da comissão: oferta antiga fecha (terms_changed); a aceitação antiga é recusada; versão futura só fecha ao viger', async () => {
    const nights = f.freshNights(2);
    const old = committed(
      await rentalRunner(c, owner).authorize(
        await ownerOffer(c, owner, nights[0]!, addDays(nights[0]!, 1)),
      ),
    );
    const staleTerms = await acceptedTerms(c);
    const future = new Date(Date.now() + 4_000);
    await publishCommission(c, '0.2', future);
    expect(await offerRow(pool(), old.offer_id!)).toMatchObject({ state: 'open' });
    await new Promise((resolve) => setTimeout(resolve, 4_500));
    expect(await offerRow(pool(), old.offer_id!)).toMatchObject({
      state: 'closed',
      reason: 'terms_changed',
    });
    expect(
      await rentalRunner(c, owner).authorize({
        second_home_id: owner.homeId,
        checkin: nights[1]!,
        checkout: addDays(nights[1]!, 1),
        ...staleTerms,
      }),
    ).toMatchObject({ status: 'rejected', code: 'ERR_RENTAL_TERMS_CHANGED' });
    // Nova aceitação: a vaga da oferta inefetiva é liberada sem conflito de índice (prova 2).
    const fresh = committed(
      await rentalRunner(c, owner).authorize(
        await ownerOffer(c, owner, nights[0]!, addDays(nights[0]!, 1)),
      ),
    );
    expect(fresh.commission_rate).toBe('0.2');
    expect(await offerRow(pool(), old.offer_id!)).toMatchObject({
      recorded_state: 'closed',
      closure_reason: 'terms_changed',
    });
  });

  it('[TECH-052][D5-a] RLS: o ofertante lê as próprias ofertas e o estado efetivo; outra party não lê nada; o estado gravado é negado', async () => {
    const [night] = f.freshNights(1);
    const offer = committed(
      await rentalRunner(c, owner).authorize(
        await ownerOffer(c, owner, night!, addDays(night!, 1)),
      ),
    );
    const transitions = async () =>
      (
        await pool().query<{ n: number }>(
          'SELECT count(*)::int AS n FROM app.rental_offer_transition',
        )
      ).rows[0]!.n;
    const before = await transitions();
    const mine = await listRentalOffers(
      { userId: owner.userId, assurance: 'aal1' },
      c.h.db,
      owner.partyId,
    );
    expect(mine?.find((view) => view.offerId === offer.offer_id)).toMatchObject({
      state: 'open',
      reason: null,
      checkin: night,
    });
    expect(
      await listRentalOffers({ userId: other.userId, assurance: 'aal1' }, c.h.db, owner.partyId),
    ).toBeNull();
    const visible = await withUserRead(c.h.db, { sub: other.userId, role: 'authenticated' }, (tx) =>
      tx.selectFrom('app.rental_offer').select('id').where('id', '=', offer.offer_id!).execute(),
    );
    expect(visible).toEqual([]);
    for (const user of [owner.userId, other.userId])
      await expect(
        withUserRead(c.h.db, { sub: user, role: 'authenticated' }, (tx) =>
          tx.selectFrom('app.rental_offer').select('recorded_state').execute(),
        ),
      ).rejects.toMatchObject({ code: '42501' });
    // Nenhuma leitura escreve: nem a lista, nem os termos, nem o predicado.
    await rentalOfferTerms(c.h.db);
    expect(await transitions()).toBe(before);
    expect(await offerRow(pool(), offer.offer_id!)).toMatchObject({ recorded_state: 'open' });
  });

  it('[REQ-015] escrita fora do command é recusada pelo banco (oferta, noite, transição e mudança de estado)', async () => {
    const [night] = f.freshNights(1);
    const offer = committed(
      await rentalRunner(c, owner).authorize(
        await ownerOffer(c, owner, night!, addDays(night!, 1)),
      ),
    );
    const app: pg.Client = await connect(c.h.database.appUrl);
    try {
      await expect(
        app.query(`UPDATE app.rental_offer SET recorded_state = 'withdrawn' WHERE id = $1`, [
          offer.offer_id,
        ]),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(
        app.query(`DELETE FROM app.rental_offer_night WHERE offer_id = $1`, [offer.offer_id]),
      ).rejects.toBeDefined();
      await expect(
        app.query(
          `INSERT INTO app.rental_offer_transition (id, offer_id, operation_id) VALUES ($1, $2, $3)`,
          [randomUUID(), offer.offer_id, randomUUID()],
        ),
      ).rejects.toBeDefined();
    } finally {
      await app.end();
    }
    expect(await offerRow(pool(), offer.offer_id!)).toMatchObject({
      recorded_state: 'open',
      state: 'open',
    });
  });

  it('[INV] as quatro invariantes seguem vazias depois de todos os cenários', async () => {
    expect(await invariantBreaches(pool())).toEqual([]);
  });
});

describe('W25/E1 — K9 fechada e termos ausentes (TECH-001, BR-352)', () => {
  let c: CreditsHarness;
  beforeAll(async () => {
    c = await creditsHarness();
  }, 300_000);
  afterAll(async () => {
    await c?.h.close();
  });

  it('[TECH-001][D1] K9 fechada nada grava; sem comissão → ERR_PARAMETER_MISSING; sem política → ERR_POLICY_MISSING; comissão 0 publicada vale', async () => {
    const owner = c.titular;
    const checkin = addDays(bookableStart().first, 30);
    const input = {
      second_home_id: owner.homeId,
      checkin,
      checkout: addDays(checkin, 1),
      policy_id: randomUUID(),
      commission_rate_parameter_id: randomUUID(),
    };
    const offers = async () =>
      (
        await c.h.database.pool.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM app.rental_offer',
        )
      ).rows[0]!.n;
    await deactivate(c.h, 'rental_external');
    await expect(rentalRunner(c, owner).authorize(input)).rejects.toBeInstanceOf(
      CapabilityNotActivatedError,
    );
    expect(await offers()).toBe(0);

    await activate(c.h, 'rental_external');
    expect(await rentalRunner(c, owner).authorize(input)).toMatchObject({
      status: 'rejected',
      code: 'ERR_PARAMETER_MISSING',
    });
    await publishCommission(c, '0');
    expect(await rentalRunner(c, owner).authorize(input)).toMatchObject({
      status: 'rejected',
      code: 'ERR_POLICY_MISSING',
    });
    await publishRentalPolicy(c);
    const outcome = await rentalRunner(c, owner).authorize({
      ...input,
      ...(await acceptedTerms(c)),
    });
    expect(outcome).toMatchObject({
      status: 'committed',
      result: { state: 'open', commission_rate: '0' },
    });
    expect(await offers()).toBe(1);
  });

  it('[D1] comissão em [0, 1) canônica no banco; as demais taxas continuam sem zero', async () => {
    for (const value of ['1', '0.0', '-0.1', '0.1234567', '01'])
      await expect(publishCommission(c, value)).rejects.toMatchObject({
        constraint: 'parameter_commission_value',
      });
    const { rows } = await c.h.database.pool.query<{ ok: boolean }>(
      `SELECT '0' ~ '^(0[.][0-9]{0,5}[1-9]|1)$' AS ok`,
    );
    expect(rows[0]!.ok).toBe(false);
  });
});

async function waitForAdvisoryWaiters(db: pg.Pool, count: number) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const { rows } = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_locks l JOIN pg_database d ON d.oid = l.database
        WHERE l.locktype = 'advisory' AND NOT l.granted AND d.datname = current_database()`,
    );
    if (rows[0]!.n >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('concurrent attempts never reached the barrier');
}
