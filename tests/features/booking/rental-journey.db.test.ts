import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { processRefund } from '@/features/billing';
import { createRentalConsumers } from '@/features/booking/jobs';
import { createLuxchangeConsumers } from '@/features/luxchange/jobs';
import { notificationCopy } from '@/features/booking/presentation/own-use-notification-copy';
import {
  readAdminRentalOffer,
  readAdminRentalOffers,
} from '@/features/booking/presentation/rental-admin-read';
import {
  readRentalReview,
  readRentalStart,
  rentalOpen,
} from '@/features/booking/presentation/rental-journey-read';
import { listRentalOffers } from '@/features/booking/presentation/rental-offer-read';
import { systemClock, withUserRead } from '@/features/platform';
import { ConsumerRegistry } from '@/features/platform/application/outbox/consumers';
import { dispatchOutbox } from '@/features/platform/application/outbox/dispatcher';
import { createPostgresOutboxStore } from '@/features/platform/infrastructure/outbox/postgres-outbox-store';
import { activateMembership } from '../identity/membership-support';
import { addDays } from './booking-support';
import { activate, bookNow, deactivate } from './lifecycle-support';
import {
  creditsHarness,
  type CreditsHarness,
  type CreditTitular,
} from '../credits/credits-support';
import {
  newRequester,
  pricedNights,
  prlForCredits,
  requestFixture,
  sendRequest,
  type RequestFixture,
} from '../luxchange/request-support';
import { fundRequestCredits } from '../luxchange/w22-support';
import {
  TEST_COMMISSION,
  acceptedTerms,
  ownerOffer,
  publishCommission,
  publishRentalPolicy,
  rentalRunner,
} from './rental-offer-support';
import { adminRentalRunner, confirmInput } from './rental-confirm-support';

/**
 * W25/E3 — o que as telas da locação externa leem e a notificação da confirmação (REQ-041, REQ-042, REQ-043, REQ-097;
 * TECH-052, TECH-091). As provas transacionais de C1/C2 não são repetidas: aqui, as noites e reservas ofertáveis com os
 * critérios do command, o estado efetivo do servidor, o isolamento entre parties, a lista segura e a apuração gravada
 * lidas pelo Admin (auditadas), um único aviso ao ofertante depois do COMMIT e K9 fechada sem nada anunciado.
 */
type Outcome = { status: string; code?: string; result?: unknown };
const committed = (outcome: Outcome) => {
  if (outcome.status !== 'committed') throw new Error(`expected commit: ${outcome.code}`);
  return outcome.result as Record<string, string> & { offer_id: string; second_home_id: string };
};
const session = (titular: CreditTitular) => ({
  userId: titular.userId,
  assurance: 'aal1' as const,
});
const civil = (date: string) => date.split('-').reverse().join('/');

describe('[REQ-041][REQ-043] W25/E3 — leituras das telas e notificação da locação externa', () => {
  let c: CreditsHarness;
  let f: RequestFixture;
  let owner: CreditTitular;
  let co: CreditTitular;
  const pool = () => c.h.database.pool;
  const adminSession = () => ({
    userId: c.admin.userId,
    role: 'admin' as const,
    roles: ['admin' as const],
    authorizationRef: `staff_role:${c.admin.roleId}`,
  });
  const notices = (titular: CreditTitular) =>
    withUserRead(c.h.db, { sub: titular.userId, role: 'authenticated' }, (tx) =>
      tx
        .selectFrom('app.notification')
        .select(['kind', 'data'])
        .where('kind', '=', 'booking.rental_confirmed')
        .execute(),
    );
  const dispatch = async () =>
    (
      await dispatchOutbox({
        store: createPostgresOutboxStore(c.h.db),
        consumers: new ConsumerRegistry(createRentalConsumers()),
        clock: systemClock,
        batchSize: 200,
        log: c.h.log,
      })
    ).failed;

  beforeAll(async () => {
    c = await creditsHarness();
    f = await requestFixture(c);
    owner = c.titular;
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

  it('[REQ-042][TECH-023] Owner: noites ofertáveis pelos critérios do command; ofertadas saem; outra party não lê nada', async () => {
    const nights = f.freshNights(2);
    const start = await readRentalStart(c.h.db, session(owner), owner.partyId, owner.homeId);
    expect(start).toMatchObject({ open: true });
    expect(start!.holdings).toContainEqual(
      expect.objectContaining({ secondHomeId: owner.homeId, modality: 'owner' }),
    );
    expect(start!.calendar!.dates).toEqual(expect.arrayContaining(nights));

    const offer = committed(
      await rentalRunner(c, owner).authorize(
        await ownerOffer(c, owner, nights[0]!, addDays(nights[1]!, 1)),
      ),
    );
    const after = await readRentalStart(c.h.db, session(owner), owner.partyId, owner.homeId);
    expect(after!.calendar!.dates).not.toContain(nights[0]);
    expect(after!.calendar!.dates).not.toContain(nights[1]);
    const offers = await listRentalOffers(session(owner), c.h.db, owner.partyId);
    expect(offers).toContainEqual(
      expect.objectContaining({ offerId: offer.offer_id, state: 'open', reason: null }),
    );
    expect(
      await readRentalReview(c.h.db, session(owner), {
        partyId: owner.partyId,
        secondHomeId: owner.homeId,
        checkin: nights[0]!,
        checkout: addDays(nights[1]!, 1),
        bookingId: null,
      }),
    ).toMatchObject({ open: true, holding: { modality: 'owner' } });

    // TECH-052: outra party (o Co-Owner) não alcança a party, as holdings, as ofertas nem a revisão do Owner.
    expect(await readRentalStart(c.h.db, session(co), owner.partyId, owner.homeId)).toBeNull();
    expect(await listRentalOffers(session(co), c.h.db, owner.partyId)).toBeNull();
    expect(
      await readRentalReview(c.h.db, session(co), {
        partyId: owner.partyId,
        secondHomeId: owner.homeId,
        checkin: nights[0]!,
        checkout: addDays(nights[1]!, 1),
        bookingId: null,
      }),
    ).toBeNull();
    // A própria party do Co-Owner não vê a Second Home do Owner como ofertável.
    const coStart = await readRentalStart(c.h.db, session(co), co.partyId, owner.homeId);
    expect(coStart!.calendar).toBeNull();
    expect(coStart!.holdings.some((holding) => holding.secondHomeId === owner.homeId)).toBe(false);

    // Retirada: o estado exposto passa a `withdrawn` com o motivo; as noites voltam a ser ofertáveis.
    committed(await rentalRunner(c, owner).withdraw(offer.offer_id));
    expect(await listRentalOffers(session(owner), c.h.db, owner.partyId)).toContainEqual(
      expect.objectContaining({
        offerId: offer.offer_id,
        state: 'withdrawn',
        reason: 'withdrawn',
      }),
    );
    expect(
      (await readRentalStart(c.h.db, session(owner), owner.partyId, owner.homeId))!.calendar!.dates,
    ).toEqual(expect.arrayContaining(nights));
  });

  it('[REQ-071][D4] Co-Owner: a própria reserva inteira, só enquanto não ofertada; revisão exige a reserva e o período dela', async () => {
    const checkin = f.freshNights(2)[0]!;
    const checkout = addDays(checkin, 2);
    const bookingId = await bookNow(c.h, co, co.homeId, checkin, checkout);
    const start = await readRentalStart(c.h.db, session(co), co.partyId, null);
    expect(start!.bookings).toContainEqual({
      bookingId,
      secondHomeId: co.homeId,
      label: expect.any(String),
      checkin,
      checkout,
    });
    const review = { partyId: co.partyId, secondHomeId: co.homeId, checkin, checkout };
    expect(await readRentalReview(c.h.db, session(co), { ...review, bookingId })).toMatchObject({
      holding: { modality: 'co_owner' },
    });
    // Sem a reserva, com outro período ou com reserva de outra holding → fora do alcance.
    expect(await readRentalReview(c.h.db, session(co), { ...review, bookingId: null })).toBeNull();
    expect(
      await readRentalReview(c.h.db, session(co), {
        ...review,
        checkout: addDays(checkin, 1),
        bookingId,
      }),
    ).toBeNull();

    committed(
      await rentalRunner(c, co).authorize({
        second_home_id: co.homeId,
        checkin,
        checkout,
        booking_id: bookingId,
        ...(await acceptedTerms(c)),
      }),
    );
    const after = await readRentalStart(c.h.db, session(co), co.partyId, null);
    expect(after!.bookings.some((booking) => booking.bookingId === bookingId)).toBe(false);
  });

  it('[REQ-041][REQ-097][TECH-091] Admin: lista segura auditada, apuração gravada; aviso só ao ofertante, depois do COMMIT e uma vez', async () => {
    const nights = f.freshNights(1);
    const offer = committed(
      await rentalRunner(c, owner).authorize(
        await ownerOffer(c, owner, nights[0]!, addDays(nights[0]!, 1)),
      ),
    );
    const audits = async () =>
      (
        await pool().query<{ n: number }>(
          `SELECT count(*)::int AS n FROM app.audit_log
            WHERE event_type = 'admin_read' AND object_type IN ('rental_offer_directory', 'rental_offer')`,
        )
      ).rows[0]!.n;
    const auditsBefore = await audits();
    const listed = await readAdminRentalOffers(adminSession(), c.h.db);
    expect(listed).toContainEqual({
      offerId: offer.offer_id,
      secondHomeId: owner.homeId,
      label: expect.any(String),
      modality: 'owner',
      checkin: nights[0],
      checkout: addDays(nights[0]!, 1),
    });
    // Lista segura: nenhuma chave de party, documento, holding ou termos aceitos.
    for (const item of listed)
      expect(Object.keys(item).sort()).toEqual([
        'checkin',
        'checkout',
        'label',
        'modality',
        'offerId',
        'secondHomeId',
      ]);
    expect(await readAdminRentalOffer(adminSession(), offer.offer_id, c.h.db)).toMatchObject({
      state: 'open',
      confirmation: null,
    });

    // Antes da confirmação não há aviso; uma confirmação recusada (retido ≥ bruto) também não gera nenhum.
    expect(await dispatch()).toBe(0);
    expect(await notices(owner)).toEqual([]);
    const refused = await adminRentalRunner(c).confirm(
      confirmInput(offer, { gross_amount_minor: '100', channel_retained_amount_minor: '100' }),
    );
    expect(refused).toMatchObject({ status: 'rejected', code: 'ERR_VALIDATION' });
    expect(await dispatch()).toBe(0);
    expect(await notices(owner)).toEqual([]);

    const input = confirmInput(offer);
    const result = committed(await adminRentalRunner(c).confirm(input));
    const detail = await readAdminRentalOffer(adminSession(), offer.offer_id, c.h.db);
    expect(detail).toMatchObject({
      state: 'confirmed',
      reason: 'confirmed',
      confirmation: {
        bookingId: result.booking_id,
        channel: input.channel,
        externalReference: input.external_reference,
        grossMinor: '60000',
        retainedMinor: '6664',
        remittanceMinor: result.remittance_minor,
        commissionMinor: result.commission_minor,
        netMinor: result.net_minor,
        closedRequests: 0,
      },
    });
    expect(await readAdminRentalOffers(adminSession(), c.h.db)).not.toContainEqual(
      expect.objectContaining({ offerId: offer.offer_id }),
    );
    expect(await audits()).toBe(auditsBefore + 4);
    expect(await listRentalOffers(session(owner), c.h.db, owner.partyId)).toContainEqual(
      expect.objectContaining({ offerId: offer.offer_id, state: 'confirmed', reason: 'confirmed' }),
    );

    // TECH-091: o evento comitado gera um aviso ao ofertante; nova varredura não duplica; outra party nada recebe.
    expect(await dispatch()).toBe(0);
    expect(await dispatch()).toBe(0);
    const stay = {
      offer_id: offer.offer_id,
      second_home_id: owner.homeId,
      checkin: nights[0],
      checkout: addDays(nights[0]!, 1),
    };
    expect(await notices(owner)).toEqual([{ kind: 'booking.rental_confirmed', data: stay }]);
    expect(await notices(co)).toEqual([]);
    expect(
      notificationCopy('booking.rental_confirmed', stay, { date: civil, instant: () => '' }),
    ).toEqual({
      title: 'Locação externa confirmada',
      what: `Entrada em ${civil(stay.checkin!)}. Saída em ${civil(stay.checkout)}.`,
      extra: [],
    });
    // Nenhum valor, canal ou referência no aviso (só o que o Titular já conhece).
    expect(JSON.stringify(await notices(owner))).not.toContain(input.external_reference);
  });

  it('[TECH-080][TECH-091][D5-b] estorno pós-COMMIT: caminho da action e repetição da conciliação → um estorno no PSP; aviso da Request preservado', async () => {
    const requester = await newRequester(f);
    const lotId = await fundRequestCredits(f, requester, '300');
    const [night] = await pricedNights(f, [prlForCredits(f, '300')]);
    const sent = await sendRequest(f, {
      requester,
      holder: f.holder,
      nights: [night!],
      holds: [{ lotId, quantity: '300' }],
    });
    const offer = committed(
      await rentalRunner(c, f.holder).authorize(
        await ownerOffer(c, f.holder, night!, addDays(night!, 1)),
      ),
    );
    const result = committed(
      await adminRentalRunner(c).confirm(confirmInput(offer)),
    ) as unknown as {
      refund_ids: string[];
    };
    expect(result.refund_ids).toHaveLength(1);
    const refundId = result.refund_ids[0]!;
    const refund = async () =>
      (
        await pool().query<{ state: string; provider_refund_id: string | null; n: number }>(
          `SELECT r.state, r.provider_refund_id,
                  (SELECT count(*)::int FROM app.refund x WHERE x.payment_id = r.payment_id) AS n
             FROM app.refund r WHERE r.id = $1`,
          [refundId],
        )
      ).rows[0]!;
    expect(await refund()).toMatchObject({ state: 'pending', provider_refund_id: null, n: 1 });

    // A action (after) e a conciliação podem correr juntas: mesma chave no PSP (o id do estorno), estado só para frente.
    const deps = { store: f.store, gateway: f.gateway, log: f.log.logger };
    expect(
      await Promise.all([processRefund(deps, refundId), processRefund(deps, refundId)]),
    ).toEqual(['succeeded', 'succeeded']);
    const settled = await refund();
    expect(settled).toMatchObject({ state: 'succeeded', n: 1 });
    expect(settled.provider_refund_id).not.toBeNull();
    const calls = f.gateway.calls.refunds;
    // Já `succeeded`: nova passagem (conciliação seguinte) não chama o PSP.
    expect(await processRefund(deps, refundId)).toBe('succeeded');
    expect(f.gateway.calls.refunds).toBe(calls);
    expect(await refund()).toEqual(settled);

    // O aviso do encerramento da Request continua pelo consumidor existente do luxchange (W21), ao solicitante.
    const closedNotices = () =>
      withUserRead(c.h.db, { sub: requester.userId, role: 'authenticated' }, (tx) =>
        tx
          .selectFrom('app.notification')
          .select(['kind', 'data'])
          .where('kind', '=', 'luxchange.request_closed')
          .execute(),
      );
    const failed = (
      await dispatchOutbox({
        store: createPostgresOutboxStore(c.h.db),
        consumers: new ConsumerRegistry([
          ...createLuxchangeConsumers(),
          ...createRentalConsumers(),
        ]),
        clock: systemClock,
        batchSize: 200,
        log: c.h.log,
      })
    ).failed;
    expect(failed).toBe(0);
    expect(await closedNotices()).toContainEqual(
      expect.objectContaining({
        kind: 'luxchange.request_closed',
        data: expect.objectContaining({ request_id: sent.requestId }),
      }),
    );
  });

  it('[REQ-041] K9 fechada: nada anunciado nem ofertável', async () => {
    await deactivate(c.h, 'rental_external');
    try {
      expect(await rentalOpen(c.h.db)).toBe(false);
      expect(
        await readRentalStart(c.h.db, session(owner), owner.partyId, owner.homeId),
      ).toMatchObject({ open: false, calendar: null, bookings: [] });
      const night = f.freshNights(1)[0]!;
      // A revisão não oferece formulário: a página mostra "indisponível" (o command recusaria de qualquer forma).
      expect(
        await readRentalReview(c.h.db, session(owner), {
          partyId: owner.partyId,
          secondHomeId: owner.homeId,
          checkin: night,
          checkout: addDays(night, 1),
          bookingId: null,
        }),
      ).toMatchObject({ open: false });
    } finally {
      await activate(c.h, 'rental_external');
    }
  });
});
