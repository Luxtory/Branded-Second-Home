import { z } from 'zod';
import {
  directPeriodFields,
  luxplusIntent,
  sameLuxplusIntent,
  validDirectPeriod,
  type LuxplusIntent,
} from '@/features/billing';
import {
  MAX_AMOUNT_MINOR,
  MAX_PRL_NIGHTS,
  MoneyRangeError,
  resolveEconomicTerms,
  type EconomicTermsStore,
} from '@/features/pricing';
import { CapabilityNotActivatedError, CommandRejection, LockSequence } from '@/features/platform';

/**
 * Prévia e revisão da compra Luxplus (W24; REQ-070, PD-009; plano `w24-luxplus.md` §3A, D1–D3). O preço vem de uma única
 * regra, no banco (`app.luxplus_intent_price`): a prévia, a abertura do pagamento e o settlement leem o mesmo cálculo.
 */
export const PAYMENTS_CAPABILITY = 'payments';
export const LUXPLUS_CAPABILITY = 'luxplus';

const partyId = z.uuid().toLowerCase();
const positiveMinor = z.string().regex(/^[1-9][0-9]{0,14}$/);
export const luxplusPeriodInput = z.strictObject({ party_id: partyId, ...directPeriodFields });
export const luxplusReview = z.strictObject({
  revision: luxplusIntent,
  prl_total_minor: positiveMinor,
  discount_rate: z.string().regex(/^(0|0\.[0-9]{0,5}[1-9])$/),
  /** Derivado: PRL total − preço, sem arredondamento próprio. */
  discount_minor: z.string().regex(/^(0|[1-9][0-9]{0,14})$/),
  amount_minor: positiveMinor,
  currency: z.literal('BRL'),
});
export const luxplusAttemptInput = z.strictObject({ party_id: partyId, review: luxplusReview });

export type LuxplusPeriod = z.infer<typeof luxplusPeriodInput>;
export type LuxplusReview = z.infer<typeof luxplusReview>;
export type LuxplusAttemptInput = z.infer<typeof luxplusAttemptInput>;

export interface LuxplusInventoryNight {
  readonly date: string;
  readonly custodyId: string;
}

export interface LuxplusStore<Tx> {
  capabilities(tx: Tx): Promise<{ readonly payments: boolean; readonly luxplus: boolean }>;
  represents(tx: Tx, userId: string, partyId: string, at: Date): Promise<boolean>;
  /** Mesma leitura, travando a delegação até o COMMIT. */
  lockDelegation(tx: Tx, userId: string, partyId: string, at: Date): Promise<boolean>;
  hasCurrentHolding(tx: Tx, partyId: string, at: Date): Promise<boolean>;
  membershipEligible(tx: Tx, partyId: string): Promise<boolean>;
  lockNight(tx: Tx, secondHomeId: string, stayDate: string): Promise<void>;
}

export interface LuxplusQuoteDependencies<Tx> {
  readonly store: LuxplusStore<Tx>;
  readonly terms: EconomicTermsStore<Tx>;
  /** Noites do Inventário Luxtory livres (predicado único da descoberta e da revalidação). */
  readonly inventory: (
    tx: Tx,
    homeId: string,
    dates: readonly string[],
    lockCustodies: boolean,
  ) => Promise<readonly LuxplusInventoryNight[]>;
  /** `app.luxplus_intent_price`: `null` quando alguma versão não corresponde. */
  readonly price: (tx: Tx, intent: LuxplusIntent) => Promise<bigint | null>;
}

const DAY_MS = 86_400_000;

/** Noites `[entrada, saída)`; uma basta, sem limite de 14 (REQ-035), até o limite técnico do PRL. */
export function luxplusDates(period: { checkin: string; checkout: string }): string[] {
  if (!validDirectPeriod(period)) throw new CommandRejection('ERR_VALIDATION');
  const start = Date.parse(`${period.checkin}T00:00:00Z`);
  const count = (Date.parse(`${period.checkout}T00:00:00Z`) - start) / DAY_MS;
  if (count > MAX_PRL_NIGHTS) throw new CommandRejection('ERR_VALIDATION');
  return Array.from({ length: count }, (_, index) =>
    new Date(start + index * DAY_MS).toISOString().slice(0, 10),
  );
}

export async function assertLuxplusCapabilities<Tx>(store: LuxplusStore<Tx>, tx: Tx) {
  const active = await store.capabilities(tx);
  if (!active.payments) throw new CapabilityNotActivatedError(PAYMENTS_CAPABILITY);
  if (!active.luxplus) throw new CapabilityNotActivatedError(LUXPLUS_CAPABILITY);
}

/** Representação vigente da party e holding vigente (TECH-051, REQ-103: Owner e Co-Owner seguem a mesma regra). */
export async function assertLuxplusRepresentation<Tx>(
  store: LuxplusStore<Tx>,
  tx: Tx,
  userId: string,
  party: string,
  now: Date,
) {
  if (
    !(await store.represents(tx, userId, party, now)) ||
    !(await store.hasCurrentHolding(tx, party, now))
  )
    throw new CommandRejection('ERR_PERMISSION');
}

export async function requireLuxplusInventory<Tx>(
  deps: LuxplusQuoteDependencies<Tx>,
  tx: Tx,
  secondHomeId: string,
  dates: readonly string[],
  lockCustodies: boolean,
) {
  const nights = await deps.inventory(tx, secondHomeId, dates, lockCustodies);
  if (nights.length !== dates.length) throw new CommandRejection('ERR_CAPACITY_UNAVAILABLE');
  return nights;
}

/**
 * Resolve os termos vigentes (PRL por noite, `luxplus_discount_rate`, política `luxplus`) sob as travas compartilhadas e
 * um único instante; o preço é o do banco para essas versões. Fora da faixa persistida pelo Billing → bloqueio antes do PSP.
 * D3: com `accepted`, qualquer diferença (versão ou valor, mesmo com total igual) → `ERR_LUXPLUS_TERMS_CHANGED`.
 */
export async function resolveLuxplusReview<Tx>(
  deps: LuxplusQuoteDependencies<Tx>,
  tx: Tx,
  locks: LockSequence,
  input: { second_home_id: string; checkin: string; checkout: string },
  accepted?: LuxplusReview,
) {
  try {
    const terms = await resolveEconomicTerms(tx, locks, deps.terms, {
      period: {
        secondHomeId: input.second_home_id,
        checkin: input.checkin,
        checkout: input.checkout,
      },
      parameters: ['luxplus_discount_rate'],
      policy: { mechanism: 'luxplus' },
    });
    const discount = terms.parameters.luxplus_discount_rate!;
    const revision: LuxplusIntent = {
      version: 1,
      second_home_id: input.second_home_id,
      checkin: input.checkin,
      checkout: input.checkout,
      policy_id: terms.policy!.policyId,
      parameter_ids: { luxplus_discount_rate: discount.parameterId },
      prl_ids: terms.nights.map((night) => night.prlId),
    };
    const prlTotal = BigInt(terms.prlTotal!.amountMinor);
    const price = await deps.price(tx, revision);
    if (price === null || price < 1n || price > MAX_AMOUNT_MINOR || prlTotal > MAX_AMOUNT_MINOR)
      throw new CommandRejection('ERR_PARAMETER_MISSING');
    const review: LuxplusReview = {
      revision,
      prl_total_minor: prlTotal.toString(),
      discount_rate: discount.value,
      discount_minor: (prlTotal - price).toString(),
      amount_minor: price.toString(),
      currency: 'BRL',
    };
    if (accepted !== undefined && !sameLuxplusReview(review, accepted))
      throw new CommandRejection('ERR_LUXPLUS_TERMS_CHANGED');
    return { terms, review };
  } catch (error) {
    if (error instanceof MoneyRangeError) throw new CommandRejection('ERR_PARAMETER_MISSING');
    throw error;
  }
}

export function sameLuxplusReview(current: LuxplusReview, accepted: LuxplusReview) {
  return (
    sameLuxplusIntent(current.revision, accepted.revision) &&
    current.prl_total_minor === accepted.prl_total_minor &&
    current.discount_rate === accepted.discount_rate &&
    current.discount_minor === accepted.discount_minor &&
    current.amount_minor === accepted.amount_minor &&
    current.currency === accepted.currency
  );
}

/**
 * Prévia no servidor, sem trava de capacidade nem escrita (ADR-008): representação, K5/K8, Membership elegível,
 * Inventário integral e termos completos. Com `accepted` (antes do PSP), a revisão aceita precisa ser a vigente.
 */
export async function quoteLuxplus<Tx>(
  deps: LuxplusQuoteDependencies<Tx>,
  tx: Tx,
  userId: string,
  input: LuxplusPeriod,
  accepted?: LuxplusReview,
): Promise<LuxplusReview> {
  const dates = luxplusDates(input);
  const now = new Date(await deps.terms.databaseInstant(tx));
  await assertLuxplusRepresentation(deps.store, tx, userId, input.party_id, now);
  await assertLuxplusCapabilities(deps.store, tx);
  if (!(await deps.store.membershipEligible(tx, input.party_id)))
    throw new CommandRejection('ERR_MEMBERSHIP_INELIGIBLE');
  await requireLuxplusInventory(deps, tx, input.second_home_id, dates, false);
  const { review } = await resolveLuxplusReview(deps, tx, new LockSequence(), input, accepted);
  return review;
}
