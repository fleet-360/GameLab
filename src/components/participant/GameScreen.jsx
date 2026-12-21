import React, { useEffect, useState } from 'react';
import { Check, Loader2 } from 'lucide-react';
import { SECOND_CHANCE_TEXT, SENDING_TEXT, chosenText, clockText, pointsText } from './copy';
import { ActionButton, Banner, Bar, ClockPill, Dots, LockedLabel, PayoffGrid, Players, Progress, Screen } from './parts';

/**
 * One interaction in progress, as the participant sees it (rules 1, 2, 6 and 13; Q19; spec section 8),
 * from the engine's PlayerView alone: Choose and Locked in the initial phase, YourTurn and TheirTurn
 * in the turn phase (docs/design/participant). Presentational: the live game and the researcher's
 * preview both render it. Buttons show only when the participant can act; `sending` locks them
 * between a click and its reply (rule 13).
 *
 * Props: view (PlayerView), total (the participant's interactions), seconds (the countdown against
 * server time, or null), sending, error, embedded, top (above the progress bar: the page's resume
 * bar), and the actions onInitial(index), onChange(index)
 * and onKeep(); without them the buttons do nothing (the preview).
 */
export default function GameScreen({ view, total, seconds = null, sending = false, error = '', embedded = false, top = null, onInitial, onChange, onKeep }) {
  const decision = view.status === 'in_progress' ? view.myDecision : null;
  const progress = <Progress current={view.interactionNumber} total={total} extra={seconds !== null && <ClockPill seconds={seconds} whose={view.countdown?.whose} />} />;
  const errorNote = error && <div className="pt-note is-error" role="alert">{error}</div>;
  const frame = (tone, body) => <Screen tone={tone} embedded={embedded} testId="game-screen">{top}{progress}{errorNote}{body}</Screen>;

  if (decision?.phase === 'initial') return frame('mine', <ChooseBody view={view} secondChance={decision.secondChance} sending={sending} onInitial={onInitial} />);
  if (view.phase === 'initial') return frame('neutral', <LockedBody view={view} seconds={seconds} />);
  if (view.turn === 'me') return frame('mine', <YourTurnBody view={view} seconds={seconds} sending={sending} onChange={onChange} onKeep={onKeep} />);
  return frame('theirs', <TheirTurnBody view={view} seconds={seconds} />);
}

/** The payoff of a pair from the viewer's side: { mine, other }. */
function payoffOf(view, myAction, otherAction) {
  const row = view.payoffTable.find(r => r.myAction === myAction && r.otherAction === otherAction);
  return row ? { mine: row.myPoints, other: row.otherPoints } : null;
}

const gives = (points) => points ? `את/ה תקבל/י ${pointsText(points.mine)}, השחקן השני יקבל ${pointsText(points.other)}` : '';
const current = view => view.revealed ? { myAction: view.myAction, otherAction: view.otherAction } : null;
const sendingBar = <Bar kind="sent" testId="choice-note"><Loader2 size={18} className="pt-spin" aria-hidden="true" />{SENDING_TEXT}</Bar>;

/** The first choice, made by both at once (rules 1, 2 and 4); the second chance's warning (rule 6). */
function ChooseBody({ view, secondChance, sending, onInitial }) {
  const [picked, setPicked] = useState(null);
  useEffect(() => setPicked(null), [view.interactionId, secondChance]);
  const single = view.mode === 'single';
  return <>
    {secondChance && <div className="pt-note is-warning" role="alert" data-testid="second-chance">{SECOND_CHANCE_TEXT}</div>}
    <Banner kind="mine" title="התור שלך לבחור" sub="שני השחקנים בוחרים עכשיו. השחקן השני לא יראה את הבחירה שלך עד ששניכם תבחרו." />
    <PayoffGrid rows={view.payoffTable} current={null} />
    <h2 className="pt-heading" style={{ fontSize: 20 }}>מה הבחירה שלך?</h2>
    <div className="pt-choices" role="group" aria-label="הבחירה שלך">
      {view.actions.mine.map((label, i) => <button key={i} type="button" className="pt-choice" aria-pressed={picked === i} disabled={sending} onClick={() => setPicked(i)}>
        {picked === i && <Check size={22} strokeWidth={3} aria-hidden="true" />}{label}
      </button>)}
    </div>
    <div className="pt-spacer" />
    {sending ? sendingBar : <ActionButton label={picked === null ? 'בחרו אפשרות' : 'זו הבחירה שלי'} testId="confirm-choice" disabled={picked === null}
      next={single ? 'אחרי ששניכם תבחרו, תראו את התוצאה. אין שינויים אחרי הבחירה.' : 'אחרי ששניכם תבחרו, תראו את שתי הבחירות יחד.'}
      onClick={() => picked !== null && onInitial?.(picked)} />}
  </>;
}

/** The choice is sent; the other player is still choosing (rule 1: their choice stays hidden). */
function LockedBody({ view, seconds }) {
  const myLabel = view.myAction === null ? '' : view.actions.mine[view.myAction];
  const theirs = view.countdown?.whose === 'other' && seconds !== null;
  return <>
    <Banner kind="sent" title="הבחירה שלך נשלחה" sub="עכשיו מחכים לשחקן השני. כשהוא יבחר, תראו את שתי הבחירות יחד." />
    <div className="pt-players">
      <div className="pt-player is-final">
        <span className="pt-player-who">הבחירה שלך</span>
        <strong className="pt-player-action">{myLabel}</strong>
        <LockedLabel />
      </div>
      <div className="pt-player is-pending">
        <span className="pt-avatar is-other" aria-hidden="true">2</span>
        <span className="pt-player-who">השחקן השני</span>
        <Dots label="השחקן השני בוחר" />
        <span className="pt-thinking">בוחר עכשיו{theirs ? ` · נותרו ${clockText(seconds)}` : ''}</span>
      </div>
    </div>
    <PayoffGrid rows={view.payoffTable} current={null} />
    <p className="pt-small">{view.mode === 'single' ? 'כשהשחקן השני יבחר, תראו את התוצאה.' : 'אחרי ששניכם תבחרו, המערכת תגריל מי מקבל ראשון אפשרות לשנות את הבחירה.'}</p>
    <div className="pt-spacer" />
    <Bar kind="sent" testId="choice-note">{chosenText(myLabel)}</Bar>
  </>;
}

/** Why the turn is the viewer's: the draw, the other player's keep, or their change (rule 1). */
function yourTurnReason(view) {
  if (view.changeCount > 0) return `השחקן השני שינה ל־${view.actions.other[view.otherAction]}`;
  if (view.firstMover === 'me') return 'הוגרלת לקבל ראשון/ה אפשרות לשנות';
  return 'השחקן השני השאיר את הבחירה שלו. עכשיו תורך';
}

function theirTurnReason(view) {
  const mine = view.actions.mine[view.myAction];
  if (view.changeCount > 0) return `שינית ל־${mine}. עכשיו הוא יכול להגיב.`;
  if (view.firstMover === 'me') return `השארת את ${mine}. עכשיו הוא יכול לשנות.`;
  return 'שתי הבחירות נחשפו. השחקן השני הוגרל לקבל ראשון אפשרות לשנות.';
}

function players(view, active) {
  return <Players active={active}
    mine={{ who: active === 'me' ? 'את/ה · התור שלך' : 'את/ה', label: view.actions.mine[view.myAction], points: view.points?.mine ?? 0 }}
    other={{ who: active === 'other' ? 'השחקן השני · מחליט' : 'השחקן השני', label: view.actions.other[view.otherAction], points: view.points?.other ?? 0 }} />;
}

/**
 * The viewer's turn: change or keep (rule 1). With two actions the change button names the other
 * action; with three or four it first shows the other actions as cards, then the confirm button.
 * Under each button, what happens next, from the engine (afterKeep).
 */
function YourTurnBody({ view, seconds, sending, onChange, onKeep }) {
  const [choosing, setChoosing] = useState(false);
  const [picked, setPicked] = useState(null);
  useEffect(() => { setChoosing(false); setPicked(null); }, [view.interactionId, view.version]);
  const myLabel = view.actions.mine[view.myAction];
  const others = view.actions.mine.map((label, i) => ({ label, i })).filter(a => a.i !== view.myAction);
  const target = others.length === 1 ? others[0].i : picked;
  const changeNext = 'אחרי שינוי, התור עובר לשחקן השני';
  const keepNext = view.afterKeep === 'pass' ? 'אם תשאיר/י, השחקן השני יקבל הזדמנות לשנות' : 'אם תשאיר/י, האינטראקציה תסתיים';
  const dial = <span className="pt-dial is-mine" aria-hidden="true">{seconds === null ? '' : clockText(seconds)}</span>;

  return <>
    <Banner kind="mine" lead={dial} title="התור שלך!" sub={yourTurnReason(view)} />
    {players(view, 'me')}
    <PayoffGrid rows={view.payoffTable} current={current(view)} />
    <div className="pt-spacer" />
    {sending ? sendingBar : <>
      {choosing && others.length > 1 && <div className="pt-choices" role="group" aria-label="לשנות ל־">
        {others.map(a => <button key={a.i} type="button" className="pt-choice is-compact" aria-pressed={picked === a.i} onClick={() => setPicked(a.i)}>
          {a.label}<span className="pt-choice-points">{gives(payoffOf(view, a.i, view.otherAction))}</span>
        </button>)}
      </div>}
      {others.length > 1 && !choosing
        ? <ActionButton label="לשנות את הבחירה" sub="לבחור אפשרות אחרת" next={changeNext} testId="change" onClick={() => setChoosing(true)} />
        : <ActionButton label={target === null ? 'בחרו למה לשנות' : `לשנות ל־${view.actions.mine[target]}`} testId="change" disabled={target === null}
            sub={target === null ? '' : gives(payoffOf(view, target, view.otherAction))} next={changeNext}
            onClick={() => target !== null && onChange?.(target)} />}
      <ActionButton variant="secondary" label={`להשאיר: ${myLabel}`} next={keepNext} testId="keep" onClick={() => onKeep?.()} />
    </>}
  </>;
}

/** The other player's turn: nothing to click (rule 13), and what their decision leads to. */
function TheirTurnBody({ view, seconds }) {
  const left = view.countdown?.whose === 'other' && seconds !== null ? ` · נותרו לו ${clockText(seconds)}` : '';
  const dots = <span className="pt-dial is-theirs" aria-hidden="true"><Dots label="" /></span>;
  return <>
    <Banner kind="theirs" lead={dots} title="התור של השחקן השני" sub={`הוא מחליט אם לשנות${left}`} />
    <div className="pt-note"><Check size={20} strokeWidth={3} color="#3b4cb8" aria-hidden="true" />{theirTurnReason(view)}</div>
    {players(view, 'other')}
    <PayoffGrid rows={view.payoffTable} current={current(view)} />
    <div className="pt-spacer" />
    <Bar kind="theirs" testId="no-click">{view.afterKeep === 'pass' ? 'אין צורך ללחוץ. אם הוא ישאיר או ישנה, התור יעבור אליך.' : 'אין צורך ללחוץ. אם הוא ישנה, התור יחזור אליך.'}</Bar>
  </>;
}
