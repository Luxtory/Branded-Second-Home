import { luxchangePaths } from '../paths';

export type RequestDecisionAction = 'accept' | 'reject';

export type RequestDecisionAttempt = {
  readonly requestId: string;
  readonly partyId: string;
  readonly key: string;
} & (
  { readonly action: 'accept'; readonly expectedCredits: string } | { readonly action: 'reject' }
);

type DecisionError =
  'terms' | 'stale' | 'ineligible' | 'forbidden' | 'missing' | 'session' | 'invalid';
export type RequestDecisionOutcome =
  | { readonly kind: 'confirmed'; readonly state: 'accepted' | 'declined' | 'expired' }
  | { readonly kind: 'refused'; readonly error: DecisionError }
  | { readonly kind: 'uncertain' };

/** One user-initiated POST. A caller may resend the identical attempt after an uncertain result. */
export async function postRequestDecision(
  attempt: RequestDecisionAttempt,
  send: typeof fetch = fetch,
): Promise<RequestDecisionOutcome> {
  try {
    const response = await send(luxchangePaths.requestDecision(attempt.requestId, attempt.action), {
      method: 'POST',
      credentials: 'same-origin',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': attempt.key },
      body: JSON.stringify(
        attempt.action === 'accept'
          ? { party_id: attempt.partyId, expected_credits: attempt.expectedCredits }
          : { party_id: attempt.partyId },
      ),
    });
    if (response.ok) {
      const body = (await response.json()) as { request_id?: unknown; state?: unknown } | null;
      if (
        attempt.action === 'accept' &&
        response.status === 201 &&
        body?.state === 'accepted' &&
        body.request_id === attempt.requestId
      )
        return { kind: 'confirmed', state: 'accepted' };
      if (
        attempt.action === 'reject' &&
        response.status === 200 &&
        (body?.state === 'declined' || body?.state === 'expired')
      )
        return { kind: 'confirmed', state: body.state };
      return { kind: 'uncertain' };
    }
    switch (response.status) {
      case 401:
        return { kind: 'refused', error: 'session' };
      case 403:
        return { kind: 'refused', error: 'forbidden' };
      case 404:
        return { kind: 'refused', error: 'missing' };
      case 409: {
        const body = (await response.json()) as { code?: unknown } | null;
        return {
          kind: 'refused',
          error: body?.code === 'ERR_REQUEST_TERMS_CHANGED' ? 'terms' : 'stale',
        };
      }
      case 422:
        return { kind: 'refused', error: 'ineligible' };
      case 400:
      case 413:
      case 415:
        return { kind: 'refused', error: 'invalid' };
      default:
        return { kind: 'uncertain' };
    }
  } catch {
    return { kind: 'uncertain' };
  }
}
