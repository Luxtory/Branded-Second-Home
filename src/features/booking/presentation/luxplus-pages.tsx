import { createHash, randomUUID } from 'node:crypto';
import type { ReactNode } from 'react';
import { notFound, redirect } from 'next/navigation';
import { z } from 'zod';
import { Icon, PageHeader, RecordList } from '@/design-system/react';
import { directNightCount, validDirectPeriod } from '@/features/billing';
import {
  AuthUnavailable,
  requireTitularSession,
  TitularShell,
  type VerifiedSession,
} from '@/features/identity';
import { InventoryPeriodCalendar, productionRequestQuota } from '@/features/luxchange';
import {
  CapabilityNotActivatedError,
  CommandRejection,
  getDatabase,
  unavailableKeys,
  type ErrorCode,
} from '@/features/platform';
import { MAX_PRL_NIGHTS } from '@/features/pricing';
import { PolicyAcceptance, PolicyTerms } from '@/features/pricing/policy-components';
import {
  luxplusPeriodInput,
  type LuxplusPeriod,
  type LuxplusReview,
} from '../application/luxplus-quote';
import { luxplusMessages as text, luxplusPeriodInvalid } from './i18n/luxplus-pt-br';
import { LuxplusCheckout } from './luxplus-checkout';
import { formatBrl, formatDiscountRate } from './luxplus-format';
import { luxplusPaths } from './luxplus-paths';
import {
  luxplusOpen,
  luxplusParties,
  readLuxplusAttempt,
  readLuxplusReview,
  readLuxplusStart,
} from './luxplus-read';
import { fullDate } from './own-use-lifecycle-format';
import { ownUsePaths } from './own-use-paths';

type Params = Record<string, string | string[] | undefined>;
type Session = Exclude<Awaited<ReturnType<typeof requireTitularSession>>, 'unavailable'>;
const param = (value: Params[string]) => (typeof value === 'string' ? value : null);
const uuid = z.uuid().toLowerCase();

// Mesma derivação do Direct (W23): a chave da tentativa vem de um nonce independente, do ator e do período, então um
// identificador de pagamento qualquer nunca abre o caminho de retomada antes de o pagamento existir.
function reviewKey(userId: string, period: LuxplusPeriod, nonce: string) {
  const hex = createHash('sha256')
    .update(
      JSON.stringify([
        'luxplus-review',
        nonce,
        userId,
        period.party_id,
        period.second_home_id,
        period.checkin,
        period.checkout,
      ]),
    )
    .digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Recusas da prévia: nunca "desconto zero" nem preço presumido quando falta parâmetro, política ou PRL (TECH-001). */
const reviewError: Partial<Record<ErrorCode, string>> = {
  ERR_PERMISSION: text.membership,
  ERR_MEMBERSHIP_INELIGIBLE: text.membership,
  ERR_CAPACITY_UNAVAILABLE: text.invalidRange,
  ERR_VALIDATION: luxplusPeriodInvalid(MAX_PRL_NIGHTS),
  ERR_PARAMETER_MISSING: text.termsMissing,
  ERR_POLICY_MISSING: text.termsMissing,
  ERR_PRL_MISSING: text.termsMissing,
};

async function orUnavailable<T>(read: () => Promise<T>) {
  try {
    return await read();
  } catch (error) {
    if (unavailableKeys(error) !== null) return 'unavailable' as const;
    throw error;
  }
}

function Shell({
  title,
  lead,
  children,
}: {
  readonly title: string;
  readonly lead: string;
  readonly children?: ReactNode;
}) {
  return (
    <TitularShell>
      <PageHeader
        title={title}
        lead={lead}
        context={{ href: luxplusPaths.area, label: text.back }}
      />
      {children}
    </TitularShell>
  );
}

function Notice({ body }: { readonly body: string }) {
  return (
    <div className="lx-message lx-message--info lx-booking__closed" role="status">
      <Icon name="alert" className="lx-message__icon" />
      <p className="lx-message__body">{body}</p>
    </div>
  );
}

async function allowed(session: Session) {
  return (await productionRequestQuota()('read', session.userId)).status;
}

function QuotaNotice({ status }: { readonly status: string }) {
  return (
    <Shell title={text.title} lead={text.lead}>
      <Notice body={status === 'limited' ? text.rateLimited : text.closed} />
    </Shell>
  );
}

export async function TitularLuxplusPage({ searchParams }: { readonly searchParams: Params }) {
  const session = await requireTitularSession();
  if (session === 'unavailable') return <AuthUnavailable />;
  const db = await orUnavailable(async () => getDatabase());
  if (db === 'unavailable') return <AuthUnavailable />;
  const partyParam = param(searchParams.party);
  const homeParam = param(searchParams.casa);
  const partyId = partyParam === null ? null : uuid.safeParse(partyParam).data;
  const homeId = homeParam === null ? null : uuid.safeParse(homeParam).data;
  if (partyId === undefined || homeId === undefined || (homeId !== null && partyId === null))
    notFound();
  const quota = await allowed(session);
  if (quota !== 'allowed') return <QuotaNotice status={quota} />;
  const parties = await orUnavailable(() => luxplusParties(session, db));
  if (parties === 'unavailable') return <AuthUnavailable />;
  const selected =
    partyId === null
      ? parties.length === 1
        ? parties[0]
        : undefined
      : parties.find((party) => party.partyId === partyId);
  if (partyId !== null && selected === undefined) notFound();
  if (selected === undefined)
    return (
      <Shell title={text.title} lead={text.lead}>
        {parties.length === 0 ? (
          <Notice body={text.noParty} />
        ) : (
          <section className="lx-page-section" aria-labelledby="luxplus-representation">
            <h2 className="lx-display-s" id="luxplus-representation">
              {text.party}
            </h2>
            <RecordList
              label={text.party}
              items={parties.map((party) => ({
                id: party.partyId,
                href: luxplusPaths.startFor(party.partyId),
                title: text.partyLabel(party.documentType, party.maskedDocument),
              }))}
            />
          </section>
        )}
      </Shell>
    );

  const data = await orUnavailable(() => readLuxplusStart(db, session, selected.partyId, homeId));
  if (data === 'unavailable') return <AuthUnavailable />;
  if (data === null) notFound();
  const { latest, calendar } = data;
  return (
    <Shell title={text.title} lead={calendar?.home.label ?? text.lead}>
      {parties.length > 1 ? (
        <p className="lx-body">
          <a className="lx-link" href={luxplusPaths.start}>
            {text.party}
          </a>
        </p>
      ) : null}
      {latest === null ? null : (
        <p className="lx-body">
          <a
            className="lx-link"
            href={luxplusPaths.reviewFor(
              selected.partyId,
              latest.second_home_id,
              latest.checkin,
              latest.checkout,
              latest.key,
            )}
          >
            {text.recent}
          </a>
        </p>
      )}
      {!data.open ? (
        <Notice body={text.closed} />
      ) : !data.eligible ? (
        <Notice body={text.membership} />
      ) : calendar !== null ? (
        <>
          <p className="lx-body">
            <a className="lx-link" href={luxplusPaths.startFor(selected.partyId)}>
              {text.backToHomes}
            </a>
          </p>
          <InventoryPeriodCalendar
            dates={calendar.dates}
            partyId={selected.partyId}
            secondHomeId={calendar.home.id}
            maximumNights={MAX_PRL_NIGHTS}
            reviewPath={luxplusPaths.review}
            labels={{ calendar: text.calendar, empty: text.noHomes }}
          />
        </>
      ) : data.homes.length === 0 ? (
        <Notice body={text.noHomes} />
      ) : (
        <section className="lx-page-section" aria-labelledby="luxplus-homes">
          <h2 className="lx-display-s" id="luxplus-homes">
            {text.homes}
          </h2>
          <RecordList
            label={text.homes}
            items={data.homes.map((home) => ({
              id: home.id,
              title: home.label,
              href: luxplusPaths.startFor(selected.partyId, home.id),
            }))}
          />
        </section>
      )}
    </Shell>
  );
}

function Facts({
  id,
  title,
  rows,
}: {
  readonly id: string;
  readonly title: string;
  readonly rows: readonly (readonly [string, string])[];
}) {
  return (
    <section className="lx-page-section" aria-labelledby={id}>
      <h2 className="lx-display-s" id={id}>
        {title}
      </h2>
      <dl className="lx-booking__facts">
        {rows.map(([label, value]) => (
          <div className="lx-booking__fact" key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** Período e valores da revisão do servidor; depois do COMMIT, o mesmo recibo com o número da reserva. */
function Purchase({
  review,
  bookingId,
}: {
  readonly review: LuxplusReview;
  readonly bookingId?: string;
}) {
  const { revision } = review;
  const confirmed = bookingId !== undefined;
  const rate = formatDiscountRate(review.discount_rate) ?? '—';
  return (
    <>
      <Facts
        id="luxplus-period"
        title={text.period}
        rows={[
          ...(confirmed ? ([[text.reservation, bookingId]] as const) : []),
          [text.in, fullDate(revision.checkin)],
          [text.out, fullDate(revision.checkout)],
          [text.nights, String(directNightCount(revision.checkin, revision.checkout))],
        ]}
      />
      <Facts
        id="luxplus-values"
        title={text.values}
        rows={[
          [text.prlTotal, formatBrl(review.prl_total_minor)],
          ...(confirmed
            ? ([
                [text.discountApplied, text.discountValue(rate, formatBrl(review.discount_minor))],
              ] as const)
            : ([
                [text.discountRate, rate],
                [text.discount, formatBrl(review.discount_minor)],
              ] as const)),
          [confirmed ? text.paid : text.total, formatBrl(review.amount_minor)],
        ]}
      />
    </>
  );
}

function BackToDates({
  party_id,
  second_home_id,
}: Pick<LuxplusPeriod, 'party_id' | 'second_home_id'>) {
  return (
    <p className="lx-body">
      <a className="lx-link" href={luxplusPaths.startFor(party_id, second_home_id)}>
        {text.dateChange}
      </a>
    </p>
  );
}

export async function TitularLuxplusReviewPage({
  searchParams,
}: {
  readonly searchParams: Params;
}) {
  const session = await requireTitularSession();
  if (session === 'unavailable') return <AuthUnavailable />;
  const parsed = luxplusPeriodInput.safeParse({
    party_id: param(searchParams.party),
    second_home_id: param(searchParams.casa),
    checkin: param(searchParams.entrada),
    checkout: param(searchParams.saida),
  });
  if (!parsed.success || !validDirectPeriod(parsed.data))
    return (
      <Shell title={text.review} lead={text.lead}>
        <Notice body={luxplusPeriodInvalid(MAX_PRL_NIGHTS)} />
      </Shell>
    );
  return renderReview(
    session,
    parsed.data,
    param(searchParams.tentativa),
    param(searchParams.retomada),
    param(searchParams.nova) === '1',
  );
}

async function renderReview(
  session: Session,
  period: LuxplusPeriod,
  key: string | null,
  retryNonce: string | null,
  newReview: boolean,
) {
  const db = await orUnavailable(async () => getDatabase());
  if (db === 'unavailable') return <AuthUnavailable />;
  const { party_id: party, second_home_id: home, checkin, checkout } = period;
  const newHref = `${luxplusPaths.reviewFor(party, home, checkin, checkout)}&nova=1`;
  const state = await orUnavailable(() => readLuxplusAttempt(db, session, period, key, newReview));
  if (state === 'unavailable') return <AuthUnavailable />;
  if (state === null || state.kind === 'missing') notFound();
  if (state.kind === 'attempt') {
    const resumeHref = luxplusPaths.reviewFor(party, home, checkin, checkout, state.key);
    if (key === null) redirect(resumeHref);
    if (state.attempt.state === 'confirmed') {
      const bookingId = state.attempt.booking_id;
      return (
        <Shell title={text.confirmed} lead={state.home}>
          <Purchase review={state.input.review} bookingId={bookingId} />
          <div className="lx-page-header__actions">
            <a className="lx-button lx-button--primary" href={ownUsePaths.booking(bookingId)}>
              {text.details}
            </a>
            <a className="lx-button lx-button--secondary" href={ownUsePaths.bookings}>
              {text.bookings}
            </a>
          </div>
        </Shell>
      );
    }
    return (
      <Shell title={text.title} lead={state.home}>
        <Purchase review={state.input.review} />
        <LuxplusCheckout
          input={state.input}
          initialAttempt={state.attempt}
          attemptKey={state.key}
          resumeHref={resumeHref}
          reviewHref={newHref}
        />
      </Shell>
    );
  }

  const nonce = state.kind === 'unstarted' ? retryNonce : randomUUID();
  if (
    nonce === null ||
    !z.uuidv4().safeParse(nonce).success ||
    (state.kind === 'unstarted' && reviewKey(session.userId, period, nonce) !== key)
  )
    notFound();

  const quota = await allowed(session);
  if (quota !== 'allowed') return <QuotaNotice status={quota} />;
  try {
    const data = await orUnavailable(() => readLuxplusReview(db, session, period));
    if (data === 'unavailable') return <AuthUnavailable />;
    const attemptKey = reviewKey(session.userId, period, nonce);
    const resumeHref = `${luxplusPaths.reviewFor(party, home, checkin, checkout, attemptKey)}&retomada=${nonce}`;
    return (
      <Shell title={text.review} lead={data.home}>
        <BackToDates {...period} />
        <Purchase review={data.review} />
        <section className="lx-page-section" aria-labelledby="luxplus-policy">
          <h2 className="lx-display-s" id="luxplus-policy">
            {text.policy}
          </h2>
          <PolicyTerms mechanism="luxplus" config={data.policy.config} audience="member" />
          <LuxplusCheckout
            input={{ party_id: party, review: data.review }}
            initialAttempt={null}
            attemptKey={attemptKey}
            resumeHref={resumeHref}
            reviewHref={newHref}
          >
            <PolicyAcceptance
              policyId={data.review.revision.policy_id}
              since={fullDate(data.policy.effectiveFrom.slice(0, 10))}
            />
          </LuxplusCheckout>
        </section>
      </Shell>
    );
  } catch (error) {
    if (!(error instanceof CommandRejection || error instanceof CapabilityNotActivatedError))
      throw error;
    return (
      <Shell title={text.review} lead={text.lead}>
        <Notice
          body={
            error instanceof CommandRejection
              ? (reviewError[error.code] ?? text.closed)
              : text.closed
          }
        />
        <BackToDates {...period} />
      </Shell>
    );
  }
}

/**
 * Seção da Área do Titular: entrada do Luxplus quando o usuário representa ao menos uma pessoa ou empresa e K5/K8 estão
 * ativas (com o mecanismo fechado, nada é anunciado; a rota continua respondendo "indisponível").
 */
export async function TitularLuxplusSection({ session }: { readonly session: VerifiedSession }) {
  const entry = await orUnavailable(async () => {
    const db = getDatabase();
    return (await luxplusOpen(db)) ? luxplusParties(session, db) : [];
  });
  if (entry === 'unavailable' || entry.length === 0) return null;
  return (
    <section className="lx-page-section" aria-labelledby="titular-luxplus">
      <h2 className="lx-display-s" id="titular-luxplus">
        {text.title}
      </h2>
      <p className="lx-hint">{text.areaLead}</p>
      <p className="lx-body">
        <a className="lx-link" href={luxplusPaths.start}>
          {text.area}
        </a>
      </p>
    </section>
  );
}
