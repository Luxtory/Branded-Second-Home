import { LUXPLUS_CONFIRMED } from '../application/buy-luxplus';
import { luxplusConfirmationNotice } from '../application/luxplus-consumers';
import { luxplusNotificationMessages as text } from './i18n/luxplus-pt-br';

/** Texto do aviso da compra Luxplus confirmada (REQ-097); `null` para outro tipo ou dados desconhecidos. */
export function luxplusNotificationCopy(
  kind: string,
  data: Readonly<Record<string, unknown>>,
  format: { readonly date: (civil: string) => string },
) {
  if (kind !== LUXPLUS_CONFIRMED) return null;
  const stay = luxplusConfirmationNotice.safeParse(data);
  if (!stay.success) return null;
  return {
    title: text.title,
    what: text.stay(format.date(stay.data.checkin), format.date(stay.data.checkout)),
    extra: [] as const,
  };
}
