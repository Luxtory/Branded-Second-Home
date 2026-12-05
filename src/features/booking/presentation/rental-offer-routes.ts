import { createTitularCommandRoute, type TitularCommandRouteOptions } from '@/features/identity';
import { createHoldingDirectory } from '@/features/ownership';
import {
  withRoute,
  type CommandHandler,
  type DatabaseTransaction,
  type JsonValue,
} from '@/features/platform';
import { createPostgresEconomicTermsStore } from '@/features/pricing';
import {
  createAuthorizeRentalHandler,
  type AuthorizeRentalResult,
} from '../application/authorize-rental';
import type { AuthorizeRentalInput, WithdrawRentalOfferInput } from '../application/rental-offer';
import {
  createWithdrawRentalOfferHandler,
  type WithdrawRentalOfferResult,
} from '../application/withdraw-rental-offer';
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

export const authorizeRental = withRoute(createAuthorizeRentalRoute());
export const withdrawRentalOffer = withRoute(createWithdrawRentalOfferRoute());
