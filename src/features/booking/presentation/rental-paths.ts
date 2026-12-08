/** Rotas da locação externa (W25/E3), sem dependências: a Área do Titular, a central e o Admin linkam aqui. */
export const rentalPaths = {
  start: '/titular/locacao',
  startFor: (partyId: string, secondHomeId?: string) =>
    `/titular/locacao?${new URLSearchParams({ party: partyId, ...(secondHomeId === undefined ? {} : { casa: secondHomeId }) })}`,
  review: '/titular/locacao/revisao',
  reviewFor: (
    partyId: string,
    secondHomeId: string,
    checkin: string,
    checkout: string,
    bookingId?: string,
  ) =>
    `/titular/locacao/revisao?${new URLSearchParams({
      party: partyId,
      casa: secondHomeId,
      entrada: checkin,
      saida: checkout,
      ...(bookingId === undefined ? {} : { reserva: bookingId }),
    })}`,
  area: '/titular',
  admin: '/admin/locacoes',
  adminOffer: (offerId: string) => `/admin/locacoes/${offerId}`,
} as const;
