import { sql } from 'kysely';
import type { ExercisedAdminSession } from '@/features/admin';
import {
  getDatabase,
  recordAdminRead,
  systemClock,
  type Database,
  type DatabaseTransaction,
} from '@/features/platform';

/**
 * Leituras do Admin da locação externa (W25/E3; papel `admin`, AAL2 pelo gate; leituras auditadas). Lista segura: só a
 * Second Home, a modalidade e o período — nenhum documento, nome ou contato do Titular, e nenhum
 * dado do locatário (P-6, que o modelo nem tem). O estado é o efetivo do banco (D5-a); os valores apurados são lidos do
 * contrato e dos settlements gravados — nada é calculado aqui além da diferença exibida entre fatos gravados.
 */
const DIRECTORY_LIMIT = 200;

export interface AdminRentalOfferItem {
  readonly offerId: string;
  readonly secondHomeId: string;
  readonly label: string;
  readonly modality: 'owner' | 'co_owner';
  readonly checkin: string;
  readonly checkout: string;
}

export interface AdminRentalConfirmation {
  readonly bookingId: string;
  readonly channel: string;
  readonly externalReference: string;
  readonly grossMinor: string;
  readonly retainedMinor: string;
  readonly remittanceMinor: string;
  readonly commissionMinor: string;
  readonly netMinor: string;
  readonly closedRequests: number;
}

export interface AdminRentalOfferDetail extends AdminRentalOfferItem {
  readonly state: 'open' | 'withdrawn' | 'closed' | 'confirmed';
  readonly reason: string | null;
  readonly confirmation: AdminRentalConfirmation | null;
}

function auditRead(
  tx: DatabaseTransaction,
  session: ExercisedAdminSession,
  objectType: 'rental_offer_directory' | 'rental_offer',
  objectId: string,
) {
  return recordAdminRead(tx, {
    actor: { kind: 'user', userId: session.userId, actingPartyId: null, role: session.role },
    objectType,
    objectId,
    authorizationRef: session.authorizationRef,
    at: systemClock.now(),
  });
}

const OFFER_COLUMNS = sql`r.id, r.second_home_id, s.label, h.role, r.checkin::text AS checkin,
  r.checkout::text AS checkout`;

interface OfferRow {
  id: string;
  second_home_id: string;
  label: string;
  role: string;
  checkin: string;
  checkout: string;
}

const itemOf = (row: OfferRow): AdminRentalOfferItem => ({
  offerId: row.id,
  secondHomeId: row.second_home_id,
  label: row.label,
  modality: row.role === 'owner' ? 'owner' : 'co_owner',
  checkin: row.checkin,
  checkout: row.checkout,
});

/** Ofertas efetivas (abertas pelo predicado do banco), por período. */
export function readAdminRentalOffers(
  session: ExercisedAdminSession,
  db: Database = getDatabase(),
): Promise<readonly AdminRentalOfferItem[]> {
  return db.transaction().execute(async (tx) => {
    await auditRead(tx, session, 'rental_offer_directory', 'list');
    const { rows } = await sql<OfferRow>`
      SELECT ${OFFER_COLUMNS}
        FROM app.rental_offer r
        JOIN app.second_home s ON s.id = r.second_home_id
        JOIN app.holding h ON h.id = r.holding_id
       WHERE r.recorded_state = 'open'
         AND (SELECT e.state FROM app.rental_offer_effective_state(r.id) e) = 'open'
       ORDER BY r.checkin, r.id
       LIMIT ${DIRECTORY_LIMIT}`.execute(tx);
    return rows.map(itemOf);
  });
}

/** Uma oferta com o estado efetivo e, se confirmada, os fatos e a apuração gravados na mesma operação. */
export function readAdminRentalOffer(
  session: ExercisedAdminSession,
  offerId: string,
  db: Database = getDatabase(),
): Promise<AdminRentalOfferDetail | null> {
  return db.transaction().execute(async (tx) => {
    await auditRead(tx, session, 'rental_offer', offerId);
    const { rows } = await sql<
      OfferRow & {
        state: AdminRentalOfferDetail['state'];
        reason: string | null;
        op: string | null;
      }
    >`
      SELECT ${OFFER_COLUMNS}, e.state, e.reason, r.closed_by_operation AS op
        FROM app.rental_offer r
        JOIN app.second_home s ON s.id = r.second_home_id
        JOIN app.holding h ON h.id = r.holding_id
        CROSS JOIN LATERAL app.rental_offer_effective_state(r.id) e
       WHERE r.id = ${offerId}::uuid`.execute(tx);
    const row = rows[0];
    if (row === undefined) return null;
    const confirmation =
      row.state === 'confirmed' && row.op !== null ? await confirmationOf(tx, row.op) : null;
    return { ...itemOf(row), state: row.state, reason: row.reason, confirmation };
  });
}

async function confirmationOf(
  tx: DatabaseTransaction,
  operationId: string,
): Promise<AdminRentalConfirmation | null> {
  const { rows } = await sql<{
    booking_id: string;
    channel: string;
    external_reference: string;
    gross: string;
    retained: string;
    commission: string;
    net: string;
    closed: number;
  }>`
    SELECT c.booking_id, c.channel, c.external_reference,
           c.gross_amount_minor::text AS gross, c.channel_retained_amount_minor::text AS retained,
           coalesce((SELECT sum(t.amount_minor) FROM app.settlement t
                      WHERE t.operation_id = c.operation_id AND t.kind = 'rental'), 0)::text AS commission,
           coalesce((SELECT sum(t.amount_minor) FROM app.settlement t
                      WHERE t.operation_id = c.operation_id AND t.kind = 'titular_net'), 0)::text AS net,
           (SELECT count(*) FROM app.luxchange_request_transition q
             WHERE q.operation_id = c.operation_id)::int AS closed
      FROM app.rental_contract c
     WHERE c.operation_id = ${operationId}::uuid`.execute(tx);
  const row = rows[0];
  if (row === undefined) return null;
  return {
    bookingId: row.booking_id,
    channel: row.channel,
    externalReference: row.external_reference,
    grossMinor: row.gross,
    retainedMinor: row.retained,
    // Repasse = comissão + líquido gravados (o banco garante a igualdade com bruto − retido no COMMIT).
    remittanceMinor: (BigInt(row.commission) + BigInt(row.net)).toString(),
    commissionMinor: row.commission,
    netMinor: row.net,
    closedRequests: row.closed,
  };
}
