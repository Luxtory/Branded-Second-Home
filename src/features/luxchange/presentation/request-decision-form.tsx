'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useTransition } from 'react';
import {
  postRequestDecision,
  type RequestDecisionAction,
  type RequestDecisionAttempt,
  type RequestDecisionOutcome,
} from './request-decision';
import { requestMessages } from './i18n/request-pt-br';

const text = requestMessages.received;
type DecisionState =
  | { readonly kind: 'choosing' }
  | { readonly kind: 'reviewing'; readonly action: RequestDecisionAction }
  | { readonly kind: 'sending' }
  | { readonly kind: 'uncertain'; readonly attempt: RequestDecisionAttempt }
  | Exclude<RequestDecisionOutcome, { readonly kind: 'uncertain' }>;

export function RequestDecisionForm({
  requestId,
  partyId,
  expectedCredits,
  canAccept,
}: {
  readonly requestId: string;
  readonly partyId: string;
  readonly expectedCredits: string;
  readonly canAccept: boolean;
}) {
  const router = useRouter();
  const [state, setState] = useState<DecisionState>({ kind: 'choosing' });
  const [refreshing, refresh] = useTransition();
  const inFlight = useRef(false);
  const confirmation = useRef<HTMLParagraphElement>(null);
  const acceptButton = useRef<HTMLButtonElement>(null);
  const rejectButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (state.kind === 'reviewing') confirmation.current?.focus();
  }, [state]);

  function back(action: RequestDecisionAction) {
    setState({ kind: 'choosing' });
    requestAnimationFrame(() =>
      (action === 'accept' ? acceptButton : rejectButton).current?.focus(),
    );
  }

  async function submit(attempt: RequestDecisionAttempt) {
    if (inFlight.current) return;
    inFlight.current = true;
    setState({ kind: 'sending' });
    try {
      const outcome = await postRequestDecision(attempt);
      setState(outcome.kind === 'uncertain' ? { kind: 'uncertain', attempt } : outcome);
      if (
        outcome.kind === 'confirmed' ||
        (outcome.kind === 'refused' &&
          ['terms', 'stale', 'ineligible', 'forbidden', 'missing'].includes(outcome.error))
      )
        refresh(() => router.refresh());
    } finally {
      inFlight.current = false;
    }
  }

  function confirm(action: RequestDecisionAction) {
    if (action === 'accept' && !canAccept) return;
    const base = { requestId, partyId, key: crypto.randomUUID() };
    void submit(action === 'accept' ? { ...base, action, expectedCredits } : { ...base, action });
  }

  if (state.kind === 'confirmed')
    return (
      <p className="lx-body" role="status">
        {text[state.state]}
      </p>
    );
  if (state.kind === 'sending')
    return (
      <p className="lx-body" role="status">
        {text.working}
      </p>
    );
  if (state.kind === 'uncertain')
    return (
      <div className="lx-form">
        <p className="lx-booking__outcome" role="alert">
          {text.errors.uncertain}
        </p>
        <div className="lx-form__actions">
          <button
            className="lx-button lx-button--secondary"
            type="button"
            onClick={() => void submit(state.attempt)}
          >
            {text.retry}
          </button>
        </div>
      </div>
    );

  const reviewing = state.kind === 'reviewing' && (state.action === 'reject' || canAccept);
  return (
    <div className="lx-form">
      {state.kind === 'refused' && (
        <p className="lx-booking__outcome" role="alert">
          {text.errors[state.error]}
        </p>
      )}
      {refreshing && (
        <p className="lx-body" role="status">
          {text.refresh}
        </p>
      )}
      {reviewing ? (
        <>
          <p className="lx-body" ref={confirmation} tabIndex={-1}>
            {state.action === 'accept' ? text.confirmAccept : text.confirmReject}
          </p>
          <div className="lx-form__actions">
            <button
              className="lx-button lx-button--primary"
              type="button"
              onClick={() => confirm(state.action)}
            >
              {state.action === 'accept' ? text.accept : text.reject}
            </button>
            <button
              className="lx-button lx-button--secondary"
              type="button"
              onClick={() => back(state.action)}
            >
              {text.back}
            </button>
          </div>
        </>
      ) : (
        <div className="lx-form__actions">
          {canAccept && (
            <button
              className="lx-button lx-button--primary"
              type="button"
              ref={acceptButton}
              disabled={refreshing}
              onClick={() => setState({ kind: 'reviewing', action: 'accept' })}
            >
              {text.reviewAccept}
            </button>
          )}
          <button
            className="lx-button lx-button--secondary"
            type="button"
            ref={rejectButton}
            disabled={refreshing}
            onClick={() => setState({ kind: 'reviewing', action: 'reject' })}
          >
            {text.reviewReject}
          </button>
        </div>
      )}
    </div>
  );
}
