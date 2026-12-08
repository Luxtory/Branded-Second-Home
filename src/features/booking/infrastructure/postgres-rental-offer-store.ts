import { sql } from 'kysely';
import { lockAdvisoryKeys, type DatabaseTransaction } from '@/features/platform';
import {
  RENTAL_EXTERNAL_CAPABILITY,
  type RentalOfferState,
  type RentalOfferStore,
} from '../application/rental-offer';

const ISO = (column: string) =>
  sql.raw(`to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`);

// TECH-050 / ADR-0021: a delegação travada em modo compartilhado — a revogação concorrente espera, ou é vista.
async function lockDelegation(tx: DatabaseTransaction, userId: string, partyId: string, at: Date) {
  const { rows } = await sql<{ id: string }>`SELECT id FROM app.party_delegation
     WHERE user_id = ${userId} AND party_id = ${partyId} AND state = 'active'
       AND valid_from <= ${at} AND (valid_until IS NULL OR ${at} < valid_until)
     FOR SHARE`.execute(tx);
  return rows.length > 0;
}

/**
 * Leituras, travas e escritas da oferta de locação por SQL direto do servidor (W25/E1). As travas consultivas usam as
 * chaves dos gatilhos (`app.stake:<id>`, `app.second_home_date:<casa>:<data>`, `app.booking:<id>`), reentrantes para o
 * command; a classe 2 é `FOR UPDATE` na própria oferta. O estado gravado só é lido aqui, nunca exposto ao usuário.
 */
export function createPostgresRentalOfferStore(): RentalOfferStore<DatabaseTransaction> {
  return {
    async capability(tx) {
      const row = await tx
        .selectFrom('app.capability_activation')
        .select('capability')
        .where('capability', '=', RENTAL_EXTERNAL_CAPABILITY)
        .executeTakeFirst();
      return row !== undefined;
    },
    async openOffersOverlapping(tx, homeId, checkin, checkout) {
      const { rows } = await sql<{ id: string }>`SELECT o.id FROM app.rental_offer o
         WHERE o.second_home_id = ${homeId}::uuid AND o.recorded_state = 'open'
           AND daterange(o.checkin, o.checkout, '[)') && daterange(${checkin}::date, ${checkout}::date, '[)')
         ORDER BY o.id`.execute(tx);
      return rows.map((row) => row.id);
    },
    async lockOffers(tx, offerIds) {
      const locked = [];
      for (const id of offerIds) {
        const { rows } = await sql<{
          id: string;
          offerer_party_id: string;
          second_home_id: string;
          recorded_state: RentalOfferState;
        }>`SELECT id, offerer_party_id, second_home_id, recorded_state FROM app.rental_offer
            WHERE id = ${id}::uuid FOR UPDATE`.execute(tx);
        const row = rows[0];
        if (row !== undefined)
          locked.push({
            id: row.id,
            offererPartyId: row.offerer_party_id,
            secondHomeId: row.second_home_id,
            recordedState: row.recorded_state,
          });
      }
      return locked;
    },
    async rescan(tx, homeId, checkin, checkout, locked) {
      await sql`SELECT app.rental_offer_rescan(${homeId}::uuid, ${checkin}::date, ${checkout}::date,
                                               ${[...locked]}::uuid[])`.execute(tx);
    },
    async lockRepresentation(tx, { userId, partyId, secondHomeId, at }) {
      if (!(await lockDelegation(tx, userId, partyId, at))) return null;
      const holding = await tx
        .selectFrom('app.holding')
        .select(['id', 'role', 'stake_id'])
        .where('party_id', '=', partyId)
        .where('second_home_id', '=', secondHomeId)
        .where('valid_from', '<=', at)
        .where((eb) => eb.or([eb('valid_until', 'is', null), eb('valid_until', '>', at)]))
        .executeTakeFirst();
      if (holding === undefined) return null;
      return {
        id: holding.id,
        modality: holding.role === 'owner' ? 'owner' : 'co_owner',
        stakeId: holding.stake_id,
      };
    },
    lockDelegation,
    async lockStake(tx, stakeId) {
      await lockAdvisoryKeys(tx, [`app.stake:${stakeId.toLowerCase()}`]);
    },
    async lockNights(tx, homeId, dates) {
      await lockAdvisoryKeys(
        tx,
        dates.map((date) => `app.second_home_date:${homeId.toLowerCase()}:${date}`),
      );
    },
    async lockBooking(tx, bookingId) {
      await lockAdvisoryKeys(tx, [`app.booking:${bookingId.toLowerCase()}`]);
    },
    async nightFacts(tx, homeId, dates) {
      if (dates.length === 0) return [];
      const { rows } = await sql<{
        stay_date: string;
        checkin_at: string;
        custody_id: string | null;
        holder_kind: string | null;
        stake_id: string | null;
        basis: string | null;
        booking_id: string | null;
        channel: string | null;
      }>`SELECT d.stay_date::text AS stay_date, ${ISO('d.checkin_at')} AS checkin_at,
                c.id AS custody_id, c.holder_kind, c.stake_id, c.basis, x.booking_id, x.channel
           FROM app.second_home_date d
           LEFT JOIN app.date_custody c
             ON c.second_home_id = d.second_home_id AND c.stay_date = d.stay_date AND c.closed_at IS NULL
           LEFT JOIN app.date_occupancy x
             ON x.second_home_id = d.second_home_id AND x.stay_date = d.stay_date AND x.released_at IS NULL
          WHERE d.second_home_id = ${homeId}::uuid AND d.stay_date = ANY (${[...dates]}::date[])
          ORDER BY d.stay_date`.execute(tx);
      return rows.map((row) => ({
        stayDate: row.stay_date,
        checkinAt: row.checkin_at,
        custody:
          row.custody_id === null
            ? null
            : {
                id: row.custody_id,
                holderKind: row.holder_kind!,
                stakeId: row.stake_id,
                basis: row.basis,
              },
        occupancy:
          row.booking_id === null ? null : { bookingId: row.booking_id, channel: row.channel! },
      }));
    },
    async booking(tx, bookingId) {
      const { rows } = await sql<{
        id: string;
        second_home_id: string;
        channel: string;
        stake_id: string | null;
        state: string;
        checkin: string;
        checkout: string;
      }>`SELECT id, second_home_id, channel, stake_id, state, checkin_date::text AS checkin,
                checkout_date::text AS checkout
           FROM app.booking WHERE id = ${bookingId}::uuid`.execute(tx);
      const row = rows[0];
      if (row === undefined) return null;
      return {
        id: row.id,
        secondHomeId: row.second_home_id,
        channel: row.channel,
        stakeId: row.stake_id,
        state: row.state,
        checkin: row.checkin,
        checkout: row.checkout,
      };
    },
    async databaseInstant(tx) {
      const { rows } = await sql<{ at: string }>`SELECT ${ISO('clock_timestamp()')} AS at`.execute(
        tx,
      );
      return rows[0]!.at;
    },
    async closureReason(tx, offerId) {
      const { rows } = await sql<{ reason: string | null }>`
        SELECT reason FROM app.rental_offer_closure_reason(${offerId}::uuid)`.execute(tx);
      return rows[0]?.reason ?? null;
    },
    async recordClosing(tx, { id, offerId, operationId }) {
      const { rows } = await sql<{ to_state: 'withdrawn' | 'closed'; reason: string }>`
        INSERT INTO app.rental_offer_transition (id, offer_id, operation_id)
        VALUES (${id}::uuid, ${offerId}::uuid, ${operationId}::uuid)
        RETURNING to_state, reason`.execute(tx);
      return { toState: rows[0]!.to_state, reason: rows[0]!.reason };
    },
    async insertOffer(tx, row) {
      const { rows } = await sql<{ offered_at: string }>`
        INSERT INTO app.rental_offer (id, operation_id, offerer_party_id, holding_id, stake_id, booking_id,
                                      second_home_id, checkin, checkout, policy_id, commission_parameter_id)
        VALUES (${row.id}::uuid, ${row.operationId}::uuid, ${row.offererPartyId}::uuid, ${row.holdingId}::uuid,
                ${row.stakeId}::uuid, ${row.bookingId}::uuid, ${row.secondHomeId}::uuid, ${row.checkin}::date,
                ${row.checkout}::date, ${row.policyId}::uuid, ${row.commissionParameterId}::uuid)
        RETURNING ${ISO('offered_at')} AS offered_at`.execute(tx);
      return rows[0]!.offered_at;
    },
    async insertNights(tx, offerId, homeId, nights) {
      for (const night of nights)
        await sql`INSERT INTO app.rental_offer_night (offer_id, second_home_id, stay_date, custody_id)
                  VALUES (${offerId}::uuid, ${homeId}::uuid, ${night.stayDate}::date,
                          ${night.custodyId}::uuid)`.execute(tx);
    },
  };
}
