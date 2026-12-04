import { createHash, randomUUID } from 'node:crypto';
import type { LogPort } from '@/features/platform';
import { canonicalIntent, sameDirectIntent, type DirectIntent } from '../domain/direct-intent';
import {
  canonicalLuxplusIntent,
  sameLuxplusIntent,
  type LuxplusIntent,
} from '../domain/luxplus-intent';
import { advancePayment, type PaymentPurpose } from '../domain/payment';
import {
  PaymentRejection,
  PaymentsUnavailableError,
  ProviderReferenceMismatchError,
} from './errors';
import type {
  BillingStore,
  GatewayCharge,
  PaymentGateway,
  PaymentRecord,
  PaymentUpdate,
} from './ports';

/** `Idempotency-Key` (TECH-056) e limite de valor do banco (`bigint` com até 15 dígitos, TECH-033). */
const IDEMPOTENCY_KEY = /^[!-~]{1,255}$/;
const MAX_AMOUNT_MINOR = 999_999_999_999_999n;

export interface PaymentRequest {
  readonly actorUserId: string;
  readonly payerPartyId: string;
  readonly purpose: PaymentPurpose;
  readonly amountMinor: bigint;
  readonly currency: 'BRL';
  readonly idempotencyKey: string;
  readonly directIntent?: DirectIntent;
  /** W24: intenção Luxplus imutável, exclusiva da finalidade `luxplus`. */
  readonly luxplusIntent?: LuxplusIntent;
}

export interface PaymentDependencies<Tx> {
  readonly store: BillingStore<Tx>;
  readonly gateway: PaymentGateway | null;
  readonly log: LogPort;
  readonly newId?: () => string;
}

/** Hash do que define o pagamento: a mesma chave com outro conteúdo é conflito (ADR-006). */
function paymentHash(request: PaymentRequest): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        request.purpose,
        request.payerPartyId,
        request.amountMinor.toString(),
        request.currency,
        ...(request.directIntent === undefined
          ? []
          : [request.actorUserId, request.idempotencyKey, canonicalIntent(request.directIntent)]),
        ...(request.luxplusIntent === undefined
          ? []
          : [
              request.actorUserId,
              request.idempotencyKey,
              canonicalLuxplusIntent(request.luxplusIntent),
            ]),
      ]),
    )
    .digest('hex');
}

const errorName = (error: unknown) => (error instanceof Error ? error.name : 'UnknownError');

/** Tentativa com intenção (Direct, Luxplus): retomada pela chave do usuário e consulta ao PSP pela chave local. */
const intentBound = (request: Pick<PaymentRequest, 'directIntent' | 'luxplusIntent'>) =>
  request.directIntent !== undefined || request.luxplusIntent !== undefined;

/**
 * Etapas 1–3 do TECH-080 (ADR-0035 §1): grava `payment(pending)` antes de qualquer chamada ao PSP e só então cobra, com
 * a chave de idempotência do provedor igual ao id local. Repetir uma tentativa Direct devolve a cobrança registrada. Sem resposta do PSP, o pagamento segue `pending`: webhook ou conciliação
 * resolvem. Nada aqui reserva capacidade (ADR-008): o vínculo é do command de domínio.
 */
export async function initiatePayment<Tx>(
  deps: PaymentDependencies<Tx>,
  request: PaymentRequest,
  validateNew?: (tx: Tx) => Promise<void>,
): Promise<PaymentRecord> {
  if (deps.gateway === null || (intentBound(request) && deps.gateway.findChargeByKey === undefined))
    throw new PaymentsUnavailableError();
  if (
    !IDEMPOTENCY_KEY.test(request.idempotencyKey) ||
    request.amountMinor < 1n ||
    request.amountMinor > MAX_AMOUNT_MINOR
  )
    throw new PaymentRejection('ERR_VALIDATION');
  const requestHash = paymentHash(request);
  const id = (deps.newId ?? randomUUID)();
  const payment = await deps.store.openPayment(
    {
      id,
      payerPartyId: request.payerPartyId,
      createdByUserId: request.actorUserId,
      purpose: request.purpose,
      amountMinor: request.amountMinor,
      currency: request.currency,
      provider: deps.gateway.provider,
      idempotencyKey: request.idempotencyKey,
      requestHash,
      ...(request.directIntent === undefined ? {} : { directIntent: request.directIntent }),
      ...(request.luxplusIntent === undefined ? {} : { luxplusIntent: request.luxplusIntent }),
    },
    validateNew,
  );
  if (
    payment.requestHash !== requestHash ||
    (request.directIntent !== undefined &&
      !sameDirectIntent(payment.directIntent, request.directIntent)) ||
    (request.luxplusIntent !== undefined &&
      !sameLuxplusIntent(payment.luxplusIntent, request.luxplusIntent))
  )
    throw new PaymentRejection('ERR_IDEMPOTENCY_CONFLICT');
  if (payment.state !== 'pending' || (intentBound(request) && payment.id !== id)) return payment;
  return chargeAtProvider(deps, deps.gateway, payment);
}

async function chargeAtProvider<Tx>(
  deps: PaymentDependencies<Tx>,
  gateway: PaymentGateway,
  payment: PaymentRecord,
): Promise<PaymentRecord> {
  let charge: GatewayCharge;
  try {
    charge = await gateway.createCharge({
      idempotencyKey: payment.id,
      amountMinor: payment.amountMinor,
      currency: payment.currency,
    });
  } catch (error) {
    deps.log.warn('payment charge unconfirmed', {
      payment_id: payment.id,
      reason: errorName(error),
    });
    return payment;
  }
  return applyCharge(deps.store, payment.id, charge);
}

/**
 * Confirmação financeira (TECH-080 etapa 3): grava a referência do provedor uma vez e avança o estado só para frente.
 * Resposta repetida, atrasada ou contraditória com um estado terminal é no-op.
 */
export async function applyCharge<Tx>(
  store: BillingStore<Tx>,
  paymentId: string,
  charge: GatewayCharge,
): Promise<PaymentRecord> {
  await store.updatePayment(paymentId, (current) => {
    const update: { -readonly [K in keyof PaymentUpdate]: PaymentUpdate[K] } = {};
    if (current.providerPaymentId === null) update.providerPaymentId = charge.providerPaymentId;
    else if (current.providerPaymentId !== charge.providerPaymentId)
      throw new ProviderReferenceMismatchError(paymentId);
    const transition = advancePayment(current.state, charge.status);
    if (transition.kind === 'advance') update.state = transition.to;
    return Object.keys(update).length === 0 ? null : update;
  });
  const updated = await store.findPayment(paymentId);
  if (updated === null) throw new Error(`Payment vanished after its transition: ${paymentId}`);
  return updated;
}

/** Consulta o PSP pelo identificador conhecido; só o fluxo legado repete a criação na ausência da referência. */
export async function refreshPayment<Tx>(
  deps: PaymentDependencies<Tx> & { readonly gateway: PaymentGateway },
  paymentId: string,
): Promise<PaymentRecord | null> {
  const payment = await deps.store.findPayment(paymentId);
  if (payment === null || payment.state !== 'pending') return payment;
  if (payment.provider !== deps.gateway.provider)
    throw new ProviderReferenceMismatchError(paymentId);
  if (payment.providerPaymentId === null) {
    if (payment.directIntent == null && payment.luxplusIntent == null)
      return chargeAtProvider(deps, deps.gateway, payment);
    const charge = await deps.gateway.findChargeByKey?.(payment.id);
    return charge == null ? payment : applyCharge(deps.store, payment.id, charge);
  }
  return applyCharge(
    deps.store,
    payment.id,
    await deps.gateway.getCharge(payment.providerPaymentId),
  );
}
