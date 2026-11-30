// Superfície pública do módulo identity (TECH-011) para os outros slices. O shell (`src/app/`, `src/proxy.ts`) importa
// os módulos de `presentation/` diretamente.
export type { StaffRole } from './domain/staff';
export type { StaffAccess } from './application/staff-access';
export { getStaffAccess, type AdminAccess } from './presentation/staff-access';
export { SignOutButton } from './presentation/sign-out-button';
export { AuthUnavailable } from './presentation/auth-unavailable';
// W9: o shell e a sessão da Área do Titular para páginas de outros módulos (sorteio da ordem inicial).
export { TitularShell, requireTitularSession } from './presentation/titular-pages';
export type { VerifiedSession } from './domain/session';
export { exercisedRole } from './application/staff-access';
export { assertTransactionalAdminAuthority } from './infrastructure/transactional-admin-authority';
export { readPartyReference } from './infrastructure/party-reference';
export type { StaffRoleRecord } from './domain/staff';
export {
  createAdminCommandRoute,
  executeAdminCommand,
  type AdminCommand,
  type AdminCommandDependencies,
  type AdminCommandResult,
} from './presentation/admin-command';

// W7 — pessoas e empresas (party) e representações (spec identity §13): validação do CPF/CNPJ e resolução da party pelo HMAC para outros módulos (D-W3-1).
export { partyDocumentInput } from './contracts';
export type { PartyDocument } from './contracts';
export type { PartyDocumentResolver } from './application/party-resolver';
export { partyDocumentResolver } from './presentation/party-resolver';
// W8 Admin selectors only receive authorized masked labels, never a sealed or full document.
export {
  readPartyDirectory,
  readPartySummary,
  type PartySummary,
} from './presentation/party-admin-read';
// W12 — command do Titular que representa uma party (uso próprio): o slice que executa injeta as holdings do ownership.
export {
  executeTitularCommand,
  type TitularCommandResult,
  type TitularRepresentation,
} from './presentation/titular-command';
export type { HoldingDirectory, RepresentedHolding } from './application/party-ports';
// W15 — texto do aviso de mudança do Membership para a central de notificações do Titular (booking).
export { membershipNotificationCopy } from './presentation/membership-notification-copy';
// W17 — parties representadas agora (RLS), com o Membership de cada uma, para a Carteira do módulo credits.
export {
  readTitularOverview,
  type Representation as TitularRepresentationSummary,
  type TitularOverview,
} from './presentation/titular-read';
// W20: rota REST de um command do próprio Titular (POST /v1/luxchange/deposits).
export {
  createTitularCommandRoute,
  createTitularRouteExecutor,
  createTitularSessionRoute,
  type TitularCommandRouteOptions,
  type TitularSessionRouteOptions,
} from './presentation/titular-command-route';
