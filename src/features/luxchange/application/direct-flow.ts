import type {
  DirectPaymentAttempt,
  PaymentRecord,
  PaymentRequest,
  RefundState,
} from '@/features/billing';
import { PaymentRejection } from '@/features/billing';
import {
  CommandRejection,
  IDEMPOTENCY_KEY,
  type CommandOutcome,
  type ErrorCode,
  type LogPort,
} from '@/features/platform';
import {
  matchesDirectPayment,
  type CreateDirectInput,
  type CreateDirectResult,
} from './create-direct';
import type { DirectAttemptInput, DirectPeriod, DirectReview } from './direct-quote';
import { processRequestRefunds } from './request-flow';

export interface DirectFlowDependencies {
  readonly authorize: (userId: string, partyId: string) => Promise<void>;
  readonly quote: (userId: string, input: DirectPeriod) => Promise<DirectReview>;
  readonly find: (userId: string, key: string) => Promise<DirectPaymentAttempt | null>;
  readonly initiate: (request: PaymentRequest, input: DirectAttemptInput) => Promise<unknown>;
  readonly confirm: (
    userId: string,
    input: CreateDirectInput,
    key: string,
    correlationId: string,
  ) => Promise<CommandOutcome<CreateDirectResult>>;
  readonly reconcile: (paymentId: string, correlationId: string) => Promise<unknown>;
  readonly processRefund: (refundId: string) => Promise<unknown>;
  readonly afterCommit: () => void;
  readonly afterResponse: (task: () => Promise<void>) => void;
  readonly log: LogPort;
}

export type DirectAttempt = {
  readonly payment_id: string;
  readonly payment_state: PaymentRecord['state'];
} & (
  | { readonly state: 'payment_pending' | 'awaiting_confirmation' | 'payment_failed' }
  | { readonly state: 'confirmed'; readonly booking_id: string }
  | {
      readonly state: 'financial_recovery';
      readonly recovery: 'requested' | RefundState;
      readonly code?: ErrorCode;
    }
);

export function projectDirectAttempt({
  payment,
  bookingId,
  refundState,
  rejectedCode,
}: DirectPaymentAttempt): DirectAttempt {
  const base = { payment_id: payment.id, payment_state: payment.state };
  if (bookingId !== null) return { ...base, state: 'confirmed', booking_id: bookingId };
  if (refundState !== null || rejectedCode !== null)
    return {
      ...base,
      state: 'financial_recovery',
      recovery: refundState ?? 'requested',
      ...(rejectedCode === null ? {} : { code: rejectedCode }),
    };
  if (payment.state === 'approved') return { ...base, state: 'awaiting_confirmation' };
  return { ...base, state: payment.state === 'pending' ? 'payment_pending' : 'payment_failed' };
}

export function createDirectFlow(deps: DirectFlowDependencies) {
  async function existing(userId: string, key: string, input: DirectAttemptInput) {
    const record = await deps.find(userId, key);
    if (record !== null && !matchesDirectPayment(record.payment, userId, key, input))
      throw new PaymentRejection('ERR_IDEMPOTENCY_CONFLICT');
    return record;
  }

  async function validateAttempt(userId: string, key: string, input: DirectAttemptInput) {
    if (!IDEMPOTENCY_KEY.test(key)) throw new CommandRejection('ERR_VALIDATION');
    await deps.authorize(userId, input.party_id);
    return existing(userId, key, input);
  }

  return {
    quote: deps.quote,

    async pay(
      userId: string,
      key: string,
      input: DirectAttemptInput,
      limit?: () => Promise<void>,
    ): Promise<DirectAttempt> {
      const stored = await validateAttempt(userId, key, input);
      if (stored !== null) return projectDirectAttempt(stored);
      await limit?.();
      const review = input.review;
      try {
        await deps.initiate(
          {
            actorUserId: userId,
            payerPartyId: input.party_id,
            idempotencyKey: key,
            purpose: 'luxchange_fee',
            currency: review.fee_currency,
            amountMinor: BigInt(review.fee_amount_minor),
            directIntent: review.revision,
          },
          input,
        );
      } catch (error) {
        if (!(error instanceof CommandRejection)) throw error;
        const winner = await existing(userId, key, input);
        if (winner === null) throw error;
        return projectDirectAttempt(winner);
      }
      const fresh = await existing(userId, key, input);
      if (fresh === null) throw new Error('Direct payment is missing after initiation');
      return projectDirectAttempt(fresh);
    },

    async confirm(
      userId: string,
      key: string,
      input: DirectAttemptInput,
      correlationId: string,
    ): Promise<DirectAttempt> {
      const stored = await validateAttempt(userId, key, input);
      if (stored === null) throw new CommandRejection('ERR_NOT_FOUND');
      const attempt = projectDirectAttempt(stored);
      if (attempt.state !== 'awaiting_confirmation') return attempt;

      const outcome = await deps.confirm(
        userId,
        { ...input, payment_id: stored.payment.id },
        key,
        correlationId,
      );
      if (outcome.status === 'committed') {
        if (!outcome.replayed) {
          deps.afterCommit();
          const { refund_ids } = outcome.result;
          if (refund_ids.length > 0)
            deps.afterResponse(() => processRequestRefunds(deps, refund_ids, correlationId));
        }
        return {
          payment_id: stored.payment.id,
          payment_state: 'approved',
          state: 'confirmed',
          booking_id: outcome.result.booking_id,
        };
      }
      const definitive =
        outcome.operationId !== null || outcome.code === 'ERR_IDEMPOTENCY_CONFLICT';
      if (!definitive) throw new PaymentRejection(outcome.code);

      // The job owns ambiguous or abandoned attempts. A persisted conflicting command also prevents confirmation.
      deps.afterResponse(async () => {
        try {
          await deps.reconcile(stored.payment.id, correlationId);
        } catch (error) {
          deps.log.warn('Direct payment recovery deferred', {
            payment_id: stored.payment.id,
            reason: error instanceof Error ? error.name : 'UnknownError',
            correlation_id: correlationId,
          });
        }
      });
      if (outcome.operationId === null) throw new PaymentRejection(outcome.code);
      const fresh = await existing(userId, key, input);
      if (fresh === null) throw new Error('Direct payment is missing after confirmation');
      return projectDirectAttempt(fresh);
    },
  };
}
