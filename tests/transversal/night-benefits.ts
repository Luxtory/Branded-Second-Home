import type pg from 'pg';

type Queryable = Pick<pg.Client | pg.Pool, 'query'>;

/**
 * Benefícios econômicos ligados a uma noite, com a operação de origem. Só lê; não decide compatibilidade.
 * Operações da noite = as que abriram custódia ou ocupação nela. Natureza: `credits_originated` (lote originado),
 * `credits_consumed` (débito do saldo de quem compra, não é originação) ou o `kind` do settlement.
 * `party` = titular do lote ou beneficiário do settlement (`null` = Luxtory).
 * Usado pela W26/E1 (REQ-073, REQ-102) e pela W26/E2 (REQ-103).
 */
export interface NightBenefit {
  readonly command: string;
  readonly nature: string;
  readonly party: string | null;
  readonly amount: string;
}

export async function nightBenefits(
  db: Queryable,
  homeId: string,
  night: string,
): Promise<NightBenefit[]> {
  const { rows } = await db.query<NightBenefit>(
    `WITH ops AS (
       SELECT opened_by_operation AS id FROM app.date_custody WHERE second_home_id = $1 AND stay_date = $2::date
       UNION
       SELECT opened_by_operation FROM app.date_occupancy WHERE second_home_id = $1 AND stay_date = $2::date
     ), benefits AS (
       SELECT l.origin_operation_id AS op, 'credits_originated' AS nature, l.party_id AS party,
              trim_scale(l.quantity)::text AS amount
         FROM app.credit_lot l WHERE l.origin_operation_id IN (SELECT id FROM ops)
       UNION ALL
       SELECT e.operation_id, 'credits_consumed', l.party_id, trim_scale(sum(e.quantity))::text
         FROM app.credit_entry e JOIN app.credit_lot l ON l.id = e.lot_id
        WHERE e.operation_id IN (SELECT id FROM ops) AND e.movement = 'consume'
        GROUP BY e.operation_id, l.party_id
       UNION ALL
       SELECT s.operation_id, s.kind, s.beneficiary_party_id, s.amount_minor::text
         FROM app.settlement s WHERE s.operation_id IN (SELECT id FROM ops)
     )
     SELECT o.command, b.nature, b.party::text AS party, b.amount
       FROM benefits b JOIN app.operation o ON o.id = b.op
      ORDER BY o.created_at, b.nature`,
    [homeId, night],
  );
  return rows;
}
