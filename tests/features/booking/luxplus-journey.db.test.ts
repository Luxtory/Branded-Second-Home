import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLuxplusConsumers } from '@/features/booking/jobs';
import { productionLuxplusFlow } from '@/features/booking/presentation/luxplus-production';
import {
  luxplusOpen,
  readLuxplusAttempt,
  readLuxplusReview,
  readLuxplusStart,
} from '@/features/booking/presentation/luxplus-read';
import { notificationCopy } from '@/features/booking/presentation/own-use-notification-copy';
import {
  readTitularBooking,
  readTitularBookingList,
  readTitularCancellation,
} from '@/features/booking/presentation/own-use-lifecycle-read';
import { CommandRejection, systemClock, withUserRead } from '@/features/platform';
import { ConsumerRegistry } from '@/features/platform/application/outbox/consumers';
import { dispatchOutbox } from '@/features/platform/application/outbox/dispatcher';
import { createPostgresOutboxStore } from '@/features/platform/infrastructure/outbox/postgres-outbox-store';
import { addDays, revokeDelegation } from './booking-support';
import { activate, deactivate } from './lifecycle-support';
import { publishDiscount, publishLuxplusPolicy } from './luxplus-support';
import {
  creditsHarness,
  type CreditTitular,
  type CreditsHarness,
} from '../credits/credits-support';
import { inventoryNights } from '../luxchange/direct-support';
import { newRequester, requestFixture, type RequestFixture } from '../luxchange/request-support';

/**
 * W24/E3 — leituras da jornada Luxplus e notificação (REQ-070, REQ-096, REQ-097; TECH-052, TECH-091). O PostgreSQL das
 * provas profundas de C1/C2 não é repetido: aqui só o que as telas leem — prévia sem desconto presumido, tentativa
 * retomada com a revisão reconstruída do servidor, reserva e recibo da party compradora sem holding no destino,
 * isolamento entre parties e um único aviso depois do COMMIT.
 */
const source = { COMMAND_MAX_ATTEMPTS: '3', COMMAND_LOCK_TIMEOUT_MS: '10000' };
const session = (titular: CreditTitular) => ({
  userId: titular.userId,
  assurance: 'aal1' as const,
});
const civil = (date: string) => date.split('-').reverse().join('/');

describe('[REQ-070][REQ-096][REQ-097] W24/E3 — jornada Luxplus: leituras e notificação', () => {
  let c: CreditsHarness;
  let f: RequestFixture;

  beforeAll(async () => {
    c = await creditsHarness();
    f = await requestFixture(c);
    await activate(c.h, 'luxchange_deposit', 'luxplus');
    await publishLuxplusPolicy(f);
  }, 240_000);
  afterAll(async () => c?.h.close());

  function flow(titular: CreditTitular) {
    return productionLuxplusFlow(c.h.db, session(titular), {
      gateway: f.gateway,
      log: c.h.log,
      source,
      afterCommit: () => undefined,
      afterResponse: () => undefined,
    });
  }

  const periodOf = (titular: CreditTitular, nights: readonly string[]) => ({
    party_id: titular.partyId,
    second_home_id: f.holder.homeId,
    checkin: nights[0]!,
    checkout: addDays(nights.at(-1)!, 1),
  });

  const paymentCount = async (key: string) =>
    Number(
      (
        await c.h.database.pool.query<{ n: string }>(
          'SELECT count(*) AS n FROM app.payment WHERE idempotency_key = $1',
          [key],
        )
      ).rows[0]!.n,
    );

  it('[TECH-001] sem desconto publicado a prévia recusa: nenhum preço ou desconto zero presumido', async () => {
    const member = await newRequester(f);
    const nights = await inventoryNights(f, [1_000n]);
    await expect(
      readLuxplusReview(c.h.db, session(member), periodOf(member, nights)),
    ).rejects.toThrow(
      expect.objectContaining({ code: 'ERR_PARAMETER_MISSING' }) as CommandRejection,
    );
    const start = await readLuxplusStart(c.h.db, session(member), member.partyId, f.holder.homeId);
    expect(start).toMatchObject({ open: true, eligible: true });
    expect(start?.calendar?.dates).toContain(nights[0]);
  });

  it('[REQ-070][TECH-080] tentativa retomada reconstrói a revisão do servidor, sem nova cobrança, e confirma só após o COMMIT', async () => {
    await publishDiscount(c, '0.1255');
    const member = await newRequester(f);
    const other = await newRequester(f);
    const nights = await inventoryNights(f, [1_100n, 1_100n]);
    const period = periodOf(member, nights);
    const preview = await readLuxplusReview(c.h.db, session(member), period);
    // HALF_UP só no total: 2200 × 0,8745 = 1923,9 → 1924; economia = PRL − preço.
    expect(preview.review).toMatchObject({
      prl_total_minor: '2200',
      discount_rate: '0.1255',
      amount_minor: '1924',
      discount_minor: '276',
      currency: 'BRL',
    });
    expect(await readLuxplusAttempt(c.h.db, session(member), period, null, false)).toEqual({
      kind: 'review',
    });
    const key = randomUUID();
    expect(await readLuxplusAttempt(c.h.db, session(member), period, key, false)).toEqual({
      kind: 'unstarted',
      key,
    });

    const input = { party_id: member.partyId, review: preview.review };
    expect(await flow(member).pay(member.userId, key, input)).toMatchObject({
      state: 'awaiting_confirmation',
    });
    const resumed = await readLuxplusAttempt(c.h.db, session(member), period, null, false);
    expect(resumed).toMatchObject({
      kind: 'attempt',
      key,
      input,
      attempt: { state: 'awaiting_confirmation' },
    });
    // Repetir o pagamento com a mesma chave só lê o estado gravado.
    expect(await flow(member).pay(member.userId, key, input)).toMatchObject({
      state: 'awaiting_confirmation',
    });
    expect(await paymentCount(key)).toBe(1);
    expect(await readTitularBookingList(member.userId, new Date(), c.h.db)).not.toContainEqual(
      expect.objectContaining({ channel: 'luxplus' }),
    );

    // Outra party não lê a tentativa: sem representação → nada; com a própria party → chave inexistente para ela.
    expect(await readLuxplusAttempt(c.h.db, session(other), period, key, false)).toBeNull();
    expect(
      await readLuxplusAttempt(
        c.h.db,
        session(other),
        { ...period, party_id: other.partyId },
        key,
        false,
      ),
    ).toEqual({ kind: 'unstarted', key });

    // A revisão reconstruída é aceita pelo command: confirma, e a releitura mostra o recibo.
    const confirmed = await flow(member).confirm(member.userId, key, input, randomUUID());
    expect(confirmed.state).toBe('confirmed');
    if (confirmed.state !== 'confirmed') throw new Error('Expected a committed Luxplus booking');
    expect(await readLuxplusAttempt(c.h.db, session(member), period, key, false)).toMatchObject({
      kind: 'attempt',
      attempt: { state: 'confirmed', booking_id: confirmed.booking_id },
    });
    expect(await paymentCount(key)).toBe(1);
  });

  it('[REQ-096][TECH-052] reserva e recibo visíveis só à party compradora, mesmo sem holding no destino', async () => {
    const member = await newRequester(f);
    const nights = await inventoryNights(f, [2_000n]);
    const period = periodOf(member, nights);
    const { review } = await readLuxplusReview(c.h.db, session(member), period);
    const key = randomUUID();
    const input = { party_id: member.partyId, review };
    await flow(member).pay(member.userId, key, input);
    const result = await flow(member).confirm(member.userId, key, input, randomUUID());
    if (result.state !== 'confirmed') throw new Error('Expected a committed Luxplus booking');
    const id = result.booking_id;
    const db = c.h.db;
    const now = new Date();

    const destination = await withUserRead(
      db,
      { sub: member.userId, role: 'authenticated' },
      (tx) =>
        tx
          .selectFrom('app.second_home')
          .select('id')
          .where('id', '=', f.holder.homeId)
          .executeTakeFirst(),
    );
    expect(destination).toBeUndefined();
    expect(await readTitularBookingList(member.userId, now, db)).toContainEqual(
      expect.objectContaining({
        id,
        channel: 'luxplus',
        checkinDate: period.checkin,
        checkoutDate: period.checkout,
        display: 'confirmed',
        section: 'upcoming',
      }),
    );
    expect(await readTitularBooking(member.userId, id, now, db)).toMatchObject({
      id,
      partyId: member.partyId,
      channel: 'luxplus',
      lifecycleOpen: false,
      balances: [],
      luxplus: {
        paidMinor: '1749',
        prlTotalMinor: '2000',
        discountRate: '0.1255',
        discountMinor: '251',
      },
    });
    // Sem regras de cancelamento de uso próprio para o Luxplus.
    expect(await readTitularCancellation(member.userId, id, now, db)).toBeNull();
    expect(await readTitularBooking(f.holder.userId, id, now, db)).toBeNull();
    expect(await readTitularBookingList(f.holder.userId, now, db)).not.toContainEqual(
      expect.objectContaining({ id }),
    );
    await revokeDelegation(c.h, member.userId);
    expect(await readTitularBooking(member.userId, id, now, db)).toBeNull();
    expect(await readLuxplusStart(db, session(member), member.partyId, null)).toBeNull();
  });

  it('[REQ-097][TECH-091] um único aviso à party compradora, só depois do COMMIT', async () => {
    const member = await newRequester(f);
    const nights = await inventoryNights(f, [1_500n]);
    const period = periodOf(member, nights);
    const { review } = await readLuxplusReview(c.h.db, session(member), period);
    const input = { party_id: member.partyId, review };
    const key = randomUUID();
    const notices = (userId: string) =>
      withUserRead(c.h.db, { sub: userId, role: 'authenticated' }, (tx) =>
        tx
          .selectFrom('app.notification')
          .select(['kind', 'data'])
          .where('kind', '=', 'booking.luxplus_confirmed')
          .execute(),
      );
    const dispatch = async () =>
      (
        await dispatchOutbox({
          store: createPostgresOutboxStore(c.h.db),
          consumers: new ConsumerRegistry(createLuxplusConsumers()),
          clock: systemClock,
          batchSize: 75,
          log: c.h.log,
        })
      ).failed;

    await flow(member).pay(member.userId, key, input);
    expect(await dispatch()).toBe(0);
    expect(await notices(member.userId)).toEqual([]);

    const result = await flow(member).confirm(member.userId, key, input, randomUUID());
    if (result.state !== 'confirmed') throw new Error('Expected a committed Luxplus booking');
    expect(await dispatch()).toBe(0);
    expect(await flow(member).confirm(member.userId, key, input, randomUUID())).toEqual(result);
    expect(await dispatch()).toBe(0);
    const stay = {
      booking_id: result.booking_id,
      second_home_id: f.holder.homeId,
      checkin: period.checkin,
      checkout: period.checkout,
    };
    const delivered = await notices(member.userId);
    expect(delivered).toEqual([{ kind: 'booking.luxplus_confirmed', data: stay }]);
    expect(await notices(f.holder.userId)).toEqual([]);
    expect(
      notificationCopy('booking.luxplus_confirmed', stay, { date: civil, instant: () => '' }),
    ).toEqual({
      title: 'Reserva Luxplus confirmada',
      what: `Entrada em ${civil(period.checkin)}. Saída em ${civil(period.checkout)}.`,
      extra: [],
    });
  });

  it('[REQ-070] desconto publicado igual a zero: preço igual ao PRL; K5 ou K8 fechada fecha a jornada', async () => {
    await publishDiscount(c, '0');
    const member = await newRequester(f);
    const nights = await inventoryNights(f, [1_200n]);
    const { review } = await readLuxplusReview(c.h.db, session(member), periodOf(member, nights));
    expect(review).toMatchObject({
      prl_total_minor: '1200',
      discount_rate: '0',
      discount_minor: '0',
      amount_minor: '1200',
    });
    expect(await luxplusOpen(c.h.db)).toBe(true);
    // Closed publication (ADR-0035 §8): either capability alone keeps the journey unannounced.
    for (const capability of ['luxplus', 'payments'] as const) {
      await deactivate(c.h, capability);
      try {
        expect(await luxplusOpen(c.h.db)).toBe(false);
        expect(
          await readLuxplusStart(c.h.db, session(member), member.partyId, f.holder.homeId),
        ).toMatchObject({ open: false, homes: [], calendar: null });
      } finally {
        await activate(c.h, capability);
      }
    }
  });
});
