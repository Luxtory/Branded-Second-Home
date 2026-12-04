import { z } from 'zod';
import {
  recordLuxplusSettlement,
  sameLuxplusIntent,
  type BillingStore,
  type PaymentRecord,
} from '@/features/billing';
import type { EconomicTerms } from '@/features/pricing';
import { CommandRejection, type CommandHandler } from '@/features/platform';
import {
  assertLuxplusCapabilities,
  luxplusAttemptInput,
  luxplusDates,
  requireLuxplusInventory,
  resolveLuxplusReview,
  type LuxplusAttemptInput,
  type LuxplusInventoryNight,
  type LuxplusQuoteDependencies,
} from './luxplus-quote';

/** Evento da compra confirmada (AsyncAPI `booking.luxplus_confirmed`); a notificação chega na E3 (REQ-097). */
export const LUXPLUS_CONFIRMED = 'booking.luxplus_confirmed';

export const buyLuxplusInput = luxplusAttemptInput.extend({ payment_id: z.uuid().toLowerCase() });
export type BuyLuxplusInput = z.infer<typeof buyLuxplusInput>;
export type BuyLuxplusResult = { readonly booking_id: string; readonly settlement_id: string };

export interface BuyLuxplusDependencies<Tx> extends LuxplusQuoteDependencies<Tx> {
  readonly billing: BillingStore<Tx>;
  readonly recordSnapshot: (tx: Tx, operationId: string, terms: EconomicTerms) => Promise<void>;
  readonly openBooking: (
    tx: Tx,
    input: {
      operationId: string;
      partyId: string;
      secondHomeId: string;
      checkin: string;
      checkout: string;
    },
  ) => Promise<string>;
  readonly occupy: (
    tx: Tx,
    input: {
      operationId: string;
      bookingId: string;
      secondHomeId: string;
      nights: readonly LuxplusInventoryNight[];
      channel: 'luxplus';
    },
  ) => Promise<void>;
}

/** A tentativa pertence ao mesmo autor, party, chave, finalidade, valor e intenção (IDOR, ADR-006). */
export function matchesLuxplusPayment(
  payment: PaymentRecord,
  userId: string,
  key: string,
  input: LuxplusAttemptInput,
) {
  return (
    payment.createdByUserId === userId &&
    payment.payerPartyId === input.party_id &&
    payment.idempotencyKey === key &&
    payment.purpose === 'luxplus' &&
    payment.amountMinor.toString() === input.review.amount_minor &&
    payment.currency === input.review.currency &&
    sameLuxplusIntent(payment.luxplusIntent, input.review.revision)
  );
}

/**
 * `buy_luxplus` (REQ-070, REQ-066; TECH-053/054; plano W24 §4): autoriza → idempotência → BEGIN → delegação →
 * Membership `FOR SHARE` (classe 3) → noites (classe 5) → política, desconto e PRL compartilhados → revisão estrita (D3)
 * → custódias (classe 6) → snapshot, reserva, ocupações → pagamento (classe 8) e settlement → COMMIT → outbox. Preserva
 * custódia, Direito de Uso e Créditos; não remunera o cedente (BR-241, BR-245). O banco confere tudo de novo no COMMIT.
 */
export function createBuyLuxplusHandler<Tx>(
  deps: BuyLuxplusDependencies<Tx>,
): CommandHandler<BuyLuxplusInput, BuyLuxplusResult, Tx> {
  const { store } = deps;
  return {
    command: 'buy_luxplus',
    input: buyLuxplusInput,
    scope: (input) => ({ type: 'party', id: input.party_id }),
    secondHomeId: (input) => input.review.revision.second_home_id,
    async execute(context) {
      const { tx, locks, input, operationId, idempotencyKey, actor } = context;
      const partyId = input.party_id;
      if (actor.kind !== 'user' || actor.role !== 'titular' || actor.actingPartyId !== partyId)
        throw new CommandRejection('ERR_PERMISSION');
      const revision = input.review.revision;
      const { second_home_id: secondHomeId, checkin, checkout } = revision;
      const dates = luxplusDates(revision);
      const now = new Date(await deps.terms.databaseInstant(tx));
      if (!(await store.lockDelegation(tx, actor.userId, partyId, now)))
        throw new CommandRejection('ERR_PERMISSION');
      await assertLuxplusCapabilities(store, tx);
      await context.requireEligibleMembership([partyId]);

      const nightKeys = dates.map((date) => [secondHomeId, date] as const);
      for (const [home, date] of locks.claim('second_home_date', nightKeys))
        await store.lockNight(tx, home, date);
      const { terms } = await resolveLuxplusReview(deps, tx, locks, revision, input.review);
      locks.claim('balance_and_custody', nightKeys);
      const nights = await requireLuxplusInventory(deps, tx, secondHomeId, dates, true);
      const openingAt = new Date(await deps.terms.databaseInstant(tx));
      if (!(await store.hasCurrentHolding(tx, partyId, openingAt)))
        throw new CommandRejection('ERR_PERMISSION');

      await deps.recordSnapshot(tx, operationId, terms);
      const bookingId = await deps.openBooking(tx, {
        operationId,
        partyId,
        secondHomeId,
        checkin,
        checkout,
      });
      await deps.occupy(tx, { operationId, bookingId, secondHomeId, nights, channel: 'luxplus' });
      const { settlementId } = await recordLuxplusSettlement(
        { tx, locks, operationId },
        { store: deps.billing },
        {
          paymentId: input.payment_id,
          payerPartyId: partyId,
          actorUserId: actor.userId,
          idempotencyKey,
          intent: revision,
          amountMinor: BigInt(input.review.amount_minor),
          currency: input.review.currency,
        },
      );
      context.emit({
        type: LUXPLUS_CONFIRMED,
        dedupKey: `${LUXPLUS_CONFIRMED}:${bookingId}`,
        payload: {
          booking_id: bookingId,
          party_id: partyId,
          second_home_id: secondHomeId,
          checkin,
          checkout,
        },
      });
      context.audit({
        objectType: 'booking',
        objectId: bookingId,
        before: null,
        after: {
          channel: 'luxplus',
          state: 'confirmed',
          payment_id: input.payment_id,
          settlement_id: settlementId,
          amount_minor: input.review.amount_minor,
          currency: input.review.currency,
        },
      });
      return { booking_id: bookingId, settlement_id: settlementId };
    },
  };
}
