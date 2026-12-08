import type { BillingContext, FeeDependencies } from './fee';

/**
 * Settlements da locação externa (W25/E2 D1; TECH-083, REQ-094): dentro de `confirm_rental`, depois do contrato e do
 * snapshot, registra a obrigação apurada — nunca dinheiro recebido nem repasse feito (`03` §15). `titular_net` (party
 * ofertante) sempre; `rental` (receita Luxtory, sem beneficiário) só quando a comissão é ≥ 1 unidade mínima: taxa `0`
 * publicada não gera linha (BR-352; `billing_settlement_amount`). Soma = repasse. O banco recalcula cada valor e confere a
 * completude no COMMIT; nenhuma classe de trava é tomada (não há pagamento).
 */
export async function recordRentalSettlements<Tx>(
  context: Pick<BillingContext<Tx>, 'tx' | 'operationId'>,
  deps: FeeDependencies<Tx>,
  input: {
    readonly offererPartyId: string;
    readonly commissionMinor: bigint;
    readonly netMinor: bigint;
    readonly currency: 'BRL';
  },
): Promise<{ readonly titularNetId: string; readonly rentalId: string | null }> {
  const titularNetId = await deps.store.insertSettlement(context.tx, {
    operationId: context.operationId,
    kind: 'titular_net',
    beneficiaryPartyId: input.offererPartyId,
    amountMinor: input.netMinor,
    currency: input.currency,
    feeChargeId: null,
  });
  const rentalId =
    input.commissionMinor >= 1n
      ? await deps.store.insertSettlement(context.tx, {
          operationId: context.operationId,
          kind: 'rental',
          beneficiaryPartyId: null,
          amountMinor: input.commissionMinor,
          currency: input.currency,
          feeChargeId: null,
        })
      : null;
  return { titularNetId, rentalId };
}
