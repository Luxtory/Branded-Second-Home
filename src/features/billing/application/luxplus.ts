import { CommandRejection } from '@/features/platform';
import { sameLuxplusIntent, type LuxplusIntent } from '../domain/luxplus-intent';
import { lockPayments, type BillingContext, type FeeDependencies } from './fee';

/**
 * Etapa 4 do TECH-080 para o Luxplus (W24; TECH-083): dentro de `buy_luxplus`, depois do snapshot, da reserva e das
 * ocupações, apura a compra como receita Luxtory (`luxplus`, sem beneficiário, BR-242) vinculada ao pagamento aprovado da
 * mesma tentativa. Pagamento de outra party → `ERR_PERMISSION`; não aprovado, de outra finalidade, autor, tentativa,
 * intenção ou valor, já apurado ou em estorno → `ERR_PAYMENT_FAILED` (fica sem desfecho e a conciliação o estorna). O
 * banco confere de novo sob a mesma trava (`settlement_write`) e no COMMIT.
 */
export async function recordLuxplusSettlement<Tx>(
  context: BillingContext<Tx>,
  deps: FeeDependencies<Tx>,
  input: {
    readonly paymentId: string;
    readonly payerPartyId: string;
    readonly actorUserId: string;
    readonly idempotencyKey: string;
    readonly intent: LuxplusIntent;
    readonly amountMinor: bigint;
    readonly currency: 'BRL';
  },
): Promise<{ readonly settlementId: string }> {
  await lockPayments(context, deps, [input.paymentId]);
  const payment = await deps.store.lockPayment(context.tx, input.paymentId);
  if (payment === null) throw new CommandRejection('ERR_NOT_FOUND');
  if (payment.payerPartyId !== input.payerPartyId) throw new CommandRejection('ERR_PERMISSION');
  if (
    payment.state !== 'approved' ||
    payment.purpose !== 'luxplus' ||
    payment.createdByUserId !== input.actorUserId ||
    payment.idempotencyKey !== input.idempotencyKey ||
    !sameLuxplusIntent(payment.luxplusIntent, input.intent) ||
    payment.amountMinor !== input.amountMinor ||
    payment.currency !== input.currency ||
    payment.feeCharge !== null ||
    payment.luxplusSettlement !== null ||
    payment.refunds.length > 0
  )
    throw new CommandRejection('ERR_PAYMENT_FAILED');
  const settlementId = await deps.store.insertSettlement(context.tx, {
    operationId: context.operationId,
    kind: 'luxplus',
    beneficiaryPartyId: null,
    amountMinor: payment.amountMinor,
    currency: payment.currency,
    feeChargeId: null,
    paymentId: payment.id,
  });
  return { settlementId };
}
