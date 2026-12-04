'use client';

import { useState } from 'react';
import { luxchangePaths } from '../paths';
import { fullDate } from './deposit-format';
import { directMessages as text } from './i18n/direct-pt-br';
import { RequestMonth } from './request-month';
import { datesBetween, nextDay } from './request-format';

function monthsBetween(first: string, last: string) {
  const months: string[] = [];
  const cursor = new Date(`${first.slice(0, 7)}-01T00:00:00Z`);
  while (cursor.toISOString().slice(0, 7) <= last.slice(0, 7)) {
    months.push(cursor.toISOString().slice(0, 7));
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }
  return months;
}

/** Revisão de `[entrada, saída)` numa rota com os mesmos parâmetros da revisão Direct (`party`, `casa`, `entrada`, `saida`). */
function periodReview(
  path: string,
  party: string,
  home: string,
  checkin: string,
  checkout: string,
) {
  return `${path}?${new URLSearchParams({ party, casa: home, entrada: checkin, saida: checkout })}`;
}

/**
 * Calendário de noites do Inventário Luxtory (W23). W24: o Luxplus reutiliza a mesma seleção com a própria rota de
 * revisão e os próprios rótulos; sem esses props, o comportamento do Direct é o mesmo.
 */
export function DirectCalendar({
  dates,
  partyId,
  secondHomeId,
  maximumNights,
  reviewPath,
  labels,
}: {
  readonly dates: readonly string[];
  readonly partyId: string;
  readonly secondHomeId: string;
  readonly maximumNights: number;
  readonly reviewPath?: string;
  readonly labels?: { readonly calendar: string; readonly empty: string };
}) {
  const [month, setMonth] = useState(dates[0]?.slice(0, 7) ?? '');
  const [focus, setFocus] = useState<string | null>(null);
  const [checkin, setCheckin] = useState<string | null>(null);
  const [checkout, setCheckout] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  if (dates.length === 0) return <p className="lx-body">{labels?.empty ?? text.noHomes}</p>;
  const available = new Set(dates);
  const lastDate = nextDay(dates.at(-1)!);
  const months = monthsBetween(dates[0]!, lastDate);
  const selected = new Set(
    checkin === null ? [] : checkout === null ? [checkin] : datesBetween(checkin, checkout),
  );
  if (checkout !== null) selected.add(checkout);
  let lastCheckout = checkin;
  if (checkin !== null && checkout === null) {
    for (let count = 0; count < maximumNights && available.has(lastCheckout!); count++)
      lastCheckout = nextDay(lastCheckout!);
  }
  const canEnd = (date: string) =>
    checkin !== null &&
    checkout === null &&
    lastCheckout !== null &&
    date > checkin &&
    date <= lastCheckout;
  const canChoose = (date: string) =>
    canEnd(date) ||
    (available.has(date) && (checkin === null || checkout !== null || date <= checkin));
  const choose = (date: string) => {
    setInvalid(!canChoose(date));
    if (canEnd(date)) setCheckout(date);
    else if (canChoose(date)) {
      setCheckin(date);
      setCheckout(null);
    }
  };
  const hint = invalid ? text.invalidRange : checkin === null ? text.chooseStart : text.chooseEnd;
  return (
    <section className="lx-page-section" aria-labelledby="direct-dates">
      <h2 className="lx-display-s" id="direct-dates">
        {text.dates}
      </h2>
      <div className="lx-calendar lx-calendar--prl">
        <RequestMonth
          id="direct"
          caption={labels?.calendar ?? text.calendar}
          months={months}
          month={month}
          onMonth={setMonth}
          day={(date) => ({ status: available.has(date) ? 'on' : 'off', credits: null })}
          selected={selected}
          label={(date) =>
            `${fullDate(date)} · ${date === checkout ? text.selectedCheckout : available.has(date) ? text.available : canEnd(date) ? text.checkoutOnly : text.unavailable}`
          }
          canChoose={canChoose}
          onChoose={choose}
          focusDate={focus}
          onFocusDate={setFocus}
        />
        <div className="lx-calendar__selection" aria-live="polite">
          {checkin === null || checkout === null ? (
            hint
          ) : (
            <>
              <p>{`${fullDate(checkin)} — ${fullDate(checkout)}`}</p>
              {invalid ? <p>{hint}</p> : null}
            </>
          )}
        </div>
      </div>
      <div className="lx-page-header__actions">
        {checkin !== null && checkout !== null ? (
          <a
            className="lx-button lx-button--primary"
            href={
              reviewPath === undefined
                ? luxchangePaths.directReview(partyId, secondHomeId, checkin, checkout)
                : periodReview(reviewPath, partyId, secondHomeId, checkin, checkout)
            }
          >
            {text.inspect}
          </a>
        ) : null}
        {checkin === null ? null : (
          <button
            type="button"
            className="lx-button lx-button--secondary"
            onClick={() => {
              setCheckin(null);
              setCheckout(null);
              setInvalid(false);
            }}
          >
            {text.clear}
          </button>
        )}
      </div>
    </section>
  );
}
