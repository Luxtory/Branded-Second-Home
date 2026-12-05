import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPostgresBillingStore, type BillingStore } from '@/features/billing';
import { createConfirmRentalHandler } from '@/features/booking/application/confirm-rental';
import { createPostgresOwnUseCession } from '@/features/booking/infrastructure/postgres-own-use-cession';
import { createPostgresRentalConfirmationStore } from '@/features/booking/infrastructure/postgres-rental-confirmation-store';
import { createPostgresCreditStore } from '@/features/credits';
import { assertTransactionalAdminAuthority } from '@/features/identity';
import {
  createAcceptRequestProductionHandler,
  createConcurrentRequestClosure,
  createWithdrawRequestProductionHandler,
} from '@/features/luxchange';
import { createPostgresDirectStore } from '@/features/luxchange/infrastructure/postgres-direct-store';
import {
  CapabilityNotActivatedError,
  type DatabaseTransaction,
  withUserRead,
} from '@/features/platform';
import {
  createPostgresEconomicTermsStore,
  recordAcceptedPolicy,
  recordEconomicSnapshot,
} from '@/features/pricing';
import { activateMembership } from '../identity/membership-support';
import { eventValidator } from '../../support/asyncapi';
import { addDays } from './booking-support';
import { activate, bookNow, connect, deactivate } from './lifecycle-support';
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
  prlForCredits,
  publishNights,
  requestFixture,
  requestRow,
  sendRequest,
  type RequestFixture,
} from '../luxchange/request-support';
import { fundRequestCredits } from '../luxchange/w22-support';
import {
  TEST_COMMISSION,
  acceptedTerms,
  invariantBreaches,
  offerRow,
  ownerOffer,
  publishCommission,
  publishRentalPolicy,
  rentalRunner,
} from './rental-offer-support';
import {
  adminRentalRunner,
  confirmationOf,
  confirmInput,
  economicFacts,
  waitForAdvisoryWaiters,
  waitForBlockedSessions,
} from './rental-confirm-support';

type Outcome = { status: string; code?: string; result?: unknown; replayed?: boolean };
const committed = (outcome: Outcome) => {
  if (outcome.status !== 'committed') throw new Error(`expected commit: ${outcome.code}`);
  return outcome.result as Record<string, unknown> & {
    offer_id: string;
    booking_id: string;
    second_home_id: string;
  };
};

/** Produção, trocando só a peça indicada (falha injetada ou varredura inicial tardia). */
function confirmHandler(
  c: CreditsHarness,
  overrides: {
    billing?: (store: BillingStore<DatabaseTransaction>) => BillingStore<DatabaseTransaction>;
    pending?: (
      real: ReturnType<typeof createPostgresDirectStore>['pendingRequests'],
    ) => ReturnType<typeof createPostgresDirectStore>['pendingRequests'];
  },
) {
  const realBilling = createPostgresBillingStore(c.h.db);
  const billing = overrides.billing?.(realBilling) ?? realBilling;
  const direct = createPostgresDirectStore();
  return createConfirmRentalHandler<DatabaseTransaction>({
    store: createPostgresRentalConfirmationStore(),
    cession: createPostgresOwnUseCession(),
    terms: createPostgresEconomicTermsStore(),
    snapshots: { record: recordEconomicSnapshot, recordPolicy: recordAcceptedPolicy },
    billing,
    requests: createConcurrentRequestClosure<DatabaseTransaction>({
      store: {
        ...direct,
        pendingRequests: overrides.pending?.(direct.pendingRequests) ?? direct.pendingRequests,
      },
      credits: createPostgresCreditStore(),
      billing,
    }),
    assertAdmin: assertTransactionalAdminAuthority,
  });
}

/**
 * W25/E2 — `confirm_rental` pelo executor real (TECH-054), guard de staff (Admin, AAL2), privilégios do `luxtory_app` e
 * PostgreSQL descartável (REQ-012, REQ-041, REQ-042, REQ-071, REQ-072, PD-006, PD-009, PD-012; TECH-023, TECH-024 `03`
 * v3.21, TECH-051, TECH-053/054, TECH-071, TECH-080, TECH-083; plano W25 D1, D2, D3, D5-b). Os atos concorrentes
 * (uso próprio W12, depósito W20, envio/aceite/retirada W21–W22, Membership) rodam pelos commands e fixtures existentes.
 */
describe('W25/E2 — confirmação da locação externa (REQ-041, REQ-072, D1, D2, D5-b)', () => {
  let c: CreditsHarness;
  let f: RequestFixture;
  let owner: CreditTitular;
  let holder: CreditTitular;
  let co: CreditTitular;
  const pool = () => c.h.database.pool;
  const admin = () => adminRentalRunner(c);

  async function offerOwner(titular: CreditTitular, nights: readonly string[]) {
    return committed(
      await rentalRunner(c, titular).authorize(
        await ownerOffer(c, titular, nights[0]!, addDays(nights.at(-1)!, 1)),
      ),
    );
  }

  beforeAll(async () => {
    c = await creditsHarness();
    f = await requestFixture(c);
    owner = c.titular;
    holder = f.holder;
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

  it('[REQ-041][D1][D2] Owner: reserva, ocupações na custódia registrada, contrato, snapshot e settlements HALF_UP num commit; replay; referência única', async () => {
    const nights = f.freshNights(2);
    const offer = await offerOwner(owner, nights);
    const before = await economicFacts(pool());
    const key = randomUUID();
    const input = confirmInput(offer);
    const outcome = await admin().confirm(input, key);
    const result = committed(outcome);
    // Repasse 60.000 − 6.664 = 53.336; × 0,1875 = 10.000,5 → HALF_UP 10.001; líquido 43.335 (soma = repasse).
    expect(result).toMatchObject({
      offer_id: offer.offer_id,
      state: 'confirmed',
      checkin: nights[0],
      checkout: addDays(nights[1]!, 1),
      remittance_minor: '53336',
      commission_minor: '10001',
      net_minor: '43335',
      closed_requests: [],
      refund_ids: [],
    });
    const facts = await confirmationOf(pool(), result.booking_id);
    expect(facts.booking).toMatchObject({
      channel: 'rental_external',
      holding_id: owner.holdingId,
      stake_id: null,
      party_id: null,
      state: 'confirmed',
    });
    expect(facts.occupancies).toEqual(
      nights.map((night) => ({ stay_date: night, custody_matches: true, active: true })),
    );
    expect(facts.contract).toEqual({
      channel: input.channel,
      external_reference: input.external_reference,
      authorization_ref: input.authorization_ref,
      gross_amount_minor: '60000',
      channel_retained_amount_minor: '6664',
      currency: 'BRL',
    });
    const terms = await acceptedTerms(c);
    expect(facts.snapshot).toEqual({
      policy_id: terms.policy_id,
      parameter_id: terms.commission_rate_parameter_id,
      parameters: 1,
    });
    expect(facts.settlements).toEqual([
      { kind: 'rental', beneficiary_party_id: null, amount_minor: '10001' },
      { kind: 'titular_net', beneficiary_party_id: owner.partyId, amount_minor: '43335' },
    ]);
    // REQ-041: fora do Inventário — nenhuma custódia, Direito de Uso ou Crédito; uma reserva, duas ocupações.
    const after = await economicFacts(pool());
    expect(after).toEqual({
      ...before,
      bookings: before.bookings! + 1,
      occupancies: before.occupancies! + 2,
      settlements: before.settlements! + 2,
      offer_transitions: before.offer_transitions! + 1,
      contracts: before.contracts! + 1,
      snapshots: before.snapshots! + 1,
      events: before.events! + 1,
    });
    expect(await offerRow(pool(), offer.offer_id)).toMatchObject({
      recorded_state: 'confirmed',
      state: 'confirmed',
    });
    const { rows: events } = await pool().query<Record<string, unknown>>(
      `SELECT id, event_type AS type, dedup_key, operation_id,
              to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS occurred_at, payload
         FROM app.outbox WHERE dedup_key = $1`,
      [`booking.rental_confirmed:${result.booking_id}`],
    );
    expect(events).toHaveLength(1);
    expect(eventValidator('booking.rental_confirmed')(events[0])).toBe(true);
    expect(events[0]!.payload).toEqual({
      booking_id: result.booking_id,
      offer_id: offer.offer_id,
      offerer_party_id: owner.partyId,
      second_home_id: owner.homeId,
      checkin: nights[0],
      checkout: addDays(nights[1]!, 1),
    });

    // ADR-006: mesma chave → replay idêntico; outra chave → a oferta já não está aberta.
    expect(await admin().confirm(input, key)).toMatchObject({
      status: 'committed',
      replayed: true,
      result,
    });
    expect(await admin().confirm({ ...input, external_reference: 'outra-ref' })).toMatchObject({
      status: 'rejected',
      code: 'ERR_STATE_TRANSITION',
    });
    // D2: a mesma referência externa no mesmo canal, em outra oferta e com outra chave, é recusada sem efeito.
    const other = await offerOwner(owner, f.freshNights(1));
    const beforeDuplicate = await economicFacts(pool());
    expect(
      await admin().confirm(confirmInput(other, { external_reference: input.external_reference })),
    ).toMatchObject({ status: 'rejected', code: 'ERR_STATE_TRANSITION' });
    expect(await economicFacts(pool())).toEqual(beforeDuplicate);
    expect(await offerRow(pool(), other.offer_id)).toMatchObject({ state: 'open' });
    expect(await invariantBreaches(pool())).toEqual([]);
  });

  it('[D1][D2][P-6] recusas de formato: retido ≥ bruto, canal, referência com dado pessoal, base vazia, moeda', async () => {
    const offer = await offerOwner(owner, f.freshNights(1));
    const before = await economicFacts(pool());
    for (const overrides of [
      { channel_retained_amount_minor: '60000' },
      { gross_amount_minor: '0' },
      { channel: 'Canal Teste' },
      { external_reference: 'locatario@example.com' },
      { external_reference: '123.456.789-09' },
      { authorization_ref: '  ' },
      { currency: 'USD' },
      { gross_amount_minor: '1000000000000000' },
    ])
      expect(await admin().confirm(confirmInput(offer, overrides))).toMatchObject({
        status: 'rejected',
        code: 'ERR_VALIDATION',
      });
    expect(await economicFacts(pool())).toEqual(before);
    expect(await offerRow(pool(), offer.offer_id)).toMatchObject({ state: 'open' });
  });

  it('[REQ-071][REQ-072][REQ-012] Co-Owner: cessão da reserva inteira, mesma custódia, dias consumidos sem Crédito; locatário sem vínculo', async () => {
    const checkin = f.freshNights(2)[0]!;
    const ownBooking = await bookNow(c.h, co, co.homeId, checkin, addDays(checkin, 2));
    const offer = committed(
      await rentalRunner(c, co).authorize({
        second_home_id: co.homeId,
        checkin,
        checkout: addDays(checkin, 2),
        booking_id: ownBooking,
        ...(await acceptedTerms(c)),
      }),
    );
    const ledger = async () =>
      (
        await pool().query<{ movement: string; n: number }>(
          `SELECT movement, count(*)::int AS n FROM app.use_right_ledger WHERE stake_id = $1
            GROUP BY movement ORDER BY movement`,
          [co.stakeId],
        )
      ).rows;
    const identities = async () =>
      (
        await pool().query<Record<string, number>>(
          `SELECT (SELECT count(*)::int FROM app.party) AS parties,
                  (SELECT count(*)::int FROM app.holding) AS holdings,
                  (SELECT count(*)::int FROM app.membership) AS memberships,
                  (SELECT count(*)::int FROM app.credit_lot) AS lots`,
        )
      ).rows[0];
    const ledgerBefore = await ledger();
    const identitiesBefore = await identities();
    const result = committed(
      await admin().confirm(
        confirmInput(offer, { gross_amount_minor: '30000', channel_retained_amount_minor: '0' }),
      ),
    );
    // 30.000 × 0,1875 = 5.625 exatos.
    expect(result).toMatchObject({ commission_minor: '5625', net_minor: '24375' });
    const facts = await confirmationOf(pool(), result.booking_id);
    expect(facts.booking).toMatchObject({
      channel: 'rental_external',
      holding_id: co.holdingId,
      stake_id: co.stakeId,
      party_id: null,
    });
    expect(facts.occupancies.every((x) => x.custody_matches && x.active)).toBe(true);
    const { rows: ceded } = await pool().query(
      `SELECT b.state, t.kind, (SELECT count(*)::int FROM app.date_occupancy x
          WHERE x.booking_id = b.id AND x.release_reason = 'ceded' AND x.released_by_operation = t.operation_id) AS released,
              (SELECT count(*)::int FROM app.date_custody c JOIN app.date_occupancy x ON x.custody_id = c.id
                WHERE x.booking_id = $2 AND c.closed_at IS NULL AND c.basis = 'reserved_right'
                  AND c.opened_by_operation = b.opened_by_operation) AS same_custody
         FROM app.booking b JOIN app.booking_state_transition t ON t.id = b.last_transition_id WHERE b.id = $1`,
      [ownBooking, result.booking_id],
    );
    expect(ceded).toEqual([{ state: 'cancelled', kind: 'cession', released: 2, same_custody: 2 }]);
    // REQ-072: consumo mantido (nenhuma restauração), nenhum lote de Créditos; REQ-012: nenhuma party, holding ou
    // Membership para o locatário.
    expect(await ledger()).toEqual(ledgerBefore);
    expect(await identities()).toEqual(identitiesBefore);
    expect(facts.settlements).toEqual([
      { kind: 'rental', beneficiary_party_id: null, amount_minor: '5625' },
      { kind: 'titular_net', beneficiary_party_id: co.partyId, amount_minor: '24375' },
    ]);
    expect(await invariantBreaches(pool())).toEqual([]);
  });

  it('[D5-b][A11][TECH-053] encerra três Requests no mesmo commit: lote compartilhado, Garantias distintas e G = 0, Fees e estornos pending', async () => {
    const shared = await newRequester(f);
    const lotId = await fundRequestCredits(f, shared, '500');
    const zero = await newRequester(f);
    const nights = await pricedNights(f, [
      prlForCredits(f, '300'),
      prlForCredits(f, '200'),
      5_000n,
    ]);
    const r1 = await sendRequest(f, {
      requester: shared,
      holder,
      nights: [nights[0]!],
      holds: [{ lotId, quantity: '300' }],
    });
    const r2 = await sendRequest(f, {
      requester: shared,
      holder,
      nights: [nights[1]!],
      holds: [{ lotId, quantity: '200' }],
    });
    const [complementNight] = f.freshNights(1);
    await publishNights(c, zero.homeId, { [complementNight!]: 5_000n });
    const r3 = await sendRequest(f, {
      requester: zero,
      holder,
      nights: [nights[2]!],
      holds: [],
      complement: [
        {
          kind: 'owner_night',
          holdingId: zero.holdingId,
          homeId: zero.homeId,
          nights: [complementNight!],
        },
      ],
    });
    expect((await requestRow(pool(), r3.requestId)).guarantee_credits).toBe('0');
    const lotAvailable = async () =>
      (
        await pool().query<{ available: string }>(
          'SELECT trim_scale(available)::text AS available FROM app.credit_lot WHERE id = $1',
          [lotId],
        )
      ).rows[0]!.available;
    expect(await lotAvailable()).toBe('0');

    const offer = await offerOwner(holder, nights);
    const result = committed(await admin().confirm(confirmInput(offer)));
    const closed = result.closed_requests as { request_id: string; guarantee_released: string }[];
    expect(new Map(closed.map((r) => [r.request_id, r.guarantee_released]))).toEqual(
      new Map([
        [r1.requestId, '300'],
        [r2.requestId, '200'],
        [r3.requestId, '0'],
      ]),
    );
    expect(result.refund_ids).toHaveLength(3);
    for (const sent of [r1, r2, r3])
      expect(await requestRow(pool(), sent.requestId)).toMatchObject({
        state: 'cancelled_pre_accept',
        closure_reason: 'capacity_unavailable',
      });
    // Garantias do lote compartilhado de volta por inteiro; um movimento por Garantia, todos da operação da locação.
    expect(await lotAvailable()).toBe('500');
    const { rows: movements } = await pool().query<{
      movement: string;
      quantity: string;
      command: string;
    }>(
      `SELECT movement, trim_scale(quantity)::text AS quantity, command FROM app.credit_entry
        WHERE operation_id = (SELECT opened_by_operation FROM app.booking WHERE id = $1) ORDER BY quantity`,
      [result.booking_id],
    );
    expect(movements).toEqual([
      { movement: 'release', quantity: '200', command: 'confirm_rental' },
      { movement: 'release', quantity: '300', command: 'confirm_rental' },
    ]);
    const { rows: billing } = await pool().query<{
      reversals: number;
      pending: number;
      complement: string;
    }>(
      `SELECT (SELECT count(*)::int FROM app.fee_charge_reversal v JOIN app.fee_charge f ON f.id = v.fee_charge_id
                WHERE f.operation_id = ANY($1::uuid[])) AS reversals,
              (SELECT count(*)::int FROM app.refund r WHERE r.id = ANY($2::uuid[]) AND r.state = 'pending'
                  AND r.provider_refund_id IS NULL) AS pending,
              (SELECT string_agg(DISTINCT u.state, ',') FROM app.luxchange_request_complement_unit u
                WHERE u.request_id = $3) AS complement`,
      [[r1.operationId, r2.operationId, r3.operationId], result.refund_ids, r3.requestId],
    );
    expect(billing).toEqual([{ reversals: 3, pending: 3, complement: 'released' }]);
    const { rows: closings } = await pool().query<{ n: number }>(
      `SELECT count(*)::int AS n FROM app.outbox WHERE event_type = 'luxchange.request_closed'
          AND payload->>'request_id' = ANY($1::text[])`,
      [[r1.requestId, r2.requestId, r3.requestId]],
    );
    expect(closings[0]!.n).toBe(3);
    expect(await invariantBreaches(pool())).toEqual([]);
  });

  it('[TECH-054] falha depois de Garantias e do primeiro estorno: nenhum efeito sobrevive; a nova tentativa confirma tudo', async () => {
    const requester = await newRequester(f);
    const lotId = await fundRequestCredits(f, requester, '500');
    const nights = await pricedNights(f, [prlForCredits(f, '250'), prlForCredits(f, '250')]);
    const sent = [];
    for (const night of nights)
      sent.push(
        await sendRequest(f, {
          requester,
          holder,
          nights: [night],
          holds: [{ lotId, quantity: '250' }],
        }),
      );
    const offer = await offerOwner(holder, nights);
    const before = await economicFacts(pool());
    let refunds = 0;
    const failing = confirmHandler(c, {
      billing: (store) => ({
        ...store,
        async insertRefund(tx, row) {
          refunds += 1;
          if (refunds === 2) throw new Error('injected failure after the first refund');
          return store.insertRefund(tx, row);
        },
      }),
    });
    await expect(admin().run(failing, confirmInput(offer))).rejects.toThrow(
      'injected failure after the first refund',
    );
    expect(refunds).toBe(2);
    expect(await economicFacts(pool())).toEqual(before);
    for (const request of sent)
      expect(await requestRow(pool(), request.requestId)).toMatchObject({ state: 'pending' });
    expect(await offerRow(pool(), offer.offer_id)).toMatchObject({
      recorded_state: 'open',
      state: 'open',
    });
    const result = committed(await admin().confirm(confirmInput(offer)));
    expect(result.closed_requests).toHaveLength(2);
    expect(await invariantBreaches(pool())).toEqual([]);
  });

  it('[TECH-053][D5-b] Request enviada depois da varredura inicial: revarredura → 40001 → nova tentativa a encerra', async () => {
    const requester = await newRequester(f);
    const lotId = await fundRequestCredits(f, requester, '400');
    const nights = await pricedNights(f, [prlForCredits(f, '400')]);
    const late = await sendRequest(f, {
      requester,
      holder,
      nights,
      holds: [{ lotId, quantity: '400' }],
    });
    const offer = await offerOwner(holder, nights);
    let scans = 0;
    const handler = confirmHandler(c, {
      // A primeira varredura "não vê" a Request (como se ela comitasse antes das noites); a revarredura a encontra.
      pending: (real) => async (tx, period) => {
        scans += 1;
        return scans === 1 ? [] : real(tx, period);
      },
    });
    const result = committed(await adminRentalRunner(c, 2).run(handler, confirmInput(offer)));
    expect(scans).toBe(2);
    expect(result.closed_requests).toEqual([
      expect.objectContaining({ request_id: late.requestId, guarantee_released: '400' }),
    ]);
    // Com uma tentativa só, o 40001 vira falha técnica e nada é gravado.
    const [night] = await pricedNights(f, [prlForCredits(f, '100')]);
    const fresh = await newRequester(f);
    const lot2 = await fundRequestCredits(f, fresh, '100');
    await sendRequest(f, {
      requester: fresh,
      holder,
      nights: [night!],
      holds: [{ lotId: lot2, quantity: '100' }],
    });
    const offer2 = await offerOwner(holder, [night!]);
    const before = await economicFacts(pool());
    let scans2 = 0;
    const once = confirmHandler(c, {
      pending: (real) => async (tx, period) => {
        scans2 += 1;
        return scans2 === 1 ? [] : real(tx, period);
      },
    });
    expect(await admin().run(once, confirmInput(offer2))).toMatchObject({
      code: 'ERR_UNAVAILABLE',
    });
    expect(await economicFacts(pool())).toEqual(before);
  });

  it('[PD-012] complemento efetivo sobre a noite ofertada recusa a confirmação; nada é gravado', async () => {
    const requester = await newRequester(f);
    const lotId = await fundRequestCredits(f, requester, '300');
    const nights = await pricedNights(f, [5_000n]);
    const [committedNight] = f.freshNights(1);
    await publishNights(c, requester.homeId, { [committedNight!]: 2_000n });
    await sendRequest(f, {
      requester,
      holder,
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
    const offer = await offerOwner(requester, [committedNight!]);
    const before = await economicFacts(pool());
    expect(await admin().confirm(confirmInput(offer))).toMatchObject({
      status: 'rejected',
      code: 'ERR_CAPACITY_UNAVAILABLE',
    });
    expect(await economicFacts(pool())).toEqual(before);
  });

  it('[TECH-053] locação × locação concorrente (chaves diferentes): uma confirma; a outra ERR_STATE_TRANSITION', async () => {
    const nights = f.freshNights(1);
    const offer = await offerOwner(owner, nights);
    const blocker = await pool().connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `app.second_home_date:${owner.homeId.toLowerCase()}:${nights[0]}`,
      ]);
      const attempts = [
        adminRentalRunner(c, 3).confirm(confirmInput(offer)),
        adminRentalRunner(c, 3).confirm(confirmInput(offer)),
      ];
      // Uma espera na noite; a outra, na oferta (classe 2) que a primeira já travou.
      await waitForAdvisoryWaiters(pool(), 1);
      await blocker.query('COMMIT');
      const outcomes = await Promise.all(attempts);
      expect(outcomes.map((o) => o.status).sort()).toEqual(['committed', 'rejected']);
      expect(outcomes.find((o) => o.status === 'rejected')).toMatchObject({
        code: 'ERR_STATE_TRANSITION',
      });
    } finally {
      blocker.release();
    }
    const { rows } = await pool().query<{ n: number }>(
      `SELECT count(*)::int AS n FROM app.booking b JOIN app.date_occupancy x ON x.booking_id = b.id
        WHERE b.channel = 'rental_external' AND x.second_home_id = $1 AND x.stay_date = $2`,
      [owner.homeId, nights[0]],
    );
    expect(rows[0]!.n).toBe(1);
  });

  it('[REQ-042][CONC-6][TECH-053] locação × aceite nas duas ordens e concorrente: um só desfecho sobre a noite', async () => {
    const scenario = async () => {
      const requester = await newRequester(f);
      const lotId = await fundRequestCredits(f, requester, '500');
      const nights = await pricedNights(f, [5_000n]);
      const sent = await sendRequest(f, {
        requester,
        holder,
        nights,
        holds: [{ lotId, quantity: '500' }],
      });
      const offer = await offerOwner(holder, nights);
      const accept = () =>
        rentalRunner(c, holder, 3).run(createAcceptRequestProductionHandler(c.h.db), {
          request_id: sent.requestId,
          party_id: holder.partyId,
          expected_credits: '500',
        });
      return { sent, offer, accept, nights };
    };
    // Locação primeiro: a Request é encerrada no commit; o aceite já não encontra Request pendente.
    const a = await scenario();
    committed(await admin().confirm(confirmInput(a.offer)));
    expect(await a.accept()).toMatchObject({ status: 'rejected', code: 'ERR_STATE_TRANSITION' });
    // Aceite primeiro: a custódia é cedida; a confirmação encontra a oferta fechada.
    const b = await scenario();
    committed(await b.accept());
    expect(await admin().confirm(confirmInput(b.offer))).toMatchObject({
      status: 'rejected',
      code: 'ERR_CAPACITY_UNAVAILABLE',
    });
    // Concorrente: as duas esperam a noite; exatamente uma vence.
    const r = await scenario();
    const blocker = await pool().connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `app.second_home_date:${holder.homeId.toLowerCase()}:${r.nights[0]}`,
      ]);
      const attempts = [adminRentalRunner(c, 3).confirm(confirmInput(r.offer)), r.accept()];
      // Uma espera a noite (consultiva); a outra, a Request (classe 1) que a primeira já travou.
      await waitForBlockedSessions(pool(), 2);
      await blocker.query('COMMIT');
      const outcomes = await Promise.all(attempts);
      expect(outcomes.filter((o) => o.status === 'committed')).toHaveLength(1);
    } finally {
      blocker.release();
    }
    expect(await invariantBreaches(pool())).toEqual([]);
  });

  it('[REQ-042][TECH-024] locação × uso próprio e × depósito nas duas ordens: nunca dois desfechos sobre a noite', async () => {
    // Locação primeiro: uso próprio e depósito são recusados pela ocupação ativa.
    const [n1] = f.freshNights(1);
    committed(await admin().confirm(confirmInput(await offerOwner(owner, [n1!]))));
    await expect(bookNow(c.h, owner, owner.homeId, n1!, addDays(n1!, 1))).rejects.toThrow();
    await publishNights(c, owner.homeId, { [n1!]: 7_000n });
    const depositInput = (night: string) => ({
      second_home_id: owner.homeId,
      nights: [night],
      expected_night_credits: [expectedCredits(7_000n)],
      expected_credits: expectedCredits(7_000n),
      expected_validity_months: TEST_VALIDITY_MONTHS,
    });
    expect((await depositRunner({ c }, owner)(depositInput(n1!))).status).toBe('rejected');
    // Uso próprio primeiro / depósito primeiro: a oferta fecha e a confirmação recusa.
    const [n2, n3] = [f.freshNights(1)[0]!, f.freshNights(1)[0]!];
    const offer2 = await offerOwner(owner, [n2]);
    await bookNow(c.h, owner, owner.homeId, n2, addDays(n2, 1));
    expect(await admin().confirm(confirmInput(offer2))).toMatchObject({
      status: 'rejected',
      code: 'ERR_CAPACITY_UNAVAILABLE',
    });
    await publishNights(c, owner.homeId, { [n3]: 7_000n });
    const offer3 = await offerOwner(owner, [n3]);
    expect((await depositRunner({ c }, owner)(depositInput(n3))).status).toBe('committed');
    expect(await admin().confirm(confirmInput(offer3))).toMatchObject({
      status: 'rejected',
      code: 'ERR_CAPACITY_UNAVAILABLE',
    });
  });

  it('[REQ-043][PD-006] locação × retirada da oferta e × retirada da Request, nas duas ordens', async () => {
    const o1 = await offerOwner(owner, f.freshNights(1));
    committed(await admin().confirm(confirmInput(o1)));
    expect(await rentalRunner(c, owner).withdraw(o1.offer_id)).toMatchObject({
      status: 'rejected',
      code: 'ERR_STATE_TRANSITION',
    });
    const o2 = await offerOwner(owner, f.freshNights(1));
    committed(await rentalRunner(c, owner).withdraw(o2.offer_id));
    expect(await admin().confirm(confirmInput(o2))).toMatchObject({
      status: 'rejected',
      code: 'ERR_STATE_TRANSITION',
    });
    // Request: locação primeiro → retirada recusada; retirada primeiro → a locação confirma sem encerrar nada.
    for (const rentalFirst of [true, false]) {
      const requester = await newRequester(f);
      const lotId = await fundRequestCredits(f, requester, '500');
      const nights = await pricedNights(f, [5_000n]);
      const sent = await sendRequest(f, {
        requester,
        holder,
        nights,
        holds: [{ lotId, quantity: '500' }],
      });
      const offer = await offerOwner(holder, nights);
      const withdraw = () =>
        rentalRunner(c, requester).run(createWithdrawRequestProductionHandler(c.h.db), {
          party_id: requester.partyId,
          request_id: sent.requestId,
        });
      if (rentalFirst) {
        expect(committed(await admin().confirm(confirmInput(offer))).closed_requests).toHaveLength(
          1,
        );
        expect(await withdraw()).toMatchObject({
          status: 'rejected',
          code: 'ERR_STATE_TRANSITION',
        });
      } else {
        committed(await withdraw());
        expect(committed(await admin().confirm(confirmInput(offer))).closed_requests).toEqual([]);
      }
    }
    expect(await invariantBreaches(pool())).toEqual([]);
  });

  it('[TECH-063][REQ-050] locação × suspensão de Membership nas duas ordens', async () => {
    const offered = await newRequester(f);
    const o1 = await offerOwner(offered, f.freshNights(1));
    const r1 = committed(await admin().confirm(confirmInput(o1)));
    await suspend(c, offered.partyId);
    // Locação confirmada antes da suspensão é preservada (REQ-050).
    expect((await confirmationOf(pool(), r1.booking_id)).booking.state).toBe('confirmed');
    await reactivate(c, offered.partyId);
    const o2 = await offerOwner(offered, f.freshNights(1));
    await suspend(c, offered.partyId);
    expect(await admin().confirm(confirmInput(o2))).toMatchObject({
      status: 'rejected',
      code: 'ERR_MEMBERSHIP_INELIGIBLE',
    });
    await reactivate(c, offered.partyId);
    // Reativar não ressuscita a oferta (D5-a, prova 3).
    expect(await admin().confirm(confirmInput(o2))).toMatchObject({
      status: 'rejected',
      code: 'ERR_MEMBERSHIP_INELIGIBLE',
    });
  });

  it('[PD-009][D3] locação × nova comissão nas duas ordens; versão agendada não afeta antes de viger', async () => {
    // Locação primeiro: a confirmada guarda a versão aceita, mesmo depois da nova publicação.
    const o1 = await offerOwner(owner, f.freshNights(1));
    const r1 = committed(await admin().confirm(confirmInput(o1)));
    const o2 = await offerOwner(owner, f.freshNights(1));
    await publishCommission(c, '0.2');
    // Publicação primeiro: a versão aceita na oferta deixou de viger → recusa, sem recálculo.
    expect(await admin().confirm(confirmInput(o2))).toMatchObject({
      status: 'rejected',
      code: 'ERR_RENTAL_TERMS_CHANGED',
    });
    expect((await offerRow(pool(), o2.offer_id)).reason).toBe('terms_changed');
    // Nova oferta aceita a versão nova; uma versão agendada para depois não a afeta antes de viger.
    const o3 = await offerOwner(owner, f.freshNights(1));
    await publishCommission(c, '0.25', new Date(Date.now() + 86_400_000));
    const r3 = committed(await admin().confirm(confirmInput(o3)));
    // 53.336 × 0,2 = 10.667,2 → 10.667.
    expect(r3.commission_minor).toBe('10667');
    const s1 = (await confirmationOf(pool(), r1.booking_id)).snapshot.parameter_id;
    const s3 = (await confirmationOf(pool(), r3.booking_id)).snapshot.parameter_id;
    expect(s1).not.toBe(s3);
    expect(await invariantBreaches(pool())).toEqual([]);
  });

  it('[TECH-052][REQ-015] contrato sem leitura do Titular; efeito da locação fora da confirmação recusado pelo banco', async () => {
    const offer = await offerOwner(owner, f.freshNights(1));
    committed(await admin().confirm(confirmInput(offer)));
    await expect(
      withUserRead(c.h.db, { sub: owner.userId, role: 'authenticated' }, (tx) =>
        tx
          .selectFrom('app.rental_contract' as never)
          .selectAll()
          .execute(),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    // Operação `confirm_rental` sem oferta confirmada: reserva, contrato e settlements não têm âncora.
    const open = await offerOwner(owner, f.freshNights(1));
    const attempts: [string, unknown[]][] = [
      [
        `INSERT INTO app.booking (id, second_home_id, channel, holding_id, checkin_date, checkout_date, state,
           opened_by_operation)
         SELECT gen_random_uuid(), second_home_id, 'rental_external', holding_id, checkin, checkout, 'confirmed', $2
           FROM app.rental_offer WHERE id = $1`,
        [open.offer_id],
      ],
      [
        `INSERT INTO app.settlement (id, operation_id, kind, beneficiary_party_id, amount_minor, currency)
         VALUES (gen_random_uuid(), $2, 'titular_net', $1, 1, 'BRL')`,
        [owner.partyId],
      ],
    ];
    for (const [sql, params] of attempts) {
      const app = await connect(c.h.database.appUrl);
      try {
        await app.query('BEGIN');
        const { rows } = await app.query<{ id: string }>(
          `INSERT INTO app.operation (id, command, actor_user_id, role, idempotency_key, correlation_id,
             authorization_ref, second_home_id, state, created_at, updated_at)
           VALUES (gen_random_uuid(), 'confirm_rental', $1, 'admin', gen_random_uuid()::text, gen_random_uuid()::text,
             $2, $3, 'pending', now(), now()) RETURNING id`,
          [c.admin.userId, `staff_role:${c.admin.roleId}`, owner.homeId],
        );
        await expect(app.query(sql, [...params, rows[0]!.id])).rejects.toMatchObject({
          constraint: 'rental_confirmation_binding',
        });
      } finally {
        await app.query('ROLLBACK').catch(() => undefined);
        await app.end();
      }
    }
    // Outro command não grava as categorias da locação.
    const app = await connect(c.h.database.appUrl);
    try {
      await app.query('BEGIN');
      const { rows } = await app.query<{ id: string }>(
        `INSERT INTO app.operation (id, command, actor_user_id, role, idempotency_key, correlation_id,
           authorization_ref, state, created_at, updated_at)
         VALUES (gen_random_uuid(), 'set_parameter', $1, 'admin', gen_random_uuid()::text, gen_random_uuid()::text,
           $2, 'pending', now(), now()) RETURNING id`,
        [c.admin.userId, `staff_role:${c.admin.roleId}`],
      );
      await expect(
        app.query(
          `INSERT INTO app.settlement (id, operation_id, kind, amount_minor, currency)
           VALUES (gen_random_uuid(), $1, 'rental', 1, 'BRL')`,
          [rows[0]!.id],
        ),
      ).rejects.toMatchObject({ constraint: 'rental_settlement' });
    } finally {
      await app.query('ROLLBACK').catch(() => undefined);
      await app.end();
    }
    expect(await offerRow(pool(), open.offer_id)).toMatchObject({ state: 'open' });
  });

  it('[INV] as quatro invariantes seguem vazias depois de todos os cenários', async () => {
    expect(await invariantBreaches(pool())).toEqual([]);
  });
});

describe('W25/E2 — K9 fechada, comissão zero e líquido mínimo (TECH-001, BR-352, ADR-0037 §10)', () => {
  let c: CreditsHarness;
  let f: RequestFixture;
  beforeAll(async () => {
    c = await creditsHarness();
    f = await requestFixture(c);
    await activate(c.h, 'luxchange_deposit', 'rental_external');
    await publishRentalPolicy(c);
    await publishCommission(c, '0');
  }, 300_000);
  afterAll(async () => {
    await c?.h.close();
  });

  const offer = async (titular: CreditTitular, nights: readonly string[]) =>
    committed(
      await rentalRunner(c, titular).authorize(
        await ownerOffer(c, titular, nights[0]!, addDays(nights.at(-1)!, 1)),
      ),
    );

  it('[TECH-001] K9 fechada: nada gravado; reaberta, a mesma oferta confirma', async () => {
    const o = await offer(c.titular, f.freshNights(1));
    const before = await economicFacts(c.h.database.pool);
    await deactivate(c.h, 'rental_external');
    await expect(adminRentalRunner(c).confirm(confirmInput(o))).rejects.toBeInstanceOf(
      CapabilityNotActivatedError,
    );
    expect(await economicFacts(c.h.database.pool)).toEqual(before);
    await activate(c.h, 'rental_external');
    expect((await adminRentalRunner(c).confirm(confirmInput(o))).status).toBe('committed');
  });

  it('[D1][A9] comissão 0 publicada: só titular_net = repasse, sem linha rental', async () => {
    const o = await offer(c.titular, f.freshNights(1));
    const result = committed(
      await adminRentalRunner(c).confirm(
        confirmInput(o, { gross_amount_minor: '1000', channel_retained_amount_minor: '1' }),
      ),
    );
    expect(result).toMatchObject({
      remittance_minor: '999',
      commission_minor: '0',
      net_minor: '999',
    });
    expect((await confirmationOf(c.h.database.pool, result.booking_id)).settlements).toEqual([
      { kind: 'titular_net', beneficiary_party_id: c.titular.partyId, amount_minor: '999' },
    ]);
  });

  it('[D1] HALF_UP na metade e líquido < 1 recusado (taxa 0,5)', async () => {
    await publishCommission(c, '0.5');
    const o1 = await offer(c.titular, f.freshNights(1));
    // Repasse 3 × 0,5 = 1,5 → 2; líquido 1.
    expect(
      committed(
        await adminRentalRunner(c).confirm(
          confirmInput(o1, { gross_amount_minor: '3', channel_retained_amount_minor: '0' }),
        ),
      ),
    ).toMatchObject({ commission_minor: '2', net_minor: '1' });
    // Repasse 1 × 0,5 = 0,5 → 1; líquido 0 → recusa sem efeito.
    const o2 = await offer(c.titular, f.freshNights(1));
    const before = await economicFacts(c.h.database.pool);
    expect(
      await adminRentalRunner(c).confirm(
        confirmInput(o2, { gross_amount_minor: '1', channel_retained_amount_minor: '0' }),
      ),
    ).toMatchObject({ status: 'rejected', code: 'ERR_VALIDATION' });
    expect(await economicFacts(c.h.database.pool)).toEqual(before);
  });

  it('[ADR-0037 §10] com K4, K5 e K7 fechadas a locação ainda encerra a Request (liberação e estorno de obrigação existente)', async () => {
    const requester = await newRequester(f);
    const lotId = await fundRequestCredits(f, requester, '500');
    const nights = await pricedNights(f, [5_000n]);
    const sent = await sendRequest(f, {
      requester,
      holder: f.holder,
      nights,
      holds: [{ lotId, quantity: '500' }],
    });
    const o = await offer(f.holder, nights);
    await deactivate(c.h, 'credits', 'payments', 'luxchange_exchange');
    try {
      const result = committed(await adminRentalRunner(c).confirm(confirmInput(o)));
      expect(result.closed_requests).toEqual([
        expect.objectContaining({ request_id: sent.requestId, guarantee_released: '500' }),
      ]);
    } finally {
      await activate(c.h, 'credits', 'payments', 'luxchange_exchange');
    }
    expect(await invariantBreaches(c.h.database.pool)).toEqual([]);
  });
});
