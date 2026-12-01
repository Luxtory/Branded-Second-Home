'use client';

import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Icon } from '@/design-system/react';
import type { DirectAttempt } from '../application/direct-flow';
import type { DirectAttemptInput } from '../application/direct-quote';
import { directMessages as text } from './i18n/direct-pt-br';

function paymentNotice(attempt: DirectAttempt) {
  if (attempt.state === 'financial_recovery')
    return { title: text.recovery[attempt.recovery], body: text.recoveryBody };
  if (attempt.state === 'payment_pending')
    return { title: text.paymentPending, body: text.paymentPendingBody };
  if (attempt.state === 'payment_failed') return { title: text.failed, body: text.failedBody };
  if (attempt.state === 'awaiting_confirmation')
    return { title: text.awaiting, body: text.awaitingBody };
  return { title: text.confirmed };
}

export function DirectCheckout({
  input,
  attemptKey,
  resumeHref,
  reviewHref,
  initialAttempt,
  children,
}: {
  readonly input: DirectAttemptInput;
  readonly attemptKey: string;
  readonly resumeHref: string;
  readonly reviewHref: string;
  readonly initialAttempt: DirectAttempt | null;
  readonly children?: ReactNode;
}) {
  const [attempt, setAttempt] = useState(initialAttempt);
  const [waiting, setWaiting] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [error, setError] = useState<{ message: string; changed: boolean } | null>(null);
  const lock = useRef(false);

  async function send(event: FormEvent<HTMLFormElement>, action: 'pay' | 'confirm') {
    event.preventDefault();
    if (lock.current) return;
    lock.current = true;
    setWaiting(true);
    setError(null);
    // Save the attempt before the request: a reload can only read its persisted outcome.
    if (action === 'pay') window.history.replaceState(window.history.state, '', resumeHref);
    try {
      const response = await fetch(
        action === 'pay' ? '/v1/luxchange/direct/fee-payment' : '/v1/luxchange/direct',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'idempotency-key': attemptKey },
          body: JSON.stringify(input),
          redirect: 'error',
          cache: 'no-store',
        },
      );
      if (!response.ok) {
        if (response.status >= 500) throw new Error('Direct attempt outcome unavailable');
        const fault = (await response.json()) as { message: string; code: string };
        const changed = action === 'pay' && fault.code === 'ERR_DIRECT_TERMS_CHANGED';
        setError({ message: changed ? text.terms : fault.message, changed });
        if (action === 'confirm') setUncertain(true);
        return;
      }
      const latest = (await response.json()) as DirectAttempt;
      if (latest.state === 'confirmed') {
        window.location.replace(resumeHref);
        return;
      }
      setAttempt(latest);
    } catch {
      setUncertain(true);
      setError({ message: text.network, changed: false });
    } finally {
      setWaiting(false);
      lock.current = false;
    }
  }

  const notice = attempt === null ? null : paymentNotice(attempt);
  const reviewAgain =
    error?.changed === true ||
    attempt?.state === 'payment_failed' ||
    (attempt?.state === 'financial_recovery' && attempt.recovery === 'succeeded');

  return (
    <>
      {notice === null ? null : (
        <div className="lx-message lx-message--info" role="status">
          <Icon name="alert" className="lx-message__icon" />
          <div className="lx-message__body">
            <strong>{notice.title}</strong>
            {notice.body === undefined ? null : <p>{notice.body}</p>}
          </div>
        </div>
      )}
      {error === null ? null : (
        <div className="lx-message lx-message--error" role="alert">
          <Icon name="alert" className="lx-message__icon" />
          <p className="lx-message__body">{error.message}</p>
        </div>
      )}
      {waiting ? (
        <p className="lx-body" role="status">
          {text.waiting}
        </p>
      ) : null}
      {attempt === null && !reviewAgain && !uncertain ? (
        <form className="lx-form" onSubmit={(event) => void send(event, 'pay')}>
          {children}
          <div className="lx-form__actions">
            <button className="lx-button lx-button--primary" type="submit" disabled={waiting}>
              {text.pay}
            </button>
          </div>
        </form>
      ) : null}
      {attempt?.state === 'awaiting_confirmation' && !uncertain ? (
        <form onSubmit={(event) => void send(event, 'confirm')}>
          <button className="lx-button lx-button--primary" type="submit" disabled={waiting}>
            {text.confirm}
          </button>
        </form>
      ) : null}
      {attempt !== null || uncertain || reviewAgain ? (
        <div className="lx-page-header__actions">
          {reviewAgain ? (
            <a href={reviewHref} className="lx-button lx-button--secondary">
              {text.newReview}
            </a>
          ) : null}
          {(attempt !== null || uncertain) && !waiting ? (
            <a href={resumeHref} className="lx-button lx-button--secondary">
              {text.refresh}
            </a>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
