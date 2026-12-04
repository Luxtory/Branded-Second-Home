'use client';

import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Icon } from '@/design-system/react';
import type { LuxplusAttempt } from '../application/luxplus-flow';
import type { LuxplusAttemptInput } from '../application/luxplus-quote';
import { formatBrl } from './luxplus-format';
import { luxplusMessages as text } from './i18n/luxplus-pt-br';

const PAY_API = '/v1/luxplus/purchases/payment';
const CONFIRM_API = '/v1/luxplus/purchases';

function paymentNotice(attempt: LuxplusAttempt): { title: string; body?: string } {
  if (attempt.state === 'financial_recovery')
    return {
      title: text.recovery[attempt.recovery],
      body: attempt.recovery === 'succeeded' ? text.recoveryDoneBody : text.recoveryBody,
    };
  if (attempt.state === 'payment_pending')
    return { title: text.paymentPending, body: text.paymentPendingBody };
  if (attempt.state === 'payment_failed') return { title: text.failed, body: text.failedBody };
  if (attempt.state === 'awaiting_confirmation')
    return { title: text.awaiting, body: text.awaitingBody };
  return { title: text.confirmed };
}

/**
 * Pagamento e confirmação Luxplus (W24/E3; TECH-080; ADR-0035). A mesma chave idempotente vale para toda a tentativa;
 * o endereço da tentativa é salvo antes do pedido, então recarregar, repetir o clique ou voltar depois só lê o estado
 * gravado. O corpo é a revisão do servidor, sem nenhum cálculo no navegador; "confirmada" só vem da resposta do COMMIT.
 */
export function LuxplusCheckout({
  input,
  attemptKey,
  resumeHref,
  reviewHref,
  initialAttempt,
  children,
}: {
  readonly input: LuxplusAttemptInput;
  readonly attemptKey: string;
  readonly resumeHref: string;
  readonly reviewHref: string;
  readonly initialAttempt: LuxplusAttempt | null;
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
    if (action === 'pay') window.history.replaceState(window.history.state, '', resumeHref);
    try {
      const response = await fetch(action === 'pay' ? PAY_API : CONFIRM_API, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': attemptKey },
        body: JSON.stringify(input),
        redirect: 'error',
        cache: 'no-store',
      });
      if (!response.ok) {
        if (response.status >= 500) throw new Error('Luxplus attempt outcome unavailable');
        const fault = (await response.json()) as { message: string; code: string };
        const changed = action === 'pay' && fault.code === 'ERR_LUXPLUS_TERMS_CHANGED';
        setError({ message: changed ? text.terms : fault.message, changed });
        if (action === 'confirm') setUncertain(true);
        return;
      }
      const latest = (await response.json()) as LuxplusAttempt;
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
          <p className="lx-hint">{text.paymentNote}</p>
          <div className="lx-form__actions">
            <button className="lx-button lx-button--primary" type="submit" disabled={waiting}>
              {text.pay(formatBrl(input.review.amount_minor))}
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
