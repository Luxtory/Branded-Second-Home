/** Rotas da jornada Luxplus na Área do Titular (W24/E3), sem dependências: a Área do Titular e a central linkam aqui. */
export const luxplusPaths = {
  start: '/titular/luxplus',
  startFor: (partyId: string, secondHomeId?: string) =>
    `/titular/luxplus?${new URLSearchParams({ party: partyId, ...(secondHomeId === undefined ? {} : { casa: secondHomeId }) })}`,
  review: '/titular/luxplus/revisao',
  reviewFor: (
    partyId: string,
    secondHomeId: string,
    checkin: string,
    checkout: string,
    attempt?: string,
  ) =>
    `/titular/luxplus/revisao?${new URLSearchParams({
      party: partyId,
      casa: secondHomeId,
      entrada: checkin,
      saida: checkout,
      ...(attempt === undefined ? {} : { tentativa: attempt }),
    })}`,
  area: '/titular',
} as const;
