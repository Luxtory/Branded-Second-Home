import { sql } from 'kysely';
import {
  getDatabase,
  withUserThenServerRead,
  type Database,
  type DatabaseTransaction,
} from '@/features/platform';
import {
  bookingSection,
  displayState,
  type BookingSection,
  type DisplayState,
} from '../application/own-use-booking-sections';
import {
  cancellationPreview,
  type CancellationPreview,
  type PreviewBalance,
  type PreviewNight,
  type UseRightBucket,
} from '../application/own-use-cancellation-preview';
import {
  microsFromMillis,
  type BookingState,
  type CancellationClass,
  type ExceptionType,
  type Modality,
  type TransitionKind,
} from '../domain/own-use-lifecycle';

/**
 * Leituras do ciclo da reserva na Área do Titular (W13 E4b; W23 E3; W24 E3; TECH-052). A RLS de `booking` prova o
 * acesso pela holding do uso próprio ou pela party do Direct ou do Luxplus. No mesmo instantâneo, o servidor completa os
 * campos da tela, inclusive o nome da Second Home quando a party compradora não tem holding no destino.
 */
const LIFECYCLE_CAPABILITY = 'own_use_lifecycle';
const TITULAR_BOOKING_CHANNELS = ['own_use', 'luxchange_direct', 'luxplus'] as const;
const micros = (column: string) =>
  sql<string>`(extract(epoch FROM ${sql.ref(column)}) * 1000000)::bigint::text`;

export interface TitularBookingItem {
  readonly id: string;
  readonly label: string;
  readonly timezone: string;
  readonly modality: Modality;
  readonly channel: string;
  readonly state: BookingState;
  readonly display: DisplayState;
  readonly section: BookingSection;
  readonly checkinDate: string;
  readonly checkoutDate: string;
  readonly confirmedAt: Date;
}

export interface TitularBookingDetail extends TitularBookingItem {
  readonly secondHomeId: string;
  /** Party da holding de uso próprio ou da reserva Direct. */
  readonly partyId: string;
  readonly exception: {
    readonly type: ExceptionType;
    readonly reason: string | null;
    readonly openedAt: Date;
  } | null;
  readonly cancellationClass: CancellationClass | null;
  readonly cancelledAt: Date | null;
  /** Operação do depósito Luxchange que cedeu a reserva (W20); `null` fora da cessão. */
  readonly depositOperationId: string | null;
  readonly requestCession: {
    readonly requestId: string;
    readonly audience: 'holder' | 'requester';
  } | null;
  /** Noites liberadas pelo fechamento (cancelamento, no-show ou invalidação); 0 enquanto ativa. */
  readonly releasedNights: number;
  readonly nights: readonly PreviewNight[];
  readonly balances: readonly PreviewBalance[];
  readonly lifecycleOpen: boolean;
  /** W24: compra Luxplus apurada (settlement e snapshot da operação que abriu a reserva); `null` nos outros canais. */
  readonly luxplus: LuxplusPurchase | null;
}

export interface LuxplusPurchase {
  /** Valor efetivamente pago (settlement `luxplus`), em centavos. */
  readonly paidMinor: string;
  /** PRL do período nas versões do snapshot. */
  readonly prlTotalMinor: string;
  /** Desconto do snapshot, canônico em `[0, 1)`. */
  readonly discountRate: string;
  readonly discountMinor: string;
}

export interface TitularCancellation {
  readonly booking: TitularBookingDetail;
  readonly preview: CancellationPreview;
}

const modalityOf = (modality: string): Modality => (modality === 'owner' ? 'owner' : 'co_owner');
const bucketOf = (season: string, leap: boolean): UseRightBucket =>
  leap ? 'leap' : season === 'alta' ? 'alta' : 'media';

/** O acesso à reserva Direct independe da visibilidade da Second Home na RLS de holdings. */
async function visibleBookingIds(tx: DatabaseTransaction, bookingId?: string) {
  const bookings = tx
    .selectFrom('app.booking')
    .select('id')
    .where('channel', 'in', TITULAR_BOOKING_CHANNELS);
  const rows = await (
    bookingId === undefined ? bookings : bookings.where('id', '=', bookingId)
  ).execute();
  return rows.map(({ id }) => id);
}

/** Fatos de calendário e catálogo somente para os IDs provados no mesmo instantâneo. */
async function authorizedBookings(tx: DatabaseTransaction, ids: readonly string[]) {
  return tx
    .selectFrom('app.booking as b')
    .innerJoin('app.second_home as s', 's.id', 'b.second_home_id')
    .innerJoin('app.acquisition as a', 'a.second_home_id', 'b.second_home_id')
    .select([
      'b.id',
      's.label',
      's.timezone',
      'a.modality',
      'b.channel',
      'b.state',
      sql<string>`b.checkin_date::text`.as('checkinDate'),
      sql<string>`b.checkout_date::text`.as('checkoutDate'),
      'b.confirmed_at as confirmedAt',
    ])
    .where('b.id', 'in', ids)
    .orderBy('b.checkin_date', 'desc')
    .execute();
}

async function serverFacts(tx: DatabaseTransaction, ids: readonly string[]) {
  if (ids.length === 0) return new Map<string, ServerFacts>();
  const [rows, exceptions] = await Promise.all([
    tx
      .selectFrom('app.booking as b')
      .innerJoin('app.second_home_date as d', (join) =>
        join
          .onRef('d.second_home_id', '=', 'b.second_home_id')
          .onRef('d.stay_date', '=', 'b.checkin_date'),
      )
      .leftJoin('app.booking_state_transition as t', 't.id', 'b.last_transition_id')
      .select([
        'b.id',
        'b.cancellation_class',
        'd.checkin_at',
        't.kind as last_kind',
        't.operation_id as last_operation',
      ])
      .where('b.id', 'in', ids)
      .execute(),
    openExceptions(tx, ids),
  ]);
  return new Map(
    rows.map((row) => [
      row.id,
      {
        cancellationClass: (row.cancellation_class as CancellationClass | null) ?? null,
        lastKind: (row.last_kind as TransitionKind | null) ?? null,
        lastOperationId: row.last_operation ?? null,
        firstCheckinAt: new Date(row.checkin_at),
        exception: exceptions.get(row.id) ?? null,
      },
    ]),
  );
}

interface ServerFacts {
  readonly cancellationClass: CancellationClass | null;
  readonly lastKind: TransitionKind | null;
  readonly lastOperationId: string | null;
  readonly firstCheckinAt: Date;
  readonly exception: TitularBookingDetail['exception'];
}

/** A única exceção aberta de cada reserva (ADR-0027 §2) — tipo, motivo e abertura; nunca a referência do incidente. */
async function openExceptions(tx: DatabaseTransaction, ids: readonly string[]) {
  const rows = await tx
    .selectFrom('app.booking_exception as x')
    .select(['x.booking_id', 'x.exception_type', 'x.reason', 'x.opened_at'])
    .where('x.booking_id', 'in', ids)
    .where(
      sql<boolean>`NOT EXISTS (SELECT 1 FROM app.booking_exception_resolution r WHERE r.exception_id = x.id)`,
    )
    .execute();
  return new Map(
    rows.map((row) => [
      row.booking_id,
      {
        type: row.exception_type as ExceptionType,
        reason: row.reason,
        openedAt: new Date(row.opened_at),
      },
    ]),
  );
}

function item(
  row: Awaited<ReturnType<typeof authorizedBookings>>[number],
  facts: ServerFacts,
  now: Date,
): TitularBookingItem {
  const state = row.state as BookingState;
  return {
    id: row.id,
    label: row.label,
    timezone: row.timezone,
    modality: modalityOf(row.modality),
    channel: row.channel,
    state,
    display: displayState(state, {
      exceptionType: facts.exception?.type ?? null,
      cancellationClass: facts.cancellationClass,
      lastKind: facts.lastKind,
    }),
    section: bookingSection(state, facts.firstCheckinAt, now),
    checkinDate: row.checkinDate,
    checkoutDate: row.checkoutDate,
    confirmedAt: new Date(row.confirmedAt),
  };
}

/** `/titular/reservas`: as reservas visíveis, com seção e situação gravada. */
export async function readTitularBookingList(
  userId: string,
  now: Date = new Date(),
  db: Database = getDatabase(),
): Promise<readonly TitularBookingItem[]> {
  const result = await withUserThenServerRead(
    db,
    { sub: userId, role: 'authenticated' },
    (tx) => visibleBookingIds(tx),
    async (tx, ids) => {
      if (ids.length === 0) return [];
      const [rows, facts] = await Promise.all([authorizedBookings(tx, ids), serverFacts(tx, ids)]);
      return rows.flatMap((row) => {
        const fact = facts.get(row.id);
        return fact === undefined ? [] : [item(row, fact, now)];
      });
    },
  );
  return result ?? [];
}

/** Detalhe: reserva provada pela RLS; o resto no servidor, no mesmo instantâneo. Outra reserva → `null` (404). */
export async function readTitularBooking(
  userId: string,
  bookingId: string,
  now: Date = new Date(),
  db: Database = getDatabase(),
): Promise<TitularBookingDetail | null> {
  return withUserThenServerRead(
    db,
    { sub: userId, role: 'authenticated' },
    async (tx) => (await visibleBookingIds(tx, bookingId))[0] ?? null,
    async (tx, id) => {
      const [row] = await authorizedBookings(tx, [id]);
      return row === undefined ? null : detail(tx, row, now);
    },
  );
}

/** Resolve links only for the party and own-use booking already authorized by RLS. */
async function cessionSource(
  tx: DatabaseTransaction,
  operationId: string,
  bookingId: string,
  partyId: string,
) {
  const { rows } = await sql<{
    command: string;
    request_id: string | null;
    audience: 'holder' | 'requester' | null;
  }>`
    SELECT o.command, r.id AS request_id,
           CASE WHEN r.id IS NULL THEN NULL
                WHEN r.requester_party_id = ${partyId}::uuid THEN 'requester' ELSE 'holder' END AS audience
      FROM app.operation o
      LEFT JOIN app.luxchange_request r ON r.closed_by_operation = o.id AND r.state = 'accepted'
        AND ((r.requester_party_id = ${partyId}::uuid AND EXISTS (
               SELECT 1 FROM app.luxchange_request_complement_unit u
                WHERE u.request_id = r.id AND u.booking_id = ${bookingId}::uuid))
             OR (r.holder_party_id = ${partyId}::uuid AND EXISTS (
               SELECT 1 FROM app.luxchange_request_night n
                WHERE n.request_id = r.id AND n.booking_id = ${bookingId}::uuid)))
     WHERE o.id = ${operationId}::uuid`.execute(tx);
  return rows[0];
}

/** Fatos da compra Luxplus só para a reserva já provada pela RLS: settlement e versões do snapshot da mesma operação. */
async function luxplusPurchase(
  tx: DatabaseTransaction,
  bookingId: string,
): Promise<LuxplusPurchase | null> {
  const { rows } = await sql<{ paid: string; prl_total: string | null; rate: string | null }>`
    SELECT s.amount_minor::text AS paid,
           (SELECT sum(p.amount_minor)::text FROM app.economic_snapshot_night n
              JOIN app.prl p ON p.id = n.prl_id WHERE n.operation_id = b.opened_by_operation) AS prl_total,
           (SELECT v.value FROM app.economic_snapshot_parameter sp
              JOIN app.parameter v ON v.id = sp.parameter_id
             WHERE sp.operation_id = b.opened_by_operation
               AND sp.parameter_key = 'luxplus_discount_rate') AS rate
      FROM app.booking b
      JOIN app.settlement s ON s.operation_id = b.opened_by_operation AND s.kind = 'luxplus'
     WHERE b.id = ${bookingId}::uuid AND b.channel = 'luxplus'`.execute(tx);
  const row = rows[0];
  if (row?.prl_total == null || row.rate === null) return null;
  return {
    paidMinor: row.paid,
    prlTotalMinor: row.prl_total,
    discountRate: row.rate,
    discountMinor: (BigInt(row.prl_total) - BigInt(row.paid)).toString(),
  };
}

async function detail(
  tx: DatabaseTransaction,
  row: Awaited<ReturnType<typeof authorizedBookings>>[number],
  now: Date,
): Promise<TitularBookingDetail> {
  const booking = await tx
    .selectFrom('app.booking as b')
    .leftJoin('app.holding as h', 'h.id', 'b.holding_id')
    .select([
      'b.second_home_id',
      'b.stake_id',
      'b.last_transition_id',
      'b.cancellation_class',
      sql<string>`coalesce(b.party_id, h.party_id)`.as('party_id'),
    ])
    .where('b.id', '=', row.id)
    .executeTakeFirstOrThrow();
  const [facts, nights, balances, cancelledAt, activation, released, luxplus] = await Promise.all([
    serverFacts(tx, [row.id]),
    tx
      .selectFrom('app.second_home_date')
      .select([
        sql<string>`stay_date::text`.as('stay_date'),
        'season',
        'is_leap_day',
        'exercise_year',
        micros('checkin_at').as('checkin_us'),
      ])
      .where('second_home_id', '=', booking.second_home_id)
      .where(
        sql<boolean>`stay_date >= ${row.checkinDate}::date AND stay_date < ${row.checkoutDate}::date`,
      )
      .orderBy('stay_date')
      .execute(),
    booking.stake_id === null
      ? Promise.resolve([])
      : tx
          .selectFrom('app.use_right_balance')
          .select(['exercise_year', 'bucket', 'granted', 'remaining'])
          .where('stake_id', '=', booking.stake_id)
          .execute(),
    row.state === 'cancelled' && booking.last_transition_id !== null
      ? tx
          .selectFrom('app.booking_state_transition')
          .select('recorded_at')
          .where('id', '=', booking.last_transition_id)
          .executeTakeFirst()
      : Promise.resolve(undefined),
    tx
      .selectFrom('app.capability_activation')
      .select('capability')
      .where('capability', '=', LIFECYCLE_CAPABILITY)
      .executeTakeFirst(),
    tx
      .selectFrom('app.date_occupancy')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('booking_id', '=', row.id)
      .where('released_at', 'is not', null)
      .executeTakeFirstOrThrow(),
    row.channel === 'luxplus' ? luxplusPurchase(tx, row.id) : Promise.resolve(null),
  ]);
  const fact = facts.get(row.id)!;
  const cession =
    fact.lastKind === 'cession' && fact.lastOperationId !== null
      ? await cessionSource(tx, fact.lastOperationId, row.id, booking.party_id)
      : undefined;
  return {
    ...item(row, fact, now),
    secondHomeId: booking.second_home_id,
    partyId: booking.party_id,
    exception: fact.exception,
    cancellationClass: fact.cancellationClass,
    cancelledAt: cancelledAt === undefined ? null : new Date(cancelledAt.recorded_at),
    depositOperationId: cession?.command === 'deposit_capacity' ? fact.lastOperationId : null,
    requestCession:
      cession?.command === 'accept_request' &&
      cession.request_id !== null &&
      cession.audience !== null
        ? { requestId: cession.request_id, audience: cession.audience }
        : null,
    releasedNights: Number(released.n),
    nights: nights.map((night) => ({
      stayDate: night.stay_date,
      checkinAt: BigInt(night.checkin_us),
      bucket: bucketOf(night.season, night.is_leap_day === true),
      // Owner: noite sem exercício do Direito de Uso (categoria e exercício só valem no Co-Owner).
      exerciseYear: night.exercise_year ?? 0,
    })),
    balances: balances.map((balance) => ({
      bucket: balance.bucket as UseRightBucket,
      exerciseYear: balance.exercise_year,
      granted: Number(balance.granted),
      remaining: Number(balance.remaining),
    })),
    lifecycleOpen: row.channel === 'own_use' && activation !== undefined,
    luxplus,
  };
}

/** `/titular/reservas/[id]/cancelamento`: o detalhe e a prévia no instante do servidor (mesma regra do command). */
export async function readTitularCancellation(
  userId: string,
  bookingId: string,
  now: Date = new Date(),
  db: Database = getDatabase(),
): Promise<TitularCancellation | null> {
  const booking = await readTitularBooking(userId, bookingId, now, db);
  if (booking?.channel !== 'own_use') return null;
  return {
    booking,
    preview: cancellationPreview({
      modality: booking.modality,
      state: booking.state,
      exceptionType: booking.exception?.type ?? null,
      nights: booking.nights,
      balances: booking.balances,
      lifecycleOpen: booking.lifecycleOpen,
      at: microsFromMillis(now.getTime()),
    }),
  };
}
