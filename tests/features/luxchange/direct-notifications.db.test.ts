import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { notificationCopy } from '@/features/booking/presentation/own-use-notification-copy';
import { createLuxchangeConsumers } from '@/features/luxchange/jobs';
import { productionDirectFlow } from '@/features/luxchange/presentation/direct-production';
import { systemClock, withUserRead } from '@/features/platform';
import { ConsumerRegistry } from '@/features/platform/application/outbox/consumers';
import { dispatchOutbox } from '@/features/platform/application/outbox/dispatcher';
import { createPostgresOutboxStore } from '@/features/platform/infrastructure/outbox/postgres-outbox-store';
import { addDays } from '../booking/booking-support';
import { activate } from '../booking/lifecycle-support';
import { creditsHarness, originate } from '../credits/credits-support';
import { inventoryNights, publishDirectPolicy } from './direct-support';
import { newRequester, requestFixture } from './request-support';

it('[REQ-065][REQ-097][TECH-091] entrega uma confirmação Direct à party da reserva após o commit', async () => {
  const credits = await creditsHarness();
  try {
    const { db, log } = credits.h;
    const fixture = await requestFixture(credits);
    await activate(credits.h, 'luxchange_deposit');
    await publishDirectPolicy(fixture);
    const member = await newRequester(fixture);
    await originate(credits, '100', { titular: member });
    const [night] = await inventoryNights(fixture, [1000n]);
    const checkout = addDays(night!, 1);
    const flow = productionDirectFlow(
      db,
      { userId: member.userId, assurance: 'aal1' },
      {
        gateway: fixture.gateway,
        log,
        source: { COMMAND_MAX_ATTEMPTS: '3', COMMAND_LOCK_TIMEOUT_MS: '10000' },
        afterCommit: () => undefined,
        afterResponse: () => undefined,
      },
    );
    const input = {
      party_id: member.partyId,
      review: await flow.quote(member.userId, {
        party_id: member.partyId,
        second_home_id: fixture.holder.homeId,
        checkin: night!,
        checkout,
      }),
    };
    const key = randomUUID();
    const notices = (userId: string) =>
      withUserRead(db, { sub: userId, role: 'authenticated' }, (tx) =>
        tx
          .selectFrom('app.notification')
          .select(['kind', 'data'])
          .where('kind', '=', 'luxchange.direct_confirmed')
          .execute(),
      );
    const dispatch = () =>
      dispatchOutbox({
        store: createPostgresOutboxStore(db),
        consumers: new ConsumerRegistry(createLuxchangeConsumers()),
        clock: systemClock,
        batchSize: 75,
        log,
      });

    expect(await flow.pay(member.userId, key, input)).toMatchObject({
      state: 'awaiting_confirmation',
    });
    expect((await dispatch()).failed).toBe(0);
    expect(await notices(member.userId)).toEqual([]);

    const result = await flow.confirm(member.userId, key, input, randomUUID());
    expect(result.state).toBe('confirmed');
    if (result.state !== 'confirmed') throw new Error('Expected a committed Direct booking');

    expect((await dispatch()).failed).toBe(0);
    expect(await flow.confirm(member.userId, key, input, randomUUID())).toEqual(result);
    expect((await dispatch()).failed).toBe(0);
    const memberNotices = await notices(member.userId);
    expect(memberNotices).toEqual([
      {
        kind: 'luxchange.direct_confirmed',
        data: {
          booking_id: result.booking_id,
          second_home_id: fixture.holder.homeId,
          checkin: night,
          checkout,
        },
      },
    ]);
    expect(await notices(fixture.holder.userId)).toEqual([]);
    const [notice] = memberNotices;
    expect(
      notificationCopy(notice!.kind, notice!.data as Record<string, unknown>, {
        date: (civil) => civil.split('-').reverse().join('/'),
        instant: () => '',
      }),
    ).toEqual({
      title: 'Reserva Luxchange Direct confirmada',
      what: `Entrada em ${night!.split('-').reverse().join('/')}. Saída em ${checkout.split('-').reverse().join('/')}.`,
      extra: [],
    });
  } finally {
    await credits.h.close();
  }
}, 120_000);
