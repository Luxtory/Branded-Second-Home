import {
  configuredPaymentGateway,
  createPostgresBillingStore,
  initiatePayment,
  type PaymentGateway,
} from '@/features/billing';
import { openDirectBooking } from '@/features/booking';
import { createPostgresCreditStore } from '@/features/credits';
import { createTitularRouteExecutor, type VerifiedSession } from '@/features/identity';
import { directInventoryNights, occupyDirectInventory } from '@/features/inventory';
import { createHoldingDirectory } from '@/features/ownership';
import {
  createPostgresEconomicTermsStore,
  postgresEconomicSnapshotRecorder,
  recordAcceptedPolicy,
} from '@/features/pricing';
import {
  CommandRejection,
  createPostgresCommandStore,
  idempotencyScope,
  systemClock,
  type Clock,
  type Database,
  type DatabaseTransaction,
  type EnvSource,
} from '@/features/platform';
import { createDirectHandler, type DirectCommandDependencies } from '../application/create-direct';
import { createDirectFlow, type DirectFlowDependencies } from '../application/direct-flow';
import { assertDirectRepresentation, quoteDirect } from '../application/direct-quote';
import { createPostgresDirectStore } from '../infrastructure/postgres-direct-store';
import { productionLuxchangeRecovery } from './request-production';

export function directDependencies(db: Database): DirectCommandDependencies<DatabaseTransaction> {
  return {
    store: createPostgresDirectStore(),
    billing: createPostgresBillingStore(db),
    credits: createPostgresCreditStore(),
    terms: createPostgresEconomicTermsStore(),
    inventory: directInventoryNights,
    openBooking: openDirectBooking,
    occupy: occupyDirectInventory,
    async recordSnapshot(tx, id, terms) {
      await postgresEconomicSnapshotRecorder.record(tx, id, terms);
      await recordAcceptedPolicy(tx, id, terms);
    },
  };
}

export function productionDirectFlow(
  db: Database,
  session: VerifiedSession,
  runtime: Pick<DirectFlowDependencies, 'log' | 'afterCommit' | 'afterResponse'> & {
    readonly clock?: Clock;
    readonly source?: EnvSource;
    readonly gateway?: PaymentGateway;
  },
) {
  const { log, clock = systemClock, source } = runtime;
  const deps = directDependencies(db);
  const store = createPostgresBillingStore(db);
  // Configure the gateway only for actions that need it. Existing attempts remain readable.
  const gateway = () => runtime.gateway ?? configuredPaymentGateway(source);
  const recovery = () => productionLuxchangeRecovery(db, log, source, gateway());
  return createDirectFlow({
    ...runtime,
    authorize: async (userId, party) => {
      if (userId !== session.userId) throw new CommandRejection('ERR_PERMISSION');
      await db
        .transaction()
        .execute(async (tx) =>
          assertDirectRepresentation(
            deps.store,
            tx,
            userId,
            party,
            new Date(await deps.terms.databaseInstant(tx)),
          ),
        );
    },
    quote: (userId, input) =>
      db.transaction().execute((tx) => quoteDirect(deps, tx, userId, input)),
    find: (userId, key) => store.findDirectAttempt(userId, key),
    initiate: (request, input) =>
      initiatePayment({ store, gateway: gateway(), log }, request, async (tx) => {
        const scope = idempotencyScope({
          kind: 'user',
          userId: request.actorUserId,
          actingPartyId: request.payerPartyId,
          role: 'titular',
        });
        const prior = await createPostgresCommandStore(tx).findIdempotency(
          scope,
          request.idempotencyKey,
        );
        if (prior !== null) throw new CommandRejection('ERR_IDEMPOTENCY_CONFLICT');
        await quoteDirect(
          deps,
          tx,
          request.actorUserId,
          { party_id: input.party_id, ...input.review.revision },
          input.review,
        );
      }),
    confirm: (userId, input, key, correlationId) => {
      const executor = createTitularRouteExecutor({
        session,
        database: () => db,
        holdings: createHoldingDirectory(() => db),
        clock,
        log,
        source,
      });
      return executor.execute(createDirectHandler(deps), {
        actor: { kind: 'user', userId, actingPartyId: input.party_id, role: 'titular' },
        idempotencyKey: key,
        correlationId,
        input,
      });
    },
    reconcile: (id, correlationId) => recovery().reconcile(id, correlationId),
    processRefund: (id) => recovery().processRefund(id),
  });
}

export type DirectFlowRuntime = ReturnType<typeof productionDirectFlow>;
