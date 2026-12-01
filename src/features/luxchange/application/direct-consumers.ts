import type { OutboxConsumer } from '@/features/platform';
import type { DepositConsumerDependencies } from './deposit-consumers';
import { DIRECT_CONFIRMED, directConfirmedPayload } from './direct-events';

/** REQ-097, TECH-091. Only the recipient needs the committed booking and stay. */
export function buildDirectConsumer<Tx>({
  clock,
  notify,
}: Pick<DepositConsumerDependencies<Tx>, 'clock' | 'notify'>): OutboxConsumer<Tx> {
  return {
    name: 'luxchange_direct_notification',
    eventTypes: [DIRECT_CONFIRMED],
    async handle(event, tx) {
      const { party_id: recipientPartyId, ...stay } = directConfirmedPayload.parse(event.payload);
      await notify(tx, {
        eventId: event.id,
        recipientPartyId,
        kind: DIRECT_CONFIRMED,
        data: stay,
        at: clock.now(),
      });
    },
  };
}
