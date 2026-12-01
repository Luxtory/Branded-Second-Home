import { z } from 'zod';

export const DIRECT_CONFIRMED = 'luxchange.direct_confirmed';

export const directConfirmationNotice = z.strictObject({
  booking_id: z.uuid(),
  second_home_id: z.uuid(),
  checkin: z.iso.date(),
  checkout: z.iso.date(),
});

export const directConfirmedPayload = directConfirmationNotice.extend({
  party_id: z.uuid(),
});
