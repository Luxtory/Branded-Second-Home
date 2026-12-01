import { z } from 'zod';
import {
  chargeLuxchangeFee,
  lockPayments,
  recordFeeSettlement,
  reverseLuxchangeFee,
  sameDirectIntent,
  type BillingStore,
  type PaymentRecord,
} from '@/features/billing';
import { consumeDirectCredits } from '@/features/credits';
import type { DirectInventoryNight } from '@/features/inventory';
import type { EconomicTerms } from '@/features/pricing';
import { CommandRejection, type CommandHandler } from '@/features/platform';
import {
  assertDirectCapabilities,
  directAttemptInput,
  directDates,
  requireDirectInventory,
  resolveDirectReview,
  type DirectAttemptInput,
  type DirectQuoteDependencies,
} from './direct-quote';
import { DIRECT_CONFIRMED } from './direct-events';
import { requestClosedEvent } from './request-events';
import type { RequestStore } from './request-ports';

export const createDirectInput = directAttemptInput.extend({ payment_id: z.uuid().toLowerCase() });
export type CreateDirectInput = z.infer<typeof createDirectInput>;
export type CreateDirectResult = {
  readonly booking_id: string;
  readonly refund_ids: readonly string[];
};

export { DIRECT_CONFIRMED } from './direct-events';

export interface DirectCommandDependencies<Tx> extends DirectQuoteDependencies<Tx> {
  readonly store: DirectQuoteDependencies<Tx>['store'] &
    Pick<RequestStore<Tx>, 'lockRequests' | 'lockDelegation' | 'lockNight' | 'insertClosing'> & {
      pendingRequests(
        tx: Tx,
        period: CreateDirectInput['review']['revision'],
      ): Promise<readonly string[]>;
      rescan(
        tx: Tx,
        period: CreateDirectInput['review']['revision'],
        lockedIds: readonly string[],
      ): Promise<void>;
    };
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
      nights: readonly DirectInventoryNight[];
    },
  ) => Promise<void>;
}

export function matchesDirectPayment(
  payment: PaymentRecord,
  userId: string,
  key: string,
  input: DirectAttemptInput,
) {
  return (
    payment.createdByUserId === userId &&
    payment.payerPartyId === input.party_id &&
    payment.idempotencyKey === key &&
    payment.purpose === 'luxchange_fee' &&
    payment.amountMinor.toString() === input.review.fee_amount_minor &&
    payment.currency === input.review.fee_currency &&
    sameDirectIntent(payment.directIntent, input.review.revision)
  );
}

/** REQ-065, TECH-053/054. The E1 guards verify the same effects again at COMMIT. */
export function createDirectHandler<Tx>(
  deps: DirectCommandDependencies<Tx>,
): CommandHandler<CreateDirectInput, CreateDirectResult, Tx> {
  const { store } = deps;
  return {
    command: 'create_direct',
    input: createDirectInput,
    scope: (input) => ({ type: 'party', id: input.party_id }),
    secondHomeId: (input) => input.review.revision.second_home_id,
    async execute(context) {
      const { tx, locks, input, operationId, idempotencyKey, actor } = context;
      const partyId = input.party_id;
      if (actor.kind !== 'user' || actor.role !== 'titular' || actor.actingPartyId !== partyId)
        throw new CommandRejection('ERR_PERMISSION');
      const revision = input.review.revision;
      const { second_home_id: secondHomeId, checkin, checkout } = revision;
      const dates = directDates(revision);
      const pending = await store.pendingRequests(tx, revision);
      const locked = await store.lockRequests(tx, locks.claim('luxchange_request', pending));
      const now = new Date(await deps.terms.databaseInstant(tx));
      if (!(await store.lockDelegation(tx, actor.userId, partyId, now)))
        throw new CommandRejection('ERR_PERMISSION');
      await assertDirectCapabilities(store, tx);
      await context.requireEligibleMembership([partyId]);

      const nightKeys = dates.map((date) => [secondHomeId, date] as const);
      for (const [home, date] of locks.claim('second_home_date', nightKeys))
        await store.lockNight(tx, home, date);
      await store.rescan(
        tx,
        revision,
        locked.map((row) => row.id),
      );

      const { terms } = await resolveDirectReview(deps, tx, locks, revision, input.review);
      locks.claim('balance_and_custody', nightKeys);
      const nights = await requireDirectInventory(deps, tx, secondHomeId, dates, true);
      const openingAt = new Date(await deps.terms.databaseInstant(tx));
      if ((await store.currentHoldings(tx, partyId, openingAt)).length === 0)
        throw new CommandRejection('ERR_PERMISSION');
      await deps.recordSnapshot(tx, operationId, terms);
      const bookingId = await deps.openBooking(tx, {
        operationId,
        partyId,
        secondHomeId,
        checkin,
        checkout,
      });
      await deps.occupy(tx, { operationId, bookingId, secondHomeId, nights });

      const closings = [];
      for (const request of locked)
        if (request.state === 'pending')
          closings.push({
            request,
            closing: await store.insertClosing(tx, request.id, operationId),
          });
      const ledger = { tx, locks, operationId };
      await consumeDirectCredits(ledger, deps.credits, {
        partyId,
        quantity: revision.credits,
        releasing: closings.map(({ request }) => request.operationId),
      });

      const billing = { store: deps.billing };
      await lockPayments(ledger, billing, [
        input.payment_id,
        ...closings.map(({ request }) => request.paymentId),
      ]);
      const payment = await deps.billing.lockPayment(tx, input.payment_id);
      if (payment === null || !matchesDirectPayment(payment, actor.userId, idempotencyKey, input))
        throw new CommandRejection('ERR_PAYMENT_FAILED');
      const fee = await chargeLuxchangeFee(ledger, billing, {
        paymentId: payment.id,
        payerPartyId: partyId,
        terms,
      });
      const { settlementId } = await recordFeeSettlement(ledger, billing, {
        feeChargeId: fee.feeChargeId,
      });
      const refundIds: string[] = [];
      for (const { request, closing } of closings) {
        const { refundId } = await reverseLuxchangeFee(ledger, billing, {
          feeChargeId: request.feeChargeId,
        });
        refundIds.push(refundId);
        context.emit(
          requestClosedEvent({
            request_id: request.id,
            requester_party_id: request.requesterPartyId,
            holder_party_id: request.holderPartyId,
            second_home_id: request.secondHomeId,
            checkin: request.checkin,
            checkout: request.checkout,
            state: closing.state,
            reason: closing.reason,
            guarantee_released: request.guaranteeCredits,
            closed_at: closing.closedAt,
          }),
        );
        context.audit({
          objectType: 'luxchange_request',
          objectId: request.id,
          before: { state: request.state },
          after: {
            act: 'close_request',
            state: closing.state,
            reason: closing.reason,
            transition_id: closing.transitionId,
            booking_id: bookingId,
            guarantee_released: request.guaranteeCredits,
            refund_id: refundId,
          },
        });
      }
      context.emit({
        type: DIRECT_CONFIRMED,
        dedupKey: `${DIRECT_CONFIRMED}:${bookingId}`,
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
          channel: 'luxchange_direct',
          state: 'confirmed',
          fee_charge_id: fee.feeChargeId,
          settlement_id: settlementId,
        },
      });
      return { booking_id: bookingId, refund_ids: refundIds };
    },
  };
}
