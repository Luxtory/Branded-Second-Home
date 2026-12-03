import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAdvanceBookingStatesJob } from '@/features/booking/jobs';
import { readTitularGuestNomination } from '@/features/booking/presentation/guest-nomination-read';
import { readOwnUseCalendar } from '@/features/booking/presentation/own-use-calendar-read';
import {
  readTitularBooking,
  readTitularBookingList,
  readTitularCancellation,
} from '@/features/booking/presentation/own-use-lifecycle-read';
import { createDirectHandler } from '@/features/luxchange/application/create-direct';
import { directDependencies } from '@/features/luxchange/presentation/direct-production';
import { withUserRead } from '@/features/platform';
import { JOB_SOURCE } from '../calendar/sealing-support';
import { creditsHarness, type CreditsHarness } from '../credits/credits-support';
import { inventoryNights, payDirect, publishDirectPolicy } from '../luxchange/direct-support';
import { requestApp } from '../luxchange/request-app-support';
import { newRequester, requestFixture, type RequestFixture } from '../luxchange/request-support';
import { fundRequestCredits } from '../luxchange/w22-support';
import { revokeDelegation } from './booking-support';
import { activate } from './lifecycle-support';

describe('W23 E3 — reservas Luxchange Direct do Titular', () => {
  let c: CreditsHarness;
  let f: RequestFixture;

  beforeAll(async () => {
    c = await creditsHarness();
    f = await requestFixture(c);
    await activate(c.h, 'luxchange_deposit');
    await publishDirectPolicy(f);
  }, 240_000);
  afterAll(async () => c?.h.close());

  async function confirm() {
    const payer = await newRequester(f);
    await fundRequestCredits(f, payer, '500');
    const nights = await inventoryNights(f, [1_000n]);
    const payment = await payDirect(f, payer, nights);
    const result = await requestApp(f).executorFor(payer)(
      createDirectHandler(directDependencies(c.h.db)),
      {
        party_id: payer.partyId,
        payment_id: payment.id,
        review: {
          revision: payment.intent,
          fee_amount_minor: payment.amount,
          fee_currency: 'BRL',
        },
      },
      payment.key,
    );
    if (result.status !== 'committed') throw new Error(`Expected a confirmation: ${result.code}`);
    return { id: result.result.booking_id, payer, nights, checkout: payment.intent.checkout };
  }

  it('[REQ-065][REQ-096][TECH-052] lista e detalhe leem a reserva da party mesmo sem holding no destino', async () => {
    const { id, payer, nights, checkout } = await confirm();
    const db = c.h.db;
    const now = new Date();
    const home = await withUserRead(db, { sub: payer.userId, role: 'authenticated' }, (tx) =>
      tx
        .selectFrom('app.second_home')
        .select('id')
        .where('id', '=', f.holder.homeId)
        .executeTakeFirst(),
    );
    expect(home).toBeUndefined();
    expect(await readTitularBookingList(payer.userId, now, db)).toContainEqual(
      expect.objectContaining({
        id,
        channel: 'luxchange_direct',
        checkinDate: nights[0],
        checkoutDate: checkout,
        display: 'confirmed',
        section: 'upcoming',
      }),
    );
    const detail = await readTitularBooking(payer.userId, id, now, db);
    expect(detail).toMatchObject({
      id,
      partyId: payer.partyId,
      balances: [],
      lifecycleOpen: false,
    });
    expect(detail?.nights.map((night) => night.stayDate)).toEqual(nights);
    expect(await readTitularCancellation(payer.userId, id, now, db)).toBeNull();
    expect(await readTitularGuestNomination(payer.userId, id, now, db)).toBeNull();
    expect(await readTitularBooking(f.holder.userId, id, now, db)).toBeNull();
    expect(await readTitularBookingList(f.holder.userId, now, db)).not.toContainEqual(
      expect.objectContaining({ id }),
    );
    const calendar = await readOwnUseCalendar(f.holder.userId, f.holder.holdingId, now, db);
    expect(calendar?.nights.find((night) => night.date === nights[0])).toMatchObject({
      status: 'unavailable',
    });
    expect(calendar?.bookings).not.toContainEqual(expect.objectContaining({ id }));
    await revokeDelegation(c.h, payer.userId);
    expect(await readTitularBooking(payer.userId, id, now, db)).toBeNull();
    expect(await readTitularBookingList(payer.userId, now, db)).not.toContainEqual(
      expect.objectContaining({ id }),
    );
  });

  it('[REQ-096][TECH-055] o job existente avança Direct no check-in e no check-out', async () => {
    const { id, payer } = await confirm();
    const { pool } = c.h.database;
    const {
      rows: [saved],
    } = await pool.query<{ ddl: string }>(
      `SELECT pg_get_functiondef('app.booking_period_instants(uuid)'::regprocedure) AS ddl`,
    );
    const run = () =>
      createAdvanceBookingStatesJob({
        database: c.h.db,
        log: c.h.jobLog,
        source: JOB_SOURCE,
      })({ correlationId: randomUUID() });
    const shift = (checkoutReached: boolean) =>
      pool.query(`CREATE OR REPLACE FUNCTION app.booking_period_instants(p_booking uuid,
          OUT first_checkin_at timestamptz, OUT last_checkin_at timestamptz, OUT checkout_at timestamptz)
        LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
          SELECT clock_timestamp() - interval '1 day',
                 clock_timestamp() - interval '1 day',
                 clock_timestamp() ${checkoutReached ? '-' : '+'} interval '1 hour'
          WHERE p_booking = '${id}'::uuid
        $$`);
    try {
      await shift(false);
      expect(await run()).toMatchObject({ processed: 1, transitions: 1, failed: 0 });
      expect(await readTitularBooking(payer.userId, id, new Date(), c.h.db)).toMatchObject({
        state: 'in_use',
        display: 'in_use',
      });
      await shift(true);
      expect(await run()).toMatchObject({ processed: 1, transitions: 1, failed: 0 });
      expect(await readTitularBooking(payer.userId, id, new Date(), c.h.db)).toMatchObject({
        state: 'completed',
        display: 'completed',
        section: 'history',
      });
      expect(await run()).toMatchObject({ processed: 0, failed: 0 });
    } finally {
      await pool.query(saved!.ddl);
    }
  });
});
