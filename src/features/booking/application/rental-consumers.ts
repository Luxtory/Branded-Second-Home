import { z } from 'zod';
import type { OutboxConsumer } from '@/features/platform';
import { RENTAL_CONFIRMED } from './confirm-rental';
import type { OwnUseConsumerDependencies } from './own-use-consumers';

/** Payload do evento (AsyncAPI `BookingRentalConfirmedPayload`), gravado no COMMIT de `confirm_rental`. */
const confirmed = z.strictObject({
  booking_id: z.uuid(),
  offer_id: z.uuid(),
  offerer_party_id: z.uuid(),
  second_home_id: z.uuid(),
  checkin: z.iso.date(),
  checkout: z.iso.date(),
});

/** Dados do aviso na central: oferta, Second Home e período — nenhum valor, canal, referência ou dado do locatário. */
export const rentalConfirmationNotice = z.strictObject({
  offer_id: z.uuid(),
  second_home_id: z.uuid(),
  checkin: z.iso.date(),
  checkout: z.iso.date(),
});

/**
 * Notificação da locação externa confirmada (W25/E3; REQ-041, REQ-097, TECH-091) à party ofertante fixada no evento. O
 * evento só existe depois do COMMIT da confirmação; a deduplicação é a da central (`event_id`, party, tipo) e o recibo do
 * consumidor. As Requests encerradas pela mesma confirmação notificam pelo consumidor existente do luxchange.
 */
export function buildRentalConsumer<Tx>({
  clock,
  notify,
}: OwnUseConsumerDependencies<Tx>): OutboxConsumer<Tx> {
  return {
    name: 'booking_rental_notification',
    eventTypes: [RENTAL_CONFIRMED],
    async handle(event, tx) {
      const payload = confirmed.parse(event.payload);
      await notify(tx, {
        eventId: event.id,
        recipientPartyId: payload.offerer_party_id,
        kind: RENTAL_CONFIRMED,
        data: rentalConfirmationNotice.parse({
          offer_id: payload.offer_id,
          second_home_id: payload.second_home_id,
          checkin: payload.checkin,
          checkout: payload.checkout,
        }),
        at: clock.now(),
      });
    },
  };
}
