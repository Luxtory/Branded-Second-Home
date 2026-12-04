import { describe, expect, it } from 'vitest';
import { formatBrl, formatDiscountRate } from '@/features/booking/presentation/luxplus-format';

describe('[REQ-070] W24/E3 — apresentação dos valores Luxplus do servidor', () => {
  it('formata centavos em reais sem arredondar nem passar por Number', () => {
    expect(formatBrl('0')).toBe('R$ 0,00');
    expect(formatBrl('5')).toBe('R$ 0,05');
    expect(formatBrl('1924')).toBe('R$ 19,24');
    expect(formatBrl('123456789012345')).toBe('R$ 1.234.567.890.123,45');
  });

  it('mostra o desconto canônico em percentual e recusa formato fora de [0, 1)', () => {
    expect(formatDiscountRate('0')).toBe('0%');
    expect(formatDiscountRate('0.15')).toBe('15%');
    expect(formatDiscountRate('0.1255')).toBe('12,55%');
    expect(formatDiscountRate('0.05')).toBe('5%');
    expect(formatDiscountRate('0.999999')).toBe('99,9999%');
    expect(formatDiscountRate('0.000001')).toBe('0,0001%');
    for (const invalid of ['1', '0.', '-0.1', '0.1234567', '', '1.0'])
      expect(formatDiscountRate(invalid)).toBeNull();
  });
});
