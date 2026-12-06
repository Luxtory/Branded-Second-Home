import { describe, expect, it } from 'vitest';
import { buildRentalConsumer } from '@/features/booking/application/rental-consumers';
import { rentalConfirmFields } from '@/features/booking/presentation/rental-confirm-input';

const base = {
  channel: 'canal-teste',
  external_reference: 'RES-2027-0001',
  authorization_ref: 'Extrato do canal 2027-01',
  gross: '600,00',
  retained: '66,64',
};

describe('[D1][D2] W25/E3 — formulário da confirmação (Admin)', () => {
  it('converte reais em unidade mínima exata, sem calcular repasse, comissão ou líquido', () => {
    expect(rentalConfirmFields(base)).toEqual({
      ok: true,
      input: {
        channel: 'canal-teste',
        external_reference: 'RES-2027-0001',
        authorization_ref: 'Extrato do canal 2027-01',
        gross_amount_minor: '60000',
        channel_retained_amount_minor: '6664',
        currency: 'BRL',
      },
    });
    for (const zero of ['0', '0,00', '0.0'])
      expect(rentalConfirmFields({ ...base, retained: zero })).toMatchObject({
        ok: true,
        input: { channel_retained_amount_minor: '0' },
      });
  });

  it('associa cada recusa ao campo: formato, dado pessoal, mais de 2 casas, retido ≥ bruto', () => {
    expect(
      rentalConfirmFields({
        channel: 'Canal Teste',
        external_reference: 'locatario@example.com',
        authorization_ref: '123.456.789-09',
        gross: '10,005',
        retained: '-1',
      }),
    ).toEqual({
      ok: false,
      errors: {
        channel: true,
        external_reference: true,
        authorization_ref: true,
        gross: true,
        retained: true,
      },
    });
    expect(rentalConfirmFields({ ...base, retained: '600,00' })).toEqual({
      ok: false,
      errors: { retained: true },
    });
    expect(rentalConfirmFields({ ...base, gross: '0' })).toEqual({
      ok: false,
      errors: { gross: true },
    });
    expect(rentalConfirmFields({ ...base, authorization_ref: '   ' })).toEqual({
      ok: false,
      errors: { authorization_ref: true },
    });
  });
});

describe('[REQ-097][TECH-091] W25/E3 — consumidor booking.rental_confirmed', () => {
  const payload = {
    booking_id: '3f1d3c52-6a39-4d0b-9a55-5a3e6d1f0a01',
    offer_id: '3f1d3c52-6a39-4d0b-9a55-5a3e6d1f0a02',
    offerer_party_id: '3f1d3c52-6a39-4d0b-9a55-5a3e6d1f0a03',
    second_home_id: '3f1d3c52-6a39-4d0b-9a55-5a3e6d1f0a04',
    checkin: '2027-03-01',
    checkout: '2027-03-04',
  };
  const at = new Date('2027-01-01T00:00:00Z');

  it('notifica só a party ofertante do evento, sem valor, canal ou referência', async () => {
    const calls: unknown[] = [];
    const consumer = buildRentalConsumer<null>({
      clock: { now: () => at },
      notify: async (_tx, notice) => {
        calls.push(notice);
        return true;
      },
    });
    expect(consumer.eventTypes).toEqual(['booking.rental_confirmed']);
    await consumer.handle(
      { id: 'evt-1', type: 'booking.rental_confirmed', payload } as never,
      null,
    );
    expect(calls).toEqual([
      {
        eventId: 'evt-1',
        recipientPartyId: payload.offerer_party_id,
        kind: 'booking.rental_confirmed',
        data: {
          offer_id: payload.offer_id,
          second_home_id: payload.second_home_id,
          checkin: payload.checkin,
          checkout: payload.checkout,
        },
        at,
      },
    ]);
  });

  it('payload fora do contrato (campo extra) falha sem notificar: o evento segue pendente', async () => {
    const consumer = buildRentalConsumer<null>({
      clock: { now: () => at },
      notify: async () => {
        throw new Error('must not notify');
      },
    });
    await expect(
      consumer.handle(
        {
          id: 'evt-2',
          type: 'booking.rental_confirmed',
          payload: { ...payload, gross: '1' },
        } as never,
        null,
      ),
    ).rejects.toThrow();
  });
});
