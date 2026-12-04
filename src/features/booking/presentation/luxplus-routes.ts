import { after } from 'next/server';
import { z } from 'zod';
import {
  directPeriodFields,
  PaymentRejection,
  PaymentsUnavailableError,
  validDirectPeriod,
} from '@/features/billing';
import { createTitularSessionRoute, type VerifiedSession } from '@/features/identity';
import { productionRequestQuota, quotaRefusal, type RequestQuota } from '@/features/luxchange';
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
import { luxplusAttemptInput, luxplusPeriodInput } from '../application/luxplus-quote';
import { luxplusPeriodInvalid } from './i18n/luxplus-pt-br';
import { productionLuxplusFlow, type LuxplusFlowRuntime } from './luxplus-production';

type LuxplusRoute = 'preview' | 'payment' | 'confirm';
const MAX_BODY_BYTES = 20_000;
const datePair = z.object({
  checkin: directPeriodFields.checkin,
  checkout: directPeriodFields.checkout,
});
const revisionDates = z.object({ review: z.object({ revision: datePair }) });

export interface LuxplusRouteDependencies {
  readonly database?: () => Database;
  readonly source?: EnvSource;
  readonly clock?: Clock;
  readonly flow?: (db: Database, session: VerifiedSession, log: LogPort) => LuxplusFlowRuntime;
  readonly quota?: RequestQuota;
}

class QuotaRefusal extends Error {
  constructor(readonly response: Response) {
    super('Luxplus quota refused');
  }
}

/**
 * Rotas da compra Luxplus (W24/E2; OpenAPI `previewLuxplusPurchase`, `payLuxplusPurchase`, `confirmLuxplusPurchase`):
 * sessão de Titular, corpo limitado, limites das superfícies Luxchange existentes (prévia = `read`, pagamento = `send`),
 * chave de idempotência no pagamento e na confirmação. Nada aqui decide preço, disponibilidade ou efeito.
 */
export function createLuxplusRoute(action: LuxplusRoute, deps: LuxplusRouteDependencies = {}) {
  const { source, clock } = deps;
  const quota = deps.quota ?? productionRequestQuota();
  const database = deps.database ?? (() => getDatabase(source));
  const flow =
    deps.flow ??
    ((db, session, log) =>
      productionLuxplusFlow(db, session, {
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
            message: luxplusPeriodInvalid(MAX_PRL_NIGHTS),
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
          const parsed = luxplusPeriodInput.safeParse(body);
          if (!parsed.success) return errorResponse('ERR_VALIDATION', correlationId);
          await limit('read');
          return Response.json(await flow(database(), session, log).quote(user, parsed.data), {
            headers,
          });
        }
        const parsed = luxplusAttemptInput.safeParse(body);
        if (!parsed.success) return errorResponse('ERR_VALIDATION', correlationId);
        const key = idempotencyKey(request);
        const luxplus = flow(database(), session, log);
        const attempt =
          action === 'payment'
            ? await luxplus.pay(user, key, parsed.data, () => limit('send'))
            : await luxplus.confirm(user, key, parsed.data, correlationId);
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

export const previewLuxplusRoute = withRoute(createLuxplusRoute('preview'));
export const payLuxplusRoute = withRoute(createLuxplusRoute('payment'));
export const confirmLuxplusRoute = withRoute(createLuxplusRoute('confirm'));
