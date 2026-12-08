import { describe, expect, it } from 'vitest';
import { releaseHold, releaseHolds, type CreditStore } from '@/features/credits';
import type {
  EntryDraft,
  OpenEntry,
  RequestAcceptanceCreditStore,
} from '@/features/credits/application/ports';
import { CommandRejection, LockOrderViolation, LockSequence } from '@/features/platform';

/**
 * W25/E2 — achado A11: liberar várias Garantias no mesmo command. `releaseHold` reivindica a classe 7 a cada chamada;
 * `releaseHolds` reivindica uma vez a união dos lotes, antes da classe 8 (TECH-053).
 */
const lot = (id: string, expiresAt: string) => ({
  id,
  expiresAt,
  originatedAt: '2026-01-01T00:00:00.000000Z',
});
const LOT_A = lot('00000000-0000-4000-8000-00000000000a', '2027-01-01T00:00:00.000000Z');
const LOT_B = lot('00000000-0000-4000-8000-00000000000b', '2028-01-01T00:00:00.000000Z');
const hold = (
  operationId: string,
  l: typeof LOT_A,
  remaining: string,
): OpenEntry & {
  operationId: string;
} => ({
  operationId,
  entryId: `${operationId}-${l.id}`,
  lotId: l.id,
  remaining,
  valid: true,
  expiresAt: l.expiresAt,
  originatedAt: l.originatedAt,
});

function fakeStore(holds: readonly (OpenEntry & { operationId: string })[]) {
  const inserted: EntryDraft[] = [];
  const lockedCalls: string[][] = [];
  const store: Pick<RequestAcceptanceCreditStore<null>, 'lockAcceptanceLots' | 'insertEntries'> &
    Pick<CreditStore<null>, 'lockOpenEntries'> = {
    async lockAcceptanceLots(_tx, ids) {
      lockedCalls.push([...ids]);
      const selected = holds.filter((h) => ids.includes(h.operationId));
      const lots = [LOT_A, LOT_B].filter((l) => selected.some((h) => h.lotId === l.id));
      return { lots, holds: selected };
    },
    async lockOpenEntries(_tx, operationId) {
      return holds.filter((h) => h.operationId === operationId);
    },
    async insertEntries(_tx, _op, entries) {
      inserted.push(...entries);
      return entries.map((_, i) => `entry-${inserted.length + i}`);
    },
  };
  return { store, inserted, lockedCalls };
}

describe('W25/E2 — liberação de Garantias em lote (A11, TECH-053, TECH-071)', () => {
  // R1 e R2 compartilham o lote A; R2 também usa o lote B; R3 tem Garantia zero (complemento cobre N).
  const holds = [hold('r1', LOT_A, '300'), hold('r2', LOT_A, '150'), hold('r2', LOT_B, '50')];
  const requests = [
    { operationId: 'r1', guarantee: '300' },
    { operationId: 'r2', guarantee: '200' },
    { operationId: 'r3', guarantee: '0' },
  ];

  it('[A11] uma reivindicação da classe 7 para a união dos lotes; Garantia zero fora; depois a classe 8 segue válida', async () => {
    const { store, inserted, lockedCalls } = fakeStore(holds);
    const locks = new LockSequence();
    locks.claim('balance_and_custody', [['home', '2027-01-01']]);
    const released = await releaseHolds({ tx: null, locks, operationId: 'op' }, store, requests);
    expect(released).toEqual(
      new Map([
        ['r1', '300'],
        ['r2', '200'],
      ]),
    );
    expect(lockedCalls).toEqual([['r1', 'r2']]);
    expect(inserted.map((e) => [e.lotId, e.quantity, e.movement, e.to])).toEqual([
      [LOT_A.id, '300', 'release', 'available'],
      [LOT_A.id, '150', 'release', 'available'],
      [LOT_B.id, '50', 'release', 'available'],
    ]);
    expect(() => locks.claim('payment', ['p1', 'p2'])).not.toThrow();
  });

  it('[A11] o laço com `releaseHold` por Request viola a ordem da TECH-053 com lotes compartilhados', async () => {
    const { store } = fakeStore(holds);
    const locks = new LockSequence();
    const context = { tx: null, locks, operationId: 'op' };
    await releaseHold(
      context,
      { store: store as unknown as CreditStore<null> },
      { holdOperationId: 'r1' },
    );
    await expect(
      releaseHold(
        context,
        { store: store as unknown as CreditStore<null> },
        { holdOperationId: 'r2' },
      ),
    ).rejects.toBeInstanceOf(LockOrderViolation);
  });

  it('[A11] chamada depois da classe 8 é bug de ordem; só Garantias zero não travam nada', async () => {
    const { store, lockedCalls } = fakeStore(holds);
    const locks = new LockSequence();
    locks.claim('payment', ['p1']);
    await expect(
      releaseHolds({ tx: null, locks, operationId: 'op' }, store, requests),
    ).rejects.toBeInstanceOf(LockOrderViolation);
    const zero = fakeStore([]);
    expect(
      await releaseHolds({ tx: null, locks, operationId: 'op' }, zero.store, [requests[2]!]),
    ).toEqual(new Map());
    expect(zero.lockedCalls).toEqual([]);
    expect(lockedCalls).toEqual([['r1', 'r2']]);
  });

  it('[TECH-071] saldo reservado diferente da Garantia registrada → ERR_CREDIT_HOLD_INVALID, nada gravado', async () => {
    const { store, inserted } = fakeStore([hold('r1', LOT_A, '299')]);
    const outcome = releaseHolds(
      { tx: null, locks: new LockSequence(), operationId: 'op' },
      store,
      [requests[0]!],
    );
    await expect(outcome).rejects.toBeInstanceOf(CommandRejection);
    await expect(outcome).rejects.toMatchObject({ code: 'ERR_CREDIT_HOLD_INVALID' });
    expect(inserted).toEqual([]);
  });
});
