'use server';

import { randomUUID } from 'node:crypto';
import { after } from 'next/server';
import { redirect } from 'next/navigation';
import {
  configuredPaymentGateway,
  createPostgresBillingStore,
  processRefund,
} from '@/features/billing';
import { executeAdminCommand, executeTitularCommand } from '@/features/identity';
import { createHoldingDirectory } from '@/features/ownership';
import {
  CapabilityNotActivatedError,
  getDatabase,
  rootLogger,
  type ErrorCode,
} from '@/features/platform';
import { rentalConfirmFields } from './rental-confirm-input';
import {
  createAuthorizeRentalProductionHandler,
  createConfirmRentalProductionHandler,
  createWithdrawRentalOfferProductionHandler,
} from './rental-offer-routes';
import { rentalPaths } from './rental-paths';
import type {
  RentalConfirmField,
  RentalConfirmFormState,
  RentalOfferFormState,
} from './rental-state';

/**
 * Server Actions da locação externa (W25/E3): sessão verificada → guard (Titular com a party representada, ou Admin
 * com AAL2 e papel revalidados) → executor (TECH-054) → handlers da E1/E2. A action só valida o formato para associar o
 * erro ao campo e traduz o desfecho — nenhuma regra, capacidade ou valor é decidido aqui. A notificação sai do outbox
 * depois do COMMIT (o executor dispara a varredura); os estornos `pending` das Requests encerradas pela confirmação são
 * processados depois da resposta, com a conciliação como rede de segurança (TECH-080; chave do PSP = id do estorno).
 */
const field = (form: FormData, name: string): string => {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
};

const TITULAR_REJECTIONS: Partial<Record<ErrorCode, string>> = {
  ERR_CAPACITY_UNAVAILABLE: 'capacity',
  ERR_BOOKING_CONFLICT: 'capacity',
  ERR_RENTAL_TERMS_CHANGED: 'terms',
  ERR_MEMBERSHIP_INELIGIBLE: 'membership',
  ERR_PERMISSION: 'permission',
  ERR_NOT_FOUND: 'permission',
  ERR_PARAMETER_MISSING: 'parameter',
  ERR_POLICY_MISSING: 'policy',
  ERR_VALIDATION: 'invalid',
  ERR_STATE_TRANSITION: 'state',
  ERR_RATE_LIMITED: 'rate_limited',
  ERR_UNAVAILABLE: 'unavailable',
};

const ADMIN_REJECTIONS: Partial<Record<ErrorCode, string>> = {
  ...TITULAR_REJECTIONS,
  ERR_NOT_FOUND: 'state',
};

const holdings = () => createHoldingDirectory(() => getDatabase());

/** "Ofertar para locação externa" (W25/E3; `authorize_rental`, D3): só com as duas condições exibidas e aceitas. */
export async function authorizeRentalAction(
  state: RentalOfferFormState,
  form: FormData,
): Promise<RentalOfferFormState> {
  const partyId = field(form, 'party_id');
  const policyId = field(form, 'policy_id');
  const commissionId = field(form, 'commission_rate_parameter_id');
  const bookingId = field(form, 'booking_id');
  if (
    policyId === '' ||
    field(form, 'accepted_policy_id') !== policyId ||
    commissionId === '' ||
    field(form, 'accepted_commission_id') !== commissionId
  )
    return { ...state, rejection: 'invalid' };
  const input = {
    second_home_id: field(form, 'second_home_id'),
    checkin: field(form, 'checkin'),
    checkout: field(form, 'checkout'),
    ...(bookingId === '' ? {} : { booking_id: bookingId }),
    policy_id: policyId,
    commission_rate_parameter_id: commissionId,
  };
  let outcome: Awaited<ReturnType<typeof executeTitularCommand>>;
  try {
    outcome = await executeTitularCommand(
      createAuthorizeRentalProductionHandler(),
      input,
      state.key,
      { partyId, holdings: holdings() },
    );
  } catch (error) {
    // K9 fechada (handler ou gatilho): nada gravado; a chave continua livre.
    if (!(error instanceof CapabilityNotActivatedError)) throw error;
    rootLogger.info('rental external not activated', { command: 'authorize_rental' });
    return { ...state, rejection: 'closed' };
  }
  if (outcome === 'unavailable') return { ...state, rejection: 'unavailable' };
  if (outcome.status === 'unauthenticated') redirect('/titular/entrar');
  if (outcome.status === 'committed') redirect(`${rentalPaths.startFor(partyId)}&ofertada=1`);
  const key = outcome.operationId === null ? state.key : randomUUID();
  return { key, rejection: TITULAR_REJECTIONS[outcome.code] ?? 'unexpected' };
}

/**
 * "Retirar oferta" (`withdraw_rental_offer`): o banco decide `withdrawn` (ainda efetiva) ou `closed` com o motivo
 * provado. Toda saída volta à lista, que relê o estado do servidor; a chave vem da página (duplo envio = replay).
 */
export async function withdrawRentalOfferAction(form: FormData): Promise<void> {
  const partyId = field(form, 'party_id');
  const list = rentalPaths.startFor(partyId);
  let outcome: Awaited<ReturnType<typeof executeTitularCommand>>;
  try {
    outcome = await executeTitularCommand(
      createWithdrawRentalOfferProductionHandler(),
      { party_id: partyId, offer_id: field(form, 'offer_id') },
      field(form, 'key'),
      { partyId, holdings: holdings() },
    );
  } catch (error) {
    if (!(error instanceof CapabilityNotActivatedError)) throw error;
    redirect(`${list}&aviso=closed`);
  }
  if (outcome === 'unavailable') redirect(`${list}&aviso=unavailable`);
  if (outcome.status === 'unauthenticated') redirect('/titular/entrar');
  if (outcome.status === 'committed') {
    const result = outcome.result as { state?: unknown };
    redirect(`${list}&retirada=${result.state === 'withdrawn' ? 'withdrawn' : 'closed'}`);
  }
  redirect(`${list}&aviso=${TITULAR_REJECTIONS[outcome.code] ?? 'unexpected'}`);
}

/** Estornos `pending` depois da resposta (o mesmo caminho da Request, W22); falha só vira log. */
function processRefundsAfterResponse(refundIds: readonly string[]) {
  if (refundIds.length === 0) return;
  after(async () => {
    const gateway = configuredPaymentGateway();
    if (gateway === null) return;
    const store = createPostgresBillingStore(getDatabase());
    for (const refundId of refundIds)
      try {
        await processRefund({ store, gateway, log: rootLogger }, refundId);
      } catch (error) {
        rootLogger.warn('rental refund deferred', {
          refund_id: refundId,
          reason: error instanceof Error ? error.name : 'UnknownError',
        });
      }
  });
}

/** "Confirmar locação" (Admin, `confirm_rental`): fatos declarados e base registrada; a apuração é do servidor. */
export async function confirmRentalAction(
  state: RentalConfirmFormState,
  form: FormData,
): Promise<RentalConfirmFormState> {
  const offerId = field(form, 'offer_id');
  const values: Record<RentalConfirmField, string> = {
    channel: field(form, 'channel'),
    external_reference: field(form, 'external_reference'),
    authorization_ref: field(form, 'authorization_ref'),
    gross: field(form, 'gross'),
    retained: field(form, 'retained'),
  };
  const parsed = rentalConfirmFields(values);
  if (!parsed.ok) return { ...state, values, fieldErrors: parsed.errors, rejection: 'invalid' };
  const input = {
    ...parsed.input,
    offer_id: offerId,
    second_home_id: field(form, 'second_home_id'),
  };
  let outcome: Awaited<ReturnType<typeof executeAdminCommand>>;
  try {
    outcome = await executeAdminCommand(
      { handler: createConfirmRentalProductionHandler(getDatabase()), role: 'admin' },
      input,
      state.key,
    );
  } catch (error) {
    if (!(error instanceof CapabilityNotActivatedError)) throw error;
    rootLogger.info('rental external not activated', { command: 'confirm_rental' });
    return { ...state, values, fieldErrors: {}, rejection: 'closed' };
  }
  if (outcome === 'unavailable')
    return { ...state, values, fieldErrors: {}, rejection: 'unavailable' };
  if (outcome.status === 'unauthenticated') redirect('/entrar');
  if (outcome.status === 'committed') {
    const refunds = (outcome.result as { refund_ids?: unknown }).refund_ids;
    if (!outcome.replayed && Array.isArray(refunds))
      processRefundsAfterResponse(refunds.filter((id): id is string => typeof id === 'string'));
    redirect(`${rentalPaths.adminOffer(offerId)}?confirmada=1`);
  }
  const key = outcome.operationId === null ? state.key : randomUUID();
  return {
    key,
    values,
    fieldErrors: {},
    rejection: ADMIN_REJECTIONS[outcome.code] ?? 'unexpected',
  };
}
