import {
  configuredPaymentGateway,
  createPostgresBillingStore,
  createReconcilePaymentHandler,
  initiatePayment,
  reconcilePayment,
  type PaymentGateway,
} from '@/features/billing';
import { createTitularRouteExecutor, type VerifiedSession } from '@/features/identity';
import { directInventoryNights, occupyDirectInventory } from '@/features/inventory';
import { createHoldingDirectory } from '@/features/ownership';
import {
  createPostgresEconomicTermsStore,
  postgresEconomicSnapshotRecorder,
  postgresLuxplusPrice,
  recordAcceptedPolicy,
} from '@/features/pricing';
import {
  CommandRejection,
  createPostgresCommandStore,
  createProductionExecutor,
  idempotencyScope,
  systemClock,
  systemCommandGuard,
  type Clock,
  type Database,
  type DatabaseTransaction,
  type EnvSource,
} from '@/features/platform';
import { createBuyLuxplusHandler, type BuyLuxplusDependencies } from '../application/buy-luxplus';
import { createLuxplusFlow, type LuxplusFlowDependencies } from '../application/luxplus-flow';
import { assertLuxplusRepresentation, quoteLuxplus } from '../application/luxplus-quote';
import { openLuxplusBooking } from '../infrastructure/postgres-direct-booking';
import { createPostgresLuxplusStore } from '../infrastructure/postgres-luxplus-store';

export function luxplusDependencies(db: Database): BuyLuxplusDependencies<DatabaseTransaction> {
  return {
    store: createPostgresLuxplusStore(),
    billing: createPostgresBillingStore(db),
    terms: createPostgresEconomicTermsStore(),
    inventory: directInventoryNights,
    price: postgresLuxplusPrice,
    openBooking: openLuxplusBooking,
    occupy: occupyDirectInventory,
    async recordSnapshot(tx, id, terms) {
      await postgresEconomicSnapshotRecorder.record(tx, id, terms);
      await recordAcceptedPolicy(tx, id, terms);
    },
  };
}

/** Recuperação financeira existente (TECH-101): o mesmo command `reconciliation` do job, pelo executor de sistema. */
function luxplusRecovery(
  db: Database,
  log: LuxplusFlowDependencies['log'],
  source: EnvSource | undefined,
  gateway: PaymentGateway,
) {
  const store = createPostgresBillingStore(db);
  const executor = createProductionExecutor({
    guard: systemCommandGuard,
    log,
    source,
    database: db,
  });
  const handler = createReconcilePaymentHandler({ store });
  return (paymentId: string, correlationId: string) =>
    reconcilePayment(
      { store, gateway, log, execute: (request) => executor.execute(handler, request) },
      paymentId,
      correlationId,
    );
}

export function productionLuxplusFlow(
  db: Database,
  session: VerifiedSession,
  runtime: Pick<LuxplusFlowDependencies, 'log' | 'afterCommit' | 'afterResponse'> & {
    readonly clock?: Clock;
    readonly source?: EnvSource;
    readonly gateway?: PaymentGateway;
  },
) {
  const { log, clock = systemClock, source } = runtime;
  const deps = luxplusDependencies(db);
  const store = createPostgresBillingStore(db);
  // Configure the gateway only for actions that need it. Existing attempts remain readable.
  const gateway = () => runtime.gateway ?? configuredPaymentGateway(source);
  return createLuxplusFlow({
    ...runtime,
    authorize: async (userId, party) => {
      if (userId !== session.userId) throw new CommandRejection('ERR_PERMISSION');
      await db
        .transaction()
        .execute(async (tx) =>
          assertLuxplusRepresentation(
            deps.store,
            tx,
            userId,
            party,
            new Date(await deps.terms.databaseInstant(tx)),
          ),
        );
    },
    quote: (userId, input) =>
      db.transaction().execute((tx) => quoteLuxplus(deps, tx, userId, input)),
    find: (userId, key) => store.findLuxplusAttempt(userId, key),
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
        // D3 before the PSP: a divergent revision is refused without any charge.
        await quoteLuxplus(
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
      return executor.execute(createBuyLuxplusHandler(deps), {
        actor: { kind: 'user', userId, actingPartyId: input.party_id, role: 'titular' },
        idempotencyKey: key,
        correlationId,
        input,
      });
    },
    reconcile: (id, correlationId) => {
      const configured = gateway();
      return configured === null
        ? Promise.resolve(null)
        : luxplusRecovery(db, log, source, configured)(id, correlationId);
    },
  });
}

export type LuxplusFlowRuntime = ReturnType<typeof productionLuxplusFlow>;
