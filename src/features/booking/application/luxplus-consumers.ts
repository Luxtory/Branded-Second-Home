import { z } from 'zod';
import type { OutboxConsumer } from '@/features/platform';
import { LUXPLUS_CONFIRMED } from './buy-luxplus';
import type { OwnUseConsumerDependencies } from './own-use-consumers';

/** Payload do evento (AsyncAPI `BookingLuxplusConfirmedPayload`), gravado no COMMIT de `buy_luxplus`. */
const confirmed = z.strictObject({
  booking_id: z.uuid(),
  party_id: z.uuid(),
  second_home_id: z.uuid(),
  checkin: z.iso.date(),
  checkout: z.iso.date(),
});

/** Dados do aviso na central: reserva, Second Home e período — nenhum valor, pagamento ou dado pessoal. */
export const luxplusConfirmationNotice = z.strictObject({
  booking_id: z.uuid(),
  second_home_id: z.uuid(),
  checkin: z.iso.date(),
  checkout: z.iso.date(),
});

/**
 * Notificação da compra Luxplus confirmada (W24/E3; REQ-097, TECH-091) à party compradora fixada no evento — também
 * sem holding no destino. Só existe evento depois do COMMIT; a deduplicação é a da central (`event_id`, party, tipo).
 */
export function buildLuxplusConsumer<Tx>({
  clock,
  notify,
}: OwnUseConsumerDependencies<Tx>): OutboxConsumer<Tx> {
  return {
    name: 'booking_luxplus_notification',
    eventTypes: [LUXPLUS_CONFIRMED],
    async handle(event, tx) {
      const { party_id: recipientPartyId, ...stay } = confirmed.parse(event.payload);
      await notify(tx, {
        eventId: event.id,
        recipientPartyId,
        kind: LUXPLUS_CONFIRMED,
        data: luxplusConfirmationNotice.parse(stay),
        at: clock.now(),
      });
    },
  };
}
