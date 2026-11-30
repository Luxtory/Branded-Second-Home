import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { DatabaseTransaction } from '@/features/platform';
import type { UsableLot } from '../domain/credit';
import type {
  CreditStore,
  DirectCreditStore,
  LockedLot,
  OpenEntry,
  OriginatedLot,
  RequestAcceptanceCreditStore,
} from '../application/ports';

/** Instante em ISO 8601 UTC com microssegundos: mesma ordem do PostgreSQL na comparação de texto (TECH-053). */
const iso = (column: string) =>
  sql.raw(`to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`);

interface OpenRow {
  readonly operation_id: string;
  readonly entry_id: string;
  readonly lot_id: string;
  readonly remaining: string;
  readonly valid: boolean;
  readonly expires_at: string;
  readonly originated_at: string;
}

const toOpen = (row: OpenRow): OpenEntry => ({
  entryId: row.entry_id,
  lotId: row.lot_id,
  remaining: row.remaining,
  valid: row.valid,
  expiresAt: row.expires_at,
  originatedAt: row.originated_at,
});

/**
 * Créditos no PostgreSQL (ADR-0033). Travas de linha em ordem FEFO = ordem da classe 7 da TECH-053; saldos lidos depois
 * das travas (READ COMMITTED relê a versão confirmada). Validade sempre pelo relógio do banco.
 */
export function createPostgresCreditStore(): CreditStore<DatabaseTransaction> &
  RequestAcceptanceCreditStore<DatabaseTransaction> &
  DirectCreditStore<DatabaseTransaction> {
  /** Trava os lotes que `filter` seleciona, em ordem FEFO; devolve os ids travados. */
  async function lockLots(tx: DatabaseTransaction, filter: ReturnType<typeof sql>) {
    const { rows } = await sql<{ id: string; expires_at: string; originated_at: string }>`
      SELECT l.id, ${iso('l.expires_at')} AS expires_at, ${iso('l.originated_at')} AS originated_at
        FROM app.credit_lot l WHERE ${filter}
       ORDER BY l.expires_at, l.originated_at, l.id FOR UPDATE`.execute(tx);
    return rows.map((row) => ({
      id: row.id,
      expiresAt: row.expires_at,
      originatedAt: row.originated_at,
    }));
  }

  /** Movimentos (de `filter`) com o saldo que ainda não saiu deles, depois de os lotes estarem travados. */
  async function openEntries(
    tx: DatabaseTransaction,
    filter: ReturnType<typeof sql>,
  ): Promise<OpenRow[]> {
    const { rows } = await sql<OpenRow>`
      SELECT e.id AS entry_id, e.lot_id, e.operation_id,
             (e.quantity - coalesce((SELECT sum(c.quantity) FROM app.credit_entry c WHERE c.parent_entry_id = e.id), 0))::text
               AS remaining,
             clock_timestamp() < l.expires_at AS valid,
             ${iso('l.expires_at')} AS expires_at, ${iso('l.originated_at')} AS originated_at
        FROM app.credit_entry e JOIN app.credit_lot l ON l.id = e.lot_id
       WHERE ${filter}
       ORDER BY l.expires_at, l.originated_at, l.id`.execute(tx);
    return rows.filter((row) => !/^0(\.0*)?$/.test(row.remaining));
  }

  async function availableLots(tx: DatabaseTransaction, partyId: string, lock: boolean) {
    const { rows } = await sql<{
      id: string;
      available: string;
      expires_at: string;
      originated_at: string;
    }>`SELECT id, available::text AS available, ${iso('expires_at')} AS expires_at,
                ${iso('originated_at')} AS originated_at
           FROM app.credit_lot
          WHERE party_id = ${partyId}::uuid AND available > 0 AND expires_at > clock_timestamp()
          ORDER BY expires_at, originated_at, id
            ${lock ? sql`FOR UPDATE` : sql``}`.execute(tx);
    return rows.map((row): UsableLot => ({
      id: row.id,
      available: row.available,
      expiresAt: row.expires_at,
      originatedAt: row.originated_at,
    }));
  }

  return {
    lockUsableLots: (tx, partyId) => availableLots(tx, partyId, true),
    availableLots: (tx, partyId) => availableLots(tx, partyId, false),

    async lockDirectLots(tx, operationId, partyId, holdOperationIds) {
      await sql`SELECT app.lock_direct_lots(${operationId}::uuid)`.execute(tx);
      const available = await availableLots(tx, partyId, false);
      const holds = await openEntries(
        tx,
        sql`e.operation_id = ANY (${[...holdOperationIds]}::uuid[]) AND e.movement = 'hold'`,
      );
      return { available, holds: holds.map(toOpen) };
    },

    async lockOpenEntries(tx, operationId, movement) {
      await lockLots(
        tx,
        sql`l.id IN (SELECT e.lot_id FROM app.credit_entry e
                      WHERE e.operation_id = ${operationId}::uuid AND e.movement = ${movement})`,
      );
      return (
        await openEntries(
          tx,
          sql`e.operation_id = ${operationId}::uuid AND e.movement = ${movement}`,
        )
      ).map(toOpen);
    },

    async lockConsumption(tx, entryId) {
      await lockLots(
        tx,
        sql`l.id = (SELECT e.lot_id FROM app.credit_entry e WHERE e.id = ${entryId}::uuid AND e.movement = 'consume')`,
      );
      const { rows } = await sql<OpenRow>`
        SELECT e.id AS entry_id, e.lot_id, e.operation_id,
               (e.quantity - coalesce((SELECT sum(c.quantity) FROM app.credit_entry c WHERE c.parent_entry_id = e.id), 0))::text
                 AS remaining,
               clock_timestamp() < l.expires_at AS valid,
               ${iso('l.expires_at')} AS expires_at, ${iso('l.originated_at')} AS originated_at
          FROM app.credit_entry e JOIN app.credit_lot l ON l.id = e.lot_id
         WHERE e.id = ${entryId}::uuid AND e.movement = 'consume'`.execute(tx);
      return rows[0] === undefined ? null : toOpen(rows[0]);
    },

    async lockLot(tx, lotId) {
      const { rows } = await sql<{
        id: string;
        available: string;
        valid: boolean;
        expires_at: string;
        originated_at: string;
      }>`SELECT id, available::text AS available, clock_timestamp() < expires_at AS valid,
                ${iso('expires_at')} AS expires_at, ${iso('originated_at')} AS originated_at
           FROM app.credit_lot WHERE id = ${lotId}::uuid FOR UPDATE`.execute(tx);
      const row = rows[0];
      return row === undefined
        ? null
        : ({
            id: row.id,
            available: row.available,
            valid: row.valid,
            expiresAt: row.expires_at,
            originatedAt: row.originated_at,
          } satisfies LockedLot);
    },

    async lockLotsReleasing(tx, partyId, holdOperationIds) {
      const releasing = sql`l.id IN (SELECT e.lot_id FROM app.credit_entry e
                                      WHERE e.operation_id = ANY (${[...holdOperationIds]}::uuid[])
                                        AND e.movement = 'hold')`;
      const scope = sql`((l.party_id = ${partyId}::uuid AND l.available > 0 AND l.expires_at > clock_timestamp())
                         OR ${releasing})`;
      await lockLots(tx, scope);
      const { rows } = await sql<{
        id: string;
        available: string;
        valid: boolean;
        expires_at: string;
        originated_at: string;
      }>`SELECT l.id, l.available::text AS available, clock_timestamp() < l.expires_at AS valid,
                ${iso('l.expires_at')} AS expires_at, ${iso('l.originated_at')} AS originated_at
           FROM app.credit_lot l WHERE ${scope}
          ORDER BY l.expires_at, l.originated_at, l.id`.execute(tx);
      const open = await openEntries(
        tx,
        sql`e.operation_id = ANY (${[...holdOperationIds]}::uuid[]) AND e.movement = 'hold'`,
      );
      return {
        lots: rows.map((row): LockedLot => ({
          id: row.id,
          available: row.available,
          valid: row.valid,
          expiresAt: row.expires_at,
          originatedAt: row.originated_at,
        })),
        open: open.map(toOpen),
      };
    },

    async lockAcceptanceLots(tx, holdOperationIds, complementLotId) {
      const holds = sql`e.operation_id = ANY (${[...holdOperationIds]}::uuid[]) AND e.movement = 'hold'`;
      const lots = await lockLots(
        tx,
        sql`l.id = ${complementLotId}::uuid OR l.id IN (
        SELECT e.lot_id FROM app.credit_entry e WHERE ${holds})`,
      );
      return {
        lots,
        holds: (await openEntries(tx, holds)).map((row) => ({
          ...toOpen(row),
          operationId: row.operation_id,
        })),
      };
    },

    async insertLot(tx, input) {
      const { rows } = await sql<{
        id: string;
        quantity: string;
        originated_at: string;
        expires_at: string;
      }>`INSERT INTO app.credit_lot (id, party_id, quantity, origin_operation_id)
         VALUES (${randomUUID()}::uuid, ${input.partyId}::uuid, ${input.quantity}::numeric, ${input.operationId}::uuid)
         RETURNING id, quantity::text AS quantity, ${iso('originated_at')} AS originated_at,
                   ${iso('expires_at')} AS expires_at`.execute(tx);
      const row = rows[0]!;
      return {
        lotId: row.id,
        quantity: row.quantity,
        originatedAt: row.originated_at,
        expiresAt: row.expires_at,
      } satisfies OriginatedLot;
    },

    async insertEntries(tx, operationId, entries) {
      const ids: string[] = [];
      for (const entry of entries) {
        const id = randomUUID();
        await sql`INSERT INTO app.credit_entry
                    (id, lot_id, operation_id, movement, from_bucket, to_bucket, quantity, parent_entry_id, basis)
                  VALUES (${id}::uuid, ${entry.lotId}::uuid, ${operationId}::uuid, ${entry.movement}, ${entry.from},
                          ${entry.to}, ${entry.quantity}::numeric, ${entry.parentEntryId ?? null}::uuid,
                          ${entry.basis ?? null})`.execute(tx);
        ids.push(id);
      }
      return ids;
    },
  };
}
