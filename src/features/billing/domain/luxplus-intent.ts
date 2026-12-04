import { z } from 'zod';
import { directNightCount, directPeriodFields, validDirectPeriod } from './direct-intent';

// Shape stored by migration 76 (`app.luxplus_intent_valid`): the period, the policy and the discount version, plus one
// PRL version per night in order. The JSON equals the snapshot intent the database rebuilds at COMMIT.
const MAX_LUXPLUS_NIGHTS = 366;
const uuid = z.uuid().toLowerCase();

export const luxplusIntent = z
  .strictObject({
    version: z.literal(1),
    ...directPeriodFields,
    policy_id: uuid,
    parameter_ids: z.strictObject({ luxplus_discount_rate: uuid }),
    prl_ids: z.array(uuid).min(1).max(MAX_LUXPLUS_NIGHTS),
  })
  .refine(
    (intent) =>
      validDirectPeriod(intent) &&
      intent.prl_ids.length === directNightCount(intent.checkin, intent.checkout),
  );

export type LuxplusIntent = z.infer<typeof luxplusIntent>;

export function canonicalLuxplusIntent(intent: LuxplusIntent) {
  return [
    intent.version,
    intent.second_home_id,
    intent.checkin,
    intent.checkout,
    intent.policy_id,
    intent.parameter_ids.luxplus_discount_rate,
    intent.prl_ids,
  ];
}

/** D3: any different version is another revision, even when the totals are equal. */
export function sameLuxplusIntent(
  stored: LuxplusIntent | null | undefined,
  accepted: LuxplusIntent,
) {
  return (
    stored != null &&
    JSON.stringify(canonicalLuxplusIntent(stored)) ===
      JSON.stringify(canonicalLuxplusIntent(accepted))
  );
}
