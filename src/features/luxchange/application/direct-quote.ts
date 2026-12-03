import { z } from 'zod';
import {
  directIntent,
  directPeriodFields,
  quoteLuxchangeFee,
  MissingFeeTermsError,
  sameDirectIntent,
  validDirectPeriod,
} from '@/features/billing';
import {
  isCreditQuantity,
  requireAvailableCredits,
  type DirectCreditStore,
} from '@/features/credits';
import type { DirectInventoryNight } from '@/features/inventory';
import {
  creditsForPrl,
  MoneyRangeError,
  MAX_AMOUNT_MINOR,
  MAX_PRL_NIGHTS,
  resolveEconomicTerms,
  type EconomicTermsStore,
} from '@/features/pricing';
import { CapabilityNotActivatedError, CommandRejection, LockSequence } from '@/features/platform';
import { bookingNights } from '../domain/deposit';
import { CREDITS_CAPABILITY } from './ports';
import {
  LUXCHANGE_EXCHANGE_CAPABILITY,
  PAYMENTS_CAPABILITY,
  type RequestStore,
} from './request-ports';

const partyId = z.uuid().toLowerCase();
const feeAmount = z.string().regex(/^[1-9][0-9]{0,14}$/);
export const directPeriodInput = z.strictObject({ party_id: partyId, ...directPeriodFields });
export const directReview = z.strictObject({
  revision: directIntent,
  fee_amount_minor: feeAmount,
  fee_currency: z.literal('BRL'),
});
export const directAttemptInput = z.strictObject({ party_id: partyId, review: directReview });

export type DirectPeriod = z.infer<typeof directPeriodInput>;
export type DirectReview = z.infer<typeof directReview>;
export type DirectAttemptInput = z.infer<typeof directAttemptInput>;

const PARAMETERS = ['credit_multiplier', 'luxchange_fee_minimum', 'luxchange_fee_rate'] as const;

export interface DirectQuoteDependencies<Tx> {
  readonly store: Pick<
    RequestStore<Tx>,
    'capabilities' | 'membershipsEligible' | 'represents' | 'currentHoldings'
  >;
  readonly terms: EconomicTermsStore<Tx>;
  readonly credits: DirectCreditStore<Tx>;
  readonly inventory: (
    tx: Tx,
    homeId: string,
    dates: readonly string[],
    lockCustodies: boolean,
  ) => Promise<readonly DirectInventoryNight[]>;
}

export async function assertDirectCapabilities<Tx>(
  store: Pick<RequestStore<Tx>, 'capabilities'>,
  tx: Tx,
) {
  const active = await store.capabilities(tx);
  if (!active.credits) throw new CapabilityNotActivatedError(CREDITS_CAPABILITY);
  if (!active.payments) throw new CapabilityNotActivatedError(PAYMENTS_CAPABILITY);
  if (!active.exchange) throw new CapabilityNotActivatedError(LUXCHANGE_EXCHANGE_CAPABILITY);
}

export async function assertDirectRepresentation<Tx>(
  store: DirectQuoteDependencies<Tx>['store'],
  tx: Tx,
  userId: string,
  party: string,
  now: Date,
) {
  if (
    !(await store.represents(tx, userId, party, now)) ||
    (await store.currentHoldings(tx, party, now)).length === 0
  )
    throw new CommandRejection('ERR_PERMISSION');
}

export function directDates(period: { checkin: string; checkout: string }) {
  if (!validDirectPeriod(period)) throw new CommandRejection('ERR_VALIDATION');
  const nights = bookingNights({ checkinDate: period.checkin, checkoutDate: period.checkout });
  if (nights.length > MAX_PRL_NIGHTS) throw new CommandRejection('ERR_VALIDATION');
  return nights;
}

export async function requireDirectInventory<Tx>(
  deps: DirectQuoteDependencies<Tx>,
  tx: Tx,
  secondHomeId: string,
  dates: readonly string[],
  lockCustodies: boolean,
) {
  const nights = await deps.inventory(tx, secondHomeId, dates, lockCustodies);
  if (nights.length !== dates.length) throw new CommandRejection('ERR_CAPACITY_UNAVAILABLE');
  return nights;
}

export async function resolveDirectReview<Tx>(
  deps: DirectQuoteDependencies<Tx>,
  tx: Tx,
  locks: LockSequence,
  input: Pick<DirectPeriod, 'second_home_id' | 'checkin' | 'checkout'>,
  accepted?: DirectReview,
) {
  try {
    const terms = await resolveEconomicTerms(tx, locks, deps.terms, {
      period: {
        secondHomeId: input.second_home_id,
        checkin: input.checkin,
        checkout: input.checkout,
      },
      parameters: PARAMETERS,
      policy: { mechanism: 'luxchange_direct' },
    });
    const fee = quoteLuxchangeFee(terms);
    // Billing stores the PRL total alongside the Fee. Both must fit before payment can start.
    if (fee.prlTotalMinor > MAX_AMOUNT_MINOR) throw new CommandRejection('ERR_PARAMETER_MISSING');
    const multiplier = terms.parameters.credit_multiplier!;
    const quantity = creditsForPrl(fee.prlTotalMinor, fee.currency, multiplier.value);
    const amount = fee.amountMinor.toString();
    if (!isCreditQuantity(quantity) || quantity === '0' || !feeAmount.safeParse(amount).success)
      throw new CommandRejection('ERR_PARAMETER_MISSING');
    const review: DirectReview = {
      revision: {
        version: 1,
        second_home_id: input.second_home_id,
        checkin: input.checkin,
        checkout: input.checkout,
        credits: quantity,
        policy_id: terms.policy!.policyId,
        parameter_ids: {
          credit_multiplier: multiplier.parameterId,
          luxchange_fee_minimum: terms.parameters.luxchange_fee_minimum!.parameterId,
          luxchange_fee_rate: terms.parameters.luxchange_fee_rate!.parameterId,
        },
        prl_ids: terms.nights.map((night) => night.prlId),
      },
      fee_amount_minor: amount,
      fee_currency: fee.currency,
    };
    if (
      accepted !== undefined &&
      (!sameDirectIntent(review.revision, accepted.revision) ||
        review.fee_amount_minor !== accepted.fee_amount_minor ||
        review.fee_currency !== accepted.fee_currency)
    )
      throw new CommandRejection('ERR_DIRECT_TERMS_CHANGED');
    return { terms, review };
  } catch (error) {
    if (error instanceof MoneyRangeError || error instanceof MissingFeeTermsError)
      throw new CommandRejection('ERR_PARAMETER_MISSING');
    throw error;
  }
}

export async function quoteDirect<Tx>(
  deps: DirectQuoteDependencies<Tx>,
  tx: Tx,
  userId: string,
  input: DirectPeriod,
  accepted?: DirectReview,
) {
  const dates = directDates(input);
  const now = new Date(await deps.terms.databaseInstant(tx));
  await assertDirectRepresentation(deps.store, tx, userId, input.party_id, now);
  await assertDirectCapabilities(deps.store, tx);
  if (!(await deps.store.membershipsEligible(tx, [input.party_id])))
    throw new CommandRejection('ERR_MEMBERSHIP_INELIGIBLE');
  await requireDirectInventory(deps, tx, input.second_home_id, dates, false);
  const { review } = await resolveDirectReview(deps, tx, new LockSequence(), input, accepted);
  await requireAvailableCredits(deps.credits, tx, input.party_id, review.revision.credits);
  if (accepted !== undefined) {
    const openingAt = new Date(await deps.terms.databaseInstant(tx));
    await assertDirectRepresentation(deps.store, tx, userId, input.party_id, openingAt);
    await requireDirectInventory(deps, tx, input.second_home_id, dates, false);
    if (!(await deps.store.membershipsEligible(tx, [input.party_id])))
      throw new CommandRejection('ERR_MEMBERSHIP_INELIGIBLE');
  }
  return review;
}
