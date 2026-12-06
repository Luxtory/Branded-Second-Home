/**
 * Textos da locação externa (W25/E3; REQ-041, REQ-042, REQ-043, REQ-071, REQ-072, PD-009). Terminologia do `02` §1
 * (REQ-100: Ação e Direito de Uso para o Co-Owner, sem os termos vedados) e nenhuma promessa de locação, receita,
 * retorno ou liquidez (REQ-101): ofertar é só autorizar a comercialização. Nenhum canal ou plataforma é nomeado. Sem
 * "party" no texto visível.
 */
const nights = (n: number) => `${n} ${n === 1 ? 'noite' : 'noites'}`;

export const rentalMessages = {
  title: 'Locação externa',
  lead: 'Autorize a Luxtory a comercializar datas da sua Second Home por um canal externo.',
  areaLead:
    'Ofertar datas para locação externa não garante locação: a Luxtory confirma somente quando houver uma reserva registrada no canal.',
  area: 'Ver locação externa',
  back: 'Voltar à Área do Titular',
  backToRental: 'Voltar à locação externa',
  party: 'Pessoa ou empresa representada',
  partyLabel: (documentType: 'cpf' | 'cnpj', masked: string) =>
    `${documentType === 'cpf' ? 'CPF' : 'CNPJ'} ${masked}`,
  noParty: 'Você precisa representar uma pessoa ou empresa para ofertar datas.',
  closed: 'A locação externa está indisponível no momento.',
  rateLimited: 'Muitas tentativas seguidas. Aguarde alguns minutos e tente de novo.',
  offers: 'Suas ofertas',
  noOffers: 'Nenhuma oferta registrada.',
  offerTitle: (home: string, range: string) => `${home} · ${range}`,
  period: 'Período',
  periodValue: (range: string, n: number) => `${range} · ${nights(n)}`,
  state: 'Situação',
  states: {
    open: 'Ofertada',
    withdrawn: 'Retirada',
    closed: 'Encerrada',
    confirmed: 'Locação confirmada',
  } as Record<string, string>,
  /** Motivo provado pelo banco (D5-a); desconhecido → sem detalhe (nunca o código cru). */
  reasons: {
    withdrawn: 'Retirada por você.',
    confirmed: 'Locação confirmada pela Luxtory.',
    capacity_unavailable: 'Uma das noites deixou de estar disponível para esta oferta.',
    period_started: 'O período começou.',
    membership: 'O Membership deixou de estar ativo.',
    holding: 'A titularidade nesta Second Home foi encerrada.',
    terms_changed: 'A política comercial ou a comissão vigente mudou.',
  } as Record<string, string>,
  withdraw: 'Retirar oferta',
  withdrawHint: 'A retirada não altera nenhuma reserva nem o seu Direito de Uso.',
  withdrawn: 'Oferta retirada.',
  withdrawClosed: 'Esta oferta já estava encerrada. Nenhuma alteração foi feita.',
  offered:
    'Oferta registrada. A Luxtory confirma a locação somente com uma reserva registrada no canal.',
  terms: 'Condições vigentes',
  termsLead:
    'A política comercial e a comissão abaixo ficam vinculadas à oferta. Se mudarem antes da confirmação, a oferta não é confirmada nessas condições.',
  termsMissing:
    'A política comercial ou a comissão da locação externa não estão publicadas. Nenhum valor é presumido e nenhuma oferta pode ser registrada.',
  commission: 'Comissão da Luxtory',
  commissionValue: (percent: string) => `${percent} sobre o valor repassado pelo canal`,
  commissionHint:
    'O valor repassado é o total pago ao canal, menos o que o canal retém. Os valores são apurados pela Luxtory na confirmação.',
  commissionAccept: (percent: string) => `Li e aceito a comissão de ${percent} da Luxtory.`,
  policy: 'Política comercial',
  offerNew: 'Ofertar datas',
  ownerHomes: 'Second Homes em que você é Owner',
  ownerHint:
    'Escolha noites futuras livres. Uma reserva de uso próprio precisa ser cancelada antes de ser ofertada.',
  noOwnerNights: 'Nenhuma noite livre para ofertar nesta Second Home.',
  calendar: 'Calendário de noites que podem ser ofertadas',
  backToHomes: 'Voltar às Second Homes',
  coOwnerBookings: 'Reservas que podem ser ofertadas',
  coOwnerHint:
    'O Co-Owner oferta uma reserva de uso próprio inteira, ainda não iniciada. Se a locação for confirmada, os dias continuam consumidos do seu Direito de Uso e não geram Créditos.',
  noCoOwnerBookings: 'Nenhuma reserva confirmada e não iniciada pode ser ofertada agora.',
  review: 'Revise a oferta',
  reviewBooking: 'Reserva ofertada',
  in: 'Entrada',
  out: 'Saída',
  nights: 'Noites',
  home: 'Second Home',
  submit: 'Ofertar para locação externa',
  submitting: 'Registrando…',
  noRental: 'Ofertar não garante locação nem receita.',
  refusals: {
    capacity:
      'Estas datas não podem ser ofertadas: alguma noite não está livre, já está ofertada ou o período começou.',
    terms: 'As condições mudaram. Revise as condições atuais antes de ofertar.',
    membership: 'Um Membership ativo é necessário para ofertar datas.',
    permission: 'Você não pode ofertar estas datas por esta pessoa ou empresa.',
    parameter: 'A comissão da locação externa não está publicada. Nenhum valor é presumido.',
    policy: 'A política comercial da locação externa não está publicada.',
    invalid: 'Revise o período e confirme as duas condições.',
    closed: 'A locação externa está indisponível no momento.',
    unavailable: 'Serviço temporariamente indisponível. Tente novamente em instantes.',
    rate_limited: 'Muitas tentativas seguidas. Aguarde alguns minutos e tente de novo.',
    state: 'Esta oferta já foi encerrada.',
    unexpected: 'Não foi possível concluir. Nada foi alterado; tente de novo.',
  } as Record<string, string>,
} as const;

export const rentalNotificationMessages = {
  title: 'Locação externa confirmada',
  stay: (checkin: string, checkout: string) => `Entrada em ${checkin}. Saída em ${checkout}.`,
} as const;

/** Admin (papel `admin`, AAL2): ofertas efetivas e confirmação com base registrada (D2). */
export const adminRentalMessages = {
  nav: 'Locações',
  metadataTitle: 'Locações externas',
  title: 'Locações externas',
  lead: 'Ofertas de Titulares que podem ser confirmadas. A confirmação exige uma reserva registrada no canal e a base que autoriza a Luxtory.',
  audit: 'Esta consulta é registrada na auditoria.',
  empty: 'Nenhuma oferta aberta para confirmação.',
  closedCapability:
    'A locação externa não está ativada. Nenhuma oferta pode ser registrada ou confirmada até a ativação autorizada.',
  offers: 'Ofertas abertas',
  modality: { owner: 'Owner', co_owner: 'Co-Owner' } as Record<string, string>,
  period: 'Período',
  periodValue: (range: string, n: number) => `${range} · ${nights(n)}`,
  state: 'Situação',
  withdrawnByTitular: 'Retirada pelo Titular.',
  confirmTitle: 'Confirmar locação',
  confirmLead:
    'Informe os fatos da reserva registrada no canal. Repasse, comissão e valor do Titular são apurados pelo servidor.',
  notOpen: 'Esta oferta não pode mais ser confirmada.',
  confirmed: 'Locação confirmada.',
  fields: {
    channel: 'Código do canal',
    channelHint: 'Letras minúsculas, números, hífen ou sublinhado (2 a 40 caracteres).',
    external_reference: 'Referência da reserva no canal',
    external_referenceHint:
      'Código da reserva no canal, sem nome, documento, telefone ou e-mail do locatário.',
    authorization_ref: 'Base registrada',
    authorization_refHint: 'Referência do acordo ou extrato que autoriza a confirmação.',
    gross: 'Total pago ao canal (R$)',
    grossHint: 'Valor em reais, com até duas casas decimais.',
    retained: 'Valor retido pelo canal (R$)',
    retainedHint: 'Use 0 quando o canal não retém valor. Deve ser menor que o total.',
  },
  fieldError: {
    channel: 'Informe um código de canal válido.',
    external_reference: 'Informe uma referência válida, sem dado pessoal.',
    authorization_ref: 'Informe a base registrada, sem dado pessoal.',
    gross: 'Informe um valor maior que zero, com até duas casas decimais.',
    retained: 'Informe um valor menor que o total, com até duas casas decimais.',
  } as Record<string, string>,
  submit: 'Confirmar locação',
  submitting: 'Confirmando…',
  result: 'Apuração registrada',
  gross: 'Total pago ao canal',
  retained: 'Retido pelo canal',
  remittance: 'Valor repassado',
  commission: 'Comissão da Luxtory',
  net: 'Valor do Titular',
  obligation: 'Valores apurados como obrigação; não indicam recebimento.',
  channel: 'Canal',
  reference: 'Referência no canal',
  booking: 'Reserva',
  closedRequests: 'Solicitações Luxchange encerradas',
  closedRequestsValue: (n: number) =>
    n === 0 ? 'Nenhuma' : `${n} ${n === 1 ? 'solicitação' : 'solicitações'}`,
  refusals: {
    permission:
      'Sua sessão não pode confirmar locações. Confirme o papel e a verificação em duas etapas.',
    state:
      'Esta oferta não pode mais ser confirmada, ou esta referência do canal já foi usada em outra confirmação.',
    capacity: 'As noites da oferta não estão mais disponíveis para esta locação.',
    terms:
      'A política ou a comissão vigente mudou desde a oferta. A locação não pode ser confirmada nessas condições.',
    membership: 'O Membership do Titular não está ativo.',
    parameter: 'A comissão da locação externa não está publicada.',
    policy: 'A política comercial da locação externa não está publicada.',
    invalid: 'Revise os campos destacados.',
    closed: 'A locação externa está indisponível no momento. Nada foi gravado.',
    unavailable: 'Serviço temporariamente indisponível. Tente novamente em instantes.',
    rate_limited: 'Muitas tentativas seguidas. Aguarde alguns minutos e tente de novo.',
    unexpected: 'Não foi possível concluir. Nada foi alterado; tente de novo.',
  } as Record<string, string>,
} as const;
