import { sql } from 'kysely';
import type { DatabaseTransaction } from '@/features/platform';

export interface DirectInventoryNight {
  readonly date: string;
  readonly custodyId: string;
}

// Same inventory predicate for discovery and the command's revalidation.
const available = sql`d.checkin_at > clock_timestamp()
  AND c.closed_at IS NULL AND c.holder_kind = 'luxtory' AND c.purpose = 'inventory'
  AND c.inventory_origin IN ('annual_allocation', 'luxchange_cession', 'recovered_future_capacity')
  AND NOT EXISTS (
    SELECT 1 FROM app.date_occupancy o WHERE o.second_home_id = d.second_home_id
      AND o.stay_date = d.stay_date AND o.released_at IS NULL)`;

export async function listDirectInventoryHomes(tx: DatabaseTransaction) {
  const { rows } = await sql<{ id: string; label: string; timezone: string }>`
    SELECT s.id, s.label, s.timezone FROM app.second_home s
     WHERE EXISTS (
       SELECT 1 FROM app.second_home_date d JOIN app.date_custody c USING (second_home_id, stay_date)
        WHERE d.second_home_id = s.id AND ${available})
     ORDER BY s.label, s.id`.execute(tx);
  return rows;
}

/** Availability from sealed dates, the current custody and active occupancies (TECH-023, TECH-061). */
export async function directInventoryNights(
  tx: DatabaseTransaction,
  secondHomeId: string,
  dates: readonly string[],
  lockCustodies: boolean,
): Promise<readonly DirectInventoryNight[]> {
  const { rows } = await sql<{ date: string; custody_id: string }>`
    SELECT d.stay_date::text AS date, c.id AS custody_id
      FROM app.second_home_date d
      JOIN app.date_custody c USING (second_home_id, stay_date)
     WHERE d.second_home_id = ${secondHomeId}::uuid AND d.stay_date = ANY(${[...dates]}::date[])
       AND ${available}
     ORDER BY d.stay_date ${lockCustodies ? sql`FOR SHARE OF c` : sql``}`.execute(tx);
  return rows.map((row) => ({ date: row.date, custodyId: row.custody_id }));
}

export async function occupyDirectInventory(
  tx: DatabaseTransaction,
  input: {
    readonly operationId: string;
    readonly bookingId: string;
    readonly secondHomeId: string;
    readonly nights: readonly DirectInventoryNight[];
    /** Canal da ocupação sobre o Inventário Luxtory: Direct (padrão) ou, desde a W24, Luxplus (TECH-023). */
    readonly channel?: 'luxchange_direct' | 'luxplus';
  },
): Promise<void> {
  await sql`INSERT INTO app.date_occupancy
    (id, second_home_id, stay_date, booking_id, channel, custody_id, opened_by_operation)
    SELECT gen_random_uuid(), ${input.secondHomeId}::uuid, n.date, ${input.bookingId}::uuid,
           ${input.channel ?? 'luxchange_direct'}, n.custody, ${input.operationId}::uuid
      FROM unnest(${input.nights.map(({ date }) => date)}::date[],
                  ${input.nights.map(({ custodyId }) => custodyId)}::uuid[]) n(date, custody)
     ORDER BY n.date`.execute(tx);
}
