/** Códigos mínimos do TECH-056, na ordem do `03`. */
export const TECH_056_ERROR_CODES = [
  'ERR_PERMISSION',
  'ERR_MEMBERSHIP_INELIGIBLE',
  'ERR_WINDOW_NOT_OPEN',
  'ERR_CAPACITY_UNAVAILABLE',
  'ERR_BOOKING_CONFLICT',
  'ERR_USE_RIGHT_BALANCE',
  'ERR_STAY_LENGTH',
  'ERR_MIN_NOTICE',
  'ERR_CREDITS_INSUFFICIENT',
  'ERR_CREDIT_HOLD_INVALID',
  'ERR_PRL_MISSING',
  'ERR_POLICY_MISSING',
  'ERR_PARAMETER_MISSING',
  'ERR_PAYMENT_FAILED',
  'ERR_STATE_TRANSITION',
  'ERR_IDEMPOTENCY_CONFLICT',
  'ERR_CONCURRENT_CONFIRMATION',
  'ERR_COMPLIANCE_SUSPENDED',
  'ERR_DELINQUENCY_RESTRICTED',
] as const;

/**
 * Códigos gerais da plataforma, além do mínimo do TECH-056 (enum `ErrorCode` do OpenAPI). Os três últimos são da borda
 * HTTP pública do contato Brand Partners (spec catalog §14.4, TECH-057): corpo grande, tipo de conteúdo e limite.
 */
export const PLATFORM_ERROR_CODES = [
  'ERR_INTERNAL',
  'ERR_VALIDATION',
  'ERR_UNAUTHENTICATED',
  'ERR_NOT_FOUND',
  'ERR_UNAVAILABLE',
  'ERR_PAYLOAD_TOO_LARGE',
  'ERR_UNSUPPORTED_MEDIA_TYPE',
  'ERR_RATE_LIMITED',
] as const;

/**
 * Códigos de produto, fora dos mínimos do TECH-056 (que dizem "mínimos") e depois dos gerais (enum `ErrorCode` do
 * OpenAPI): `ERR_CANCELLATION_TERMS_CHANGED` — os termos esperados da prévia do cancelamento diferem dos calculados no
 * instante da escrita (W13, D7; spec booking §10.5, §10.12); `ERR_GUEST_RULES_CHANGED` — a versão de `guest_rules`
 * aceita pelo Titular não é a vigente no instante da declaração (W14, ADR-0030 §4; spec booking §11);
 * `ERR_DEPOSIT_TERMS_CHANGED` — os Créditos ou a validade revisados diferem dos recalculados no instante transacional do
 * depósito (W20, ADR-0036 §8; spec luxchange §5.3); `ERR_REQUEST_TERMS_CHANGED` — algum termo revisado da Request
 * (Créditos por noite, `N`, `P`, `G`, Taxa de intermediação, prazo, validade) difere do recalculado no instante
 * transacional do envio (W21, ADR-0037 §3; spec luxchange §13.4).
 * `ERR_DIRECT_TERMS_CHANGED` — divergência de versão econômica ou valor no Direct (plano W23 §2D).
 * `ERR_LUXPLUS_TERMS_CHANGED` — divergência de versão econômica ou valor na compra Luxplus, mesmo com total igual (W24, D3).
 * `ERR_RENTAL_TERMS_CHANGED` — a política `rental_external` ou a comissão aceitas na oferta de locação não são as vigentes
 * no instante transacional (W25, D3).
 */
export const PRODUCT_ERROR_CODES = [
  'ERR_CANCELLATION_TERMS_CHANGED',
  'ERR_GUEST_RULES_CHANGED',
  'ERR_DEPOSIT_TERMS_CHANGED',
  'ERR_REQUEST_TERMS_CHANGED',
  'ERR_DIRECT_TERMS_CHANGED',
  'ERR_LUXPLUS_TERMS_CHANGED',
  'ERR_RENTAL_TERMS_CHANGED',
] as const;

export const ERROR_CODES = [
  ...TECH_056_ERROR_CODES,
  ...PLATFORM_ERROR_CODES,
  ...PRODUCT_ERROR_CODES,
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];
/**
 * Recusa funcional de um command: um código do TECH-056; `ERR_NOT_FOUND`, quando o objeto referenciado não existe
 * (ADR-0010 §10); ou `ERR_VALIDATION`, quando o conteúdo só pode ser validado dentro do command (ex.: o arquivo de uma
 * imagem, ADR-0015).
 */
export type RejectionCode =
  | (typeof TECH_056_ERROR_CODES)[number]
  | (typeof PRODUCT_ERROR_CODES)[number]
  | 'ERR_NOT_FOUND'
  | 'ERR_VALIDATION';

/**
 * Causas funcionais do REQ-098 e os códigos do TECH-056 que as comunicam. Os códigos técnicos pertencem ao `03`; a
 * mensagem de cada um vem da camada i18n.
 */
export const REQ_098_CAUSES = {
  permission: ['ERR_PERMISSION'],
  // Prazos do TECH-043 (ex.: depósito até 14 dias antes) decidem se a capacidade é elegível.
  capacityEligibilityOrAvailability: ['ERR_CAPACITY_UNAVAILABLE', 'ERR_MIN_NOTICE'],
  windowNotOpen: ['ERR_WINDOW_NOT_OPEN'],
  balanceOrSeasonalLimit: ['ERR_USE_RIGHT_BALANCE'],
  // Permanência do TECH-045: reservas adjacentes somam.
  lengthOrAdjacency: ['ERR_STAY_LENGTH'],
  membership: ['ERR_MEMBERSHIP_INELIGIBLE'],
  creditsOrHold: ['ERR_CREDITS_INSUFFICIENT', 'ERR_CREDIT_HOLD_INVALID'],
  payment: ['ERR_PAYMENT_FAILED'],
  missingPolicyOrParameter: ['ERR_POLICY_MISSING', 'ERR_PARAMETER_MISSING', 'ERR_PRL_MISSING'],
  confirmedBookingConflict: ['ERR_BOOKING_CONFLICT', 'ERR_CONCURRENT_CONFIRMATION'],
} as const satisfies Record<string, readonly RejectionCode[]>;

/**
 * Violação de constraint → código (TECH-056), pelo prefixo do nome da constraint: ocupação, custódia (TECH-023),
 * saldo de Direito de Uso e Créditos. Constraint sem prefixo conhecido não é recusa funcional.
 */
const CONSTRAINT_PREFIXES: readonly (readonly [string, RejectionCode])[] = [
  ['occupancy_', 'ERR_BOOKING_CONFLICT'],
  ['custody_', 'ERR_CAPACITY_UNAVAILABLE'],
  ['balance_', 'ERR_USE_RIGHT_BALANCE'],
  ['credits_', 'ERR_CREDITS_INSUFFICIENT'],
  // Unicidade de estado (W7, ADR-0020 §10): documento de party já cadastrado, delegação aberta para o mesmo par.
  ['conflict_', 'ERR_STATE_TRANSITION'],
  // Reserva de uso próprio (W12, ADR-0026): janela da Ação, duração ou adjacência, representação no instante da escrita.
  ['window_', 'ERR_WINDOW_NOT_OPEN'],
  ['stay_', 'ERR_STAY_LENGTH'],
  ['permission_', 'ERR_PERMISSION'],
  // Pagamento (W19, ADR-0035): não aprovado, de outra finalidade ou party, já vinculado, em estorno ou com valor
  // diferente do Fee calculado no instante da escrita.
  ['payment_', 'ERR_PAYMENT_FAILED'],
];

/** Índices com o nome exato do 03 §3.2 (W10), fora da convenção de prefixos. */
const CONSTRAINT_NAMES: ReadonlyMap<string, RejectionCode> = new Map([
  ['uq_occupancy_active', 'ERR_BOOKING_CONFLICT'],
  ['uq_custody_active', 'ERR_CAPACITY_UNAVAILABLE'],
  // W13 (D7): termos esperados da prévia ≠ termos calculados no instante da escrita.
  ['cancellation_terms_changed', 'ERR_CANCELLATION_TERMS_CHANGED'],
  // W14 (ADR-0030 §4): declaração de convidados sem regras vigentes, ou com versão diferente da vigente.
  ['parameter_missing_guest_rules', 'ERR_PARAMETER_MISSING'],
  ['guest_rules_changed', 'ERR_GUEST_RULES_CHANGED'],
  // W17 (ADR-0033 §7): Garantia ou consumo de Créditos sem Membership elegível da party do lote (BR-195).
  ['credit_membership_ineligible', 'ERR_MEMBERSHIP_INELIGIBLE'],
  // W20 (ADR-0036 §3; TECH-043): depósito a menos de 14 dias do check-in, pelo relógio do banco.
  ['deposit_min_notice', 'ERR_MIN_NOTICE'],
  // W21 (ADR-0037 §4–§7): recusas funcionais do envio e do encerramento da Request conferidas pelo banco. As demais
  // constraints da Request (N, P, G, consentimento, completude) só falham por bug ou forja: falha técnica.
  ['luxchange_complement_notice', 'ERR_MIN_NOTICE'],
  ['luxchange_complement_night_active', 'ERR_CAPACITY_UNAVAILABLE'],
  ['luxchange_complement_booking_active', 'ERR_CAPACITY_UNAVAILABLE'],
  ['luxchange_complement_booking', 'ERR_CAPACITY_UNAVAILABLE'],
  ['luxchange_request_holder_holding', 'ERR_CAPACITY_UNAVAILABLE'],
  ['luxchange_request_period_started', 'ERR_CAPACITY_UNAVAILABLE'],
  ['luxchange_request_holder_ineligible', 'ERR_MEMBERSHIP_INELIGIBLE'],
  ['luxchange_request_self_dealing', 'ERR_PERMISSION'],
  ['luxchange_request_closing_binding', 'ERR_PERMISSION'],
  ['luxchange_request_still_acceptable', 'ERR_STATE_TRANSITION'],
  ['luxchange_request_accept_deadline', 'ERR_STATE_TRANSITION'],
  ['luxchange_request_accept_ineligible', 'ERR_CAPACITY_UNAVAILABLE'],
  ['luxchange_request_cession_holding', 'ERR_CAPACITY_UNAVAILABLE'],
  ['luxchange_direct_revision', 'ERR_DIRECT_TERMS_CHANGED'],
  ['luxchange_direct_future', 'ERR_CAPACITY_UNAVAILABLE'],
  ['billing_payment_direct_binding', 'ERR_PAYMENT_FAILED'],
  // W24 (migration 76): revisão divergente, noite já iniciada, Membership e vínculo do pagamento conferidos pelo banco.
  // As demais constraints `luxplus_*` (completude, transação, efeitos) só falham por bug ou forja: falha técnica.
  ['luxplus_revision', 'ERR_LUXPLUS_TERMS_CHANGED'],
  ['billing_payment_luxplus_amount', 'ERR_LUXPLUS_TERMS_CHANGED'],
  ['luxplus_future', 'ERR_CAPACITY_UNAVAILABLE'],
  ['luxplus_membership_ineligible', 'ERR_MEMBERSHIP_INELIGIBLE'],
  ['luxplus_payment_binding', 'ERR_PAYMENT_FAILED'],
  ['credit_hold_request', 'ERR_CREDIT_HOLD_INVALID'],
  // W25 (migration 77): oferta de locação. Vaga ocupada por oferta aberta, período iniciado, Membership, termos aceitos
  // fora de vigência, oferta ainda efetiva, vínculo do encerramento e oferta não efetiva para efeito futuro. As demais
  // constraints `rental_offer_*` (completude, projeção, efeitos) só falham por bug ou forja: falha técnica.
  ['rental_offer_night_open', 'ERR_CAPACITY_UNAVAILABLE'],
  ['rental_offer_period_started', 'ERR_CAPACITY_UNAVAILABLE'],
  ['rental_offer_membership_ineligible', 'ERR_MEMBERSHIP_INELIGIBLE'],
  ['rental_offer_terms', 'ERR_RENTAL_TERMS_CHANGED'],
  ['rental_offer_still_effective', 'ERR_CAPACITY_UNAVAILABLE'],
  ['rental_offer_closing_binding', 'ERR_PERMISSION'],
  ['rental_offer_not_effective', 'ERR_STATE_TRANSITION'],
]);

export function rejectionForConstraint(constraint: string): RejectionCode | null {
  return (
    CONSTRAINT_NAMES.get(constraint) ??
    CONSTRAINT_PREFIXES.find(([prefix]) => constraint.startsWith(prefix))?.[1] ??
    null
  );
}

/**
 * Recusas por privilégio (SQLSTATE `42501`) que o banco nomeia e que são recusa funcional (W12, W13; spec booking
 * §10.12, D1): só estes nomes exatos. Todo outro `42501` — sem nome ou com nome técnico — é falha técnica.
 */
export const PRIVILEGE_REFUSALS: ReadonlyMap<string, RejectionCode> = new Map([
  ['permission_representation', 'ERR_PERMISSION'],
  ['permission_staff_role', 'ERR_PERMISSION'],
  ['permission_authorization_missing', 'ERR_PERMISSION'],
  ['permission_authorization_scope', 'ERR_PERMISSION'],
  ['permission_authorization_revoked', 'ERR_PERMISSION'],
  ['permission_authorization_used', 'ERR_PERMISSION'],
  ['permission_authorization_expired', 'ERR_PERMISSION'],
]);

/**
 * Capabilities fechadas pela tabela de ativação privilegiada (`42501` nomeado): K1 (ADR-0026), K2 (ADR-0027), K3
 * (ADR-0030), K4 (ADR-0033), K5 (ADR-0035), K6 e K7 (ADR-0036), K8 (W24, plano `w24-luxplus.md`) e K9 (W25, plano
 * `w25-locacao-externa.md`).
 */
export const CLOSED_CAPABILITIES: ReadonlyMap<string, string> = new Map([
  ['booking_not_activated', 'own_use_booking'],
  ['booking_lifecycle_not_activated', 'own_use_lifecycle'],
  ['luxtory_selection_not_activated', 'luxtory_selection'],
  ['credit_capability_not_activated', 'credits'],
  ['payments_not_activated', 'payments'],
  ['luxchange_deposit_not_activated', 'luxchange_deposit'],
  ['luxchange_exchange_not_activated', 'luxchange_exchange'],
  ['luxplus_not_activated', 'luxplus'],
  ['rental_external_not_activated', 'rental_external'],
]);

/**
 * `42501` nomeados que não são recusa funcional: só falham por bug, forja ou regra ainda fechada (falha técnica). A
 * lista existe para que todo `42501` nomeado das migrations esteja classificado (teste estático).
 */
export const TECHNICAL_PRIVILEGE_ERRORS: readonly string[] = [
  'booking_channel_not_enabled',
  'booking_state_projection',
  // W17: lote de Créditos só muda pelo gatilho do ledger (ADR-0033 §1).
  'credit_lot_ledger_only',
  'inventory_transition_not_enabled',
  // W19: categoria de settlement sem valores nem beneficiários definidos (ADR-0035 §5, BR-352).
  'settlement_kind_not_enabled',
  'use_right_balance_maintenance',
  'use_right_consumption_not_enabled',
  'use_right_correction_not_enabled',
];

/**
 * Funcionalidade intencionalmente fechada (linha ausente em `app.capability_activation`): não é recusa nem falha. O
 * executor desfaz a transação sem gravar operação, recusa ou evento, e quem chama mostra o estado fechado.
 */
export class CapabilityNotActivatedError extends Error {
  constructor(readonly capability: string) {
    super(`Capability is not activated: ${capability}`);
    this.name = 'CapabilityNotActivatedError';
  }
}

/** Recusa funcional lançada por um handler dentro da transação: o executor faz ROLLBACK e grava a recusa. */
export class CommandRejection extends Error {
  constructor(readonly code: RejectionCode) {
    super(code);
    this.name = 'CommandRejection';
  }
}
