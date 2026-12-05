import { lockPayments, reverseLuxchangeFee, type BillingStore } from '@/features/billing';
import { releaseHolds, type RequestAcceptanceCreditStore } from '@/features/credits';
import type { CommandContext } from '@/features/platform';
import { requestClosedEvent } from './request-events';
import type { LockedRequest, RequestStore } from './request-ports';

/** Período de uma Second Home cujas noites o command vai ocupar (`[checkin, checkout)`). */
export interface ConcurrentRequestPeriod {
  readonly second_home_id: string;
  readonly checkin: string;
  readonly checkout: string;
}

/** Requests travadas na classe 1 (tipo opaco para quem chama: só se repassa a `rescan` e `close`). */
export interface ClaimedRequests {
  readonly requests: readonly LockedRequest[];
}

export interface ClosedConcurrentRequest {
  readonly request_id: string;
  readonly state: string;
  readonly reason: string;
  readonly guarantee_released: string;
  /** Estorno `pending` do Fee; processado depois do COMMIT pelo mecanismo existente (TECH-080). */
  readonly refund_id: string;
}

export interface ConcurrentRequestClosureDependencies<Tx> {
  readonly store: Pick<RequestStore<Tx>, 'lockRequests' | 'insertClosing'> & {
    /** `app.direct_pending_requests`: Requests pendentes com noite solicitada ou complemento ativo no período. */
    pendingRequests(tx: Tx, period: ConcurrentRequestPeriod): Promise<readonly string[]>;
    /** `app.direct_rescan`: Request pendente fora do conjunto travado → `40001` (nova tentativa, mesma chave). */
    rescan(tx: Tx, period: ConcurrentRequestPeriod, lockedIds: readonly string[]): Promise<void>;
  };
  readonly credits: Pick<RequestAcceptanceCreditStore<Tx>, 'lockAcceptanceLots' | 'insertEntries'>;
  readonly billing: BillingStore<Tx>;
}

export interface ConcurrentRequestClosure<Tx> {
  /** Antes da classe 2: trava (classe 1) as Requests pendentes do período. */
  claim<I>(
    context: CommandContext<I, Tx>,
    period: ConcurrentRequestPeriod,
  ): Promise<ClaimedRequests>;
  /** Depois das noites (classe 5), em instrução nova: Request pendente que surgiu fora do conjunto → `40001`. */
  rescan<I>(
    context: CommandContext<I, Tx>,
    period: ConcurrentRequestPeriod,
    claimed: ClaimedRequests,
  ): Promise<void>;
  /**
   * Depois de gravada a ocupação que torna as Requests inaceitáveis: encerramentos (linhas já travadas na classe 1), uma
   * liberação das Garantias em lote (classe 7) e as reversões dos Fees com estorno `pending` (classe 8), nessa ordem.
   */
  close<I>(
    context: CommandContext<I, Tx>,
    claimed: ClaimedRequests,
    audit: { readonly act: string; readonly bookingId: string },
  ): Promise<readonly ClosedConcurrentRequest[]>;
}

/**
 * Encerramento síncrono das Requests concorrentes por um command novo que confirma sobre capacidade disputada (ADR-0037;
 * W25/E2 D5-b, achados A10 e A11). Compõe as peças do Direct (W23) sem alterá-lo: as funções genéricas por período, o
 * encerramento decidido pelo banco, a liberação em lote da classe 7 e a reversão do Fee pelo Billing. Nenhum ledger,
 * job ou evento novo.
 */
export function createConcurrentRequestClosure<Tx>(
  deps: ConcurrentRequestClosureDependencies<Tx>,
): ConcurrentRequestClosure<Tx> {
  const { store } = deps;
  return {
    async claim(context, period) {
      const pending = await store.pendingRequests(context.tx, period);
      const keys = context.locks.claim('luxchange_request', pending);
      return { requests: await store.lockRequests(context.tx, keys) };
    },
    async rescan(context, period, claimed) {
      await store.rescan(
        context.tx,
        period,
        claimed.requests.map((request) => request.id),
      );
    },
    async close(context, claimed, audit) {
      const { tx, locks, operationId } = context;
      const closings = [];
      for (const request of claimed.requests)
        if (request.state === 'pending')
          closings.push({
            request,
            closing: await store.insertClosing(tx, request.id, operationId),
          });
      const ledger = { tx, locks, operationId };
      const released = await releaseHolds(
        ledger,
        deps.credits,
        closings.map(({ request }) => ({
          operationId: request.operationId,
          guarantee: request.guaranteeCredits,
        })),
      );
      const billing = { store: deps.billing };
      await lockPayments(
        ledger,
        billing,
        closings.map(({ request }) => request.paymentId),
      );
      const closed: ClosedConcurrentRequest[] = [];
      for (const { request, closing } of closings) {
        const { refundId } = await reverseLuxchangeFee(ledger, billing, {
          feeChargeId: request.feeChargeId,
        });
        const guaranteeReleased = released.get(request.operationId) ?? '0';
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
            guarantee_released: guaranteeReleased,
            closed_at: closing.closedAt,
          }),
        );
        context.audit({
          objectType: 'luxchange_request',
          objectId: request.id,
          before: { state: request.state },
          after: {
            act: audit.act,
            state: closing.state,
            reason: closing.reason,
            transition_id: closing.transitionId,
            booking_id: audit.bookingId,
            guarantee_released: guaranteeReleased,
            fee_charge_id: request.feeChargeId,
            refund_id: refundId,
          },
        });
        closed.push({
          request_id: request.id,
          state: closing.state,
          reason: closing.reason,
          guarantee_released: guaranteeReleased,
          refund_id: refundId,
        });
      }
      return closed;
    },
  };
}
