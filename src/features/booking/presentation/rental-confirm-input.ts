import { isNonPersonalReference } from '@/features/platform';
import { parseMoneyInput } from '@/features/pricing';
import { RENTAL_CHANNEL, RENTAL_EXTERNAL_REFERENCE } from '../application/confirm-rental';
import type { RentalConfirmField } from './rental-state';

const ZERO = /^0+([.,]0{1,2})?$/;
const MAX_AUTHORIZATION_REF = 255;

/** Retido: `0` (venda direta) ou valor em reais com até duas casas; nunca arredondado. */
function retainedMinor(text: string): bigint | null {
  return ZERO.test(text.trim()) ? 0n : parseMoneyInput(text);
}

export type RentalConfirmFields =
  | {
      readonly ok: true;
      readonly input: {
        readonly channel: string;
        readonly external_reference: string;
        readonly authorization_ref: string;
        readonly gross_amount_minor: string;
        readonly channel_retained_amount_minor: string;
        readonly currency: 'BRL';
      };
    }
  | { readonly ok: false; readonly errors: Partial<Record<RentalConfirmField, true>> };

/**
 * Campos do formulário de confirmação → entrada de `confirm_rental` (D1, D2). Só converte e associa o erro ao campo, com
 * os mesmos formatos do command (que valida de novo): reais → unidade mínima exata; nenhuma comissão ou líquido aqui.
 */
export function rentalConfirmFields(
  values: Readonly<Record<RentalConfirmField, string>>,
): RentalConfirmFields {
  const errors: Partial<Record<RentalConfirmField, true>> = {};
  const channel = values.channel.trim();
  const reference = values.external_reference.trim();
  const authorization = values.authorization_ref.trim();
  if (!RENTAL_CHANNEL.test(channel)) errors.channel = true;
  if (!RENTAL_EXTERNAL_REFERENCE.test(reference) || !isNonPersonalReference(reference))
    errors.external_reference = true;
  if (
    authorization.length === 0 ||
    authorization.length > MAX_AUTHORIZATION_REF ||
    !isNonPersonalReference(authorization)
  )
    errors.authorization_ref = true;
  const gross = parseMoneyInput(values.gross);
  const retained = retainedMinor(values.retained);
  if (gross === null) errors.gross = true;
  if (retained === null || (gross !== null && retained >= gross)) errors.retained = true;
  if (Object.keys(errors).length > 0 || gross === null || retained === null)
    return { ok: false, errors };
  return {
    ok: true,
    input: {
      channel,
      external_reference: reference,
      authorization_ref: authorization,
      gross_amount_minor: gross.toString(),
      channel_retained_amount_minor: retained.toString(),
      currency: 'BRL',
    },
  };
}
