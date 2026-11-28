import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  readTitularBooking,
  readTitularBookingList,
} from '@/features/booking/presentation/own-use-lifecycle-read';
import { readWallet } from '@/features/credits/presentation/wallet-read';
import { readTitularOverview } from '@/features/identity';
import {
  issueTestToken,
  TEST_SESSION_COOKIE,
} from '@/features/identity/infrastructure/auth/test-auth-gateway';
import {
  readReceivedRequestDetail,
  readRequestDetail,
  readRequestList,
} from '@/features/luxchange/presentation/request-read';
import {
  createAcceptRequestRoute,
  createRejectRequestRoute,
} from '@/features/luxchange/presentation/request-routes';
import { luxchangePaths } from '@/features/luxchange/paths';
import { withRoute } from '@/features/platform';
import { captureLogger } from '../../support/capture-logger';
import { ownerDelegation, partyHarness, testProtector } from '../../support/party-fixtures';
import { addDays } from '../booking/booking-support';
import { activate, bookNow, deactivate } from '../booking/lifecycle-support';
import {
  creditsHarness,
  suspend,
  type CreditsHarness,
  type CreditTitular,
} from '../credits/credits-support';
import { activateMembership } from '../identity/membership-support';
import { depositRunner } from './luxchange-support';
import {
  newRequester,
  pricedNights,
  requestFixture,
  sendRequest,
  type RequestFixture,
} from './request-support';
import { fundRequestCredits } from './w22-support';

const session = ({ userId }: CreditTitular) => ({ userId, assurance: 'aal1' as const });
const origin = 'http://127.0.0.1:3100';
const clock = { now: () => new Date() };

describe('W22 E3-B — leituras da decisão Luxchange', () => {
  let c: CreditsHarness;
  let f: RequestFixture;
  const deps = () => ({ db: c.h.db });
  const pool = () => c.h.database.pool;

  beforeAll(async () => {
    c = await creditsHarness();
    f = await requestFixture(c);
    await activate(c.h, 'luxchange_deposit', 'own_use_booking', 'own_use_lifecycle');
  }, 240_000);
  afterAll(async () => c?.h.close());

  async function requestFor(holder: CreditTitular) {
    const requester = await newRequester(f);
    const nights = await pricedNights(f, [5_000n], holder.homeId);
    const lotId = await fundRequestCredits(f, requester, '500');
    const sent = await sendRequest(f, {
      requester,
      holder,
      nights,
      holds: [{ lotId, quantity: '500' }],
    });
    return { ...sent, requester };
  }

  function decide(action: 'accept' | 'reject', requestId: string, holder: CreditTitular) {
    const factory = action === 'accept' ? createAcceptRequestRoute : createRejectRequestRoute;
    const route = withRoute(
      factory({
        database: () => c.h.db,
        clock,
        source: { AUTH_MODE: 'test', COMMAND_MAX_ATTEMPTS: '3', COMMAND_LOCK_TIMEOUT_MS: '5000' },
        // Keep the refund as committed, before the W19 task runs.
        afterResponse: () => undefined,
        afterCommit: () => undefined,
      }),
      captureLogger().logger,
    );
    return route(
      new Request(`${origin}${luxchangePaths.requestDecision(requestId, action)}`, {
        method: 'POST',
        headers: {
          host: '127.0.0.1:3100',
          origin,
          'content-type': 'application/json',
          'idempotency-key': randomUUID(),
          cookie: `${TEST_SESSION_COOKIE}=${issueTestToken(holder.userId, 'aal1', clock)}`,
        },
        body: JSON.stringify(
          action === 'accept'
            ? { party_id: holder.partyId, expected_credits: '500' }
            : { party_id: holder.partyId },
        ),
      }),
    );
  }

  it('[REQ-061][TECH-052] Recebidas identifica a party de cada Request e revogação retira lista e detalhe', async () => {
    const secondHolder = await newRequester(f);
    const mine = await requestFor(f.holder);
    const second = await requestFor(secondHolder);
    const representative = { ...f.holder, userId: randomUUID() };
    await pool().query('INSERT INTO auth.users(id) VALUES ($1)', [representative.userId]);
    const firstDelegation = await ownerDelegation(pool(), {
      partyId: f.holder.partyId,
      userId: representative.userId,
    });
    const secondDelegation = await ownerDelegation(pool(), {
      partyId: secondHolder.partyId,
      userId: representative.userId,
    });
    const list = await readRequestList(session(representative), deps());
    expect(list.received).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          requestId: mine.requestId,
          holderPartyId: f.holder.partyId,
          holderCredits: '500',
          creditValidityMonths: 18,
          creditExpiresAt: null,
        }),
        expect.objectContaining({
          requestId: second.requestId,
          holderPartyId: secondHolder.partyId,
        }),
      ]),
    );
    const review = await readReceivedRequestDetail(session(representative), mine.requestId, deps());
    expect(review).toMatchObject({
      holderPartyId: f.holder.partyId,
      state: 'pending',
      modality: 'owner',
      canAccept: true,
      policy: { cancellation: expect.any(Array) },
    });
    const publicReview = JSON.stringify(review);
    expect(publicReview).not.toMatch(
      /requesterPartyId|complementCredits|feeAmountMinor|paymentId|refundId/,
    );
    expect(publicReview).not.toContain(mine.requester.partyId);
    expect(await readRequestDetail(session(representative), mine.requestId, deps())).toBeNull();
    expect(
      await readReceivedRequestDetail(session(secondHolder), mine.requestId, deps()),
    ).toBeNull();
    expect(await readReceivedRequestDetail(session(secondHolder), randomUUID(), deps())).toBeNull();
    const parties = partyHarness(c.h.db, clock);
    for (const delegation of [firstDelegation, secondDelegation])
      await parties.ok(
        parties.handlers.revokePartyDelegation,
        {
          party_delegation_id: delegation,
          revocation_basis: 'Representação encerrada no teste',
        },
        {
          actor: { kind: 'user', userId: c.admin.userId, role: 'admin', actingPartyId: null },
        },
      );
    expect(
      await readReceivedRequestDetail(session(representative), mine.requestId, deps()),
    ).toBeNull();
    expect((await readRequestList(session(representative), deps())).received).toEqual([]);
    expect((await decide('accept', mine.requestId, f.holder)).status).toBe(201);
    expect(
      (await readRequestDetail(session(mine.requester), mine.requestId, deps()))?.acceptance,
    ).toMatchObject({
      guaranteeConsumed: '500',
      complementConsumed: '0',
      excess: null,
    });
  });

  it('[REQ-060][REQ-064][PD-012] aceite expõe reserva e efeitos da própria party, com cessões e origens na Carteira', async () => {
    async function coOwner(): Promise<CreditTitular> {
      const scenario = await c.h.coOwnerScenario();
      const member = { ...scenario.titulares[0]!, homeId: scenario.homeId };
      await activateMembership(c.h.database.appUrl, c.admin, member.partyId);
      return member;
    }
    const holder = await coOwner();
    const requester = await coOwner();
    const nights = await pricedNights(f, [5_000n], holder.homeId);
    const offered = await pricedNights(f, [3_000n, 3_000n], requester.homeId);
    const book = (member: CreditTitular, dates: readonly string[]) =>
      bookNow(c.h, member, member.homeId, dates[0]!, addDays(dates.at(-1)!, 1));
    const holderBookingId = await book(holder, nights);
    const offeredBookingId = await book(requester, offered);
    const { requestId } = await sendRequest(f, {
      requester,
      holder,
      nights,
      holderBookingId,
      holds: [],
      complement: [
        {
          kind: 'co_owner_booking',
          homeId: requester.homeId,
          holdingId: requester.holdingId,
          nights: offered,
          bookingId: offeredBookingId,
        },
      ],
    });
    expect(await readReceivedRequestDetail(session(holder), requestId, deps())).toMatchObject({
      modality: 'co_owner',
      canAccept: true,
    });
    const response = await decide('accept', requestId, holder);
    expect(response.status).toBe(201);
    const receipt = (await response.json()) as { booking_id: string };
    const result = await readRequestDetail(session(requester), requestId, deps());
    expect(result).toMatchObject({
      state: 'accepted',
      reason: null,
      refundState: null,
      acceptance: {
        bookingId: receipt.booking_id,
        bookingState: 'confirmed',
        guaranteeConsumed: '0',
        complementConsumed: '500',
        totalConsumed: '500',
        feeAmountMinor: expect.any(String),
        excess: { originated: '100', available: '100', expiresAt: expect.any(String) },
      },
    });
    expect((await readRequestList(session(requester), deps())).sent).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ requestId, state: 'accepted', reason: null }),
      ]),
    );
    expect(JSON.stringify(result)).not.toContain(holder.partyId);
    expect(await readRequestDetail(session(holder), requestId, deps())).toBeNull();
    expect(await readReceivedRequestDetail(session(requester), requestId, deps())).toBeNull();
    expect(await readReceivedRequestDetail(session(holder), requestId, deps())).toMatchObject({
      state: 'accepted',
      holderCredits: '500',
      creditExpiresAt: expect.any(String),
      canAccept: false,
    });
    expect(
      await readTitularBooking(requester.userId, receipt.booking_id, new Date(), c.h.db),
    ).toBeNull();
    expect(
      (await readTitularBookingList(requester.userId, new Date(), c.h.db)).map((b) => b.id),
    ).not.toContain(receipt.booking_id);
    expect(
      await readTitularBooking(requester.userId, offeredBookingId, new Date(), c.h.db),
    ).toMatchObject({
      display: 'ceded',
      depositOperationId: null,
      requestCession: { requestId, audience: 'requester' },
    });
    expect(
      await readTitularBooking(holder.userId, holderBookingId, new Date(), c.h.db),
    ).toMatchObject({
      display: 'ceded',
      depositOperationId: null,
      requestCession: { requestId, audience: 'holder' },
    });
    for (const [actor, origin] of [
      [holder, 'requested_capacity'],
      [requester, 'complement'],
    ] as const) {
      const wallet = await readWallet(
        session(actor),
        { partyId: actor.partyId, page: 1, movement: null },
        {
          ...deps(),
          // The booking fixture stores synthetic ciphertext. Keep the overview and the wallet under their real RLS.
          overview: (viewer, options) =>
            readTitularOverview(viewer, {
              ...options,
              protector: {
                ...testProtector(),
                reveal: () => ({ type: 'cpf', value: '00000000000' }),
              },
            }),
        },
      );
      expect(
        wallet?.lots.find((lot) => lot.originCommand === 'accept_request')?.requestOrigin,
      ).toBe(origin);
    }
    await suspend(c, requester.partyId);
    expect(
      (await readRequestDetail(session(requester), requestId, deps()))?.acceptance?.excess,
    ).toMatchObject({
      originated: '100',
      available: '0',
      membershipBlocked: '100',
    });
    const depositDates = await pricedNights(f, [5_000n], holder.homeId);
    const depositBooking = await book(holder, depositDates);
    const deposit = await depositRunner(
      f,
      holder,
    )({
      second_home_id: holder.homeId,
      nights: depositDates,
      expected_night_credits: ['500'],
      expected_credits: '500',
      expected_validity_months: 18,
    });
    expect(deposit).toMatchObject({ status: 'committed' });
    expect(
      await readTitularBooking(holder.userId, depositBooking, new Date(), c.h.db),
    ).toMatchObject({
      display: 'ceded',
      requestCession: null,
      depositOperationId: deposit.operationId,
    });
  });

  it('[REQ-061][REQ-096] recusa sem Membership mantém estorno pendente no resultado do solicitante', async () => {
    const holder = await newRequester(f);
    const requester = await newRequester(f);
    const nights = await pricedNights(f, [5_000n], holder.homeId);
    const lotId = await fundRequestCredits(f, requester, '500');
    const { requestId } = await sendRequest(f, {
      requester,
      holder,
      nights,
      holds: [{ lotId, quantity: '500' }],
    });
    await suspend(c, holder.partyId);
    await deactivate(c.h, 'credits', 'payments', 'luxchange_deposit', 'luxchange_exchange');
    try {
      expect(await readReceivedRequestDetail(session(holder), requestId, deps())).toMatchObject({
        state: 'pending',
        canAccept: false,
      });
      expect((await decide('reject', requestId, holder)).status).toBe(200);
      expect(await readReceivedRequestDetail(session(holder), requestId, deps())).toMatchObject({
        state: 'declined',
        creditExpiresAt: null,
        canAccept: false,
      });
      expect(await readRequestDetail(session(requester), requestId, deps())).toMatchObject({
        state: 'declined',
        reason: 'declined',
        refundState: 'pending',
        acceptance: null,
      });
    } finally {
      await activate(c.h, 'credits', 'payments', 'luxchange_deposit', 'luxchange_exchange');
    }
  });
});
