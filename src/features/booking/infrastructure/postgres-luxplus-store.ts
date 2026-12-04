import { sql } from 'kysely';
import { lockAdvisoryKeys, type DatabaseTransaction } from '@/features/platform';
import {
  LUXPLUS_CAPABILITY,
  PAYMENTS_CAPABILITY,
  type LuxplusStore,
} from '../application/luxplus-quote';

const delegation = (
  userId: string,
  partyId: string,
  at: Date,
) => sql`SELECT id FROM app.party_delegation
  WHERE user_id = ${userId} AND party_id = ${partyId} AND state = 'active'
    AND valid_from <= ${at} AND (valid_until IS NULL OR ${at} < valid_until)`;

/**
 * Leituras e travas do `buy_luxplus` por SQL direto do servidor (W24). A trava da noite usa a chave do gatilho do banco
 * (reentrante); a elegibilidade do Membership é a mesma regra do executor (`active`).
 */
export function createPostgresLuxplusStore(): LuxplusStore<DatabaseTransaction> {
  return {
    async capabilities(tx) {
      const rows = await tx
        .selectFrom('app.capability_activation')
        .select('capability')
        .where('capability', 'in', [PAYMENTS_CAPABILITY, LUXPLUS_CAPABILITY])
        .execute();
      const active = new Set(rows.map((row) => row.capability));
      return { payments: active.has(PAYMENTS_CAPABILITY), luxplus: active.has(LUXPLUS_CAPABILITY) };
    },

    async represents(tx, userId, partyId, at) {
      const { rows } = await delegation(userId, partyId, at).execute(tx);
      return rows.length > 0;
    },

    async lockDelegation(tx, userId, partyId, at) {
      const { rows } = await sql`${delegation(userId, partyId, at)} FOR SHARE`.execute(tx);
      return rows.length > 0;
    },

    async hasCurrentHolding(tx, partyId, at) {
      const { rows } = await sql`SELECT 1 FROM app.holding h WHERE h.party_id = ${partyId}::uuid
        AND h.valid_from <= ${at} AND (h.valid_until IS NULL OR ${at} < h.valid_until) LIMIT 1`.execute(
        tx,
      );
      return rows.length > 0;
    },

    async membershipEligible(tx, partyId) {
      const { rows } = await sql`SELECT 1 FROM app.membership
        WHERE party_id = ${partyId}::uuid AND state = 'active'`.execute(tx);
      return rows.length > 0;
    },

    async lockNight(tx, secondHomeId, stayDate) {
      await lockAdvisoryKeys(tx, [
        `app.second_home_date:${secondHomeId.toLowerCase()}:${stayDate}`,
      ]);
    },
  };
}
