import { randomUUID } from 'node:crypto';
import type { ZodType } from 'zod';
import {
  CapabilityNotActivatedError,
  CLOSED_CAPABILITIES,
  CommandRejection,
  PRIVILEGE_REFUSALS,
  rejectionForConstraint,
  type ErrorCode,
  type RejectionCode,
} from '../../domain/errors';
import type { JsonObject, JsonValue } from '../../domain/json';
import { LockSequence } from '../../domain/lock-order';
import { redactPersonalData } from '../../domain/personal-data';
import type { Clock } from '../clock';
import type { LogPort } from '../log';
import { idempotencyScope, type Actor } from './actor';
import type {
  AuditRecord,
  CommandGuard,
  CommandScope,
  CommandStore,
  IdempotencyEntry,
  MembershipGate,
  OperationDraft,
  OutboxEventDraft,
} from './ports';
import { commandRegistry, type CommandRegistry, type CommandSpec } from './registry';
import { requestHash } from './request-hash';

/** Header `Idempotency-Key` (TECH-056): 1 a 255 caracteres ASCII visíveis. */
export const IDEMPOTENCY_KEY = /^[!-~]{1,255}$/;

export interface CommandContext<I, Tx> {
  readonly input: I;
  readonly actor: Actor;
  /** Exact authority returned by the server guard, never by command input (ADR-0021). */
  readonly authorizationRef: string;
  readonly operationId: string;
  readonly idempotencyKey: string;
  /** Instante da tentativa, do `Clock` injetado (TECH-110). */
  readonly now: Date;
  readonly tx: Tx;
  /** Todo lock passa por aqui, na ordem do TECH-053. */
  readonly locks: LockSequence;
  /** Registra objeto e antes/depois; sem ao menos um registro o commit é recusado (REQ-015). */
  audit(record: AuditRecord): void;
  emit(event: OutboxEventDraft): void;
  /**
   * Verificação do Membership no instante da ação (REQ-011, TECH-050; W15, ADR-0031 §5): trava `membership` das parties
   * com `FOR SHARE` na classe 3 da TECH-053, até o commit, e recusa com `ERR_MEMBERSHIP_INELIGIBLE` se alguma não estiver
   * elegível. Só commands com Membership `eligible` na TECH-051 podem chamá-la, e esses têm de comprovar ao menos a party
   * que age — senão o executor falha fechado.
   */
  requireEligibleMembership(partyIds: readonly string[]): Promise<void>;
}

/**
 * Pseudonimização do input para o hash de idempotência quando o input carrega dado pessoal (ADR-0020 §5), **por chave**:
 * o hash grava o id da chave usada e o replay recalcula com ela — trocar a chave ativa não muda o payload do usuário, então
 * não transforma replay em conflito (ADR-006 do `03`). Chave histórica indisponível → erro, nunca replay falso.
 */
export interface InputFingerprint<I> {
  activeKeyId(): string;
  payload(input: I, keyId: string): unknown;
}

/** Decisão do limite de um command (G-E4-1). */
export type QuotaDecision = 'allowed' | 'limited' | 'unavailable' | 'parameter_missing';

/** Handler de um command do registro: revalida tudo dentro da transação e lança `CommandRejection` para recusar. */
export interface CommandHandler<I, R extends JsonValue, Tx> {
  readonly command: string;
  readonly input: ZodType<I>;
  /** Optional server policy: after authorization, before any idempotency lookup or effect (ADR-0021). */
  assertAvailable?(): void | Promise<void>;
  /**
   * Limite opcional (G-E4-1, W13 E4b; spec booking §10.15): consumida depois do guard e da consulta de idempotência e antes
   * da operação — o replay de uma chave concluída nunca consome o limite. `limited` → `ERR_RATE_LIMITED` e `unavailable`
   * (limitador sem resposta segura) → `ERR_UNAVAILABLE` e `parameter_missing` (limite ausente, TECH-001) →
   * `ERR_PARAMETER_MISSING`, sempre sem operação nem chave gravadas (falha fechada).
   */
  consumeQuota?(authorizationRef: string | null): Promise<QuotaDecision>;
  secondHomeId?(input: I): string | null;
  /** Objeto do command, para o guard conferir o escopo de um `authorization_grant` (REQ-014). */
  scope?(input: I): CommandScope;
  /** Input com dado pessoal: o hash de idempotência usa o pseudônimo por chave; sem ele, o input validado. */
  readonly fingerprint?: InputFingerprint<I>;
  execute(context: CommandContext<I, Tx>): Promise<R>;
}

export interface CommandRequest {
  readonly actor: Actor;
  readonly idempotencyKey: string;
  readonly correlationId: string;
  readonly input: unknown;
}

export type CommandOutcome<R> =
  | {
      readonly status: 'committed';
      readonly operationId: string;
      readonly result: R;
      readonly replayed: boolean;
    }
  | {
      readonly status: 'rejected';
      readonly operationId: string | null;
      readonly code: ErrorCode;
      readonly replayed: boolean;
    };

/** Valores do runbook (TECH-001): `COMMAND_MAX_ATTEMPTS` e `COMMAND_LOCK_TIMEOUT_MS`. */
export interface ExecutorLimits {
  readonly maxAttempts: number;
  readonly lockTimeoutMs: number;
}

export interface ExecutorDependencies<Tx> {
  readonly store: CommandStore<Tx>;
  readonly guard: CommandGuard;
  readonly clock: Clock;
  readonly limits: ExecutorLimits;
  readonly log: LogPort;
  readonly registry?: CommandRegistry;
  readonly newId?: () => string;
  /** Elegibilidade do Membership (W15); ausente = nenhum command `eligible` executa (falha fechada). */
  readonly membership?: MembershipGate<Tx>;
}

export class UnregisteredCommandError extends Error {
  constructor(command: string) {
    super(`Command is not in the closed registry (TECH-051): ${command}`);
    this.name = 'UnregisteredCommandError';
  }
}

export class MissingAuditError extends Error {
  constructor(command: string) {
    super(`Command ${command} produced no audit record (REQ-015)`);
    this.name = 'MissingAuditError';
  }
}

/** Uso indevido da verificação de Membership: erro de programação (rollback), nunca recusa funcional (TECH-051). */
export class MembershipCheckError extends Error {
  constructor(command: string, reason: string) {
    super(`Command ${command}: ${reason} (TECH-050, TECH-051)`);
    this.name = 'MembershipCheckError';
  }
}

// Outra transação comitou a mesma chave antes desta: desfaz e responde com o replay.
class IdempotencyKeyTaken extends Error {}

/** Tentativa do command: o draft gravado mais o recálculo do hash com a chave de um registro anterior. */
type Attempt = Omit<OperationDraft, 'at'> & { readonly rehash: (keyId: string | null) => string };
type AttemptDraft = OperationDraft & Pick<Attempt, 'rehash'>;
const RETRY = Symbol('retry');

export interface CommandExecutor<Tx> {
  execute<I, R extends JsonValue>(
    handler: CommandHandler<I, R, Tx>,
    request: CommandRequest,
  ): Promise<CommandOutcome<R>>;
}

/** Pipeline único do TECH-054: autoriza → idempotência → BEGIN → locks → revalidação → escrita → COMMIT → outbox. */
export function createCommandExecutor<Tx>(deps: ExecutorDependencies<Tx>): CommandExecutor<Tx> {
  return { execute: (handler, request) => execute(deps, handler, request) };
}

const early = (code: ErrorCode): CommandOutcome<never> => ({
  status: 'rejected',
  operationId: null,
  code,
  replayed: false,
});

async function execute<I, R extends JsonValue, Tx>(
  deps: ExecutorDependencies<Tx>,
  handler: CommandHandler<I, R, Tx>,
  request: CommandRequest,
): Promise<CommandOutcome<R>> {
  const spec = resolveSpec(deps.registry ?? commandRegistry, handler.command);
  if (!IDEMPOTENCY_KEY.test(request.idempotencyKey)) return early('ERR_VALIDATION');
  const parsed = handler.input.safeParse(request.input);
  if (!parsed.success) return early('ERR_VALIDATION');
  const scope = handler.scope?.(parsed.data) ?? null;
  const decision = await deps.guard.authorize(spec, request.actor, parsed.data, scope);
  if (!decision.allowed) return early('ERR_PERMISSION');

  await handler.assertAvailable?.();

  const fingerprint = handler.fingerprint;
  const hashKeyId = fingerprint?.activeKeyId() ?? null;
  const hashWith = (keyId: string | null) =>
    requestHash(
      spec.name,
      request.actor,
      fingerprint === undefined || keyId === null
        ? parsed.data
        : fingerprint.payload(parsed.data, keyId),
    );
  const currentHash = hashWith(hashKeyId);
  const base: Attempt = {
    id: (deps.newId ?? randomUUID)(),
    command: spec.name,
    actor: request.actor,
    secondHomeId: handler.secondHomeId?.(parsed.data) ?? null,
    idempotencyKey: request.idempotencyKey,
    correlationId: request.correlationId,
    authorizationRef: decision.authorizationRef,
    scope: idempotencyScope(request.actor),
    requestHash: currentHash,
    requestHashKeyId: hashKeyId,
    // Hash com a chave de um registro anterior (rotação): o mesmo payload continua replay.
    rehash: (keyId) => (keyId === hashKeyId ? currentHash : hashWith(keyId)),
  };
  const existing = await deps.store.findIdempotency(base.scope, base.idempotencyKey);
  if (existing !== null) return replay<R>(existing, base);
  const quota = (await handler.consumeQuota?.(decision.authorizationRef)) ?? 'allowed';
  if (quota === 'limited') return early('ERR_RATE_LIMITED');
  if (quota === 'unavailable') return early('ERR_UNAVAILABLE');
  if (quota === 'parameter_missing') return early('ERR_PARAMETER_MISSING');
  return run(deps, spec, handler, parsed.data, base);
}

function resolveSpec(registry: CommandRegistry, command: string): CommandSpec {
  const spec = registry.get(command);
  if (spec === undefined) throw new UnregisteredCommandError(command);
  return spec;
}

async function run<I, R extends JsonValue, Tx>(
  deps: ExecutorDependencies<Tx>,
  spec: CommandSpec,
  handler: CommandHandler<I, R, Tx>,
  input: I,
  base: Attempt,
): Promise<CommandOutcome<R>> {
  for (let attempt = 1; ; attempt += 1) {
    const draft: AttemptDraft = { ...base, at: deps.clock.now() };
    try {
      const result = await deps.store.transaction(deps.limits.lockTimeoutMs, (tx) =>
        runOnce(deps, spec, handler, input, draft, tx),
      );
      deps.log.info('command committed', { command: draft.command, operation_id: draft.id });
      return { status: 'committed', operationId: draft.id, result, replayed: false };
    } catch (error) {
      const outcome = await settle<R, Tx>(deps, draft, error, attempt);
      if (outcome !== RETRY) return outcome;
    }
  }
}

async function runOnce<I, R extends JsonValue, Tx>(
  deps: ExecutorDependencies<Tx>,
  spec: CommandSpec,
  handler: CommandHandler<I, R, Tx>,
  input: I,
  draft: OperationDraft,
  tx: Tx,
): Promise<R> {
  if (!(await deps.store.reserve(tx, draft))) throw new IdempotencyKeyTaken();
  const audit: AuditRecord[] = [];
  const events: OutboxEventDraft[] = [];
  const locks = new LockSequence();
  const membership = membershipCheck(deps, spec, tx, locks);
  const result = await handler.execute({
    input,
    actor: draft.actor,
    authorizationRef: draft.authorizationRef,
    operationId: draft.id,
    idempotencyKey: draft.idempotencyKey,
    now: draft.at,
    tx,
    locks,
    audit: (record) => {
      audit.push(redactPersonalData(record));
    },
    emit: (event) => {
      events.push({ ...event, payload: redactPersonalData<JsonObject>(event.payload) });
    },
    requireEligibleMembership: membership.require,
  });
  if (audit.length === 0) throw new MissingAuditError(draft.command);
  membership.assertProven(draft.actor);
  await deps.store.complete(tx, draft, result, audit, events);
  return result;
}

/**
 * Verificação do Membership de uma tentativa (W15, ADR-0031 §5). Commands que não a chamam não mudam; um command fora de
 * `eligible` que a chama, ou um `eligible` que não comprova a party que age, é erro de programação (rollback).
 */
function membershipCheck<Tx>(
  deps: ExecutorDependencies<Tx>,
  spec: CommandSpec,
  tx: Tx,
  locks: LockSequence,
) {
  const proven = new Set<string>();
  return {
    async require(partyIds: readonly string[]): Promise<void> {
      if (spec.membership !== 'eligible')
        throw new MembershipCheckError(spec.name, 'does not depend on Membership');
      if (deps.membership === undefined)
        throw new MembershipCheckError(spec.name, 'no Membership gate configured');
      const keys = locks.claim('membership', partyIds);
      if ((await deps.membership.ineligible(tx, keys, spec)).length > 0)
        throw new CommandRejection('ERR_MEMBERSHIP_INELIGIBLE');
      for (const key of keys) proven.add(key);
    },
    assertProven(actor: Actor): void {
      if (spec.membership !== 'eligible') return;
      const party = actor.kind === 'user' ? actor.actingPartyId : null;
      if (party === null || !proven.has(party))
        throw new MembershipCheckError(
          spec.name,
          'did not verify the Membership of the acting party',
        );
    },
  };
}

/** Destino de uma tentativa que falhou: replay, recusa gravada, nova tentativa ou erro inesperado. */
async function settle<R, Tx>(
  deps: ExecutorDependencies<Tx>,
  draft: AttemptDraft,
  error: unknown,
  attempt: number,
): Promise<CommandOutcome<R> | typeof RETRY> {
  if (error instanceof IdempotencyKeyTaken) return replayTaken<R, Tx>(deps, draft);
  if (error instanceof CommandRejection) return reject<R, Tx>(deps, draft, error.code);
  if (deps.store.isTransient(error)) {
    const fields = { command: draft.command, operation_id: draft.id, attempt };
    if (attempt < deps.limits.maxAttempts) {
      deps.log.warn('command retry', fields);
      return RETRY;
    }
    deps.log.error('command retries exhausted', fields);
    return early('ERR_UNAVAILABLE');
  }
  const code = functionalRefusal(deps.store, error);
  if (code !== null) return reject<R, Tx>(deps, draft, code);
  throw error;
}

/**
 * Recusa do banco que é causa funcional (spec booking §10.12, D1): integridade (classe 23) pelo nome da constraint;
 * privilégio (`42501`) só pelos nomes exatos de `PRIVILEGE_REFUSALS`. Capability fechada no banco (K1/K2) não é recusa:
 * a transação já foi desfeita e nada é gravado. Qualquer outro erro segue como falha técnica.
 */
function functionalRefusal<Tx>(store: CommandStore<Tx>, error: unknown): RejectionCode | null {
  const privilege = store.refusedPrivilege(error);
  if (privilege !== null) {
    const capability = CLOSED_CAPABILITIES.get(privilege);
    if (capability !== undefined) throw new CapabilityNotActivatedError(capability);
    return PRIVILEGE_REFUSALS.get(privilege) ?? null;
  }
  const constraint = store.violatedConstraint(error);
  return constraint === null ? null : rejectionForConstraint(constraint);
}

async function reject<R, Tx>(
  deps: ExecutorDependencies<Tx>,
  draft: AttemptDraft,
  code: RejectionCode,
): Promise<CommandOutcome<R>> {
  if (!(await deps.store.recordRejection(draft, code))) return replayTaken<R, Tx>(deps, draft);
  deps.log.info('command rejected', { command: draft.command, operation_id: draft.id, code });
  return { status: 'rejected', operationId: draft.id, code, replayed: false };
}

async function replayTaken<R, Tx>(
  deps: ExecutorDependencies<Tx>,
  draft: AttemptDraft,
): Promise<CommandOutcome<R>> {
  const existing = await deps.store.findIdempotency(draft.scope, draft.idempotencyKey);
  if (existing === null) {
    throw new Error(`Idempotency key reported as taken but not found (${draft.command})`);
  }
  return replay<R>(existing, draft);
}

/**
 * Mesma key + ator + payload → replay (ADR-006). O hash do registro é comparado com o recalculado pela **mesma chave** que
 * o gravou: a rotação da chave ativa não muda o payload; chave histórica fora do anel lança erro (falha fechada).
 */
function replay<R>(
  existing: IdempotencyEntry,
  attempt: Pick<Attempt, 'command' | 'rehash'>,
): CommandOutcome<R> {
  if (
    existing.command !== attempt.command ||
    existing.requestHash !== attempt.rehash(existing.requestHashKeyId)
  ) {
    return early('ERR_IDEMPOTENCY_CONFLICT');
  }
  const response = existing.response;
  if (response === null) {
    // A resposta é gravada no mesmo commit que torna a chave visível: nulo aqui é corrupção.
    throw new Error(`Idempotency record without response (${attempt.command})`);
  }
  if (response.outcome === 'rejected') {
    return {
      status: 'rejected',
      operationId: existing.operationId,
      code: response.code,
      replayed: true,
    };
  }
  // Mesmo command e mesmo input validado: o resultado gravado é o JSON do mesmo tipo `R`.
  const result = response.result as R;
  return { status: 'committed', operationId: existing.operationId, result, replayed: true };
}
