'use client';

import { useActionState, type ReactNode } from 'react';
import { useFormStatus } from 'react-dom';
import { Icon } from '@/design-system/react';
import { adminRentalMessages as adminText, rentalMessages as text } from './i18n/rental-pt-br';
import { authorizeRentalAction, confirmRentalAction } from './rental-actions';
import type {
  RentalConfirmField,
  RentalConfirmFormState,
  RentalOfferFormState,
} from './rental-state';

function Submit({
  label,
  pendingLabel,
}: {
  readonly label: string;
  readonly pendingLabel: string;
}) {
  const { pending } = useFormStatus();
  return (
    <>
      <button
        className="lx-button lx-button--primary"
        type="submit"
        disabled={pending}
        aria-busy={pending || undefined}
      >
        {pending ? pendingLabel : label}
      </button>
      {pending ? (
        <p className="lx-visually-hidden" role="status">
          {pendingLabel}
        </p>
      ) : null}
    </>
  );
}

function Rejection({ message }: { readonly message: string }) {
  return (
    <div className="lx-message lx-message--error" role="alert">
      <Icon name="alert" className="lx-message__icon" />
      <p className="lx-message__title">{message}</p>
    </div>
  );
}

/**
 * Oferta do Titular (D3, PD-009): as versões exibidas seguem ocultas e só valem com os dois aceites marcados (a action
 * e o command conferem de novo). `children` = o aceite da política (`PolicyAcceptance`).
 */
export function RentalOfferForm(props: {
  readonly idempotencyKey: string;
  readonly hidden: Readonly<Record<string, string>>;
  readonly commissionId: string;
  readonly commissionLabel: string;
  readonly children: ReactNode;
}) {
  const [state, action] = useActionState<RentalOfferFormState, FormData>(authorizeRentalAction, {
    key: props.idempotencyKey,
    rejection: null,
  });
  return (
    <form className="lx-form" action={action} aria-label={text.submit}>
      {Object.entries(props.hidden).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      {state.rejection === null ? null : (
        <Rejection message={text.refusals[state.rejection] ?? text.refusals.unexpected!} />
      )}
      {props.children}
      <div className="lx-field">
        <label className="lx-choice" htmlFor={`comissao-${props.commissionId}`}>
          <input
            id={`comissao-${props.commissionId}`}
            type="checkbox"
            name="accepted_commission_id"
            value={props.commissionId}
            required
          />
          <span className="lx-choice__title">{props.commissionLabel}</span>
        </label>
      </div>
      <p className="lx-hint">{text.noRental}</p>
      <div className="lx-form__actions">
        <Submit label={text.submit} pendingLabel={text.submitting} />
      </div>
    </form>
  );
}

function TextField(props: {
  readonly name: RentalConfirmField;
  readonly label: string;
  readonly hint: string;
  readonly value: string;
  readonly error: boolean;
  readonly inputMode?: 'decimal';
  readonly maxLength: number;
}) {
  const hintId = `${props.name}-dica`;
  const errorId = `${props.name}-erro`;
  return (
    <div className="lx-field">
      <label className="lx-label" htmlFor={props.name}>
        {props.label}
      </label>
      <p className="lx-hint" id={hintId}>
        {props.hint}
      </p>
      <input
        className="lx-input"
        id={props.name}
        name={props.name}
        type="text"
        autoComplete="off"
        inputMode={props.inputMode}
        maxLength={props.maxLength}
        defaultValue={props.value}
        aria-describedby={props.error ? `${hintId} ${errorId}` : hintId}
        aria-invalid={props.error || undefined}
      />
      {props.error ? (
        <p className="lx-error" id={errorId}>
          <Icon name="alert" className="lx-error__icon" />
          {adminText.fieldError[props.name]}
        </p>
      ) : null}
    </div>
  );
}

const FIELDS: readonly {
  readonly name: RentalConfirmField;
  readonly label: string;
  readonly hint: string;
  readonly decimal?: true;
  readonly maxLength: number;
}[] = [
  {
    name: 'channel',
    label: adminText.fields.channel,
    hint: adminText.fields.channelHint,
    maxLength: 40,
  },
  {
    name: 'external_reference',
    label: adminText.fields.external_reference,
    hint: adminText.fields.external_referenceHint,
    maxLength: 120,
  },
  {
    name: 'authorization_ref',
    label: adminText.fields.authorization_ref,
    hint: adminText.fields.authorization_refHint,
    maxLength: 255,
  },
  {
    name: 'gross',
    label: adminText.fields.gross,
    hint: adminText.fields.grossHint,
    decimal: true,
    maxLength: 24,
  },
  {
    name: 'retained',
    label: adminText.fields.retained,
    hint: adminText.fields.retainedHint,
    decimal: true,
    maxLength: 24,
  },
];

/** Confirmação do Admin (D1, D2): só fatos declarados; repasse, comissão e líquido vêm do servidor depois do COMMIT. */
export function RentalConfirmForm(props: {
  readonly idempotencyKey: string;
  readonly offerId: string;
  readonly secondHomeId: string;
}) {
  const [state, action] = useActionState<RentalConfirmFormState, FormData>(confirmRentalAction, {
    key: props.idempotencyKey,
    values: {},
    fieldErrors: {},
    rejection: null,
  });
  return (
    <form className="lx-form" action={action} noValidate aria-label={adminText.confirmTitle}>
      <input type="hidden" name="offer_id" value={props.offerId} />
      <input type="hidden" name="second_home_id" value={props.secondHomeId} />
      {state.rejection === null ? null : (
        <Rejection
          message={adminText.refusals[state.rejection] ?? adminText.refusals.unexpected!}
        />
      )}
      {FIELDS.map((field) => (
        <TextField
          key={field.name}
          name={field.name}
          label={field.label}
          hint={field.hint}
          value={state.values[field.name] ?? ''}
          error={state.fieldErrors[field.name] === true}
          inputMode={field.decimal ? 'decimal' : undefined}
          maxLength={field.maxLength}
        />
      ))}
      <div className="lx-form__actions">
        <Submit label={adminText.submit} pendingLabel={adminText.submitting} />
      </div>
    </form>
  );
}
