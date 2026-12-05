import { randomUUID } from 'node:crypto';
import {
  CapabilityNotActivatedError,
  CommandRejection,
  type CommandHandler,
} from '@/features/platform';
import { resolveEconomicTerms, type EconomicTermsStore } from '@/features/pricing';
import {
  RENTAL_COMMISSION_KEY,
  RENTAL_EXTERNAL_CAPABILITY,
  RENTAL_POLICY_MECHANISM,
  authorizeRentalInput,
  evaluateRentalOffer,
  rentalOfferDates,
  type AuthorizeRentalInput,
  type RentalOfferStore,
} from './rental-offer';

export type AuthorizeRentalResult = {
  readonly offer_id: string;
  readonly state: 'open';
  readonly second_home_id: string;
  readonly checkin: string;
  readonly checkout: string;
  readonly booking_id: string | null;
  readonly policy_id: string;
  readonly commission_rate_parameter_id: string;
  readonly commission_rate: string;
  readonly offered_at: string;
};

export interface AuthorizeRentalDependencies<Tx> {
  readonly store: RentalOfferStore<Tx>;
  readonly terms: EconomicTermsStore<Tx>;
  readonly newId?: () => string;
}

/**
 * `authorize_rental` (REQ-041, REQ-042, PD-009; TECH-024 `03` v3.21, TECH-051, TECH-053/054; plano W25 §4): K9 →
 * ofertas abertas do período (classe 2) → Membership `FOR SHARE` (3) → representação e holding → Ação (4, Co-Owner) →
 * noites (5) → reserva Co-Owner → revarredura → capacidade própria disponível (D4) → política e comissão vigentes iguais
 * às aceitas (D3) → fechamento provado das ofertas inefetivas que ocupam a vaga (D5-a, prova 2) → oferta e noites →
 * auditoria. Nenhum efeito em custódia, ocupação, reserva, Direito de Uso, Créditos ou settlement (conferido no COMMIT).
 */
export function createAuthorizeRentalHandler<Tx>(
  deps: AuthorizeRentalDependencies<Tx>,
): CommandHandler<AuthorizeRentalInput, AuthorizeRentalResult, Tx> {
  const { store } = deps;
  const newId = deps.newId ?? randomUUID;
  return {
    command: 'authorize_rental',
    input: authorizeRentalInput,
    secondHomeId: (input) => input.second_home_id,
    scope: (input) => ({ type: 'second_home', id: input.second_home_id }),
    async execute(context) {
      const { tx, locks, input, actor, operationId } = context;
      if (actor.kind !== 'user' || actor.role !== 'titular' || actor.actingPartyId === null)
        throw new CommandRejection('ERR_PERMISSION');
      const partyId = actor.actingPartyId;
      const home = input.second_home_id;
      const dates = rentalOfferDates(input);
      if (!(await store.capability(tx)))
        throw new CapabilityNotActivatedError(RENTAL_EXTERNAL_CAPABILITY);

      const occupants = await store.openOffersOverlapping(tx, home, input.checkin, input.checkout);
      const locked = await store.lockOffers(tx, locks.claim('rental_offer', occupants));
      await context.requireEligibleMembership([partyId]);
      const holding = await store.lockRepresentation(tx, {
        userId: actor.userId,
        partyId,
        secondHomeId: home,
        at: context.now,
      });
      if (holding === null) throw new CommandRejection('ERR_PERMISSION');
      if (holding.stakeId !== null)
        for (const key of locks.claim('stake', [holding.stakeId])) await store.lockStake(tx, key);
      const nightKeys = locks.claim(
        'second_home_date',
        dates.map((date) => [home, date] as const),
      );
      await store.lockNights(
        tx,
        home,
        nightKeys.map(([, date]) => date),
      );
      const bookingId = input.booking_id ?? null;
      if (bookingId !== null)
        for (const key of locks.claim('booking', [bookingId])) await store.lockBooking(tx, key);
      await store.rescan(
        tx,
        home,
        input.checkin,
        input.checkout,
        locked.map((offer) => offer.id),
      );

      const verdict = evaluateRentalOffer({
        holding,
        secondHomeId: home,
        dates,
        checkin: input.checkin,
        checkout: input.checkout,
        facts: await store.nightFacts(tx, home, dates),
        booking: bookingId === null ? null : await store.booking(tx, bookingId),
        bookingRequested: bookingId !== null,
        nowMs: Date.parse(await store.databaseInstant(tx)),
      });
      if (!verdict.ok) throw new CommandRejection('ERR_CAPACITY_UNAVAILABLE');

      const terms = await resolveEconomicTerms(tx, locks, deps.terms, {
        parameters: [RENTAL_COMMISSION_KEY],
        policy: { mechanism: RENTAL_POLICY_MECHANISM },
      });
      const commission = terms.parameters.rental_commission_rate!;
      const policyId = terms.policy!.policyId;
      if (
        policyId !== input.policy_id ||
        commission.parameterId !== input.commission_rate_parameter_id
      )
        throw new CommandRejection('ERR_RENTAL_TERMS_CHANGED');

      // D5-a, prova 2: quem precisa da vaga registra o fechamento já provado; oferta ainda efetiva recusa.
      for (const offer of locked)
        if ((await store.closureReason(tx, offer.id)) === null)
          throw new CommandRejection('ERR_CAPACITY_UNAVAILABLE');
      const closed: { offer_id: string; reason: string }[] = [];
      for (const offer of locked) {
        const closing = await store.recordClosing(tx, {
          id: newId(),
          offerId: offer.id,
          operationId,
        });
        closed.push({ offer_id: offer.id, reason: closing.reason });
      }

      const offerId = newId();
      const offeredAt = await store.insertOffer(tx, {
        id: offerId,
        operationId,
        offererPartyId: partyId,
        holdingId: holding.id,
        stakeId: holding.stakeId,
        bookingId,
        secondHomeId: home,
        checkin: input.checkin,
        checkout: input.checkout,
        policyId,
        commissionParameterId: commission.parameterId,
      });
      await store.insertNights(tx, offerId, home, verdict.nights);
      context.audit({
        objectType: 'rental_offer',
        objectId: offerId,
        before: null,
        after: {
          act: 'authorize_rental',
          state: 'open',
          second_home_id: home,
          holding_id: holding.id,
          booking_id: bookingId,
          checkin: input.checkin,
          checkout: input.checkout,
          policy_id: policyId,
          commission_rate_parameter_id: commission.parameterId,
          resolved_at: terms.resolvedAt,
          closed_offers: closed,
        },
      });
      return {
        offer_id: offerId,
        state: 'open',
        second_home_id: home,
        checkin: input.checkin,
        checkout: input.checkout,
        booking_id: bookingId,
        policy_id: policyId,
        commission_rate_parameter_id: commission.parameterId,
        commission_rate: commission.value,
        offered_at: offeredAt,
      };
    },
  };
}
