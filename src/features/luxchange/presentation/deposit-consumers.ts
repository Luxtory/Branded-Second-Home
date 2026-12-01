import {
  recordNotification,
  systemClock,
  type Clock,
  type DatabaseTransaction,
  type OutboxConsumer,
} from '@/features/platform';
import { buildDepositConsumers } from '../application/deposit-consumers';
import { buildDirectConsumer } from '../application/direct-consumers';
import {
  buildRequestClosureTrigger,
  buildRequestConsumers,
} from '../application/request-consumers';

/**
 * Consumidores do outbox do Luxchange — depósito (W20), Request (W21) e Direct (W23) —, registrados pelo job `outbox`.
 * `onRequestClosureDue`: com ele, o gatilho dos encerramentos por evento (ADR-0037 §7) avisa quem roda a varredura.
 */
export function createLuxchangeConsumers({
  clock = systemClock,
  onRequestClosureDue,
}: {
  readonly clock?: Clock;
  readonly onRequestClosureDue?: () => void;
} = {}): readonly OutboxConsumer<DatabaseTransaction>[] {
  return [
    ...buildDepositConsumers<DatabaseTransaction>({ clock, notify: recordNotification }),
    ...buildRequestConsumers<DatabaseTransaction>({ clock, notify: recordNotification }),
    buildDirectConsumer<DatabaseTransaction>({ clock, notify: recordNotification }),
    ...(onRequestClosureDue === undefined
      ? []
      : [buildRequestClosureTrigger<DatabaseTransaction>(onRequestClosureDue)]),
  ];
}
