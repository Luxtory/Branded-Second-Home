import { createPostgresBillingStore } from '@/features/billing';
import {
  assertTransactionalAdminAuthority,
  createAdminCommandRoute,
  createTitularCommandRoute,
  type AdminCommandDependencies,
  type TitularCommandRouteOptions,
} from '@/features/identity';
import { createPostgresConcurrentRequestClosure } from '@/features/luxchange';
import { createHoldingDirectory } from '@/features/ownership';
import {
  getDatabase,
  withRoute,
  type CommandHandler,
  type Database,
  type DatabaseTransaction,
  type JsonValue,
  type LogPort,
} from '@/features/platform';
import {
  createPostgresEconomicTermsStore,
  recordAcceptedPolicy,
  recordEconomicSnapshot,
} from '@/features/pricing';
import {
  createConfirmRentalHandler,
  type ConfirmRentalInput,
  type ConfirmRentalResult,
} from '../application/confirm-rental';
import {
  createAuthorizeRentalHandler,
  type AuthorizeRentalResult,
} from '../application/authorize-rental';
import type { AuthorizeRentalInput, WithdrawRentalOfferInput } from '../application/rental-offer';
import {
  createWithdrawRentalOfferHandler,
  type WithdrawRentalOfferResult,
} from '../application/withdraw-rental-offer';
import { createPostgresOwnUseCession } from '../infrastructure/postgres-own-use-cession';
import { createPostgresRentalConfirmationStore } from '../infrastructure/postgres-rental-confirmation-store';
import { createPostgresRentalOfferStore } from '../infrastructure/postgres-rental-offer-store';

const HTTP_CREATED = 201;
const HTTP_OK = 200;
/** Corpo pequeno: só identificadores e datas (STRIDE booking, W25). */
const MAX_BODY_BYTES = 4_096;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Injected = Pick<
  TitularCommandRouteOptions<unknown, JsonValue>,
  'source' | 'clock' | 'database' | 'afterCommit'
>;

/** `authorize_rental` com as dependências de produção. */
export function createAuthorizeRentalProductionHandler(): CommandHandler<
  AuthorizeRentalInput,
  AuthorizeRentalResult,
  DatabaseTransaction
> {
  return createAuthorizeRentalHandler<DatabaseTransaction>({
    store: createPostgresRentalOfferStore(),
    terms: createPostgresEconomicTermsStore(),
  });
}

/** `withdraw_rental_offer` com as dependências de produção. */
export function createWithdrawRentalOfferProductionHandler(): CommandHandler<
  WithdrawRentalOfferInput,
  WithdrawRentalOfferResult,
  DatabaseTransaction
> {
  return createWithdrawRentalOfferHandler<DatabaseTransaction>({
    store: createPostgresRentalOfferStore(),
  });
}

/** `confirm_rental` com as dependências de produção (W25/E2). */
export function createConfirmRentalProductionHandler(
  db: Database,
): CommandHandler<ConfirmRentalInput, ConfirmRentalResult, DatabaseTransaction> {
  return createConfirmRentalHandler<DatabaseTransaction>({
    store: createPostgresRentalConfirmationStore(),
    cession: createPostgresOwnUseCession(),
    terms: createPostgresEconomicTermsStore(),
    snapshots: { record: recordEconomicSnapshot, recordPolicy: recordAcceptedPolicy },
    billing: createPostgresBillingStore(db),
    requests: createPostgresConcurrentRequestClosure(db),
    assertAdmin: assertTransactionalAdminAuthority,
  });
}

/** Id da oferta do caminho `/v1/rental-offers/{offerId}/withdraw`; inválido → 400 `ERR_VALIDATION`. */
export function rentalOfferPathInput(request: Request): { offer_id: string } | null {
  const match = /\/rental-offers\/([^/]+)\/withdraw\/?$/.exec(new URL(request.url).pathname);
  const id = match?.[1];
  return id !== undefined && UUID.test(id) ? { offer_id: id.toLowerCase() } : null;
}

/**
 * `POST /v1/rental-offers` (W25/E1; OpenAPI `authorizeRental`, tag `booking`): sessão do Titular, mesma origem,
 * `Idempotency-Key`, `party_id` representada com holding na Second Home. Nada aqui decide capacidade, termos ou efeito.
 */
export function createAuthorizeRentalRoute(dependencies: Injected = {}) {
  return createTitularCommandRoute({
    ...dependencies,
    handler: createAuthorizeRentalProductionHandler,
    holdings: (database) => createHoldingDirectory(database),
    successStatus: HTTP_CREATED,
    maxBodyBytes: MAX_BODY_BYTES,
  });
}

/** `POST /v1/rental-offers/{offerId}/withdraw` (W25/E1; OpenAPI `withdrawRentalOffer`): escopo `party` do ofertante. */
export function createWithdrawRentalOfferRoute(dependencies: Injected = {}) {
  return createTitularCommandRoute({
    ...dependencies,
    handler: createWithdrawRentalOfferProductionHandler,
    holdings: (database) => createHoldingDirectory(database),
    includePartyId: true,
    pathInput: rentalOfferPathInput,
    successStatus: HTTP_OK,
    maxBodyBytes: MAX_BODY_BYTES,
  });
}

export interface ConfirmRentalRouteDependencies extends AdminCommandDependencies {
  readonly afterCommit?: (log: LogPort) => void;
}

/**
 * `POST /v1/admin/rental-offers/{offerId}/confirm` (W25/E2; OpenAPI `confirmRental`, tag `booking`): papel Admin, AAL2
 * e papel revalidados (TECH-050), mesma origem, `Idempotency-Key`. Bruto e retido são fatos declarados; repasse,
 * comissão e líquido são apurados pelo servidor e conferidos pelo banco. Os estornos `pending` das Requests encerradas
 * seguem para a conciliação existente (TECH-080).
 */
export function createConfirmRentalRoute(dependencies: ConfirmRentalRouteDependencies = {}) {
  const database = dependencies.database ?? (() => getDatabase(dependencies.source));
  return createAdminCommandRoute({
    ...dependencies,
    successStatus: HTTP_CREATED,
    maxBodyBytes: MAX_BODY_BYTES,
    input: (body, params) =>
      body !== null && typeof body === 'object' && !Array.isArray(body)
        ? { ...body, offer_id: params.offerId }
        : body,
    command: () => ({ handler: createConfirmRentalProductionHandler(database()), role: 'admin' }),
  });
}

export const authorizeRental = withRoute(createAuthorizeRentalRoute());
export const confirmRental = withRoute(createConfirmRentalRoute());
export const withdrawRentalOffer = withRoute(createWithdrawRentalOfferRoute());
