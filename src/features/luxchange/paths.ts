// Caminhos públicos do luxchange (W20), sem dependências: as telas de outros slices (Carteira, central de avisos) linkam
// para o depósito sem importar o módulo inteiro (sem ciclo de inicialização com `credits`).
export const luxchangePaths = {
  deposit: '/titular/luxchange/deposito',
  depositFor: (holdingId: string) =>
    `/titular/luxchange/deposito?holding=${encodeURIComponent(holdingId)}`,
  depositResult: (operationId: string) =>
    `/titular/luxchange/deposito/${encodeURIComponent(operationId)}`,
  /** W21: solicitações (Request) — lista, nova e detalhe. */
  requests: '/titular/luxchange/solicitacoes',
  newRequest: '/titular/luxchange/solicitacoes/nova',
  newRequestFor: (partyId: string, secondHomeId: string) =>
    `/titular/luxchange/solicitacoes/nova?party=${encodeURIComponent(partyId)}&casa=${encodeURIComponent(secondHomeId)}`,
  request: (requestId: string) =>
    `/titular/luxchange/solicitacoes/${encodeURIComponent(requestId)}`,
  receivedRequest: (requestId: string) =>
    `/titular/luxchange/solicitacoes/recebidas/${encodeURIComponent(requestId)}`,
  requestDecision: (requestId: string, action: 'accept' | 'reject') =>
    `/v1/luxchange/requests/${encodeURIComponent(requestId)}/${action}`,
  direct: '/titular/luxchange/direct',
  directFor: (partyId: string, secondHomeId?: string) =>
    `/titular/luxchange/direct?${new URLSearchParams({ party: partyId, ...(secondHomeId === undefined ? {} : { casa: secondHomeId }) })}`,
  directReview: (
    partyId: string,
    secondHomeId: string,
    checkin: string,
    checkout: string,
    attempt?: string,
  ) =>
    `/titular/luxchange/direct/revisao?${new URLSearchParams({
      party: partyId,
      casa: secondHomeId,
      entrada: checkin,
      saida: checkout,
      ...(attempt === undefined ? {} : { tentativa: attempt }),
    })}`,
  wallet: '/titular/carteira',
  walletFor: (partyId: string) => `/titular/carteira?pessoa=${encodeURIComponent(partyId)}`,
  area: '/titular',
} as const;
