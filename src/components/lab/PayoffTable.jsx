import React from 'react';
import { rowsFor, money, payoutLimits } from '@/components/lab/gameHelpers';
const VIEW_HEADERS = ['הבחירה שלך', 'בחירת השחקן האחר', 'הנקודות שלך', 'הנקודות של השחקן האחר'];

/**
 * The game screen's table: the view's rows, already from the player's point of view (each
 * player's rows follow their own actions), with the current pair of actions marked.
 */
function ViewTable({ rows, current }) {
  return <div className="table-scroll"><table className="payoff-table"><thead><tr>{VIEW_HEADERS.map(h => <th key={h}>{h}</th>)}</tr></thead><tbody>{rows.map(row => {
    const now = !!current && row.myAction === current.myAction && row.otherAction === current.otherAction;
    return <tr key={`${row.myAction}-${row.otherAction}`} className={now ? 'current-pair' : undefined} aria-current={now ? 'true' : undefined}><td>{row.myLabel}</td><td>{row.otherLabel}</td><td><span className="points-pill">{row.myPoints}</span></td><td>{row.otherPoints}</td></tr>;
  })}</tbody></table></div>;
}

export default function PayoffTable({ game, role = 1, editable = false, onChange, errors, rows: viewRows, current }) {
  if (viewRows) return <ViewTable rows={viewRows} current={current} />;
  const rows = rowsFor(game);
  const update = (index, field, value) => onChange(rows.map((row, i) => i === index ? { ...row, [field]: value === '' ? '' : Number(value) } : row));
  // A cell's own problem, or its row's (a missing pair is reported on payoffs.a1.a2).
  const problem = (row, f) => errors?.get(`payoffs.${row.a1}.${row.a2}.${f}`) ?? errors?.get(`payoffs.${row.a1}.${row.a2}`);
  const cellProblems = editable && errors ? [...new Set([...errors].filter(([field]) => field.startsWith('payoffs')).map(([, message]) => message))] : [];
  // Q29: the engine's maximum payouts, once the table and the conversion rate are valid.
  const limits = editable ? payoutLimits(game) : null;
  return <div><div className="table-scroll"><table className="payoff-table"><thead><tr>{(editable ? ['פעולת שחקן 1', 'פעולת שחקן 2', 'נקודות שחקן 1', 'נקודות שחקן 2'] : VIEW_HEADERS).map(h => <th key={h}>{h}</th>)}</tr></thead><tbody>{rows.map((row, i) => <tr key={`${row.a1}-${row.a2}`}><td>{role === 1 ? game.actions1[row.a1] : game.actions2[row.a2]}</td><td>{role === 1 ? game.actions2[row.a2] : game.actions1[row.a1]}</td>{editable ? ['p1', 'p2'].map(f => <td key={f}><input aria-label={`נקודות ${f === 'p1' ? 'שחקן 1' : 'שחקן 2'} בשילוב ${i + 1}`} aria-invalid={problem(row, f) ? true : undefined} title={problem(row, f)} type="number" step="any" dir="ltr" value={row[f] ?? ''} onChange={e => update(i, f, e.target.value)} /></td>) : <><td><span className="points-pill">{role === 1 ? row.p1 : row.p2}</span></td><td>{role === 1 ? row.p2 : row.p1}</td></>}</tr>)}</tbody></table></div>{cellProblems.map(message => <small className="field-error" role="alert" key={message}>{message}</small>)}{editable && <div className="payoff-summary">{[['מקסימום לשחקן 1', limits?.player1], ['מקסימום לשחקן 2', limits?.player2], ['מקסימום לזוג', limits?.pair]].map(([label, value]) => <div key={label}><small>{label}</small><b>{value === undefined ? '—' : money(value)}</b></div>)}</div>}</div>;
}
