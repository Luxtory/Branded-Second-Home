import {
  PaymentRejection,
  type LuxplusPaymentAttempt,
  type PaymentRecord,
  type PaymentRequest,
  type RefundState,
} from '@/features/billing';
import {
  CommandRejection,
  IDEMPOTENCY_KEY,
  type CommandOutcome,
  type ErrorCode,
  type LogPort,
} from '@/features/platform';
import { matchesLuxplusPayment, type BuyLuxplusInput, type BuyLuxplusResult } from './buy-luxplus';
import type { LuxplusAttemptInput, LuxplusPeriod, LuxplusReview } from './luxplus-quote';

export interface LuxplusFlowDependencies {
  readonly authorize: (userId: string, partyId: string) => Promise<void>;
  readonly quote: (userId: string, input: LuxplusPeriod) => Promise<LuxplusReview>;
  readonly find: (userId: string, key: string) => Promise<LuxplusPaymentAttempt | null>;
  readonly initiate: (request: PaymentRequest, input: LuxplusAttemptInput) => Promise<unknown>;
  readonly confirm: (
    userId: string,
    input: BuyLuxplusInput,
    key: string,
    correlationId: string,
  ) => Promise<CommandOutcome<BuyLuxplusResult>>;
  readonly reconcile: (paymentId: string, correlationId: string) => Promise<unknown>;
  readonly afterCommit: () => void;
  readonly afterResponse: (task: () => Promise<void>) => void;
  readonly log: LogPort;
}

/**
 * Estado da tentativa (TECH-080; ADR-0035): pagamento pendente, aprovado aguardando confirmação, recusado, compra
 * confirmada (só com o settlement gravado) ou recuperação financeira (solicitada, pendente, concluída ou falha). Nenhum
 * estado diz "confirmada" sem a reserva comitada.
 */
export type LuxplusAttempt = {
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

export function projectLuxplusAttempt({
  payment,
  bookingId,
  refundState,
  rejectedCode,
}: LuxplusPaymentAttempt): LuxplusAttempt {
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

/**
 * Fluxo em duas fases (TECH-080/081; ADR-0035; padrão do Direct da W23): a prévia revalida antes do PSP; o pagamento
 * `pending` com a intenção é gravado antes da cobrança, fora da transação de domínio; a confirmação é ação explícita,
 * nunca webhook. Mesma chave e mesmo corpo retomam a tentativa; corpo diferente → `ERR_IDEMPOTENCY_CONFLICT`. Recusa
 * definitiva depois da aprovação aciona a conciliação existente (sem repricing nem cobrança complementar, D3).
 */
export function createLuxplusFlow(deps: LuxplusFlowDependencies) {
  async function existing(userId: string, key: string, input: LuxplusAttemptInput) {
    const record = await deps.find(userId, key);
    if (record !== null && !matchesLuxplusPayment(record.payment, userId, key, input))
      throw new PaymentRejection('ERR_IDEMPOTENCY_CONFLICT');
    return record;
  }

  async function validateAttempt(userId: string, key: string, input: LuxplusAttemptInput) {
    if (!IDEMPOTENCY_KEY.test(key)) throw new CommandRejection('ERR_VALIDATION');
    await deps.authorize(userId, input.party_id);
    return existing(userId, key, input);
  }

  return {
    quote: deps.quote,

    async pay(
      userId: string,
      key: string,
      input: LuxplusAttemptInput,
      limit?: () => Promise<void>,
    ): Promise<LuxplusAttempt> {
      const stored = await validateAttempt(userId, key, input);
      if (stored !== null) return projectLuxplusAttempt(stored);
      await limit?.();
      const review = input.review;
      try {
        await deps.initiate(
          {
            actorUserId: userId,
            payerPartyId: input.party_id,
            idempotencyKey: key,
            purpose: 'luxplus',
            currency: review.currency,
            amountMinor: BigInt(review.amount_minor),
            luxplusIntent: review.revision,
          },
          input,
        );
      } catch (error) {
        if (!(error instanceof CommandRejection)) throw error;
        const winner = await existing(userId, key, input);
        if (winner === null) throw error;
        return projectLuxplusAttempt(winner);
      }
      const fresh = await existing(userId, key, input);
      if (fresh === null) throw new Error('Luxplus payment is missing after initiation');
      return projectLuxplusAttempt(fresh);
    },

    async confirm(
      userId: string,
      key: string,
      input: LuxplusAttemptInput,
      correlationId: string,
    ): Promise<LuxplusAttempt> {
      const stored = await validateAttempt(userId, key, input);
      if (stored === null) throw new CommandRejection('ERR_NOT_FOUND');
      const attempt = projectLuxplusAttempt(stored);
      if (attempt.state !== 'awaiting_confirmation') return attempt;

      const outcome = await deps.confirm(
        userId,
        { ...input, payment_id: stored.payment.id },
        key,
        correlationId,
      );
      if (outcome.status === 'committed') {
        if (!outcome.replayed) deps.afterCommit();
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

      // A persisted refusal never confirms later: recover the approved payment through the existing reconciliation.
      deps.afterResponse(async () => {
        try {
          await deps.reconcile(stored.payment.id, correlationId);
        } catch (error) {
          deps.log.warn('Luxplus payment recovery deferred', {
            payment_id: stored.payment.id,
            reason: error instanceof Error ? error.name : 'UnknownError',
            correlation_id: correlationId,
          });
        }
      });
      if (outcome.operationId === null) throw new PaymentRejection(outcome.code);
      const fresh = await existing(userId, key, input);
      if (fresh === null) throw new Error('Luxplus payment is missing after confirmation');
      return projectLuxplusAttempt(fresh);
    },
  };
}
