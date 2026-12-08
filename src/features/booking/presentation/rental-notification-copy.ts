import { RENTAL_CONFIRMED } from '../application/confirm-rental';
import { rentalConfirmationNotice } from '../application/rental-consumers';
import { rentalNotificationMessages as text } from './i18n/rental-pt-br';

/** Texto do aviso da locação externa confirmada (W25/E3); `null` para outro tipo ou dados desconhecidos. */
export function rentalNotificationCopy(
  kind: string,
  data: Readonly<Record<string, unknown>>,
  format: { readonly date: (civil: string) => string },
) {
  if (kind !== RENTAL_CONFIRMED) return null;
  const stay = rentalConfirmationNotice.safeParse(data);
  if (!stay.success) return null;
  return {
    title: text.title,
    what: text.stay(format.date(stay.data.checkin), format.date(stay.data.checkout)),
    extra: [] as const,
  };
}
