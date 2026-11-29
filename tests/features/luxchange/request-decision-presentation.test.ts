import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  postRequestDecision,
  type RequestDecisionAttempt,
} from '@/features/luxchange/presentation/request-decision';
import { RequestDetails } from '@/features/luxchange/presentation/request-pages';
import type { RequestDetailView } from '@/features/luxchange/presentation/request-read';

const attempt = {
  requestId: '7b6e42b6-d03a-4e15-a52d-06f91f0d5146',
  partyId: '7b6e42b6-d03a-4e15-a52d-06f91f0d5147',
  key: 'same-intention',
  action: 'accept',
  expectedCredits: '500.000000000001',
} satisfies RequestDecisionAttempt;

const detail = {
  requestId: attempt.requestId,
  partyId: attempt.partyId,
  homeLabel: 'Second Home',
  timezone: 'America/Sao_Paulo',
  checkin: '2027-03-03',
  checkout: '2027-03-04',
  state: 'declined',
  reason: 'declined',
  sentAt: '2026-11-25T20:00:00Z',
  expiresAt: '2026-11-26T20:00:00Z',
  closedAt: '2026-11-26T19:00:00Z',
  creditsRequired: '500',
  guaranteeCredits: '0',
  complementCredits: '600',
  nightCredits: [],
  complement: [{ homeLabel: 'Second Home própria', date: '2027-03-05', credits: '600' }],
  feeAmountMinor: '9876',
  paymentState: 'approved',
  refundState: 'pending',
  acceptance: null,
} satisfies RequestDetailView;

describe('W22 E3-B — decisão e apresentação do resultado', () => {
  it('[REQ-061][TECH-056] repetir uma tentativa incerta envia a mesma chave e os mesmos Créditos exatos', async () => {
    const send = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError('connection lost'))
      .mockResolvedValueOnce(
        Response.json(
          { request_id: attempt.requestId, state: 'accepted' },
          {
            status: 201,
            headers: { 'idempotency-replayed': 'true' },
          },
        ),
      );
    expect(await postRequestDecision(attempt, send)).toEqual({ kind: 'uncertain' });
    expect(await postRequestDecision(attempt, send)).toEqual({
      kind: 'confirmed',
      state: 'accepted',
    });
    expect(send.mock.calls[0]).toEqual(send.mock.calls[1]);
    expect(send).toHaveBeenCalledWith(
      `/v1/luxchange/requests/${attempt.requestId}/accept`,
      expect.objectContaining({
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': attempt.key },
        body: JSON.stringify({
          party_id: attempt.partyId,
          expected_credits: attempt.expectedCredits,
        }),
      }),
    );
  });

  it('[REQ-061] conflito de termos, sessão e resposta incompleta nunca confirmam a decisão', async () => {
    for (const [response, expected] of [
      [
        Response.json({ code: 'ERR_REQUEST_TERMS_CHANGED' }, { status: 409 }),
        { kind: 'refused', error: 'terms' },
      ],
      [
        Response.json({ code: 'ERR_CONCURRENT_CONFIRMATION' }, { status: 409 }),
        { kind: 'refused', error: 'stale' },
      ],
      [
        Response.json({ code: 'ERR_UNAUTHENTICATED' }, { status: 401 }),
        { kind: 'refused', error: 'session' },
      ],
      [Response.json({ code: 'ERR_UNAVAILABLE' }, { status: 503 }), { kind: 'uncertain' }],
      [Response.json({ state: 'accepted' }, { status: 201 }), { kind: 'uncertain' }],
    ] as const) {
      expect(await postRequestDecision(attempt, vi.fn().mockResolvedValue(response))).toEqual(
        expected,
      );
    }
    const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ state: 'expired' }));
    expect(
      await postRequestDecision(
        {
          requestId: attempt.requestId,
          partyId: attempt.partyId,
          key: attempt.key,
          action: 'reject',
        },
        send,
      ),
    ).toEqual({ kind: 'confirmed', state: 'expired' });
    expect(send.mock.calls[0]?.[1]?.body).toBe(JSON.stringify({ party_id: attempt.partyId }));
  });

  it('[REQ-096] o resultado recusado renderiza o estado real do estorno', () => {
    for (const [refundState, label] of [
      ['pending', 'Solicitada — em processamento'],
      ['failed', 'Em nova tentativa'],
      ['succeeded', 'Concluída'],
    ] as const) {
      const html = renderToStaticMarkup(
        createElement(RequestDetails, { detail: { ...detail, refundState } }),
      );
      expect(html).toContain('Recusada');
      expect(html).toContain(label);
      if (refundState !== 'succeeded') expect(html).not.toContain('Concluída');
      expect(html).not.toContain('Taxa de intermediação definitiva');
    }
  });

  it('[REQ-064][PD-012] o detalhe aceito mostra reserva, consumo e excedente com estados distintos', () => {
    const html = renderToStaticMarkup(
      createElement(RequestDetails, {
        detail: {
          ...detail,
          state: 'accepted',
          reason: null,
          refundState: null,
          acceptance: {
            bookingId: attempt.requestId,
            bookingState: 'confirmed',
            guaranteeConsumed: '0',
            complementConsumed: '500',
            totalConsumed: '500',
            feeAmountMinor: '9876',
            excess: {
              originated: '100',
              available: '0',
              membershipBlocked: '0',
              held: '0',
              expired: '100',
              expiresAt: '2027-01-01T00:00:00Z',
            },
          },
        },
      }),
    );
    expect(html).toContain('Reserva Luxchange');
    expect(html).toContain('Confirmada');
    expect(html).toContain('Excedente disponível hoje</dt><dd>0 Créditos');
    expect(html).toContain('Excedente vencido</dt><dd>100 Créditos');
    expect(html).toContain('Taxa de intermediação definitiva');
    expect(html).toContain(`href="/titular/carteira?pessoa=${detail.partyId}"`);
    expect(html).not.toMatch(/Devolução integral|Garantia liberada|\/titular\/reservas\//);
  });
});
