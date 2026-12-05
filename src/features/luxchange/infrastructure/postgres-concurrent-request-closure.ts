import { createPostgresBillingStore } from '@/features/billing';
import { createPostgresCreditStore } from '@/features/credits';
import type { Database, DatabaseTransaction } from '@/features/platform';
import {
  createConcurrentRequestClosure,
  type ConcurrentRequestClosure,
} from '../application/concurrent-request-closure';
import { createPostgresDirectStore } from './postgres-direct-store';

/** `concurrentRequestClosure` com os adaptadores PostgreSQL de produção (os mesmos do Direct, W23). */
export function createPostgresConcurrentRequestClosure(
  db: Database,
): ConcurrentRequestClosure<DatabaseTransaction> {
  return createConcurrentRequestClosure<DatabaseTransaction>({
    store: createPostgresDirectStore(),
    credits: createPostgresCreditStore(),
    billing: createPostgresBillingStore(db),
  });
}
