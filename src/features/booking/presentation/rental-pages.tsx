import { randomUUID } from 'node:crypto';
import type { ReactNode } from 'react';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { PageHeader, RecordList } from '@/design-system/react';
import { adminRoleGate, AdminShell, type ExercisedAdminSession } from '@/features/admin';
import {
  AuthUnavailable,
  requireTitularSession,
  TitularShell,
  type VerifiedSession,
} from '@/features/identity';
import { InventoryPeriodCalendar } from '@/features/luxchange';
import { CommandRejection, getDatabase, unavailableKeys } from '@/features/platform';
import { MAX_PRL_NIGHTS } from '@/features/pricing';
import { PolicyAcceptance, PolicyTerms } from '@/features/pricing/policy-components';
import { rentalOfferDates } from '../application/rental-offer';
import { adminRentalMessages as adminText, rentalMessages as text } from './i18n/rental-pt-br';
import { formatBrl, formatDiscountRate } from './luxplus-format';
import { luxplusParties } from './luxplus-read';
import { fullDate, listRange, nightsBetween, periodRange } from './own-use-lifecycle-format';
import { Facts, Message, OpaqueId, Section } from './own-use-ui';
import { readAdminRentalOffer, readAdminRentalOffers } from './rental-admin-read';
import { withdrawRentalOfferAction } from './rental-actions';
import { RentalConfirmForm, RentalOfferForm } from './rental-forms';
import { readRentalReview, readRentalStart, rentalOpen } from './rental-journey-read';
import { listRentalOffers, rentalOfferTerms, type RentalOfferView } from './rental-offer-read';
import { rentalPaths } from './rental-paths';

/**
 * Telas da locação externa (W25/E3; plano §5). Titular: ofertar (calendário Owner reaproveitado do Inventário; reserva
 * inteira Co-Owner), revisar e aceitar política e comissão vigentes, acompanhar o estado efetivo calculado pelo servidor
 * e retirar. Admin: ofertas efetivas e confirmação com base registrada. Nenhum valor econômico é calculado na tela: a
 * comissão é a versão publicada e a apuração é a gravada pelo servidor. K9 fechada → nada é anunciado nem ofertável.
 */
type Params = Record<string, string | string[] | undefined>;
const param = (value: Params[string]) => (typeof value === 'string' ? value : null);
const uuid = z.uuid().toLowerCase();
const date = z.iso.date();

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
  back = { href: rentalPaths.area, label: text.back },
  children,
}: {
  readonly title: string;
  readonly lead: string;
  readonly back?: { readonly href: string; readonly label: string };
  readonly children?: ReactNode;
}) {
  return (
    <TitularShell>
      <PageHeader title={title} lead={lead} context={back} />
      {children}
    </TitularShell>
  );
}

const reasonOf = (offer: Pick<RentalOfferView, 'state' | 'reason'>) =>
  offer.state === 'open' || offer.reason === null ? null : (text.reasons[offer.reason] ?? null);

function Flash({ searchParams }: { readonly searchParams: Params }) {
  if (param(searchParams.ofertada) === '1')
    return <Message kind="success" title={text.offered} live="status" />;
  const withdrawn = param(searchParams.retirada);
  if (withdrawn === 'withdrawn')
    return <Message kind="success" title={text.withdrawn} live="status" />;
  if (withdrawn === 'closed')
    return <Message kind="info" title={text.withdrawClosed} live="status" />;
  const warning = param(searchParams.aviso);
  if (warning !== null && text.refusals[warning] !== undefined)
    return <Message kind="error" title={text.refusals[warning]} live="alert" />;
  return null;
}

function OfferList({
  partyId,
  offers,
  labels,
}: {
  readonly partyId: string;
  readonly offers: readonly RentalOfferView[];
  readonly labels: ReadonlyMap<string, string>;
}) {
  if (offers.length === 0) return <p className="lx-body">{text.noOffers}</p>;
  return (
    <ul className="lx-record-list" aria-label={text.offers}>
      {offers.map((offer) => {
        const reason = reasonOf(offer);
        return (
          <li className="lx-record-list__item" key={offer.offerId}>
            <h3 className="lx-record-list__title">
              {text.offerTitle(
                labels.get(offer.secondHomeId) ?? text.home,
                listRange(offer.checkin, offer.checkout),
              )}
            </h3>
            <dl className="lx-record-list__meta">
              <div className="lx-record-list__meta-item">
                <dt className="lx-record-list__meta-label">{text.period}</dt>
                <dd className="lx-record-list__meta-value">
                  {text.periodValue(
                    periodRange(offer.checkin, offer.checkout),
                    nightsBetween(offer.checkin, offer.checkout),
                  )}
                </dd>
              </div>
              <div className="lx-record-list__meta-item">
                <dt className="lx-record-list__meta-label">{text.state}</dt>
                <dd className="lx-record-list__meta-value">
                  {[text.states[offer.state], reason].filter(Boolean).join(' · ')}
                </dd>
              </div>
            </dl>
            {offer.state === 'open' ? (
              <form action={withdrawRentalOfferAction} className="lx-form">
                <input type="hidden" name="party_id" value={partyId} />
                <input type="hidden" name="offer_id" value={offer.offerId} />
                <input type="hidden" name="key" value={randomUUID()} />
                <p className="lx-hint">{text.withdrawHint}</p>
                <div className="lx-form__actions">
                  <button className="lx-button lx-button--secondary" type="submit">
                    {text.withdraw}
                  </button>
                </div>
              </form>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

export async function TitularRentalPage({ searchParams }: { readonly searchParams: Params }) {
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
          <Message kind="info" title={text.noParty} />
        ) : (
          <Section id="locacao-representacao" title={text.party}>
            <RecordList
              label={text.party}
              items={parties.map((party) => ({
                id: party.partyId,
                href: rentalPaths.startFor(party.partyId),
                title: text.partyLabel(party.documentType, party.maskedDocument),
              }))}
            />
          </Section>
        )}
      </Shell>
    );

  const data = await orUnavailable(() => readRentalStart(db, session, selected.partyId, homeId));
  if (data === 'unavailable') return <AuthUnavailable />;
  if (data === null) notFound();
  if (!data.open)
    return (
      <Shell title={text.title} lead={text.lead}>
        <Message kind="info" title={text.closed} />
      </Shell>
    );
  const offers = await orUnavailable(() => listRentalOffers(session, db, selected.partyId));
  if (offers === 'unavailable') return <AuthUnavailable />;
  const labels = new Map(data.holdings.map((holding) => [holding.secondHomeId, holding.label]));
  const owners = data.holdings.filter((holding) => holding.modality === 'owner');
  const coOwner = data.holdings.some((holding) => holding.modality === 'co_owner');
  return (
    <Shell title={text.title} lead={data.calendar?.home.label ?? text.lead}>
      <Flash searchParams={searchParams} />
      {parties.length > 1 ? (
        <p className="lx-body">
          <a className="lx-link" href={rentalPaths.start}>
            {text.party}
          </a>
        </p>
      ) : null}
      {data.calendar === null ? (
        <Section id="locacao-ofertas" title={text.offers}>
          <OfferList partyId={selected.partyId} offers={offers ?? []} labels={labels} />
        </Section>
      ) : null}
      <Section id="locacao-nova" title={text.offerNew}>
        <p className="lx-hint">{text.areaLead}</p>
        {data.calendar !== null ? (
          <>
            <p className="lx-body">
              <a className="lx-link" href={rentalPaths.startFor(selected.partyId)}>
                {text.backToHomes}
              </a>
            </p>
            <p className="lx-hint">{text.ownerHint}</p>
            <InventoryPeriodCalendar
              dates={data.calendar.dates}
              partyId={selected.partyId}
              secondHomeId={data.calendar.home.secondHomeId}
              maximumNights={MAX_PRL_NIGHTS}
              reviewPath={rentalPaths.review}
              labels={{ calendar: text.calendar, empty: text.noOwnerNights }}
            />
          </>
        ) : (
          <>
            {owners.length === 0 ? null : (
              <>
                <h3 className="lx-label">{text.ownerHomes}</h3>
                <RecordList
                  label={text.ownerHomes}
                  items={owners.map((holding) => ({
                    id: holding.holdingId,
                    title: holding.label,
                    href: rentalPaths.startFor(selected.partyId, holding.secondHomeId),
                  }))}
                />
              </>
            )}
            {coOwner ? (
              <>
                <h3 className="lx-label">{text.coOwnerBookings}</h3>
                <p className="lx-hint">{text.coOwnerHint}</p>
                {data.bookings.length === 0 ? (
                  <p className="lx-body">{text.noCoOwnerBookings}</p>
                ) : (
                  <RecordList
                    label={text.coOwnerBookings}
                    items={data.bookings.map((booking) => ({
                      id: booking.bookingId,
                      title: `${booking.label} · ${listRange(booking.checkin, booking.checkout)}`,
                      href: rentalPaths.reviewFor(
                        selected.partyId,
                        booking.secondHomeId,
                        booking.checkin,
                        booking.checkout,
                        booking.bookingId,
                      ),
                    }))}
                  />
                )}
              </>
            ) : null}
          </>
        )}
      </Section>
    </Shell>
  );
}

const reviewInput = z.strictObject({
  partyId: uuid,
  secondHomeId: uuid,
  checkin: date,
  checkout: date,
  bookingId: uuid.nullable(),
});

function validPeriod(checkin: string, checkout: string) {
  try {
    return rentalOfferDates({ checkin, checkout }).length;
  } catch (error) {
    if (error instanceof CommandRejection) return null;
    throw error;
  }
}

export async function TitularRentalReviewPage({ searchParams }: { readonly searchParams: Params }) {
  const session = await requireTitularSession();
  if (session === 'unavailable') return <AuthUnavailable />;
  const parsed = reviewInput.safeParse({
    partyId: param(searchParams.party),
    secondHomeId: param(searchParams.casa),
    checkin: param(searchParams.entrada),
    checkout: param(searchParams.saida),
    bookingId: param(searchParams.reserva),
  });
  if (!parsed.success) notFound();
  const input = parsed.data;
  const back = { href: rentalPaths.startFor(input.partyId), label: text.backToRental };
  const nights = validPeriod(input.checkin, input.checkout);
  if (nights === null)
    return (
      <Shell title={text.review} lead={text.lead} back={back}>
        <Message kind="error" title={text.refusals.invalid!} />
      </Shell>
    );
  const db = await orUnavailable(async () => getDatabase());
  if (db === 'unavailable') return <AuthUnavailable />;
  const review = await orUnavailable(() => readRentalReview(db, session, input));
  if (review === 'unavailable') return <AuthUnavailable />;
  if (review === null) notFound();
  if (!review.open)
    return (
      <Shell title={text.review} lead={text.lead} back={back}>
        <Message kind="info" title={text.closed} />
      </Shell>
    );
  const terms = await orUnavailable(() => rentalOfferTerms(db));
  if (terms === 'unavailable') return <AuthUnavailable />;
  const percent = terms.commission === null ? null : formatDiscountRate(terms.commission.rate);
  const { holding } = review;
  return (
    <Shell title={text.review} lead={holding.label} back={back}>
      <Section id="locacao-periodo" title={text.period}>
        <Facts
          rows={[
            [text.home, holding.label],
            ...(input.bookingId === null
              ? []
              : ([
                  [text.reviewBooking, <OpaqueId key="reserva" value={input.bookingId} />],
                ] as const)),
            [text.in, fullDate(input.checkin)],
            [text.out, fullDate(input.checkout)],
            [text.nights, String(nights)],
          ]}
        />
      </Section>
      <Section id="locacao-condicoes" title={text.terms}>
        {terms.policy === null || terms.commission === null || percent === null ? (
          <Message kind="info" title={text.termsMissing} />
        ) : (
          <>
            <p className="lx-hint">{text.termsLead}</p>
            <h3 className="lx-label">{text.commission}</h3>
            <p className="lx-body">{text.commissionValue(percent)}</p>
            <p className="lx-hint">{text.commissionHint}</p>
            <h3 className="lx-label">{text.policy}</h3>
            <PolicyTerms
              mechanism="rental_external"
              config={terms.policy.config}
              audience="member"
              headingLevel={4}
            />
            <RentalOfferForm
              idempotencyKey={randomUUID()}
              commissionId={terms.commission.parameterId}
              commissionLabel={text.commissionAccept(percent)}
              hidden={{
                party_id: input.partyId,
                second_home_id: input.secondHomeId,
                checkin: input.checkin,
                checkout: input.checkout,
                ...(input.bookingId === null ? {} : { booking_id: input.bookingId }),
                policy_id: terms.policy.policyId,
                commission_rate_parameter_id: terms.commission.parameterId,
              }}
            >
              <PolicyAcceptance
                policyId={terms.policy.policyId}
                since={fullDate(terms.policy.effectiveFrom.slice(0, 10))}
              />
            </RentalOfferForm>
          </>
        )}
      </Section>
    </Shell>
  );
}

/** Seção da Área do Titular: entrada da locação externa só com K9 ativa e alguma representação. */
export async function TitularRentalSection({ session }: { readonly session: VerifiedSession }) {
  const entry = await orUnavailable(async () => {
    const db = getDatabase();
    return (await rentalOpen(db)) ? luxplusParties(session, db) : [];
  });
  if (entry === 'unavailable' || entry.length === 0) return null;
  return (
    <section className="lx-page-section" aria-labelledby="titular-locacao">
      <h2 className="lx-display-s" id="titular-locacao">
        {text.title}
      </h2>
      <p className="lx-hint">{text.areaLead}</p>
      <p className="lx-body">
        <a className="lx-link" href={rentalPaths.start}>
          {text.area}
        </a>
      </p>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------------------------------------------

function AdminPage({
  session,
  children,
}: {
  readonly session: ExercisedAdminSession;
  readonly children: ReactNode;
}) {
  return (
    <AdminShell roles={session.roles} current="rentals">
      <div className="lx-container">{children}</div>
    </AdminShell>
  );
}

const periodValue = (checkin: string, checkout: string) =>
  adminText.periodValue(periodRange(checkin, checkout), nightsBetween(checkin, checkout));

/** `/admin/locacoes`: ofertas efetivas para confirmação (leitura auditada). */
export async function AdminRentalOffersPage() {
  const gate = await adminRoleGate('admin');
  if (gate.kind === 'blocked') return gate.page;
  const data = await orUnavailable(async () => {
    const db = getDatabase();
    return { open: await rentalOpen(db), offers: await readAdminRentalOffers(gate.session, db) };
  });
  if (data === 'unavailable') return <AuthUnavailable />;
  const { offers } = data;
  return (
    <AdminPage session={gate.session}>
      <PageHeader title={adminText.title} lead={adminText.lead} />
      <p className="lx-hint">{adminText.audit}</p>
      {data.open ? null : <Message kind="info" title={adminText.closedCapability} />}
      <Section id="locacoes-abertas" title={adminText.offers}>
        {offers.length === 0 ? (
          <div className="lx-empty">
            <p className="lx-body">{adminText.empty}</p>
          </div>
        ) : (
          <RecordList
            label={adminText.offers}
            items={offers.map((offer) => ({
              id: offer.offerId,
              href: rentalPaths.adminOffer(offer.offerId),
              title: `${offer.label} · ${adminText.modality[offer.modality]}`,
              attributes: [
                { label: adminText.period, value: periodValue(offer.checkin, offer.checkout) },
              ],
            }))}
          />
        )}
      </Section>
    </AdminPage>
  );
}

/** `/admin/locacoes/[offerId]`: confirmação da oferta efetiva ou o resultado gravado da confirmação. */
export async function AdminRentalOfferPage({
  offerId,
  searchParams,
}: {
  readonly offerId: string;
  readonly searchParams: Params;
}) {
  const id = uuid.safeParse(offerId).data;
  if (id === undefined) notFound();
  const gate = await adminRoleGate('admin');
  if (gate.kind === 'blocked') return gate.page;
  const offer = await orUnavailable(() => readAdminRentalOffer(gate.session, id));
  if (offer === 'unavailable') return <AuthUnavailable />;
  if (offer === null) notFound();
  const reason =
    offer.reason === null || offer.state === 'open'
      ? null
      : offer.reason === 'withdrawn'
        ? adminText.withdrawnByTitular
        : (text.reasons[offer.reason] ?? null);
  const result = offer.confirmation;
  return (
    <AdminPage session={gate.session}>
      <PageHeader
        title={`${offer.label} · ${adminText.modality[offer.modality]}`}
        lead={periodValue(offer.checkin, offer.checkout)}
        context={{ href: rentalPaths.admin, label: adminText.title }}
      />
      <p className="lx-hint">{adminText.audit}</p>
      {result !== null && param(searchParams.confirmada) === '1' ? (
        <Message kind="success" title={adminText.confirmed} live="status" />
      ) : null}
      <Facts
        rows={[
          [adminText.period, periodValue(offer.checkin, offer.checkout)],
          [adminText.state, [text.states[offer.state], reason].filter(Boolean).join(' · ')],
        ]}
      />
      {result !== null ? (
        <Section id="locacao-apuracao" title={adminText.result}>
          <Facts
            rows={[
              [adminText.booking, <OpaqueId key="reserva" value={result.bookingId} />],
              [adminText.channel, result.channel],
              [adminText.reference, result.externalReference],
              [adminText.gross, formatBrl(result.grossMinor)],
              [adminText.retained, formatBrl(result.retainedMinor)],
              [adminText.remittance, formatBrl(result.remittanceMinor)],
              [adminText.commission, formatBrl(result.commissionMinor)],
              [adminText.net, formatBrl(result.netMinor)],
              [adminText.closedRequests, adminText.closedRequestsValue(result.closedRequests)],
            ]}
          />
          <p className="lx-hint">{adminText.obligation}</p>
        </Section>
      ) : offer.state === 'open' ? (
        <Section id="locacao-confirmacao" title={adminText.confirmTitle}>
          <p className="lx-hint">{adminText.confirmLead}</p>
          <RentalConfirmForm
            idempotencyKey={randomUUID()}
            offerId={offer.offerId}
            secondHomeId={offer.secondHomeId}
          />
        </Section>
      ) : (
        <Message kind="info" title={adminText.notOpen} />
      )}
    </AdminPage>
  );
}
