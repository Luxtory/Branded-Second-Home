import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { DatabaseTransaction } from '@/features/platform';

/** Opens the party booking tied to the command's economic snapshot (REQ-065, migration 75). */
export async function openDirectBooking(
  tx: DatabaseTransaction,
  input: {
    readonly operationId: string;
    readonly partyId: string;
    readonly secondHomeId: string;
    readonly checkin: string;
    readonly checkout: string;
  },
): Promise<string> {
  const id = randomUUID();
  await sql`INSERT INTO app.booking
    (id, second_home_id, channel, party_id, checkin_date, checkout_date, state, opened_by_operation)
    VALUES (${id}::uuid, ${input.secondHomeId}::uuid, 'luxchange_direct', ${input.partyId}::uuid,
            ${input.checkin}::date, ${input.checkout}::date, 'confirmed', ${input.operationId}::uuid)`.execute(
    tx,
  );
  return id;
}

/** Opens the Luxplus booking of the acting party in `buy_luxplus` (REQ-070, migration 76). */
export async function openLuxplusBooking(
  tx: DatabaseTransaction,
  input: {
    readonly operationId: string;
    readonly partyId: string;
    readonly secondHomeId: string;
    readonly checkin: string;
    readonly checkout: string;
  },
): Promise<string> {
  const id = randomUUID();
  await sql`INSERT INTO app.booking
    (id, second_home_id, channel, party_id, checkin_date, checkout_date, state, opened_by_operation)
    VALUES (${id}::uuid, ${input.secondHomeId}::uuid, 'luxplus', ${input.partyId}::uuid,
            ${input.checkin}::date, ${input.checkout}::date, 'confirmed', ${input.operationId}::uuid)`.execute(
    tx,
  );
  return id;
}
