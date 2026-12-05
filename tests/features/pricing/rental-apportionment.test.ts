import { describe, expect, it } from 'vitest';
import { rentalApportionment } from '@/features/pricing';
import { MoneyRangeError } from '@/features/pricing/domain/money';

/** W25 D1 — apuração da locação: repasse, comissão HALF_UP uma vez, líquido; soma = repasse ≤ bruto (TECH-033). */
describe('W25/E2 — rentalApportionment (D1, TECH-033, TECH-083)', () => {
  it('[D1] HALF_UP uma vez na unidade mínima; soma exata', () => {
    expect(rentalApportionment(60_000n, 6_664n, '0.1875')).toEqual({
      remittanceMinor: 53_336n,
      commissionMinor: 10_001n, // 10.000,5
      netMinor: 43_335n,
    });
    expect(rentalApportionment(3n, 0n, '0.5')).toEqual({
      remittanceMinor: 3n,
      commissionMinor: 2n, // 1,5
      netMinor: 1n,
    });
    expect(rentalApportionment(10_000n, 0n, '0.000001').commissionMinor).toBe(0n); // 0,01 → 0
    const max = rentalApportionment(999_999_999_999_999n, 0n, '0.999999');
    expect(max.commissionMinor + max.netMinor).toBe(max.remittanceMinor);
  });

  it('[A9] taxa zero publicada: comissão 0, líquido = repasse', () => {
    expect(rentalApportionment(1_000n, 1n, '0')).toEqual({
      remittanceMinor: 999n,
      commissionMinor: 0n,
      netMinor: 999n,
    });
  });

  it('[TECH-001] limites e taxa fora de [0, 1) canônico → erro (quem chama recusa)', () => {
    for (const [gross, retained, rate] of [
      [0n, 0n, '0.1'],
      [1_000_000_000_000_000n, 0n, '0.1'],
      [100n, 100n, '0.1'],
      [100n, -1n, '0.1'],
      [100n, 0n, '1'],
      [100n, 0n, '0.10'],
      [100n, 0n, '0.1234567'],
    ] as const)
      expect(() => rentalApportionment(gross, retained, rate)).toThrow(MoneyRangeError);
  });
});
