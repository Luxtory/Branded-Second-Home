import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CommandRejection,
  ERROR_CODES,
  REQ_098_CAUSES,
  rejectionForConstraint,
  PRODUCT_ERROR_CODES,
  TECH_056_ERROR_CODES,
} from '@/features/platform/domain/errors';

const technicalSpec = readFileSync('docs/specs/canonical/03-technical-spec.md', 'utf8');

describe('códigos de erro (TECH-056)', () => {
  it('[TECH-056] os códigos mínimos são exatamente os do 03, na mesma ordem', () => {
    const line = technicalSpec.split('\n').find((text) => text.startsWith('`ERR_PERMISSION'));
    const canonical = line?.match(/ERR_[A-Z_]+/g);

    expect(canonical).toEqual([...TECH_056_ERROR_CODES]);
  });

  it('[TECH-056] constraint vira código pelo prefixo do nome; outras não são recusa funcional', () => {
    expect(rejectionForConstraint('occupancy_second_home_date_key')).toBe('ERR_BOOKING_CONFLICT');
    expect(rejectionForConstraint('custody_pair_check')).toBe('ERR_CAPACITY_UNAVAILABLE');
    expect(rejectionForConstraint('balance_non_negative')).toBe('ERR_USE_RIGHT_BALANCE');
    expect(rejectionForConstraint('credits_lot_balance')).toBe('ERR_CREDITS_INSUFFICIENT');
    expect(rejectionForConstraint('operation_actor_check')).toBeNull();
    // W12 (ADR-0026): janela, duração/adjacência e representação no instante da escrita.
    expect(rejectionForConstraint('window_not_open')).toBe('ERR_WINDOW_NOT_OPEN');
    expect(rejectionForConstraint('stay_length_maximum')).toBe('ERR_STAY_LENGTH');
    expect(rejectionForConstraint('stay_minimum_one_night')).toBe('ERR_STAY_LENGTH');
    expect(rejectionForConstraint('permission_representation')).toBe('ERR_PERMISSION');
    // Vínculo e ativação só falham por bug ou forja: não são recusa funcional.
    expect(rejectionForConstraint('booking_write_binding')).toBeNull();
    expect(rejectionForConstraint('booking_not_activated')).toBeNull();
    // W24 (migration 76): recusas funcionais do Luxplus; completude e efeitos só falham por bug ou forja.
    expect(rejectionForConstraint('luxplus_revision')).toBe('ERR_LUXPLUS_TERMS_CHANGED');
    expect(rejectionForConstraint('billing_payment_luxplus_amount')).toBe(
      'ERR_LUXPLUS_TERMS_CHANGED',
    );
    expect(rejectionForConstraint('luxplus_future')).toBe('ERR_CAPACITY_UNAVAILABLE');
    expect(rejectionForConstraint('luxplus_membership_ineligible')).toBe(
      'ERR_MEMBERSHIP_INELIGIBLE',
    );
    expect(rejectionForConstraint('luxplus_payment_binding')).toBe('ERR_PAYMENT_FAILED');
    for (const technical of [
      'luxplus_booking',
      'luxplus_finance',
      'luxplus_side_effect',
      'luxplus_settlement',
    ])
      expect(rejectionForConstraint(technical)).toBeNull();
    // W25 (migration 77): recusas funcionais da oferta de locação; completude, projeção e efeitos só falham por bug.
    expect(rejectionForConstraint('rental_offer_night_open')).toBe('ERR_CAPACITY_UNAVAILABLE');
    expect(rejectionForConstraint('rental_offer_period_started')).toBe('ERR_CAPACITY_UNAVAILABLE');
    expect(rejectionForConstraint('rental_offer_still_effective')).toBe('ERR_CAPACITY_UNAVAILABLE');
    expect(rejectionForConstraint('custody_rental_offer_source')).toBe('ERR_CAPACITY_UNAVAILABLE');
    expect(rejectionForConstraint('custody_rental_offer_booking')).toBe('ERR_CAPACITY_UNAVAILABLE');
    expect(rejectionForConstraint('rental_offer_membership_ineligible')).toBe(
      'ERR_MEMBERSHIP_INELIGIBLE',
    );
    expect(rejectionForConstraint('rental_offer_terms')).toBe('ERR_RENTAL_TERMS_CHANGED');
    expect(rejectionForConstraint('rental_offer_closing_binding')).toBe('ERR_PERMISSION');
    expect(rejectionForConstraint('rental_offer_not_effective')).toBe('ERR_STATE_TRANSITION');
    expect(rejectionForConstraint('conflict_rental_offer_closed')).toBe('ERR_STATE_TRANSITION');
    for (const technical of [
      'rental_offer_nights_complete',
      'rental_offer_projection',
      'rental_offer_side_effect',
      'rental_offer_history_immutable',
      'rental_offer_binding',
    ])
      expect(rejectionForConstraint(technical)).toBeNull();
  });

  it('[TECH-056] os índices do 03 §3.2 mapeiam pelo nome exato: ocupação e custódia (W10)', () => {
    expect(rejectionForConstraint('uq_occupancy_active')).toBe('ERR_BOOKING_CONFLICT');
    expect(rejectionForConstraint('uq_custody_active')).toBe('ERR_CAPACITY_UNAVAILABLE');
    expect(rejectionForConstraint('custody_occupancy_matrix')).toBe('ERR_CAPACITY_UNAVAILABLE');
    expect(rejectionForConstraint('uq_other_index')).toBeNull();
    // W13 (D7): termos da prévia, pelo nome exato (código de produto).
    expect(rejectionForConstraint('cancellation_terms_changed')).toBe(
      'ERR_CANCELLATION_TERMS_CHANGED',
    );
    // W14: declaração sem regras vigentes ou com versão diferente da vigente.
    expect(rejectionForConstraint('parameter_missing_guest_rules')).toBe('ERR_PARAMETER_MISSING');
    expect(rejectionForConstraint('guest_rules_changed')).toBe('ERR_GUEST_RULES_CHANGED');
    // W20 (ADR-0036 §3): antecedência do depósito e origem/sucessora da cessão.
    expect(rejectionForConstraint('deposit_min_notice')).toBe('ERR_MIN_NOTICE');
    expect(rejectionForConstraint('custody_deposit_source')).toBe('ERR_CAPACITY_UNAVAILABLE');
    expect(rejectionForConstraint('luxchange_deposit_complete')).toBeNull();
    // Proveniência da operação é erro de código, não recusa funcional.
    expect(rejectionForConstraint('inventory_operation_provenance')).toBeNull();
  });

  it('[REQ-098] cada causa funcional do REQ-098 aponta para ao menos um código do TECH-056', () => {
    expect(Object.keys(REQ_098_CAUSES)).toHaveLength(10);
    for (const codes of Object.values(REQ_098_CAUSES)) {
      expect(codes.length).toBeGreaterThan(0);
      for (const code of codes) expect(TECH_056_ERROR_CODES).toContain(code);
    }
  });

  it('[TECH-056] códigos de produto vêm depois dos gerais e nunca entram nos mínimos', () => {
    expect(PRODUCT_ERROR_CODES).toEqual([
      'ERR_CANCELLATION_TERMS_CHANGED',
      'ERR_GUEST_RULES_CHANGED',
      'ERR_DEPOSIT_TERMS_CHANGED',
      'ERR_REQUEST_TERMS_CHANGED',
      'ERR_DIRECT_TERMS_CHANGED',
      'ERR_LUXPLUS_TERMS_CHANGED',
      'ERR_RENTAL_TERMS_CHANGED',
    ]);
    expect(ERROR_CODES.slice(-PRODUCT_ERROR_CODES.length)).toEqual([...PRODUCT_ERROR_CODES]);
    for (const code of PRODUCT_ERROR_CODES) expect(TECH_056_ERROR_CODES).not.toContain(code);
  });

  it('códigos são únicos e seguem o padrão ERR_*', () => {
    expect(new Set(ERROR_CODES).size).toBe(ERROR_CODES.length);
    for (const code of ERROR_CODES) expect(code).toMatch(/^ERR_[A-Z_]+$/);
  });

  it('CommandRejection carrega só o código', () => {
    const rejection = new CommandRejection('ERR_WINDOW_NOT_OPEN');

    expect(rejection.code).toBe('ERR_WINDOW_NOT_OPEN');
    expect(rejection.name).toBe('CommandRejection');
  });
});
