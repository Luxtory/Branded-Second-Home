import { DIRECT_CONFIRMED, directConfirmationNotice } from '../application/direct-events';
import type { DepositNotificationCopy } from './deposit-notification-copy';
import { directNotificationMessages as text } from './i18n/direct-notification-pt-br';

export function directNotificationCopy(
  kind: string,
  data: Readonly<Record<string, unknown>>,
  format: { readonly date: (civil: string) => string },
): Omit<DepositNotificationCopy, 'href'> | null {
  if (kind !== DIRECT_CONFIRMED) return null;
  const stay = directConfirmationNotice.safeParse(data);
  if (!stay.success) return null;
  return {
    title: text.title,
    what: text.stay(format.date(stay.data.checkin), format.date(stay.data.checkout)),
    extra: [],
  };
}
