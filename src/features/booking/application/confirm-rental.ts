import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { recordRentalSettlements, type BillingStore } from '@/features/billing';
import type { ConcurrentRequestClosure } from '@/features/luxchange';
import {
  CapabilityNotActivatedError,
  CommandRejection,
  isNonPersonalReference,
  type Actor,
  type CommandHandler,
  type RejectionCode,
} from '@/features/platform';
import {
  MoneyRangeError,
  rentalApportionment,
  resolveEconomicTerms,
  type EconomicTerms,
  type EconomicTermsStore,
} from '@/features/pricing';
import type { OwnUseCessionPort } from './own-use-cession';
import {
  RENTAL_COMMISSION_KEY,
  RENTAL_EXTERNAL_CAPABILITY,
  RENTAL_POLICY_MECHANISM,
  rentalOfferDates,
  type RentalOfferState,
  type RentalOfferStore,
} from './rental-offer';

const uuid = z.uuid().toLowerCase();
const MINOR = /^[1-9][0-9]{0,14}$/;
const MINOR_OR_ZERO = /^(0|[1-9][0-9]{0,14})$/;

/** D2: código normalizado do canal e referência opaca da reserva no canal (o banco aplica os mesmos formatos). */
export const RENTAL_CHANNEL = /^[a-z0-9][a-z0-9_-]{1,39}$/;
export const RENTAL_EXTERNAL_REFERENCE = /^[A-Za-z0-9._:/#-]{1,120}$/;

export const confirmRentalInput = z
  .strictObject({
    /** Second Home da oferta (escopo da operação; conferida contra a oferta). */
    second_home_id: uuid,
    offer_id: uuid,
    channel: z.string().regex(RENTAL_CHANNEL),
    /** Sem espaço nem `@`; formatos de documento, telefone ou e-mail recusados (P-6: nenhum dado do locatário). */
    external_reference: z.string().regex(RENTAL_EXTERNAL_REFERENCE).refine(isNonPersonalReference),
    /** Base registrada (TECH-051): acordo ou extrato que autoriza o canal; referência não pessoal. */
    authorization_ref: z.string().trim().min(1).max(255).refine(isNonPersonalReference),
    /** D1: total pago pelo locatário ao canal, em unidade mínima (TECH-033). */
    gross_amount_minor: z.string().regex(MINOR),
    /** D1: valor retido pelo canal antes do repasse; `0` na venda direta. */
    channel_retained_amount_minor: z.string().regex(MINOR_OR_ZERO),
    currency: z.literal('BRL'),
  })
  .refine(
    (input) => BigInt(input.channel_retained_amount_minor) < BigInt(input.gross_amount_minor),
    {
      path: ['channel_retained_amount_minor'],
      message: 'retainedBelowGross',
    },
  );
export type ConfirmRentalInput = z.infer<typeof confirmRentalInput>;

export type ConfirmRentalResult = {
  readonly offer_id: string;
  readonly state: 'confirmed';
  readonly booking_id: string;
  readonly contract_id: string;
  readonly second_home_id: string;
  readonly checkin: string;
  readonly checkout: string;
  readonly currency: 'BRL';
  readonly remittance_minor: string;
  readonly commission_minor: string;
  readonly net_minor: string;
  readonly closed_requests: readonly {
    readonly request_id: string;
    readonly state: string;
    readonly reason: string;
    readonly guarantee_released: string;
  }[];
  /** Estornos `pending` dos Fees das Requests encerradas, processados depois do COMMIT (TECH-080). */
  readonly refund_ids: readonly string[];
};

export const RENTAL_CONFIRMED = 'booking.rental_confirmed';

/** Oferta lida pelo command (o estado gravado nunca decide sozinho: o predicado do banco decide a efetividade). */
export interface ConfirmableOffer {
  readonly id: string;
  readonly offererPartyId: string;
  readonly holdingId: string;
  readonly stakeId: string | null;
  readonly bookingId: string | null;
  readonly secondHomeId: string;
  readonly checkin: string;
  readonly checkout: string;
  readonly policyId: string;
  readonly commissionParameterId: string;
  readonly recordedState: RentalOfferState | 'confirmed';
}

export interface RentalConfirmationStore<Tx> extends Pick<
  RentalOfferStore<Tx>,
  'capability' | 'lockStake' | 'lockNights' | 'lockBooking' | 'closureReason'
> {
  /** Leitura sem trava (só para conhecer o período antes da classe 1). */
  offer(tx: Tx, offerId: string): Promise<ConfirmableOffer | null>;
  /** Classe 2: `FOR UPDATE` e releitura. */
  lockOffer(tx: Tx, offerId: string): Promise<ConfirmableOffer | null>;
  /** Classe 3: `FOR SHARE` no Membership do ofertante; estado lido depois da trava (`null` = sem Membership). */
  lockMembership(tx: Tx, partyId: string): Promise<string | null>;
  /** Noites da oferta com a custódia registrada no ato (TECH-023). */
  offerNights(tx: Tx, offerId: string): Promise<readonly { stayDate: string; custodyId: string }[]>;
  /** Transição `confirmed` (o banco revalida autoridade, travas e predicado; âncora de todo efeito). */
  recordConfirmation(
    tx: Tx,
    input: { id: string; offerId: string; operationId: string },
  ): Promise<void>;
  /** Libera com `ceded` as ocupações de uso próprio ativas da reserva cedida; devolve quantas. */
  releaseCeded(tx: Tx, bookingId: string, operationId: string): Promise<number>;
  openBooking(
    tx: Tx,
    input: {
      operationId: string;
      secondHomeId: string;
      holdingId: string;
      stakeId: string | null;
      checkin: string;
      checkout: string;
    },
  ): Promise<string>;
  occupy(
    tx: Tx,
    input: {
      operationId: string;
      bookingId: string;
      secondHomeId: string;
      stakeId: string | null;
      nights: readonly { stayDate: string; custodyId: string }[];
    },
  ): Promise<void>;
  insertContract(
    tx: Tx,
    row: {
      operationId: string;
      offerId: string;
      bookingId: string;
      secondHomeId: string;
      channel: string;
      externalReference: string;
      authorizationRef: string;
      grossAmountMinor: bigint;
      channelRetainedAmountMinor: bigint;
      currency: 'BRL';
    },
  ): Promise<string>;
}

export interface ConfirmRentalDependencies<Tx> {
  readonly store: RentalConfirmationStore<Tx>;
  readonly cession: OwnUseCessionPort<Tx>;
  readonly terms: EconomicTermsStore<Tx>;
  readonly snapshots: {
    record(tx: Tx, operationId: string, terms: EconomicTerms): Promise<void>;
    recordPolicy(tx: Tx, operationId: string, terms: EconomicTerms): Promise<void>;
  };
  readonly billing: BillingStore<Tx>;
  readonly requests: ConcurrentRequestClosure<Tx>;
  assertAdmin(tx: Tx, actor: Actor, authorizationRef: string): Promise<void>;
  readonly newId?: () => string;
}

/** Motivo do predicado (D5-a) → código da recusa (TECH-056). */
const CLOSURE_CODES: Readonly<Record<string, RejectionCode>> = {
  terms_changed: 'ERR_RENTAL_TERMS_CHANGED',
  membership: 'ERR_MEMBERSHIP_INELIGIBLE',
  holding: 'ERR_CAPACITY_UNAVAILABLE',
  capacity_unavailable: 'ERR_CAPACITY_UNAVAILABLE',
  period_started: 'ERR_CAPACITY_UNAVAILABLE',
};

function apportion(input: ConfirmRentalInput, rate: string) {
  try {
    const result = rentalApportionment(
      BigInt(input.gross_amount_minor),
      BigInt(input.channel_retained_amount_minor),
      rate,
    );
    // D1: líquido abaixo da unidade mínima não é settlement possível → recusa.
    if (result.netMinor < 1n) throw new CommandRejection('ERR_VALIDATION');
    return result;
  } catch (error) {
    if (error instanceof MoneyRangeError) throw new CommandRejection('ERR_VALIDATION');
    throw error;
  }
}

/**
 * `confirm_rental` (REQ-041, REQ-042, REQ-071, REQ-072, PD-009; TECH-023, TECH-024 `03` v3.21, TECH-051, TECH-053/054,
 * TECH-083; plano W25 §4, D1–D5): Admin + base registrada. Ordem das travas: Requests do período (1) → oferta (2) →
 * Membership do ofertante (3) → Ação (4) → noites (5) → reserva Co-Owner → revarredura das Requests → política e
 * comissão (compartilhadas) → predicado e termos aceitos (D3) → transição `confirmed` → custódias (6, no gatilho da
 * ocupação) → cessão Co-Owner → snapshot → reserva e ocupações → contrato → settlements → encerramento das Requests:
 * transições (linhas já na classe 1), Garantias em lote (7), Fees e estornos (8). Tudo num COMMIT; o banco confere de
 * novo cada fato e a completude.
 */
export function createConfirmRentalHandler<Tx>(
  deps: ConfirmRentalDependencies<Tx>,
): CommandHandler<ConfirmRentalInput, ConfirmRentalResult, Tx> {
  const { store } = deps;
  const newId = deps.newId ?? randomUUID;
  return {
    command: 'confirm_rental',
    input: confirmRentalInput,
    secondHomeId: (input) => input.second_home_id,
    scope: (input) => ({ type: 'second_home', id: input.second_home_id }),
    async execute(context) {
      const { tx, locks, input, actor, operationId } = context;
      await deps.assertAdmin(tx, actor, context.authorizationRef);
      if (!(await store.capability(tx)))
        throw new CapabilityNotActivatedError(RENTAL_EXTERNAL_CAPABILITY);
      const found = await store.offer(tx, input.offer_id);
      if (found === null || found.secondHomeId !== input.second_home_id)
        throw new CommandRejection('ERR_NOT_FOUND');
      const period = {
        second_home_id: found.secondHomeId,
        checkin: found.checkin,
        checkout: found.checkout,
      };
      const dates = rentalOfferDates(found);

      const claimed = await deps.requests.claim(context, period);
      const [offerKey] = locks.claim('rental_offer', [found.id]);
      const offer = await store.lockOffer(tx, offerKey!);
      if (offer === null) throw new CommandRejection('ERR_NOT_FOUND');
      if (offer.recordedState !== 'open') throw new CommandRejection('ERR_STATE_TRANSITION');
      for (const key of locks.claim('membership', [offer.offererPartyId]))
        if ((await store.lockMembership(tx, key)) !== 'active')
          throw new CommandRejection('ERR_MEMBERSHIP_INELIGIBLE');
      if (offer.stakeId !== null)
        for (const key of locks.claim('stake', [offer.stakeId])) await store.lockStake(tx, key);
      const nightKeys = locks.claim(
        'second_home_date',
        dates.map((date) => [offer.secondHomeId, date] as const),
      );
      await store.lockNights(
        tx,
        offer.secondHomeId,
        nightKeys.map(([, date]) => date),
      );
      if (offer.bookingId !== null)
        for (const key of locks.claim('booking', [offer.bookingId]))
          await store.lockBooking(tx, key);
      await deps.requests.rescan(context, period, claimed);

      const terms = await resolveEconomicTerms(tx, locks, deps.terms, {
        parameters: [RENTAL_COMMISSION_KEY],
        policy: { mechanism: RENTAL_POLICY_MECHANISM },
      });
      const commission = terms.parameters.rental_commission_rate!;
      const reason = await store.closureReason(tx, offer.id);
      if (reason !== null)
        throw new CommandRejection(CLOSURE_CODES[reason] ?? 'ERR_STATE_TRANSITION');
      if (
        terms.policy!.policyId !== offer.policyId ||
        commission.parameterId !== offer.commissionParameterId
      )
        throw new CommandRejection('ERR_RENTAL_TERMS_CHANGED');
      const amounts = apportion(input, commission.value);

      await store.recordConfirmation(tx, { id: newId(), offerId: offer.id, operationId });
      locks.claim('balance_and_custody', nightKeys);
      if (offer.bookingId !== null) {
        const [booking] = await deps.cession.find(tx, [offer.bookingId]);
        if (booking === undefined) throw new CommandRejection('ERR_CAPACITY_UNAVAILABLE');
        await deps.cession.cede(tx, { booking, id: newId(), operationId });
        if ((await store.releaseCeded(tx, booking.id, operationId)) !== dates.length)
          throw new CommandRejection('ERR_CAPACITY_UNAVAILABLE');
      }
      await deps.snapshots.record(tx, operationId, terms);
      await deps.snapshots.recordPolicy(tx, operationId, terms);
      const bookingId = await store.openBooking(tx, {
        operationId,
        secondHomeId: offer.secondHomeId,
        holdingId: offer.holdingId,
        stakeId: offer.stakeId,
        checkin: offer.checkin,
        checkout: offer.checkout,
      });
      await store.occupy(tx, {
        operationId,
        bookingId,
        secondHomeId: offer.secondHomeId,
        stakeId: offer.stakeId,
        nights: await store.offerNights(tx, offer.id),
      });
      const contractId = await store.insertContract(tx, {
        operationId,
        offerId: offer.id,
        bookingId,
        secondHomeId: offer.secondHomeId,
        channel: input.channel,
        externalReference: input.external_reference,
        authorizationRef: input.authorization_ref,
        grossAmountMinor: BigInt(input.gross_amount_minor),
        channelRetainedAmountMinor: BigInt(input.channel_retained_amount_minor),
        currency: input.currency,
      });
      const settlements = await recordRentalSettlements(
        { tx, operationId },
        { store: deps.billing },
        {
          offererPartyId: offer.offererPartyId,
          commissionMinor: amounts.commissionMinor,
          netMinor: amounts.netMinor,
          currency: input.currency,
        },
      );
      const closed = await deps.requests.close(context, claimed, {
        act: 'confirm_rental',
        bookingId,
      });

      context.emit({
        type: RENTAL_CONFIRMED,
        dedupKey: `${RENTAL_CONFIRMED}:${bookingId}`,
        payload: {
          booking_id: bookingId,
          offer_id: offer.id,
          offerer_party_id: offer.offererPartyId,
          second_home_id: offer.secondHomeId,
          checkin: offer.checkin,
          checkout: offer.checkout,
        },
      });
      context.audit({
        objectType: 'rental_offer',
        objectId: offer.id,
        before: { state: 'open' },
        after: {
          act: 'confirm_rental',
          state: 'confirmed',
          booking_id: bookingId,
          contract_id: contractId,
          channel: input.channel,
          policy_id: offer.policyId,
          commission_rate_parameter_id: commission.parameterId,
          resolved_at: terms.resolvedAt,
        },
      });
      context.audit({
        objectType: 'booking',
        objectId: bookingId,
        before: null,
        after: {
          channel: 'rental_external',
          state: 'confirmed',
          offer_id: offer.id,
          ceded_booking_id: offer.bookingId,
          gross_amount_minor: input.gross_amount_minor,
          channel_retained_amount_minor: input.channel_retained_amount_minor,
          remittance_minor: amounts.remittanceMinor.toString(),
          commission_minor: amounts.commissionMinor.toString(),
          net_minor: amounts.netMinor.toString(),
          titular_net_settlement_id: settlements.titularNetId,
          rental_settlement_id: settlements.rentalId,
        },
      });
      return {
        offer_id: offer.id,
        state: 'confirmed',
        booking_id: bookingId,
        contract_id: contractId,
        second_home_id: offer.secondHomeId,
        checkin: offer.checkin,
        checkout: offer.checkout,
        currency: input.currency,
        remittance_minor: amounts.remittanceMinor.toString(),
        commission_minor: amounts.commissionMinor.toString(),
        net_minor: amounts.netMinor.toString(),
        closed_requests: closed.map(({ request_id, state, reason, guarantee_released }) => ({
          request_id,
          state,
          reason,
          guarantee_released,
        })),
        refund_ids: closed.map((request) => request.refund_id),
      };
    },
  };
}
