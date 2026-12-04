import { sql } from 'kysely';
import type { DatabaseTransaction } from '@/features/platform';

/**
 * Preço Luxplus (W24; TECH-031, TECH-033): `HALF_UP(Σ PRL × (1 − desconto))` das versões nomeadas na intenção, com um
 * arredondamento só no total. A regra existe uma vez, em `app.luxplus_intent_price` (migration 76): a prévia lê o mesmo
 * cálculo que o banco confere na abertura do pagamento e no settlement, então os dois lados nunca divergem. `null` quando
 * alguma versão não corresponde à noite, à chave ou ao mecanismo (nada é presumido).
 */
export async function postgresLuxplusPrice(
  tx: DatabaseTransaction,
  intent: unknown,
): Promise<bigint | null> {
  const { rows } = await sql<{ price: string | null }>`
    SELECT app.luxplus_intent_price(${JSON.stringify(intent)}::jsonb)::text AS price`.execute(tx);
  const price = rows[0]?.price ?? null;
  return price === null ? null : BigInt(price);
}
