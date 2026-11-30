import { z } from 'zod';

// Maximum shape stored by migration 75. The pricing limit is checked before requesting terms.
const MAX_DIRECT_NIGHTS = 366;

const uuid = z.uuid().toLowerCase();
export const directPeriodFields = {
  second_home_id: uuid,
  checkin: z.iso.date().refine((date) => !date.startsWith('0000-')),
  checkout: z.iso.date().refine((date) => !date.startsWith('0000-')),
};

export const directNightCount = (checkin: string, checkout: string) =>
  (Date.parse(`${checkout}T00:00:00Z`) - Date.parse(`${checkin}T00:00:00Z`)) / 86_400_000;

export const validDirectPeriod = ({ checkin, checkout }: { checkin: string; checkout: string }) => {
  const count = directNightCount(checkin, checkout);
  return count >= 1 && count <= MAX_DIRECT_NIGHTS;
};

export const directIntent = z
  .strictObject({
    version: z.literal(1),
    ...directPeriodFields,
    credits: z
      .string()
      .regex(/^(0|[1-9][0-9]{0,14})(\.[0-9]{0,11}[1-9])?$/)
      .refine((value) => value !== '0'),
    policy_id: uuid,
    parameter_ids: z.strictObject({
      credit_multiplier: uuid,
      luxchange_fee_minimum: uuid,
      luxchange_fee_rate: uuid,
    }),
    prl_ids: z.array(uuid).min(1).max(MAX_DIRECT_NIGHTS),
  })
  .refine(
    (intent) =>
      validDirectPeriod(intent) &&
      intent.prl_ids.length === directNightCount(intent.checkin, intent.checkout),
  );

export type DirectIntent = z.infer<typeof directIntent>;

function canonicalIntent(intent: DirectIntent) {
  const p = intent.parameter_ids;
  return [
    intent.version,
    intent.second_home_id,
    intent.checkin,
    intent.checkout,
    intent.credits,
    intent.policy_id,
    p.credit_multiplier,
    p.luxchange_fee_minimum,
    p.luxchange_fee_rate,
    intent.prl_ids,
  ];
}

export function sameDirectIntent(stored: DirectIntent | null | undefined, accepted: DirectIntent) {
  return (
    stored != null &&
    JSON.stringify(canonicalIntent(stored)) === JSON.stringify(canonicalIntent(accepted))
  );
}

export { canonicalIntent };
