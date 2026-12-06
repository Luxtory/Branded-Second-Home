import {
  recordNotification,
  systemClock,
  type Clock,
  type DatabaseTransaction,
  type OutboxConsumer,
} from '@/features/platform';
import { buildLuxplusConsumer } from '../application/luxplus-consumers';
import { buildOwnUseConsumers } from '../application/own-use-consumers';
import { buildRentalConsumer } from '../application/rental-consumers';

/** Consumidores do outbox da reserva de uso próprio (W12), registrados pelo job `outbox` do platform. */
export function createOwnUseBookingConsumers({
  clock = systemClock,
}: { readonly clock?: Clock } = {}): readonly OutboxConsumer<DatabaseTransaction>[] {
  return buildOwnUseConsumers<DatabaseTransaction>({ clock, notify: recordNotification });
}

/** W24/E3: notificação da compra Luxplus confirmada (REQ-097), no mesmo job `outbox` do platform. */
export function createLuxplusConsumers({
  clock = systemClock,
}: { readonly clock?: Clock } = {}): readonly OutboxConsumer<DatabaseTransaction>[] {
  return [buildLuxplusConsumer<DatabaseTransaction>({ clock, notify: recordNotification })];
}

/** W25/E3: notificação da locação externa confirmada (REQ-041), no mesmo job `outbox` do platform. */
export function createRentalConsumers({
  clock = systemClock,
}: { readonly clock?: Clock } = {}): readonly OutboxConsumer<DatabaseTransaction>[] {
  return [buildRentalConsumer<DatabaseTransaction>({ clock, notify: recordNotification })];
}
