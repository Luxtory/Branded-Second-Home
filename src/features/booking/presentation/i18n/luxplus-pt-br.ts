// W24/E2: mensagens da API Luxplus. W24/E3: textos da jornada do Titular (seleção, revisão, pagamento e recibo).
export const luxplusPeriodInvalid = (maximumNights: number) =>
  `Informe datas válidas e um período de 1 a ${maximumNights} noites, com a saída após a entrada.`;

export const luxplusMessages = {
  title: 'Luxplus',
  lead: 'Escolha noites disponíveis no Inventário Luxtory e reserve com pagamento em reais.',
  areaLead: 'Noites do Inventário Luxtory com o desconto Luxplus publicado, pagas em reais.',
  area: 'Ver Luxplus',
  back: 'Voltar à Área do Titular',
  backToHomes: 'Voltar às Second Homes',
  party: 'Pessoa ou empresa representada',
  partyLabel: (documentType: 'cpf' | 'cnpj', masked: string) =>
    `${documentType === 'cpf' ? 'CPF' : 'CNPJ'} ${masked}`,
  rateLimited: 'Muitas tentativas seguidas. Aguarde alguns minutos e tente de novo.',
  noParty: 'Você precisa representar uma pessoa ou empresa para acessar o Luxplus.',
  membership:
    'Um Membership ativo e uma titularidade vigente são necessários para reservar pelo Luxplus.',
  closed: 'O Luxplus está indisponível no momento.',
  termsMissing:
    'As condições comerciais do Luxplus para este período não estão publicadas. Nenhum valor é presumido.',
  noHomes: 'Nenhuma Second Home tem noites disponíveis no Inventário Luxtory no momento.',
  homes: 'Second Homes disponíveis',
  recent: 'Consultar última tentativa',
  calendar: 'Calendário de disponibilidade do Luxplus',
  invalidRange: 'Escolha um período composto apenas de noites disponíveis no Inventário Luxtory.',
  review: 'Revise sua estadia',
  newReview: 'Revisar condições atuais',
  dateChange: 'Alterar datas',
  policy: 'Política comercial',
  period: 'Período',
  values: 'Valores',
  in: 'Check-in',
  out: 'Check-out',
  nights: 'Noites',
  prlTotal: 'PRL do período',
  discountRate: 'Desconto Luxplus',
  discount: 'Valor economizado',
  total: 'Preço final',
  paid: 'Preço pago',
  discountApplied: 'Desconto aplicado',
  discountValue: (percent: string, amount: string) => `${percent} · ${amount}`,
  reservation: 'Número da reserva',
  paymentNote: 'Pagamento integral em reais. A reserva só existe depois da confirmação.',
  pay: (amount: string) => `Pagar ${amount}`,
  confirm: 'Confirmar reserva',
  refresh: 'Consultar situação',
  details: 'Ver detalhe da reserva',
  bookings: 'Ver minhas reservas',
  waiting: 'Consultando a tentativa…',
  network: 'A resposta não chegou. Consulte a situação da mesma tentativa antes de prosseguir.',
  terms: 'As condições mudaram. Faça uma nova revisão para prosseguir.',
  paymentPending: 'Pagamento em processamento',
  paymentPendingBody:
    'Consulte a situação desta mesma tentativa para acompanhar a resposta do provedor. Nenhuma nova cobrança é feita.',
  awaiting: 'Pagamento aprovado, aguardando confirmação',
  awaitingBody:
    'Confirme a reserva para concluir. As noites e as condições serão verificadas novamente antes da confirmação.',
  failed: 'Pagamento recusado',
  failedBody: 'O provedor informou que o pagamento falhou. Você pode fazer uma nova revisão.',
  confirmed: 'Reserva confirmada',
  recovery: {
    requested: 'Recuperação financeira solicitada',
    pending: 'Estorno em processamento',
    succeeded: 'Estorno concluído',
    failed: 'Estorno falhou e segue em recuperação',
  },
  recoveryBody:
    'A reserva não foi confirmada. Consulte a situação desta tentativa para acompanhar a devolução do valor pago.',
  recoveryDoneBody:
    'A reserva não foi confirmada e o provedor confirmou a devolução do valor pago.',
  purchase: 'Compra Luxplus',
} as const;

export const luxplusNotificationMessages = {
  title: 'Reserva Luxplus confirmada',
  stay: (checkin: string, checkout: string) => `Entrada em ${checkin}. Saída em ${checkout}.`,
} as const;
