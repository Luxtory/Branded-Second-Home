import { z } from 'zod';
import { CommandRejection } from '@/features/platform';
import { MAX_PRL_NIGHTS } from '@/features/pricing';

/**
 * Oferta de locação externa (W25/E1; REQ-041, REQ-042, REQ-071, PD-009; TECH-023, TECH-024 `03` v3.21, TECH-051,
 * TECH-053; plano `w25-locacao-externa.md` D3–D5). A oferta é exposição sem compromisso: nada aqui altera custódia,
 * ocupação, reserva, Direito de Uso, Créditos ou settlement. O banco confere de novo cada fato e a completude no COMMIT.
 */
export const RENTAL_EXTERNAL_CAPABILITY = 'rental_external';
export const RENTAL_COMMISSION_KEY = 'rental_commission_rate';
export const RENTAL_POLICY_MECHANISM = 'rental_external';

const uuid = z.uuid().toLowerCase();

export const authorizeRentalInput = z.strictObject({
  second_home_id: uuid,
  /** Período `[entrada, saída)`. Co-Owner: exatamente o da reserva ofertada (D4). */
  checkin: z.iso.date(),
  checkout: z.iso.date(),
  /** Reserva Co-Owner inteira ofertada (D4); ausente na oferta Owner. */
  booking_id: uuid.optional(),
  /** Versões exibidas e aceitas pelo Titular antes de ofertar (D3, PD-009). */
  policy_id: uuid,
  commission_rate_parameter_id: uuid,
});
export type AuthorizeRentalInput = z.infer<typeof authorizeRentalInput>;

export const withdrawRentalOfferInput = z.strictObject({ party_id: uuid, offer_id: uuid });
export type WithdrawRentalOfferInput = z.infer<typeof withdrawRentalOfferInput>;

/** Estado efetivo (D5-a): o gravado nunca é exposto sozinho. */
export type RentalOfferState = 'open' | 'withdrawn' | 'closed';

export interface RentalOfferHolding {
  readonly id: string;
  readonly modality: 'owner' | 'co_owner';
  readonly stakeId: string | null;
}

export interface RentalNightFact {
  readonly stayDate: string;
  readonly checkinAt: string;
  readonly custody: {
    readonly id: string;
    readonly holderKind: string;
    readonly stakeId: string | null;
    readonly basis: string | null;
  } | null;
  readonly occupancy: { readonly bookingId: string; readonly channel: string } | null;
}

export interface RentalOfferBooking {
  readonly id: string;
  readonly secondHomeId: string;
  readonly channel: string;
  readonly stakeId: string | null;
  readonly state: string;
  readonly checkin: string;
  readonly checkout: string;
}

/** Oferta travada na classe 2 (estado gravado: só o command o lê, sempre com o predicado). */
export interface LockedRentalOffer {
  readonly id: string;
  readonly offererPartyId: string;
  readonly secondHomeId: string;
  readonly recordedState: RentalOfferState;
}

export interface RentalOfferStore<Tx> {
  /** Linha da K9 (lida dentro da transação, como as demais capabilities). */
  capability(tx: Tx): Promise<boolean>;
  /** Ofertas gravadas como abertas que tocam o período (sem trava). */
  openOffersOverlapping(
    tx: Tx,
    homeId: string,
    checkin: string,
    checkout: string,
  ): Promise<string[]>;
  /** Classe 2: `FOR UPDATE` nas ofertas, na ordem recebida (crescente). */
  lockOffers(tx: Tx, offerIds: readonly string[]): Promise<LockedRentalOffer[]>;
  /** Depois das noites: oferta aberta fora do conjunto travado → `40001` (nova tentativa com a mesma chave). */
  rescan(
    tx: Tx,
    homeId: string,
    checkin: string,
    checkout: string,
    locked: readonly string[],
  ): Promise<void>;
  /** Delegação vigente travada (`FOR SHARE`) e holding vigente da party na Second Home. */
  lockRepresentation(
    tx: Tx,
    input: { userId: string; partyId: string; secondHomeId: string; at: Date },
  ): Promise<RentalOfferHolding | null>;
  lockDelegation(tx: Tx, userId: string, partyId: string, at: Date): Promise<boolean>;
  lockStake(tx: Tx, stakeId: string): Promise<void>;
  lockNights(tx: Tx, homeId: string, dates: readonly string[]): Promise<void>;
  lockBooking(tx: Tx, bookingId: string): Promise<void>;
  nightFacts(tx: Tx, homeId: string, dates: readonly string[]): Promise<RentalNightFact[]>;
  booking(tx: Tx, bookingId: string): Promise<RentalOfferBooking | null>;
  databaseInstant(tx: Tx): Promise<string>;
  /** `app.rental_offer_closure_reason`: `null` = ainda efetiva. */
  closureReason(tx: Tx, offerId: string): Promise<string | null>;
  /** Transição decidida pelo banco (`withdrawn` ou `closed` com o motivo provado). */
  recordClosing(
    tx: Tx,
    input: { id: string; offerId: string; operationId: string },
  ): Promise<{ readonly toState: 'withdrawn' | 'closed'; readonly reason: string }>;
  insertOffer(
    tx: Tx,
    row: {
      id: string;
      operationId: string;
      offererPartyId: string;
      holdingId: string;
      stakeId: string | null;
      bookingId: string | null;
      secondHomeId: string;
      checkin: string;
      checkout: string;
      policyId: string;
      commissionParameterId: string;
    },
  ): Promise<string>;
  insertNights(
    tx: Tx,
    offerId: string,
    homeId: string,
    nights: readonly { stayDate: string; custodyId: string }[],
  ): Promise<void>;
}

const DAY_MS = 86_400_000;

/** Noites `[entrada, saída)`: uma basta, até o limite técnico do PRL (366). Fora disso → `ERR_VALIDATION`. */
export function rentalOfferDates(period: { checkin: string; checkout: string }): string[] {
  const start = Date.parse(`${period.checkin}T00:00:00Z`);
  const end = Date.parse(`${period.checkout}T00:00:00Z`);
  const count = (end - start) / DAY_MS;
  if (!Number.isInteger(count) || count < 1 || count > MAX_PRL_NIGHTS)
    throw new CommandRejection('ERR_VALIDATION');
  return Array.from({ length: count }, (_, index) =>
    new Date(start + index * DAY_MS).toISOString().slice(0, 10),
  );
}

export type RentalOfferVerdict =
  | { readonly ok: true; readonly nights: readonly { stayDate: string; custodyId: string }[] }
  | { readonly ok: false };

/**
 * Capacidade ofertável (D4; TECH-023; "Reserva Owner precisa ser cancelada antes de cessão/locação"): Owner = noites
 * `owner` livres; Co-Owner = a reserva própria inteira, confirmada, de uso próprio, com as noites `reserved_right` da
 * mesma Ação. Período não iniciado pelo relógio do banco. Complemento efetivo não recusa (TECH-024).
 */
export function evaluateRentalOffer(input: {
  readonly holding: RentalOfferHolding;
  readonly secondHomeId: string;
  readonly dates: readonly string[];
  readonly checkin: string;
  readonly checkout: string;
  readonly facts: readonly RentalNightFact[];
  readonly booking: RentalOfferBooking | null;
  readonly bookingRequested: boolean;
  readonly nowMs: number;
}): RentalOfferVerdict {
  const { holding, facts, booking } = input;
  const first = facts[0];
  if (
    facts.length !== input.dates.length ||
    facts.some((fact, index) => fact.stayDate !== input.dates[index]) ||
    first === undefined ||
    Date.parse(first.checkinAt) <= input.nowMs
  )
    return { ok: false };
  const coOwner = holding.modality === 'co_owner';
  if (coOwner !== input.bookingRequested) return { ok: false };
  if (
    coOwner &&
    (booking === null ||
      booking.secondHomeId !== input.secondHomeId ||
      booking.channel !== 'own_use' ||
      booking.state !== 'confirmed' ||
      booking.stakeId !== holding.stakeId ||
      booking.checkin !== input.checkin ||
      booking.checkout !== input.checkout)
  )
    return { ok: false };
  const nights: { stayDate: string; custodyId: string }[] = [];
  for (const fact of facts) {
    const custody = fact.custody;
    if (custody === null) return { ok: false };
    const offerable = coOwner
      ? custody.holderKind === 'use_right' &&
        custody.basis === 'reserved_right' &&
        custody.stakeId === holding.stakeId &&
        fact.occupancy?.channel === 'own_use' &&
        fact.occupancy.bookingId === booking?.id
      : custody.holderKind === 'owner' && fact.occupancy === null;
    if (!offerable) return { ok: false };
    nights.push({ stayDate: fact.stayDate, custodyId: custody.id });
  }
  return { ok: true, nights };
}
