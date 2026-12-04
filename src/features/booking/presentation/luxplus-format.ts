/**
 * Formatação Luxplus (W24/E3), pura e comum a servidor e cliente. Só apresenta valores que o servidor já calculou:
 * centavos em texto → reais (sem `Number`, sem arredondamento) e desconto canônico `[0, 1)` → percentual pt-BR.
 */
const DISCOUNT = /^(0|0\.([0-9]{1,6}))$/;

export function formatBrl(amountMinor: string): string {
  const digits = amountMinor.replace(/^0+(?=\d)/, '').padStart(3, '0');
  const whole = digits.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `R$ ${whole},${digits.slice(-2)}`;
}

/** `0.15` → `15%`; `0.125` → `12,5%`; `0` → `0%`. Valor fora do formato canônico → `null` (nunca presumido). */
export function formatDiscountRate(rate: string): string | null {
  const match = DISCOUNT.exec(rate);
  if (match === null) return null;
  const digits = (match[2] ?? '').padEnd(2, '0');
  const whole = digits.slice(0, 2).replace(/^0(?=\d)/, '');
  const fraction = digits.slice(2).replace(/0+$/, '');
  return `${fraction === '' ? whole : `${whole},${fraction}`}%`;
}
