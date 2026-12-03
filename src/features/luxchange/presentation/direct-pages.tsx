import { createHash, randomUUID } from 'node:crypto';
import type { ReactNode } from 'react';
import { notFound, redirect } from 'next/navigation';
import { z } from 'zod';
import { Icon, PageHeader, RecordList } from '@/design-system/react';
import { ownUsePaths } from '@/features/booking';
import { AuthUnavailable, requireTitularSession, TitularShell } from '@/features/identity';
import {
  CapabilityNotActivatedError,
  CommandRejection,
  getDatabase,
  unavailableKeys,
  type ErrorCode,
} from '@/features/platform';
import { MAX_PRL_NIGHTS } from '@/features/pricing';
import { PolicyAcceptance, PolicyTerms } from '@/features/pricing/policy-components';
import { directNightCount, validDirectPeriod } from '@/features/billing';
import {
  directPeriodInput,
  type DirectPeriod,
  type DirectReview,
} from '../application/direct-quote';
import { luxchangePaths } from '../paths';
import { formatCredits, fullDate } from './deposit-format';
import { DirectCalendar } from './direct-calendar';
import { DirectCheckout } from './direct-checkout';
import { directParties, readDirectAttempt, readDirectReview, readDirectStart } from './direct-read';
import { directMessages as text, directPeriodInvalid } from './i18n/direct-pt-br';
import { requestMessages } from './i18n/request-pt-br';
import { formatFee } from './request-format';
import { productionRequestQuota } from './request-quota';

type Params = Record<string, string | string[] | undefined>;
const param = (value: Params[string]) => (typeof value === 'string' ? value : null);
const uuid = z.uuid().toLowerCase();

// A review may be resumed before its payment exists. Derive the browser key from an independent
// nonce and this exact actor and stay, so an unrelated payment ID can never open that retry path.
function reviewKey(userId: string, period: DirectPeriod, nonce: string) {
  const hex = createHash('sha256')
    .update(
      JSON.stringify([
        'direct-review',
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
const marketError: Partial<Record<ErrorCode, string>> = {
  ERR_PERMISSION: text.membership,
  ERR_MEMBERSHIP_INELIGIBLE: text.membership,
  ERR_CAPACITY_UNAVAILABLE: text.invalidRange,
  ERR_CREDITS_INSUFFICIENT: text.insufficient,
  ERR_PARAMETER_MISSING: text.closed,
  ERR_POLICY_MISSING: text.closed,
  ERR_PRL_MISSING: text.unavailable,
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
        context={{ href: luxchangePaths.area, label: text.back }}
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

function BackToDates({
  party_id,
  second_home_id,
}: Pick<DirectPeriod, 'party_id' | 'second_home_id'>) {
  return (
    <p className="lx-body">
      <a className="lx-link" href={luxchangePaths.directFor(party_id, second_home_id)}>
        {text.dateChange}
      </a>
    </p>
  );
}

export async function TitularDirectPage({ searchParams }: { readonly searchParams: Params }) {
  const session = await requireTitularSession();
  if (session === 'unavailable') return <AuthUnavailable />;
  return renderDirectStart(session, searchParams);
}

async function renderDirectStart(
  session: Exclude<Awaited<ReturnType<typeof requireTitularSession>>, 'unavailable'>,
  params: Params,
) {
  const db = await orUnavailable(async () => getDatabase());
  if (db === 'unavailable') return <AuthUnavailable />;
  const partyParam = param(params.party);
  const homeParam = param(params.casa);
  const partyId = partyParam === null ? null : uuid.safeParse(partyParam).data;
  const homeId = homeParam === null ? null : uuid.safeParse(homeParam).data;
  if (partyId === undefined || homeId === undefined || (homeId !== null && partyId === null))
    notFound();
  const quota = await productionRequestQuota()('read', session.userId);
  if (quota.status !== 'allowed')
    return (
      <Shell title={text.title} lead={text.lead}>
        <Notice
          body={quota.status === 'limited' ? requestMessages.outcome.rate_limited : text.closed}
        />
      </Shell>
    );
  const parties = await orUnavailable(() => directParties(session, db));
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
          <section className="lx-page-section" aria-labelledby="direct-representation">
            <h2 className="lx-display-s" id="direct-representation">
              {text.party}
            </h2>
            <RecordList
              label={text.party}
              items={parties.map((party) => ({
                id: party.partyId,
                href: luxchangePaths.directFor(party.partyId),
                title: requestMessages.journey.partyLabel(party.documentType, party.maskedDocument),
              }))}
            />
          </section>
        )}
      </Shell>
    );

  const data = await orUnavailable(() => readDirectStart(db, session, selected.partyId, homeId));
  if (data === 'unavailable') return <AuthUnavailable />;
  if (data === null) notFound();
  const { latest, calendar } = data;
  return (
    <Shell title={text.title} lead={calendar?.home.label ?? text.lead}>
      {parties.length > 1 ? (
        <p className="lx-body">
          <a className="lx-link" href={luxchangePaths.direct}>
            {text.party}
          </a>
        </p>
      ) : null}
      {latest === null ? null : (
        <p className="lx-body">
          <a
            className="lx-link"
            href={luxchangePaths.directReview(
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
            <a className="lx-link" href={luxchangePaths.directFor(selected.partyId)}>
              {text.backToHomes}
            </a>
          </p>
          <DirectCalendar
            dates={calendar.dates}
            partyId={selected.partyId}
            secondHomeId={calendar.home.id}
            maximumNights={MAX_PRL_NIGHTS}
          />
        </>
      ) : data.homes.length === 0 ? (
        <Notice body={text.noHomes} />
      ) : (
        <section className="lx-page-section" aria-labelledby="direct-homes">
          <h2 className="lx-display-s" id="direct-homes">
            {text.homes}
          </h2>
          <RecordList
            label={text.homes}
            items={data.homes.map((home) => ({
              id: home.id,
              title: home.label,
              href: luxchangePaths.directFor(selected.partyId, home.id),
            }))}
          />
        </section>
      )}
    </Shell>
  );
}

function StayFacts({
  review,
  balance,
  bookingId,
}: {
  readonly review: DirectReview;
  readonly balance?: string;
  readonly bookingId?: string;
}) {
  const { revision } = review;
  const credits = formatCredits(revision.credits);
  const rows = [
    [text.in, fullDate(revision.checkin)],
    [text.out, fullDate(revision.checkout)],
    [text.nights, String(directNightCount(revision.checkin, revision.checkout))],
    ...(balance === undefined
      ? []
      : [
          [text.required, credits],
          [text.balance, formatCredits(balance)],
        ]),
    [
      bookingId !== undefined
        ? text.consumed
        : balance === undefined
          ? text.periodCredits
          : text.toConsume,
      credits,
    ],
    [text.fee, formatFee(review.fee_amount_minor)],
    ...(bookingId === undefined ? [] : [[text.reservation, bookingId]]),
  ];
  return (
    <section className="lx-page-section" aria-labelledby="direct-period">
      <h2 className="lx-display-s" id="direct-period">
        {text.period}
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

export async function TitularDirectReviewPage({ searchParams }: { readonly searchParams: Params }) {
  const session = await requireTitularSession();
  if (session === 'unavailable') return <AuthUnavailable />;
  const parsed = directPeriodInput.safeParse({
    party_id: param(searchParams.party),
    second_home_id: param(searchParams.casa),
    checkin: param(searchParams.entrada),
    checkout: param(searchParams.saida),
  });
  if (!parsed.success || !validDirectPeriod(parsed.data))
    return (
      <Shell title={text.review} lead={text.lead}>
        <Notice body={directPeriodInvalid(MAX_PRL_NIGHTS)} />
      </Shell>
    );

  const period = parsed.data;
  const key = param(searchParams.tentativa);
  return renderDirectReview(
    session,
    period,
    key,
    param(searchParams.retomada),
    param(searchParams.nova) === '1',
  );
}

async function renderDirectReview(
  session: Exclude<Awaited<ReturnType<typeof requireTitularSession>>, 'unavailable'>,
  period: DirectPeriod,
  key: string | null,
  retryNonce: string | null,
  newReview: boolean,
) {
  const db = await orUnavailable(async () => getDatabase());
  if (db === 'unavailable') return <AuthUnavailable />;
  const { party_id: party, second_home_id: home, checkin, checkout } = period;
  const baseHref = luxchangePaths.directReview(party, home, checkin, checkout);
  const newHref = `${baseHref}&nova=1`;
  const state = await orUnavailable(() => readDirectAttempt(db, session, period, key, newReview));
  if (state === 'unavailable') return <AuthUnavailable />;
  if (state === null || state.kind === 'missing') notFound();
  if (state.kind === 'attempt') {
    const resumeHref = luxchangePaths.directReview(party, home, checkin, checkout, state.key);
    if (key === null) redirect(resumeHref);
    if (state.attempt.state === 'confirmed') {
      const bookingId = state.attempt.booking_id;
      return (
        <Shell title={text.confirmed} lead={state.home}>
          <StayFacts review={state.input.review} bookingId={bookingId} />
          <div className="lx-page-header__actions">
            <a className="lx-button lx-button--primary" href={ownUsePaths.booking(bookingId)}>
              {text.details}
            </a>
            <a className="lx-button lx-button--secondary" href={luxchangePaths.walletFor(party)}>
              {text.wallet}
            </a>
          </div>
        </Shell>
      );
    }
    return (
      <Shell title={text.title} lead={state.home}>
        <StayFacts review={state.input.review} />
        <DirectCheckout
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

  const quota = await productionRequestQuota()('read', session.userId);
  if (quota.status !== 'allowed')
    return (
      <Shell title={text.review} lead={text.lead}>
        <Notice
          body={quota.status === 'limited' ? requestMessages.outcome.rate_limited : text.closed}
        />
      </Shell>
    );
  try {
    const data = await orUnavailable(() => readDirectReview(db, session, period));
    if (data === 'unavailable') return <AuthUnavailable />;
    const attemptKey = reviewKey(session.userId, period, nonce);
    const resumeHref = `${luxchangePaths.directReview(party, home, checkin, checkout, attemptKey)}&retomada=${nonce}`;
    return (
      <Shell title={text.review} lead={data.home}>
        <BackToDates {...period} />
        <StayFacts review={data.review} balance={data.balance} />
        <section className="lx-page-section" aria-labelledby="direct-policy">
          <h2 className="lx-display-s" id="direct-policy">
            {text.policy}
          </h2>
          <PolicyTerms mechanism="luxchange_direct" config={data.policy.config} audience="member" />
          <DirectCheckout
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
          </DirectCheckout>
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
              ? (marketError[error.code] ?? text.closed)
              : text.closed
          }
        />
        <BackToDates {...period} />
      </Shell>
    );
  }
}
