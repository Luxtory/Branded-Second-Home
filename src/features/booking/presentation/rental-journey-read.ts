import { sql } from 'kysely';
import type { VerifiedSession } from '@/features/identity';
import {
  withUserThenServerRead,
  type Database,
  type DatabaseTransaction,
} from '@/features/platform';
import { createPostgresRentalOfferStore } from '../infrastructure/postgres-rental-offer-store';

/**
 * Leituras da jornada de oferta do Titular (W25/E3; TECH-052, padrão W12/W24): a primeira fase, como `authenticated`,
 * prova pela RLS a party representada e as holdings vigentes dela; a segunda, no mesmo instantâneo e só leitura, lista
 * o que pode ser ofertado com os mesmos critérios do command (TECH-023, D4) — apenas para orientar a escolha: o command
 * revalida tudo sob as travas. Nenhuma leitura escreve; nada de outra party é lido. `null` = party não representada.
 */
export interface RentalHolding {
  readonly holdingId: string;
  readonly secondHomeId: string;
  readonly label: string;
  readonly modality: 'owner' | 'co_owner';
}

export interface OfferableBooking {
  readonly bookingId: string;
  readonly secondHomeId: string;
  readonly label: string;
  readonly checkin: string;
  readonly checkout: string;
}

export interface RentalStart {
  /** K9 `rental_external` (estado global). Fechada: nada é anunciado nem ofertável. */
  readonly open: boolean;
  readonly holdings: readonly RentalHolding[];
  /** Noites ofertáveis da Second Home escolhida (Owner); `null` sem escolha. */
  readonly calendar: { readonly home: RentalHolding; readonly dates: readonly string[] } | null;
  readonly bookings: readonly OfferableBooking[];
}

const store = createPostgresRentalOfferStore();

async function visibleHoldings(tx: DatabaseTransaction, partyId: string) {
  const party = await tx
    .selectFrom('app.party')
    .select('id')
    .where('id', '=', partyId)
    .executeTakeFirst();
  if (party === undefined) return null;
  const rows = await tx
    .selectFrom('app.holding as h')
    .innerJoin('app.second_home as s', 's.id', 'h.second_home_id')
    .select(['h.id', 'h.second_home_id', 'h.role', 's.label'])
    .where('h.party_id', '=', partyId)
    .where(sql<boolean>`h.valid_from <= clock_timestamp()`)
    .where(sql<boolean>`(h.valid_until IS NULL OR h.valid_until > clock_timestamp())`)
    .orderBy('s.label')
    .execute();
  return rows.map((row): RentalHolding => ({
    holdingId: row.id,
    secondHomeId: row.second_home_id,
    label: row.label,
    modality: row.role === 'owner' ? 'owner' : 'co_owner',
  }));
}

/** K9 lida fora de qualquer party (a Área do Titular só anuncia a jornada com a capability ativa). */
export function rentalOpen(db: Database) {
  return db
    .transaction()
    .setAccessMode('read only')
    .execute((tx) => store.capability(tx));
}

export function readRentalStart(
  db: Database,
  session: VerifiedSession,
  partyId: string,
  homeId: string | null,
): Promise<RentalStart | null> {
  return withUserThenServerRead(
    db,
    { sub: session.userId, role: 'authenticated' },
    (tx) => visibleHoldings(tx, partyId),
    async (tx, holdings) => {
      const open = await store.capability(tx);
      if (!open) return { open, holdings, calendar: null, bookings: [] };
      const home = holdings.find(
        (holding) => holding.secondHomeId === homeId && holding.modality === 'owner',
      );
      let calendar: RentalStart['calendar'] = null;
      if (home !== undefined) {
        // Owner (TECH-023): custódia `owner` ativa, noite futura sem ocupação ativa e fora de oferta efetiva.
        const { rows } = await sql<{ date: string }>`
          SELECT d.stay_date::text AS date
            FROM app.second_home_date d
            JOIN app.date_custody k ON k.second_home_id = d.second_home_id AND k.stay_date = d.stay_date
                                   AND k.closed_at IS NULL AND k.holder_kind = 'owner'
           WHERE d.second_home_id = ${home.secondHomeId}::uuid AND d.checkin_at > clock_timestamp()
             AND NOT EXISTS (SELECT 1 FROM app.date_occupancy o
                              WHERE o.second_home_id = d.second_home_id AND o.stay_date = d.stay_date
                                AND o.released_at IS NULL)
             AND NOT EXISTS (SELECT 1 FROM app.rental_offer r
                              WHERE r.second_home_id = d.second_home_id AND r.recorded_state = 'open'
                                AND d.stay_date >= r.checkin AND d.stay_date < r.checkout
                                AND (SELECT e.state FROM app.rental_offer_effective_state(r.id) e) = 'open')
           ORDER BY d.stay_date`.execute(tx);
        calendar = { home, dates: rows.map(({ date }) => date) };
      }
      const coOwner = holdings.filter((holding) => holding.modality === 'co_owner');
      const bookings =
        coOwner.length === 0
          ? []
          : // Co-Owner (D4): a própria reserva de uso próprio inteira, confirmada, não iniciada e sem oferta efetiva.
            (
              await sql<{
                id: string;
                second_home_id: string;
                checkin: string;
                checkout: string;
              }>`
                SELECT b.id, b.second_home_id, b.checkin_date::text AS checkin, b.checkout_date::text AS checkout
                  FROM app.booking b
                  JOIN app.second_home_date d ON d.second_home_id = b.second_home_id AND d.stay_date = b.checkin_date
                 WHERE b.holding_id = ANY(${coOwner.map((holding) => holding.holdingId)}::uuid[])
                   AND b.channel = 'own_use' AND b.state = 'confirmed' AND b.stake_id IS NOT NULL
                   AND d.checkin_at > clock_timestamp()
                   AND NOT EXISTS (SELECT 1 FROM app.rental_offer r WHERE r.booking_id = b.id
                                     AND (SELECT e.state FROM app.rental_offer_effective_state(r.id) e)
                                         IN ('open', 'confirmed'))
                 ORDER BY b.checkin_date, b.id`.execute(tx)
            ).rows.map((row): OfferableBooking => ({
              bookingId: row.id,
              secondHomeId: row.second_home_id,
              label: coOwner.find((holding) => holding.secondHomeId === row.second_home_id)!.label,
              checkin: row.checkin,
              checkout: row.checkout,
            }));
      return { open, holdings, calendar, bookings };
    },
  );
}

/**
 * Revisão: a holding vigente da party na Second Home (RLS) e, no Co-Owner, a reserva própria com o mesmo período. Os
 * termos vêm de `rentalOfferTerms`. `null` = party ou holding fora do alcance do usuário, ou reserva que não é dela.
 */
export function readRentalReview(
  db: Database,
  session: VerifiedSession,
  input: {
    readonly partyId: string;
    readonly secondHomeId: string;
    readonly checkin: string;
    readonly checkout: string;
    readonly bookingId: string | null;
  },
): Promise<{ readonly holding: RentalHolding; readonly open: boolean } | null> {
  return withUserThenServerRead(
    db,
    { sub: session.userId, role: 'authenticated' },
    async (tx) => {
      const holdings = await visibleHoldings(tx, input.partyId);
      return holdings?.find((holding) => holding.secondHomeId === input.secondHomeId) ?? null;
    },
    async (tx, holding) => {
      if ((holding.modality === 'co_owner') !== (input.bookingId !== null)) return null;
      if (input.bookingId !== null) {
        const booking = await tx
          .selectFrom('app.booking')
          .select('id')
          .where('id', '=', input.bookingId)
          .where('holding_id', '=', holding.holdingId)
          .where(sql<boolean>`checkin_date = ${input.checkin}::date`)
          .where(sql<boolean>`checkout_date = ${input.checkout}::date`)
          .executeTakeFirst();
        if (booking === undefined) return null;
      }
      return { holding, open: await store.capability(tx) };
    },
  );
}
