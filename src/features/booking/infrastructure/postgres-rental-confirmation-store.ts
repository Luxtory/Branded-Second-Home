import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { DatabaseTransaction } from '@/features/platform';
import type { ConfirmableOffer, RentalConfirmationStore } from '../application/confirm-rental';
import { createPostgresRentalOfferStore } from './postgres-rental-offer-store';

interface OfferRow {
  id: string;
  offerer_party_id: string;
  holding_id: string;
  stake_id: string | null;
  booking_id: string | null;
  second_home_id: string;
  checkin: string;
  checkout: string;
  policy_id: string;
  commission_parameter_id: string;
  recorded_state: ConfirmableOffer['recordedState'];
}

const toOffer = (row: OfferRow): ConfirmableOffer => ({
  id: row.id,
  offererPartyId: row.offerer_party_id,
  holdingId: row.holding_id,
  stakeId: row.stake_id,
  bookingId: row.booking_id,
  secondHomeId: row.second_home_id,
  checkin: row.checkin,
  checkout: row.checkout,
  policyId: row.policy_id,
  commissionParameterId: row.commission_parameter_id,
  recordedState: row.recorded_state,
});

async function readOffer(tx: DatabaseTransaction, offerId: string, lock: boolean) {
  const { rows } = await sql<OfferRow>`
    SELECT id, offerer_party_id, holding_id, stake_id, booking_id, second_home_id, checkin::text AS checkin,
           checkout::text AS checkout, policy_id, commission_parameter_id, recorded_state
      FROM app.rental_offer WHERE id = ${offerId}::uuid ${lock ? sql`FOR UPDATE` : sql``}`.execute(
    tx,
  );
  return rows[0] === undefined ? null : toOffer(rows[0]);
}

/**
 * Confirmação da locação por SQL direto do servidor (W25/E2). As travas consultivas usam as chaves dos gatilhos e são
 * reentrantes; instantes, estado e motivo vêm do banco. O contrato não tem nenhum campo do locatário (P-6).
 */
export function createPostgresRentalConfirmationStore(): RentalConfirmationStore<DatabaseTransaction> {
  const offers = createPostgresRentalOfferStore();
  return {
    capability: offers.capability,
    lockStake: offers.lockStake,
    lockNights: offers.lockNights,
    lockBooking: offers.lockBooking,
    closureReason: offers.closureReason,
    offer: (tx, offerId) => readOffer(tx, offerId, false),
    lockOffer: (tx, offerId) => readOffer(tx, offerId, true),
    async lockMembership(tx, partyId) {
      const { rows } = await sql<{ state: string }>`
        SELECT state FROM app.membership WHERE party_id = ${partyId}::uuid FOR SHARE`.execute(tx);
      return rows[0]?.state ?? null;
    },
    async offerNights(tx, offerId) {
      const { rows } = await sql<{ stay_date: string; custody_id: string }>`
        SELECT stay_date::text AS stay_date, custody_id FROM app.rental_offer_night
         WHERE offer_id = ${offerId}::uuid ORDER BY stay_date`.execute(tx);
      return rows.map((row) => ({ stayDate: row.stay_date, custodyId: row.custody_id }));
    },
    async recordConfirmation(tx, { id, offerId, operationId }) {
      await sql`INSERT INTO app.rental_offer_transition (id, offer_id, operation_id)
                VALUES (${id}::uuid, ${offerId}::uuid, ${operationId}::uuid)`.execute(tx);
    },
    async releaseCeded(tx, bookingId, operationId) {
      const result = await sql`UPDATE app.date_occupancy
           SET released_at = now(), release_reason = 'ceded', released_by_operation = ${operationId}::uuid
         WHERE booking_id = ${bookingId}::uuid AND channel = 'own_use' AND released_at IS NULL`.execute(
        tx,
      );
      return Number(result.numAffectedRows ?? 0n);
    },
    async openBooking(tx, input) {
      const id = randomUUID();
      await sql`INSERT INTO app.booking
        (id, second_home_id, channel, holding_id, stake_id, checkin_date, checkout_date, state, opened_by_operation)
        VALUES (${id}::uuid, ${input.secondHomeId}::uuid, 'rental_external', ${input.holdingId}::uuid,
                ${input.stakeId}::uuid, ${input.checkin}::date, ${input.checkout}::date, 'confirmed',
                ${input.operationId}::uuid)`.execute(tx);
      return id;
    },
    async occupy(tx, input) {
      for (const night of input.nights)
        await sql`INSERT INTO app.date_occupancy
            (id, second_home_id, stay_date, booking_id, channel, custody_id, stake_id, opened_by_operation)
          VALUES (${randomUUID()}::uuid, ${input.secondHomeId}::uuid, ${night.stayDate}::date, ${input.bookingId}::uuid,
                  'rental_external', ${night.custodyId}::uuid, ${input.stakeId}::uuid,
                  ${input.operationId}::uuid)`.execute(tx);
    },
    async insertContract(tx, row) {
      const id = randomUUID();
      await sql`INSERT INTO app.rental_contract (id, operation_id, offer_id, booking_id, second_home_id, channel,
          external_reference, authorization_ref, gross_amount_minor, channel_retained_amount_minor, currency)
        VALUES (${id}::uuid, ${row.operationId}::uuid, ${row.offerId}::uuid, ${row.bookingId}::uuid,
                ${row.secondHomeId}::uuid, ${row.channel}, ${row.externalReference}, ${row.authorizationRef},
                ${row.grossAmountMinor.toString()}::bigint, ${row.channelRetainedAmountMinor.toString()}::bigint,
                ${row.currency})`.execute(tx);
      return id;
    },
  };
}
