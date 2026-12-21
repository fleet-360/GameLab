import React from 'react';
import { Clock, Lock } from 'lucide-react';
import { clockText, pointsText } from './copy';
import './participant.css';

/**
 * The building blocks of the participant screens (docs/design/participant). Every screen is one of
 * these frames with a tone: neutral, mine (the participant's turn, orange), theirs (the other
 * player's turn, blue). The researcher's preview renders the same screens, embedded.
 */
export function Screen({ tone = 'neutral', embedded = false, testId, children }) {
  return <div className={`pt${embedded ? ' is-embedded' : ''}`} data-tone={tone} dir="rtl" data-testid={testId}>
    <div className="pt-column">{children}</div>
  </div>;
}

/** "N מתוך M" over the participant's own interactions; `extra` (the countdown pill) follows it. */
export function Progress({ current, total, extra }) {
  const n = Math.max(0, Math.min(current, total));
  const full = total > 0 && n >= total;
  return <div className="pt-top">
    <div className="pt-progress" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={n} aria-label="התקדמות בניסוי"><span style={{ width: `${total ? (100 * n) / total : 0}%` }} /></div>
    <span className={`pt-progress-label${full ? ' is-full' : ''}`} data-testid="game-interaction">{n} מתוך {total}</span>
    {extra}
  </div>;
}

/** The countdown pill, against server time (rule 13); while the other player decides, their time (Q16). */
export function ClockPill({ seconds, whose = 'me' }) {
  const mine = whose === 'me';
  return <span className={`pt-clock${mine && seconds <= 5 ? ' is-urgent' : ''}`} data-testid="countdown" role="timer"
    aria-label={mine ? `נותרו ${seconds} שניות` : `לשחקן השני נותרו ${seconds} שניות`}>
    <Clock size={18} strokeWidth={2.4} aria-hidden="true" /><span dir="ltr">{clockText(seconds)}</span>
  </span>;
}

export function Dots({ label }) {
  return <span className="pt-dots" role="img" aria-label={label}><i /><i /><i /></span>;
}

export function Banner({ kind, title, sub, lead }) {
  return <div className={`pt-banner is-${kind}`} data-testid="turn-banner" role="status">
    {lead}
    <div className="pt-banner-text"><span className="pt-banner-title">{title}</span>{sub && <span className="pt-banner-sub">{sub}</span>}</div>
  </div>;
}

/** Both players' current choices and points (Q19). */
export function Players({ mine, other, active, final = false, testId = 'current-state' }) {
  return <div className="pt-players" data-testid={testId}>
    <div className={`pt-player${active === 'me' ? ' is-active-mine' : ''}${final ? ' is-final' : ''}`}>
      <span className="pt-player-who">{mine.who}</span>
      <strong className="pt-player-action">{mine.label}</strong>
      <strong className="pt-player-points is-mine">{pointsText(mine.points)} <small>נק׳</small></strong>
    </div>
    <div className={`pt-player${active === 'other' ? ' is-active-theirs' : ''}`}>
      <span className="pt-player-who">{other.who}</span>
      <strong className="pt-player-action">{other.label}</strong>
      <strong className="pt-player-points is-other">{pointsText(other.points)} <small>נק׳</small></strong>
    </div>
  </div>;
}

export function LockedLabel() {
  return <span className="pt-player-locked"><Lock size={14} strokeWidth={2.4} aria-hidden="true" />נעולה</span>;
}

const TABLE_HEADERS = ['הבחירה שלך', 'השחקן האחר', 'הנקודות שלך', 'הנקודות שלו'];

/** The payoff table from the player's point of view, the current outcome highlighted (spec section 8). */
export function PayoffGrid({ rows, current }) {
  return <table className="pt-table" aria-label="טבלת האפשרויות והנקודות">
    <thead><tr>{TABLE_HEADERS.map(h => <th key={h} scope="col">{h}</th>)}</tr></thead>
    <tbody>{rows.map(row => {
      const now = !!current && row.myAction === current.myAction && row.otherAction === current.otherAction;
      return <tr key={`${row.myAction}-${row.otherAction}`} aria-current={now ? 'true' : undefined}>
        <td>{row.myLabel}</td><td>{row.otherLabel}</td><td className="is-mine-points">{pointsText(row.myPoints)}</td><td>{pointsText(row.otherPoints)}</td>
      </tr>;
    })}</tbody>
  </table>;
}

/** A large raised button with what it does, and under it one line on what happens next. */
export function ActionButton({ variant = 'primary', label, sub, next, testId, ...props }) {
  return <div className="pt-action">
    <button type="button" className={`pt-button is-${variant}`} data-testid={testId} {...props}>
      <span>{label}</span>{sub && <span className="pt-button-sub">{sub}</span>}
    </button>
    {next && <span className="pt-next" data-testid={testId ? `${testId}-next` : undefined}>{next}</span>}
  </div>;
}

export function Bar({ kind, testId, children }) {
  return <div className={`pt-bar is-${kind}`} data-testid={testId} role="status">{children}</div>;
}
