import { sql } from 'kysely';
import type { DatabaseTransaction } from '@/features/platform';
import type { DirectCommandDependencies } from '../application/create-direct';
import { createPostgresRequestStore } from './postgres-request-store';

export function createPostgresDirectStore(): DirectCommandDependencies<DatabaseTransaction>['store'] {
  return {
    ...createPostgresRequestStore(),
    async pendingRequests(tx, period) {
      const { rows } = await sql<{ request_id: string }>`
        SELECT request_id FROM app.direct_pending_requests(
          ${period.second_home_id}::uuid, ${period.checkin}::date, ${period.checkout}::date)`.execute(
        tx,
      );
      return rows.map(({ request_id }) => request_id);
    },
    async rescan(tx, period, ids) {
      await sql`SELECT app.direct_rescan(
        ${period.second_home_id}::uuid, ${period.checkin}::date, ${period.checkout}::date, ${[...ids]}::uuid[])`.execute(
        tx,
      );
    },
  };
}
