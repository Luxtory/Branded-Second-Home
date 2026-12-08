// Superfície pública do módulo luxchange (TECH-011). W20: depósito de capacidade (`deposit_capacity`; ADR-0036). W21:
// Request — envio, prévia, pagamento da Taxa, retirada e encerramentos pré-aceite (ADR-0037). O shell (`src/app/`)
// importa as telas de `presentation/` diretamente; os consumidores do outbox e o job saem por `./jobs`.
export {
  createDepositCapacityHandler,
  depositCapacityInput,
  DepositWriteError,
  MAX_DEPOSIT_NIGHTS,
  type DepositCapacityInput,
  type DepositCapacityResult,
  type DepositDependencies,
} from './application/deposit-capacity';
export { CREDITS_ORIGINATED, type CreditsOriginatedPayload } from './application/deposit-events';
export { DEPOSIT_COMPLETED_NOTIFICATION } from './application/deposit-consumers';
export { CREDITS_CAPABILITY, LUXCHANGE_DEPOSIT_CAPABILITY } from './application/ports';
export { createDepositHandler } from './presentation/deposit-handler';
export {
  createSendRequestHandler,
  quoteRequest,
  sendRequestInput,
  type RequestQuote,
  type RequestShape,
  type SendRequestDependencies,
  type SendRequestInput,
  type SendRequestResult,
} from './application/send-request';
export {
  createRejectRequestHandler,
  createSystemClosingHandler,
  createWithdrawRequestHandler,
  rejectRequestInput,
  withdrawRequestInput,
  type RejectRequestInput,
  type RequestClosingResult,
  type WithdrawRequestInput,
} from './application/close-request';
export {
  payRequestFee,
  submitRequest,
  type RequestFeePayment,
  type RequestFlowDependencies,
  type RequestViewer,
} from './application/request-flow';
export { REQUEST_ACCEPTED, REQUEST_CLOSED, REQUEST_SENT } from './application/request-events';
export {
  createAcceptRequestHandler,
  acceptRequestInput,
  type AcceptRequestInput,
  type AcceptRequestResult,
} from './application/accept-request';
export {
  REQUEST_CLOSED_NOTIFICATION,
  REQUEST_RECEIVED_CLOSED_NOTIFICATION,
  REQUEST_RECEIVED_NOTIFICATION,
  REQUEST_SENT_NOTIFICATION,
} from './application/request-consumers';
export {
  createAcceptRequestProductionHandler,
  createRejectRequestProductionHandler,
  createSendRequestProductionHandler,
  createSystemClosingProductionHandler,
  createWithdrawRequestProductionHandler,
  requestDependencies,
} from './presentation/request-handlers';
// W24: o Luxplus divide os limites das superfícies Luxchange (`read` para prévia, `send` para pagamento; plano W24 §8).
export {
  productionRequestQuota,
  quotaRefusal,
  type RequestQuota,
} from './presentation/request-quota';
// W24: o Luxplus (booking) reutiliza o calendário de noites do Inventário do Direct, com rota e rótulos próprios.
export { DirectCalendar as InventoryPeriodCalendar } from './presentation/direct-calendar';
// W25/E2 (D5-b): encerramento síncrono das Requests concorrentes por um command novo que confirma sobre capacidade
// disputada (`confirm_rental`), compondo as peças do Direct sem alterá-lo.
export {
  createConcurrentRequestClosure,
  type ClaimedRequests,
  type ClosedConcurrentRequest,
  type ConcurrentRequestClosure,
  type ConcurrentRequestClosureDependencies,
  type ConcurrentRequestPeriod,
} from './application/concurrent-request-closure';
export { createPostgresConcurrentRequestClosure } from './infrastructure/postgres-concurrent-request-closure';
