import { CommandRejection, type LockSequence } from '@/features/platform';
import type { EconomicTerms } from '@/features/pricing';
import {
  allocateFefo,
  compareQuantities,
  instantMicros,
  parseCreditQuantity,
  sumQuantities,
  type Allocation,
  type UsableLot,
} from '../domain/credit';
import type {
  CreditStore,
  DirectCreditStore,
  EntryDraft,
  OpenEntry,
  OriginatedLot,
  RequestAcceptanceCreditStore,
  SnapshotRecorder,
} from './ports';

/**
 * Mecanismos dos Créditos (ADR-0033; TECH-070, TECH-071, TECH-072) para os commands das waves seguintes, dentro da
 * transação do command (TECH-054). Quem chama já verificou autoridade e, nos commands `eligible`, o Membership da party
 * que age (classe 3, ADR-0031 §5) e travou as classes 4–6 que usar; aqui só a classe 7 (`credit_lot`). O banco confere
 * de novo cada movimento (validade, Membership, representação, saldo).
 */
export interface LedgerContext<Tx> {
  readonly tx: Tx;
  readonly locks: LockSequence;
  readonly operationId: string;
}

export interface LedgerDependencies<Tx> {
  readonly store: CreditStore<Tx>;
}

export interface Movement {
  readonly entryId: string;
  readonly lotId: string;
  readonly quantity: string;
}

export class MissingValidityTermsError extends Error {
  constructor() {
    super(
      'Credit origination requires the credit_validity_months economic term (TECH-031, TECH-044)',
    );
    this.name = 'MissingValidityTermsError';
  }
}

type LockKeyed = Pick<UsableLot, 'expiresAt' | 'originatedAt'> & { readonly id: string };

/** Registra a classe 7 na ordem de travas com as chaves das linhas que o banco travou (FEFO = ordem da TECH-053). */
function claimLots(locks: LockSequence, lots: readonly LockKeyed[]): void {
  locks.claim(
    'credit_lot',
    lots.map((lot) => [lot.expiresAt, lot.originatedAt, lot.id] as const),
  );
}

async function record<Tx>(
  context: LedgerContext<Tx>,
  deps: LedgerDependencies<Tx>,
  drafts: readonly EntryDraft[],
): Promise<Movement[]> {
  const ids = await deps.store.insertEntries(context.tx, context.operationId, drafts);
  return drafts.map((draft, index) => ({
    entryId: ids[index]!,
    lotId: draft.lotId,
    quantity: draft.quantity,
  }));
}

/**
 * Originação (`external → available`; ADR-0033 §3): persiste o snapshot dos termos (TECH-031) e cria o lote da party
 * que age. O banco grava `originated_at` (instante do snapshot) e `expires_at` (TECH-044) a partir da versão de
 * `credit_validity_months` registrada; a quantidade é do mecanismo que origina (W20: Σ PRL × multiplicador).
 */
export async function originateCreditLot<Tx>(
  context: LedgerContext<Tx>,
  deps: LedgerDependencies<Tx> & { readonly snapshots: SnapshotRecorder<Tx> },
  input: { readonly partyId: string; readonly quantity: string; readonly terms: EconomicTerms },
): Promise<OriginatedLot> {
  parseCreditQuantity(input.quantity);
  if (input.terms.parameters.credit_validity_months === undefined)
    throw new MissingValidityTermsError();
  await deps.snapshots.record(context.tx, context.operationId, input.terms);
  return deps.store.insertLot(context.tx, {
    operationId: context.operationId,
    partyId: input.partyId,
    quantity: input.quantity,
  });
}

/**
 * Créditos em Garantia (TECH-071): FEFO entre os lotes que vencem no prazo da Request ou depois
 * (`lot.expires_at ≥ coverUntil`). Saldo total suficiente sem cobertura → `ERR_CREDIT_HOLD_INVALID` (EC-6); saldo
 * insuficiente → `ERR_CREDITS_INSUFFICIENT`. `coverUntil`: prazo da Request, ISO 8601 UTC.
 */
export async function holdCredits<Tx>(
  context: LedgerContext<Tx>,
  deps: LedgerDependencies<Tx>,
  input: { readonly partyId: string; readonly quantity: string; readonly coverUntil: string },
): Promise<Movement[]> {
  const lots = await lockUsable(context, deps, input.partyId);
  const until = instantMicros(input.coverUntil);
  const covering = lots.filter((lot) => instantMicros(lot.expiresAt) >= until);
  const allocations = allocateFefo(covering, input.quantity);
  if (allocations === null)
    throw new CommandRejection(
      allocateFefo(lots, input.quantity) === null
        ? 'ERR_CREDITS_INSUFFICIENT'
        : 'ERR_CREDIT_HOLD_INVALID',
    );
  return record(context, deps, drafts(allocations, 'hold', 'available', 'held'));
}

/**
 * Reenvio de Request que materializa o encerramento de Requests anteriores do mesmo solicitante (W21; EC-21, ADR-0037
 * §4; TECH-053): libera por inteiro as Garantias das operações `releasing` (`available`, ou `expired` se o lote venceu) e
 * retém `quantity` em FEFO sobre o saldo resultante, entre os lotes que cobrem `coverUntil` — tudo com uma única trava da
 * classe 7. `quantity = "0"` só libera. Mesmas recusas de `holdCredits`.
 */
export async function holdCreditsReleasing<Tx>(
  context: LedgerContext<Tx>,
  deps: LedgerDependencies<Tx>,
  input: {
    readonly partyId: string;
    readonly quantity: string;
    readonly coverUntil: string;
    readonly releasing: readonly string[];
  },
): Promise<{ readonly released: Movement[]; readonly held: Movement[] }> {
  const { lots, open } = await deps.store.lockLotsReleasing(
    context.tx,
    input.partyId,
    input.releasing,
  );
  claimLots(context.locks, lots);
  const releases: EntryDraft[] = open.map((entry) => ({
    lotId: entry.lotId,
    movement: 'release',
    from: 'held',
    to: entry.valid ? 'available' : 'expired',
    quantity: entry.remaining,
    parentEntryId: entry.entryId,
  }));
  const returned = new Map<string, string[]>();
  for (const entry of open)
    if (entry.valid)
      returned.set(entry.lotId, [...(returned.get(entry.lotId) ?? []), entry.remaining]);
  const usable: UsableLot[] = lots
    .filter((lot) => lot.valid)
    .map((lot) => ({
      id: lot.id,
      available: sumQuantities([lot.available, ...(returned.get(lot.id) ?? [])]),
      expiresAt: lot.expiresAt,
      originatedAt: lot.originatedAt,
    }))
    .filter((lot) => compareQuantities(lot.available, '0') > 0);
  let holds: EntryDraft[] = [];
  if (compareQuantities(input.quantity, '0') > 0) {
    const until = instantMicros(input.coverUntil);
    const allocations = allocateFefo(
      usable.filter((lot) => instantMicros(lot.expiresAt) >= until),
      input.quantity,
    );
    if (allocations === null)
      throw new CommandRejection(
        allocateFefo(usable, input.quantity) === null
          ? 'ERR_CREDITS_INSUFFICIENT'
          : 'ERR_CREDIT_HOLD_INVALID',
      );
    holds = drafts(allocations, 'hold', 'available', 'held');
  }
  const movements = await record(context, deps, [...releases, ...holds]);
  return { released: movements.slice(0, releases.length), held: movements.slice(releases.length) };
}

/** Consumo direto (Direct; `available → consumed`) em FEFO (PD-008). */
export async function consumeCredits<Tx>(
  context: LedgerContext<Tx>,
  deps: LedgerDependencies<Tx>,
  input: { readonly partyId: string; readonly quantity: string },
): Promise<Movement[]> {
  const lots = await lockUsable(context, deps, input.partyId);
  return record(context, deps, consumptionDrafts(lots, input.quantity));
}

function consumptionDrafts(lots: readonly UsableLot[], quantity: string): EntryDraft[] {
  const allocations = allocateFefo(lots, quantity);
  if (allocations === null) throw new CommandRejection('ERR_CREDITS_INSUFFICIENT');
  return drafts(allocations, 'consume', 'available', 'consumed');
}

export async function requireAvailableCredits<Tx>(
  store: DirectCreditStore<Tx>,
  tx: Tx,
  partyId: string,
  quantity: string,
): Promise<void> {
  if (allocateFefo(await store.availableLots(tx, partyId), quantity) === null)
    throw new CommandRejection('ERR_CREDITS_INSUFFICIENT');
}

/** The union is locked by migration 75. Spend the original available balance before returning competing holds. */
export async function consumeDirectCredits<Tx>(
  context: LedgerContext<Tx>,
  store: DirectCreditStore<Tx>,
  input: {
    readonly partyId: string;
    readonly quantity: string;
    readonly releasing: readonly string[];
  },
): Promise<void> {
  const { tx, locks, operationId } = context;
  const { available, holds } = await store.lockDirectLots(
    tx,
    operationId,
    input.partyId,
    input.releasing,
  );
  claimLots(locks, [...available, ...holds.map((hold) => ({ ...hold, id: hold.lotId }))]);
  await store.insertEntries(tx, operationId, [
    ...consumptionDrafts(available, input.quantity),
    ...releaseDrafts(holds),
  ]);
}

/** Aceite (`held → consumed`): todo o saldo ainda reservado pela operação de Garantia. */
export async function consumeHold<Tx>(
  context: LedgerContext<Tx>,
  deps: LedgerDependencies<Tx>,
  input: { readonly holdOperationId: string },
): Promise<Movement[]> {
  const open = await lockOpen(context, deps, input.holdOperationId, 'hold');
  if (open.some((entry) => !entry.valid)) throw new CommandRejection('ERR_CREDIT_HOLD_INVALID');
  return record(
    context,
    deps,
    open.map((entry) => ({
      lotId: entry.lotId,
      movement: 'consume',
      from: 'held',
      to: 'consumed',
      quantity: entry.remaining,
      parentEntryId: entry.entryId,
    })),
  );
}

/**
 * Encerramento pré-aceite (TECH-071): libera todo o saldo ainda reservado — para `available` antes do vencimento do
 * lote, para `expired` depois (TECH-072).
 */
export async function releaseHold<Tx>(
  context: LedgerContext<Tx>,
  deps: LedgerDependencies<Tx>,
  input: { readonly holdOperationId: string },
): Promise<Movement[]> {
  const open = await lockOpen(context, deps, input.holdOperationId, 'hold');
  return record(context, deps, releaseDrafts(open));
}

/**
 * Encerramento pré-aceite de várias Requests no mesmo command (W25/E2 `confirm_rental`, D5-b; achado A11): libera por
 * inteiro as Garantias informadas com **uma** reivindicação da classe 7 sobre a união dos lotes (lotes compartilhados
 * entram uma vez, em FEFO), antes de qualquer trava da classe 8. `releaseHold` por Request reivindicaria a classe 7 de
 * novo e violaria a TECH-053. Garantia zero não trava nem grava nada. O saldo reservado de cada operação precisa ser
 * exatamente a Garantia registrada; senão `ERR_CREDIT_HOLD_INVALID`. Devolve a quantidade liberada por operação.
 */
export async function releaseHolds<Tx>(
  context: LedgerContext<Tx>,
  store: Pick<RequestAcceptanceCreditStore<Tx>, 'lockAcceptanceLots' | 'insertEntries'>,
  requests: readonly { readonly operationId: string; readonly guarantee: string }[],
): Promise<ReadonlyMap<string, string>> {
  const guaranteed = requests.filter((request) => compareQuantities(request.guarantee, '0') > 0);
  if (guaranteed.length === 0) return new Map();
  const { tx, locks, operationId } = context;
  const { lots, holds } = await store.lockAcceptanceLots(
    tx,
    guaranteed.map((request) => request.operationId),
    null,
  );
  claimLots(locks, lots);
  const released = new Map<string, string>();
  const entries: EntryDraft[] = [];
  for (const request of guaranteed) {
    const open = holds.filter((hold) => hold.operationId === request.operationId);
    const quantity = sumQuantities(open.map((hold) => hold.remaining));
    if (compareQuantities(quantity, request.guarantee) !== 0)
      throw new CommandRejection('ERR_CREDIT_HOLD_INVALID');
    released.set(request.operationId, quantity);
    entries.push(...releaseDrafts(open));
  }
  await store.insertEntries(tx, operationId, entries);
  return released;
}

function releaseDrafts(open: readonly OpenEntry[]): EntryDraft[] {
  return open.map((entry) => ({
    lotId: entry.lotId,
    movement: 'release',
    from: 'held',
    to: entry.valid ? 'available' : 'expired',
    quantity: entry.remaining,
    parentEntryId: entry.entryId,
  }));
}

/** Applies only the original holds and the lot originated for the accepted Request (TECH-073). */
export async function settleRequestCredits<Tx>(
  context: LedgerContext<Tx>,
  store: RequestAcceptanceCreditStore<Tx>,
  winner: { readonly operationId: string; readonly guarantee: string },
  rivals: readonly { readonly operationId: string; readonly guarantee: string }[],
  complement: { readonly lotId: string; readonly quantity: string } | null,
): Promise<ReadonlyMap<string, string>> {
  const guarantees = [winner, ...rivals].filter(
    (request) => compareQuantities(request.guarantee, '0') > 0,
  );
  const { tx, locks, operationId } = context;
  const { lots, holds } = await store.lockAcceptanceLots(
    tx,
    guarantees.map((request) => request.operationId),
    complement?.lotId ?? null,
  );
  claimLots(locks, lots);
  const byOperation = new Map<string, OpenEntry[]>();
  for (const hold of holds) {
    const entries = byOperation.get(hold.operationId) ?? [];
    entries.push(hold);
    byOperation.set(hold.operationId, entries);
  }
  const released = new Map<string, string>();
  const entries: EntryDraft[] = [];
  for (const request of guarantees) {
    const original = byOperation.get(request.operationId) ?? [];
    const consume = request.operationId === winner.operationId;
    const quantity = sumQuantities(original.map((hold) => hold.remaining));
    if (
      compareQuantities(quantity, request.guarantee) !== 0 ||
      (consume && original.some((hold) => !hold.valid))
    )
      throw new CommandRejection('ERR_CREDIT_HOLD_INVALID');
    if (!consume) released.set(request.operationId, quantity);
    for (const hold of original)
      entries.push({
        lotId: hold.lotId,
        quantity: hold.remaining,
        parentEntryId: hold.entryId,
        from: 'held',
        movement: consume ? 'consume' : 'release',
        to: consume ? 'consumed' : hold.valid ? 'available' : 'expired',
      });
  }
  if (complement !== null)
    entries.push({
      ...complement,
      movement: 'consume',
      from: 'available',
      to: 'consumed',
    });
  await store.insertEntries(tx, operationId, entries);
  return released;
}

/**
 * Reversão de um consumo (TECH-070): `consumed → available` antes do vencimento, `consumed → expired` depois. Nunca
 * acima do que o consumo ainda tem; nunca muda de lote ou party.
 */
export async function reverseConsumption<Tx>(
  context: LedgerContext<Tx>,
  deps: LedgerDependencies<Tx>,
  input: { readonly entryId: string; readonly quantity: string; readonly basis: string },
): Promise<Movement & { readonly to: 'available' | 'expired' }> {
  parseCreditQuantity(input.quantity);
  const consumption = await deps.store.lockConsumption(context.tx, input.entryId);
  if (consumption === null) throw new CommandRejection('ERR_NOT_FOUND');
  claimLots(context.locks, [{ ...consumption, id: consumption.lotId }]);
  if (compareQuantities(input.quantity, consumption.remaining) > 0)
    throw new CommandRejection('ERR_CREDITS_INSUFFICIENT');
  const to = consumption.valid ? 'available' : 'expired';
  const [movement] = await record(context, deps, [
    {
      lotId: consumption.lotId,
      movement: 'reverse',
      from: 'consumed',
      to,
      quantity: input.quantity,
      parentEntryId: consumption.entryId,
      basis: input.basis,
    },
  ]);
  return { ...movement!, to };
}

/** Materializa a expiração (`available → expired`) de todo o saldo disponível de um lote já vencido (TECH-072). */
export async function expireLot<Tx>(
  context: LedgerContext<Tx>,
  deps: LedgerDependencies<Tx>,
  input: { readonly lotId: string },
): Promise<Movement> {
  const lot = await deps.store.lockLot(context.tx, input.lotId);
  if (lot === null) throw new CommandRejection('ERR_NOT_FOUND');
  claimLots(context.locks, [lot]);
  if (lot.valid || compareQuantities(lot.available, '0') <= 0)
    throw new CommandRejection('ERR_STATE_TRANSITION');
  const [movement] = await record(context, deps, [
    {
      lotId: lot.id,
      movement: 'expire',
      from: 'available',
      to: 'expired',
      quantity: lot.available,
    },
  ]);
  return movement!;
}

async function lockUsable<Tx>(
  context: LedgerContext<Tx>,
  deps: LedgerDependencies<Tx>,
  partyId: string,
): Promise<readonly UsableLot[]> {
  const lots = await deps.store.lockUsableLots(context.tx, partyId);
  claimLots(context.locks, lots);
  return lots;
}

async function lockOpen<Tx>(
  context: LedgerContext<Tx>,
  deps: LedgerDependencies<Tx>,
  operationId: string,
  movement: 'hold' | 'consume',
): Promise<readonly OpenEntry[]> {
  const open = await deps.store.lockOpenEntries(context.tx, operationId, movement);
  claimLots(
    context.locks,
    open.map((entry) => ({ ...entry, id: entry.lotId })),
  );
  if (open.length === 0) throw new CommandRejection('ERR_STATE_TRANSITION');
  return open;
}

function drafts(
  allocations: readonly Allocation[],
  movement: 'hold' | 'consume',
  from: 'available',
  to: 'held' | 'consumed',
): EntryDraft[] {
  return allocations.map((allocation) => ({
    lotId: allocation.lotId,
    movement,
    from,
    to,
    quantity: allocation.quantity,
  }));
}
