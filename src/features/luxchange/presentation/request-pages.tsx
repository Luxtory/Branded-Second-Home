import type { ReactNode } from 'react';
import { randomUUID } from 'node:crypto';
import { notFound } from 'next/navigation';
import { Icon, PageHeader, RecordList } from '@/design-system/react';
import {
  AuthUnavailable,
  TitularShell,
  requireTitularSession,
  type VerifiedSession,
} from '@/features/identity';
import { unavailableKeys } from '@/features/platform';
import { PolicyTerms } from '@/features/pricing/policy-components';
import { luxchangePaths } from '../paths';
import { dateList, formatCredits, fullDate } from './deposit-format';
import { readDepositHoldings } from './deposit-read';
import { formatFee, instantDateTime, requestDeadline } from './request-format';
import { RequestDecisionForm } from './request-decision-form';
import { RequestJourney } from './request-journey';
import { productionRequestQuota } from './request-quota';
import {
  readReceivedRequestDetail,
  readRequestDetail,
  readRequestJourney,
  readRequestList,
  readRequestStart,
  type ReceivedRequestView,
  type RequestDetailView,
} from './request-read';
import { RequestWithdrawForm } from './request-withdraw';
import { requestMessages as text } from './i18n/request-pt-br';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_MS = 86_400_000;
const numberOfNights = (checkin: string, checkout: string) =>
  Math.round((Date.parse(`${checkout}T00:00:00Z`) - Date.parse(`${checkin}T00:00:00Z`)) / DAY_MS);
const period = (checkin: string, checkout: string) =>
  text.stay(fullDate(checkin), fullDate(checkout), numberOfNights(checkin, checkout));
const receivedPeriod = ({ checkin, checkout }: Pick<ReceivedRequestView, 'checkin' | 'checkout'>) =>
  text.received.stay(fullDate(checkin), fullDate(checkout), numberOfNights(checkin, checkout));
const credits = (value: string) => text.credits(formatCredits(value));
const param = (value: string | string[] | undefined) => (typeof value === 'string' ? value : null);

async function orUnavailable<T>(read: () => Promise<T>): Promise<T | 'unavailable'> {
  try {
    return await read();
  } catch (error) {
    if (unavailableKeys(error) === null) throw error;
    return 'unavailable';
  }
}

function Notice({ body }: { readonly body: string }) {
  return (
    <div className="lx-message lx-message--info lx-booking__closed" role="status">
      <Icon name="alert" className="lx-message__icon" />
      <p className="lx-message__body">{body}</p>
    </div>
  );
}

const header = (lead: string, actions?: ReactNode) => (
  <PageHeader
    title={text.title}
    lead={lead}
    context={{ href: luxchangePaths.area, label: text.backToArea }}
    actions={actions}
  />
);

/** Estado real da Request (e, encerrada, o motivo decidido pelo banco). */
const stateLine = (state: RequestDetailView['state'], reason: RequestDetailView['reason']) =>
  reason === null || state === 'declined'
    ? text.states[state]
    : `${text.states[state]} · ${text.reasons[reason]}`;

function DecisionDeadline({ request }: { readonly request: ReceivedRequestView }) {
  return (
    <>
      <time dateTime={request.expiresAt}>
        {requestDeadline(request.expiresAt, request.timezone)}
      </time>
      {request.state === 'pending' && <> · {text.received.remaining(request.minutesLeft)}</>}
    </>
  );
}

function RequestFacts({ rows }: { readonly rows: readonly (readonly [string, ReactNode])[] }) {
  return (
    <dl className="lx-booking__facts">
      {rows.map(([label, value]) => (
        <div className="lx-booking__fact" key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * `/titular/luxchange/solicitacoes` (spec §13.5 item 7): Minhas solicitações (estado, prazo, Créditos necessários) e
 * Recebidas com acesso à revisão e ao resultado do membro solicitado (W22 §14.5).
 */
export async function TitularRequestsPage() {
  const session = await requireTitularSession();
  if (session === 'unavailable') return <AuthUnavailable />;
  const list = await orUnavailable(() => readRequestList(session));
  if (list === 'unavailable') return <AuthUnavailable />;
  return (
    <TitularShell>
      {header(
        text.lead,
        <a className="lx-button lx-button--primary" href={luxchangePaths.newRequest}>
          {text.list.new}
        </a>,
      )}
      <section className="lx-page-section" aria-labelledby="solicitacoes-enviadas">
        <h2 className="lx-display-s" id="solicitacoes-enviadas">
          {text.list.sent}
        </h2>
        {list.sent.length === 0 ? (
          <p className="lx-body">{text.list.sentEmpty}</p>
        ) : (
          <RecordList
            label={text.list.sent}
            items={list.sent.map((item) => ({
              id: item.requestId,
              href: luxchangePaths.request(item.requestId),
              title: `${item.homeLabel} · ${period(item.checkin, item.checkout)}`,
              attributes: [
                { label: text.list.state, value: stateLine(item.state, item.reason) },
                {
                  label: text.list.deadline,
                  value: instantDateTime(item.expiresAt, item.timezone),
                },
                { label: text.list.required, value: credits(item.creditsRequired) },
              ],
            }))}
          />
        )}
      </section>
      <section className="lx-page-section" aria-labelledby="solicitacoes-recebidas">
        <h2 className="lx-display-s" id="solicitacoes-recebidas">
          {text.list.received}
        </h2>
        <p className="lx-hint">{text.list.receivedHint}</p>
        {list.received.length === 0 ? (
          <p className="lx-body">{text.list.receivedEmpty}</p>
        ) : (
          <RecordList
            label={text.list.received}
            items={list.received.map((item) => ({
              id: item.requestId,
              href: luxchangePaths.receivedRequest(item.requestId),
              title: `${item.homeLabel} · ${receivedPeriod(item)}`,
              attributes: [
                { label: text.list.state, value: text.states[item.state] },
                { label: text.list.deadline, value: <DecisionDeadline request={item} /> },
                ...(item.state === 'pending'
                  ? [
                      { label: text.received.incoming, value: credits(item.holderCredits) },
                      {
                        label: text.received.validity,
                        value: text.received.months(item.creditValidityMonths),
                      },
                    ]
                  : item.state === 'accepted' && item.creditExpiresAt !== null
                    ? [
                        { label: text.received.received, value: credits(item.holderCredits) },
                        {
                          label: text.received.expiry,
                          value: instantDateTime(item.creditExpiresAt, item.timezone),
                        },
                      ]
                    : []),
              ],
            }))}
          />
        )}
      </section>
    </TitularShell>
  );
}

/** Holder review and receipt. Only the authorized holder projection reaches this page. */
export async function TitularReceivedRequestPage({ requestId }: { readonly requestId: string }) {
  const session = await requireTitularSession();
  if (session === 'unavailable') return <AuthUnavailable />;
  const detail = UUID.test(requestId)
    ? await orUnavailable(() => readReceivedRequestDetail(session, requestId))
    : null;
  if (detail === 'unavailable') return <AuthUnavailable />;
  if (detail === null) notFound();
  const received = text.received;
  const pending = detail.state === 'pending';
  return (
    <TitularShell>
      <PageHeader
        title={received.title}
        lead={detail.homeLabel}
        context={{ href: luxchangePaths.requests, label: text.detail.back }}
      />
      <section className="lx-page-section" aria-labelledby="solicitacao-recebida-detalhe">
        <h2 className="lx-visually-hidden" id="solicitacao-recebida-detalhe">
          {received.details}
        </h2>
        <RequestFacts
          rows={[
            [text.list.state, text.states[detail.state]],
            [
              detail.state === 'accepted' ? received.ceded : text.list.dates,
              receivedPeriod(detail),
            ],
            [text.list.deadline, <DecisionDeadline key="deadline" request={detail} />],
            ...(pending
              ? ([
                  [received.incoming, credits(detail.holderCredits)],
                  [received.validity, received.months(detail.creditValidityMonths)],
                ] as const)
              : []),
            ...(detail.state === 'accepted' && detail.creditExpiresAt !== null
              ? ([
                  [received.received, credits(detail.holderCredits)],
                  [received.expiry, instantDateTime(detail.creditExpiresAt, detail.timezone)],
                ] as const)
              : []),
          ]}
        />
        {pending && (
          <>
            {detail.canAccept ? (
              <p className="lx-body">
                {detail.modality === 'co_owner' ? received.coOwnerEffect : received.ownerEffect}
              </p>
            ) : (
              <Notice body={received.acceptUnavailable} />
            )}
            <details className="lx-hint">
              <summary className="lx-label">{received.policy}</summary>
              <p>{received.policyHint}</p>
              <PolicyTerms mechanism="luxchange_request" config={detail.policy} audience="member" />
            </details>
            <RequestDecisionForm
              key={detail.requestId}
              requestId={detail.requestId}
              partyId={detail.holderPartyId}
              expectedCredits={detail.holderCredits}
              canAccept={detail.canAccept}
            />
          </>
        )}
        {detail.state === 'accepted' && (
          <div className="lx-form__actions">
            <a
              className="lx-button lx-button--secondary"
              href={luxchangePaths.walletFor(detail.holderPartyId)}
            >
              {received.wallet}
            </a>
          </div>
        )}
      </section>
    </TitularShell>
  );
}

/**
 * `/titular/luxchange/solicitacoes/nova` (spec §13.5 itens 1–5): sem `casa`, a escolha da party e da Second Home com
 * capacidade solicitável ("a partir de"); com `party` e `casa`, a jornada. Party não representada ou Second Home
 * inexistente: 404 (sem oráculo).
 */
export async function TitularNewRequestPage({
  searchParams,
}: {
  readonly searchParams: Record<string, string | string[] | undefined>;
}) {
  const session = await requireTitularSession();
  if (session === 'unavailable') return <AuthUnavailable />;
  // Catálogo e calendário leem a capacidade alheia: uma unidade da superfície `read` por carregamento (TECH-100).
  const quota = await productionRequestQuota()('read', session.userId);
  if (quota.status !== 'allowed')
    return (
      <TitularShell>
        {header(text.lead)}
        <Notice
          body={
            quota.status === 'limited'
              ? text.outcome.rate_limited
              : quota.status === 'parameter_missing'
                ? text.journey.closed
                : text.outcome.unavailable
          }
        />
      </TitularShell>
    );
  const partyId = param(searchParams.party);
  const homeId = param(searchParams.casa);
  if (partyId !== null && homeId !== null) {
    const data =
      UUID.test(partyId) && UUID.test(homeId)
        ? await orUnavailable(() => readRequestJourney(session, partyId, homeId))
        : null;
    if (data === 'unavailable') return <AuthUnavailable />;
    if (data === null) notFound();
    return (
      <TitularShell>
        {header(data.home.label)}
        <p className="lx-body">
          <a className="lx-link" href={luxchangePaths.newRequest}>
            {text.journey.changeHome}
          </a>
        </p>
        {data.open ? null : <Notice body={text.journey.closed} />}
        {data.party.membershipActive ? null : <Notice body={text.journey.membership} />}
        <RequestJourney data={data} />
      </TitularShell>
    );
  }
  const start = await orUnavailable(() => readRequestStart(session));
  if (start === 'unavailable') return <AuthUnavailable />;
  const eligible = start.parties.filter((party) => party.membershipActive);
  return (
    <TitularShell>
      {header(text.lead)}
      {eligible.length === 0 ? (
        <Notice body={text.journey.noParty} />
      ) : (
        eligible.map((party) => (
          <section
            className="lx-page-section"
            aria-labelledby={`solicitar-${party.partyId}`}
            key={party.partyId}
          >
            <h2 className="lx-display-s" id={`solicitar-${party.partyId}`}>
              {text.journey.home}
            </h2>
            <p className="lx-hint">
              {/* A pessoa ou empresa só aparece quando o usuário representa mais de uma que pode solicitar. */}
              {eligible.length > 1
                ? `${text.journey.who}: ${text.journey.partyLabel(party.documentType, party.maskedDocument)}. `
                : null}
              {text.journey.homeHint}
            </p>
            {start.homes.length === 0 ? (
              <p className="lx-body">{text.journey.noHomes}</p>
            ) : (
              <RecordList
                label={text.journey.home}
                items={start.homes.map((home) => ({
                  id: `${party.partyId}:${home.secondHomeId}`,
                  href: luxchangePaths.newRequestFor(party.partyId, home.secondHomeId),
                  title: home.label,
                  attributes: [
                    {
                      label: text.list.required,
                      value: text.journey.fromCredits(formatCredits(home.fromCredits)),
                    },
                  ],
                }))}
              />
            )}
          </section>
        ))
      )}
    </TitularShell>
  );
}

/**
 * `/titular/luxchange/solicitacoes/[requestId]` (spec §13.5 itens 6–7): estado real da Request, do pagamento e do
 * estorno (ADR-0037 §11) — estorno solicitado aparece como "em processamento", nunca como concluído — e "Retirar".
 */
export async function TitularRequestDetailPage({
  requestId,
  sent,
}: {
  readonly requestId: string;
  readonly sent: boolean;
}) {
  const session = await requireTitularSession();
  if (session === 'unavailable') return <AuthUnavailable />;
  const detail = UUID.test(requestId)
    ? await orUnavailable(() => readRequestDetail(session, requestId))
    : null;
  if (detail === 'unavailable') return <AuthUnavailable />;
  if (detail === null) notFound();
  const pending = detail.state === 'pending';
  return (
    <TitularShell>
      <PageHeader
        title={text.detail.title}
        lead={`${detail.homeLabel} · ${period(detail.checkin, detail.checkout)}`}
        context={{ href: luxchangePaths.requests, label: text.detail.back }}
      />
      {sent && pending ? (
        <div className="lx-message lx-message--success" role="status">
          <Icon name="check" className="lx-message__icon" />
          <p className="lx-message__body">{text.detail.sent}</p>
        </div>
      ) : null}
      <RequestDetails detail={detail} />
    </TitularShell>
  );
}

export function RequestDetails({ detail }: { readonly detail: RequestDetailView }) {
  const accepted = detail.acceptance;
  const pending = detail.state === 'pending';
  const dates =
    detail.complement.length === 0
      ? text.detail.none
      : detail.complement.map((night) => `${night.homeLabel} ${fullDate(night.date)}`).join(', ');

  if (accepted !== null) {
    const copy = text.acceptance;
    const excess = accepted.excess;
    return (
      <section className="lx-page-section" aria-labelledby="reserva-luxchange">
        <h2 className="lx-display-s" id="reserva-luxchange">
          {copy.title}
        </h2>
        <RequestFacts
          rows={[
            [text.detail.state, stateLine(detail.state, detail.reason)],
            [copy.booking, copy.states[accepted.bookingState]],
            [copy.dates, receivedPeriod(detail)],
            [copy.consumed, credits(accepted.totalConsumed)],
            [copy.guarantee, credits(accepted.guaranteeConsumed)],
            [copy.complement, credits(accepted.complementConsumed)],
            ...(detail.complement.length > 0 ? ([[copy.ceded, dates]] as const) : []),
            ...(excess === null
              ? []
              : ([
                  [copy.excess, credits(excess.originated)],
                  [copy.available, credits(excess.available)],
                  ...(excess.membershipBlocked !== '0'
                    ? ([[copy.blocked, credits(excess.membershipBlocked)]] as const)
                    : []),
                  ...(excess.held !== '0' ? ([[copy.held, credits(excess.held)]] as const) : []),
                  ...(excess.expired !== '0'
                    ? ([[copy.expired, credits(excess.expired)]] as const)
                    : []),
                  [copy.expiry, instantDateTime(excess.expiresAt, detail.timezone)],
                ] as const)),
            [copy.fee, formatFee(accepted.feeAmountMinor)],
          ]}
        />
        <div className="lx-form__actions">
          <a
            className="lx-button lx-button--secondary"
            href={luxchangePaths.walletFor(detail.partyId)}
          >
            {text.received.wallet}
          </a>
        </div>
      </section>
    );
  }

  const fee = `${formatFee(detail.feeAmountMinor)} · ${text.detail.paymentStates[detail.paymentState] ?? detail.paymentState}`;
  return (
    <section className="lx-page-section" aria-labelledby="solicitacao-detalhe">
      <h2 className="lx-visually-hidden" id="solicitacao-detalhe">
        {text.detail.title}
      </h2>
      <RequestFacts
        rows={[
          [text.detail.state, stateLine(detail.state, detail.reason)],
          [text.detail.sentAt, instantDateTime(detail.sentAt, detail.timezone)],
          [text.detail.deadline, instantDateTime(detail.expiresAt, detail.timezone)],
          ...(detail.closedAt === null
            ? []
            : ([
                [text.detail.closedAt, instantDateTime(detail.closedAt, detail.timezone)],
              ] as const)),
          [text.detail.required, credits(detail.creditsRequired)],
          [
            pending ? text.detail.guarantee : text.detail.released,
            credits(detail.guaranteeCredits),
          ],
          [pending ? text.detail.committed : text.detail.committedClosed, dates],
          [
            pending ? text.detail.potential : text.detail.potentialClosed,
            credits(detail.complementCredits),
          ],
          pending
            ? [text.detail.fee, fee]
            : [text.detail.feeClosed, formatFee(detail.feeAmountMinor)],
          ...(detail.refundState === null
            ? []
            : ([[text.detail.refundLabel, text.refund[detail.refundState]]] as const)),
          [
            text.detail.nights,
            detail.nightCredits.length > 3
              ? `${dateList(detail.nightCredits.map((night) => night.date))} · ${detail.nightCredits.map((night) => formatCredits(night.credits)).join(' + ')}`
              : detail.nightCredits
                  .map((night) => `${fullDate(night.date)}: ${credits(night.credits)}`)
                  .join(' · '),
          ],
        ]}
      />
      {pending ? (
        <RequestWithdrawForm
          requestId={detail.requestId}
          partyId={detail.partyId}
          initialKey={randomUUID()}
        />
      ) : null}
    </section>
  );
}

/** Seção da Área do Titular: entrada das solicitações quando o usuário representa ao menos uma Second Home. */
export async function TitularRequestsSection({ session }: { readonly session: VerifiedSession }) {
  const holdings = await orUnavailable(() => readDepositHoldings(session));
  if (holdings === 'unavailable' || holdings.length === 0) return null;
  return (
    <section className="lx-page-section" aria-labelledby="titular-solicitacoes">
      <h2 className="lx-display-s" id="titular-solicitacoes">
        {text.area.heading}
      </h2>
      <p className="lx-hint">{text.area.lead}</p>
      <p className="lx-body">
        <a className="lx-link" href={luxchangePaths.requests}>
          {text.area.link}
        </a>
      </p>
    </section>
  );
}
