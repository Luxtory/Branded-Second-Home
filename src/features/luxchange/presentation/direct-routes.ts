import { after } from 'next/server';
import {
  directPeriodFields,
  PaymentRejection,
  PaymentsUnavailableError,
  validDirectPeriod,
} from '@/features/billing';
import { createTitularSessionRoute, type VerifiedSession } from '@/features/identity';
import {
  CommandRejection,
  dispatchOutboxAfterCommit,
  errorResponse,
  getDatabase,
  idempotencyKey,
  withRoute,
  type Clock,
  type Database,
  type EnvSource,
  type LogPort,
} from '@/features/platform';
import { MAX_PRL_NIGHTS } from '@/features/pricing';
import { z } from 'zod';
import { directAttemptInput, directPeriodInput } from '../application/direct-quote';
import { productionDirectFlow, type DirectFlowRuntime } from './direct-production';
import { directPeriodInvalid } from './i18n/direct-pt-br';
import { productionRequestQuota, quotaRefusal, type RequestQuota } from './request-quota';

type DirectRoute = 'preview' | 'fee-payment' | 'confirm';
const MAX_BODY_BYTES = 20_000;
const datePair = z.object({
  checkin: directPeriodFields.checkin,
  checkout: directPeriodFields.checkout,
});
const revisionDates = z.object({ review: z.object({ revision: datePair }) });

export interface DirectRouteDependencies {
  readonly database?: () => Database;
  readonly source?: EnvSource;
  readonly clock?: Clock;
  readonly flow?: (db: Database, session: VerifiedSession, log: LogPort) => DirectFlowRuntime;
  readonly quota?: RequestQuota;
}

class QuotaRefusal extends Error {
  constructor(readonly response: Response) {
    super('Luxchange quota refused');
  }
}

export function createDirectRoute(action: DirectRoute, deps: DirectRouteDependencies = {}) {
  const { source, clock } = deps;
  const quota = deps.quota ?? productionRequestQuota();
  const database = deps.database ?? (() => getDatabase(source));
  const flow =
    deps.flow ??
    ((db, session, log) =>
      productionDirectFlow(db, session, {
        log,
        afterCommit: () => dispatchOutboxAfterCommit(log),
        afterResponse: after,
        ...(source === undefined ? {} : { source }),
        ...(clock === undefined ? {} : { clock }),
      }));

  return createTitularSessionRoute({
    maxBodyBytes: MAX_BODY_BYTES,
    ...(source === undefined ? {} : { source }),
    ...(clock === undefined ? {} : { clock }),
    async run({ request, session, body, correlationId, log }) {
      const period =
        action === 'preview'
          ? datePair.safeParse(body).data
          : revisionDates.safeParse(body).data?.review.revision;
      if (period !== undefined && !validDirectPeriod(period))
        return Response.json(
          {
            code: 'ERR_VALIDATION',
            message: directPeriodInvalid(MAX_PRL_NIGHTS),
            correlation_id: correlationId,
          },
          { status: 400 },
        );

      const user = session.userId;
      const headers = { 'cache-control': 'no-store' };
      const limit = async (surface: 'read' | 'send') => {
        const refusal = quotaRefusal(await quota(surface, user), correlationId);
        if (refusal !== null) throw new QuotaRefusal(refusal);
      };
      try {
        if (action === 'preview') {
          const parsed = directPeriodInput.safeParse(body);
          if (!parsed.success) return errorResponse('ERR_VALIDATION', correlationId);
          await limit('read');
          return Response.json(await flow(database(), session, log).quote(user, parsed.data), {
            headers,
          });
        }
        const parsed = directAttemptInput.safeParse(body);
        if (!parsed.success) return errorResponse('ERR_VALIDATION', correlationId);
        const key = idempotencyKey(request);
        const direct = flow(database(), session, log);
        const attempt =
          action === 'fee-payment'
            ? await direct.pay(user, key, parsed.data, () => limit('send'))
            : await direct.confirm(user, key, parsed.data, correlationId);
        return Response.json(attempt, { headers });
      } catch (error) {
        if (error instanceof QuotaRefusal) return error.response;
        if (error instanceof CommandRejection || error instanceof PaymentRejection)
          return errorResponse(error.code, correlationId);
        if (error instanceof PaymentsUnavailableError)
          return errorResponse('ERR_UNAVAILABLE', correlationId);
        throw error;
      }
    },
  });
}

export const previewDirectRoute = withRoute(createDirectRoute('preview'));
export const payDirectRoute = withRoute(createDirectRoute('fee-payment'));
export const confirmDirectRoute = withRoute(createDirectRoute('confirm'));
