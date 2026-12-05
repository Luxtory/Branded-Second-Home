import { randomUUID } from 'node:crypto';
import { CommandRejection, type CommandHandler } from '@/features/platform';
import {
  withdrawRentalOfferInput,
  type RentalOfferStore,
  type WithdrawRentalOfferInput,
} from './rental-offer';

export type WithdrawRentalOfferResult = {
  readonly offer_id: string;
  readonly state: 'withdrawn' | 'closed';
  readonly reason: string;
};

export interface WithdrawRentalOfferDependencies<Tx> {
  readonly store: RentalOfferStore<Tx>;
  readonly newId?: () => string;
}

/**
 * `withdraw_rental_offer` (TECH-051: ofertante, sem Membership; plano W25 §4): oferta (classe 2) → delegação vigente da
 * party ofertante → transição decidida pelo banco: `withdrawn` se a oferta ainda é efetiva, ou `closed` com o motivo
 * provado (D5-a). Oferta de outra party → `ERR_NOT_FOUND` (não revela existência); já encerrada → `ERR_STATE_TRANSITION`.
 * Sem K9: chave fechada só impede oferta nova. Nenhum efeito em capacidade, Direito de Uso, Créditos ou settlement.
 */
export function createWithdrawRentalOfferHandler<Tx>(
  deps: WithdrawRentalOfferDependencies<Tx>,
): CommandHandler<WithdrawRentalOfferInput, WithdrawRentalOfferResult, Tx> {
  const { store } = deps;
  const newId = deps.newId ?? randomUUID;
  return {
    command: 'withdraw_rental_offer',
    input: withdrawRentalOfferInput,
    scope: (input) => ({ type: 'party', id: input.party_id }),
    async execute(context) {
      const { tx, locks, input, actor, operationId } = context;
      if (
        actor.kind !== 'user' ||
        actor.role !== 'titular' ||
        actor.actingPartyId !== input.party_id
      )
        throw new CommandRejection('ERR_PERMISSION');
      const [offer] = await store.lockOffers(tx, locks.claim('rental_offer', [input.offer_id]));
      if (offer === undefined || offer.offererPartyId !== input.party_id)
        throw new CommandRejection('ERR_NOT_FOUND');
      if (!(await store.lockDelegation(tx, actor.userId, input.party_id, context.now)))
        throw new CommandRejection('ERR_PERMISSION');
      if (offer.recordedState !== 'open') throw new CommandRejection('ERR_STATE_TRANSITION');
      const closing = await store.recordClosing(tx, {
        id: newId(),
        offerId: offer.id,
        operationId,
      });
      context.audit({
        objectType: 'rental_offer',
        objectId: offer.id,
        before: { state: 'open' },
        after: { act: 'withdraw_rental_offer', state: closing.toState, reason: closing.reason },
      });
      return { offer_id: offer.id, state: closing.toState, reason: closing.reason };
    },
  };
}
