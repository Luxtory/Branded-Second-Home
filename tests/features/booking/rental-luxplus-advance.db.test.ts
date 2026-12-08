import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createAdvanceBookingStatesJob,
  createFlagNoShowCandidatesJob,
} from '@/features/booking/jobs';
import { activateMembership } from '../identity/membership-support';
import { JOB_SOURCE } from '../calendar/sealing-support';
import { creditsHarness, type CreditsHarness } from '../credits/credits-support';
import { inventoryNights, publishDirectPolicy } from '../luxchange/direct-support';
import { newRequester, requestFixture, type RequestFixture } from '../luxchange/request-support';
import { addDays } from './booking-support';
import { activate, bookNow } from './lifecycle-support';
import { buyLuxplus, payLuxplus, publishDiscount, publishLuxplusPolicy } from './luxplus-support';
import { adminRentalRunner, confirmInput } from './rental-confirm-support';
import {
  TEST_COMMISSION,
  acceptedTerms,
  invariantBreaches,
  ownerOffer,
  publishCommission,
  publishRentalPolicy,
  rentalRunner,
} from './rental-offer-support';

/**
 * W25/E2 — avanço temporal pelo job existente `advance_booking_states` (REQ-096, TECH-055, TECH-090): `rental_external`
 * entra e a lacuna da W24 é corrigida (`luxplus` fora de `BOOKING_ADVANCE_CHANNELS`; achado A4). Os instantes do período
 * são deslocados só neste banco descartável; job e gatilhos comparam com o relógio real. O no-show segue só `own_use`.
 */
describe('W25/E2 — avanço Luxplus e locação externa (REQ-096, TECH-055)', () => {
  let c: CreditsHarness;
  let f: RequestFixture;
  const pool = () => c.h.database.pool;

  beforeAll(async () => {
    c = await creditsHarness();
    f = await requestFixture(c);
    await activate(c.h, 'luxchange_deposit', 'luxplus', 'own_use_booking', 'rental_external');
    await publishDirectPolicy(f);
    await publishLuxplusPolicy(f);
    await publishDiscount(c, '0.15');
    await publishRentalPolicy(c);
    await publishCommission(c, TEST_COMMISSION);
  }, 300_000);
  afterAll(async () => c?.h.close());

  const confirmed = (outcome: { status: string; code?: string; result?: unknown }) => {
    if (outcome.status !== 'committed') throw new Error(`expected commit: ${outcome.code}`);
    return outcome.result as { offer_id: string; booking_id: string };
  };

  async function rentalBooking(): Promise<string> {
    const night = f.freshNights(1)[0]!;
    const offer = confirmed(
      await rentalRunner(c, f.holder).authorize(
        await ownerOffer(c, f.holder, night, addDays(night, 1)),
      ),
    );
    return confirmed(
      await adminRentalRunner(c).confirm(
        confirmInput({ offer_id: offer.offer_id, second_home_id: f.holder.homeId }),
      ),
    ).booking_id;
  }

  async function coOwnerRentalBooking(): Promise<string> {
    const scenario = await c.h.coOwnerScenario();
    const first = scenario.titulares[0]!;
    await activateMembership(c.h.database.appUrl, c.admin, first.partyId);
    const co = { ...first, homeId: scenario.homeId };
    const checkin = f.freshNights(1)[0]!;
    const own = await bookNow(c.h, co, co.homeId, checkin, addDays(checkin, 1));
    const offer = confirmed(
      await rentalRunner(c, co).authorize({
        second_home_id: co.homeId,
        checkin,
        checkout: addDays(checkin, 1),
        booking_id: own,
        ...(await acceptedTerms(c)),
      }),
    );
    return confirmed(
      await adminRentalRunner(c).confirm(
        confirmInput({ offer_id: offer.offer_id, second_home_id: co.homeId }),
      ),
    ).booking_id;
  }

  async function luxplusBooking(): Promise<string> {
    const actor = await newRequester(f);
    const nights = await inventoryNights(f, [1000n]);
    const { booking } = await buyLuxplus(f, actor, nights, await payLuxplus(f, actor, nights));
    return booking;
  }

  const stateOf = async (id: string) =>
    (await pool().query<{ state: string }>('SELECT state FROM app.booking WHERE id=$1', [id]))
      .rows[0]!.state;
  const chain = async (id: string) =>
    (
      await pool().query<{ kind: string; from_state: string; to_state: string }>(
        `SELECT t.kind, t.from_state, t.to_state FROM app.booking_state_transition t
          WHERE t.booking_id = $1 ORDER BY t.recorded_at, t.id`,
        [id],
      )
    ).rows.map((t) => [t.kind, t.from_state, t.to_state]);

  async function passBoundary(id: string, checkoutReached: boolean) {
    await pool().query(
      `INSERT INTO public.booking_test_period (booking_id, first_checkin_at, checkout_at)
       SELECT $1, clock_timestamp() - interval '2 days',
              CASE WHEN $2 THEN clock_timestamp() - interval '1 day' ELSE p.checkout_at END
         FROM public.booking_test_actual_period($1) p
       ON CONFLICT (booking_id) DO UPDATE SET checkout_at = EXCLUDED.checkout_at`,
      [id, checkoutReached],
    );
  }

  it('[REQ-096][A4] Luxplus e locação (Owner e Co-Owner): confirmed → in_use → completed pelo job; repetição idempotente; no-show só own_use', async () => {
    const luxplus = await luxplusBooking();
    const rental = await rentalBooking();
    const coRental = await coOwnerRentalBooking();
    const bookings = [luxplus, rental, coRental];
    const env = {
      database: c.h.db,
      log: c.h.jobLog,
      source: { ...JOB_SOURCE, COMMAND_LOCK_TIMEOUT_MS: '20000' },
    };
    const run = () => createAdvanceBookingStatesJob(env)({ correlationId: randomUUID() });
    const flag = () => createFlagNoShowCandidatesJob(env)({ correlationId: randomUUID() });
    expect(await run()).toMatchObject({ processed: 0, failed: 0 });

    const { rows: period } = await pool().query<{ ddl: string }>(
      `SELECT pg_get_functiondef('app.booking_period_instants(uuid)'::regprocedure) AS ddl`,
    );
    await pool().query(`CREATE TABLE public.booking_test_period (
        booking_id uuid PRIMARY KEY, first_checkin_at timestamptz NOT NULL, checkout_at timestamptz NOT NULL)`);
    await pool().query('GRANT SELECT ON public.booking_test_period TO luxtory_app');
    await pool().query(
      period[0]!.ddl.replace('app.booking_period_instants(', 'public.booking_test_actual_period('),
    );
    await pool().query(`CREATE OR REPLACE FUNCTION app.booking_period_instants(p_booking uuid,
        OUT first_checkin_at timestamptz, OUT last_checkin_at timestamptz, OUT checkout_at timestamptz)
      LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
        SELECT p.first_checkin_at, p.first_checkin_at, p.checkout_at
        FROM public.booking_test_period p WHERE p.booking_id = p_booking
        UNION ALL
        SELECT i.* FROM public.booking_test_actual_period(p_booking) i
        WHERE NOT EXISTS (SELECT 1 FROM public.booking_test_period p WHERE p.booking_id = p_booking)
      $$`);

    for (const id of bookings) await passBoundary(id, false);
    expect(await run()).toMatchObject({ processed: 3, transitions: 3, failed: 0 });
    for (const id of bookings) expect(await stateOf(id)).toBe('in_use');
    // Janela do no-show aberta para as três, mas o job só marca `own_use` (nenhum canal novo).
    expect(await flag()).toMatchObject({ processed: 0, failed: 0 });

    for (const id of bookings) await passBoundary(id, true);
    expect(await run()).toMatchObject({ processed: 3, transitions: 3, failed: 0 });
    for (const id of bookings) {
      expect(await stateOf(id)).toBe('completed');
      expect(await chain(id)).toEqual([
        ['advance', 'confirmed', 'in_use'],
        ['advance', 'in_use', 'completed'],
      ]);
    }
    // Repetição: nada a avançar.
    expect(await run()).toMatchObject({ processed: 0, failed: 0 });
    expect(await invariantBreaches(pool())).toEqual([]);
  });
});
