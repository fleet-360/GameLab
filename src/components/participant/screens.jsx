import React from 'react';
import { AlertTriangle, ArrowLeft, CalendarClock, Check, CheckCircle2, Eye, Loader2, Lock, RefreshCw, SearchX, Users } from 'lucide-react';
import { payoffTable } from '@/engine';
import SafeInstructions from '@/components/lab/SafeInstructions';
import { FALLBACK_REASON, QUIZ_RETRY_TEXT, REASON_TEXT, pointsText, shekels } from './copy';
import { ActionButton, PayoffGrid, Players, Progress, Screen } from './parts';

/**
 * The participant screens around the game (docs/design/participant): waiting for a partner, the
 * result, the final screen, and the entry screens the mockups leave out, drawn in the same style.
 * All presentational, fed by props: the live join page and the researcher's preview render them.
 */

/** Waiting for a partner (Main). `next` is the participant's next interaction: { number, isTest }. */
export function WaitingScreen({ total, next, pooled, updatedSeconds, notice, error, embedded, top }) {
  return <Screen embedded={embedded} testId="lobby">
    {top}
    <Progress current={next.number} total={total} />
    {notice && <div className="pt-note is-warning" role="status" data-testid="lobby-notice">{notice}</div>}
    {error && <div className="pt-note is-error" role="alert">{error}</div>}
    <div className="pt-center">
      <div className="pt-match" aria-hidden="true">
        <span className="pt-match-glow" />
        <span className="pt-match-pair"><span className="pt-match-me">את/ה</span><span className="pt-match-unknown">?</span></span>
      </div>
      <h1 className="pt-title">מחפשים לך שותף למשחק</h1>
      <p className="pt-lead">ברגע שיימצא משתתף נוסף, המשחק יתחיל לבד. אין צורך ללחוץ על כלום.</p>
      <div className="pt-stats">
        <div className="pt-stat"><strong className="is-green" data-testid="lobby-pooled">{pooled ?? '—'}</strong><span>ממתינים עכשיו</span></div>
        <div className="pt-stat"><strong>אינטראקציה {next.number}</strong><span>{next.isTest ? 'אינטראקציית המבחן' : 'אינטראקציית למידה'}</span></div>
      </div>
    </div>
    <div className="pt-note is-warning"><AlertTriangle size={20} aria-hidden="true" />השאירו את החלון פתוח. אם תסגרו אותו, לא תוכלו לחזור לניסוי.</div>
    <p className="pt-small" data-testid="lobby-updated">{updatedSeconds === null ? 'מתחברים…' : updatedSeconds <= 1 ? 'עודכן עכשיו' : `עודכן לפני ${updatedSeconds} שניות`}</p>
  </Screen>;
}

/** What is left after this interaction, for the result screen's note. */
function remainingText(isTest, left) {
  if (isTest || left <= 0) return 'זו הייתה אינטראקציית המבחן.';
  if (left === 1) return 'זו הייתה אינטראקציית למידה. נשארה עוד אינטראקציה אחת: אינטראקציית המבחן.';
  return `זו הייתה אינטראקציית למידה. נשארו עוד ${left} אינטראקציות, האחרונה היא אינטראקציית המבחן.`;
}

/**
 * The interaction's result (Q19, Q21): both final choices and points, why it ended, and the way on.
 * In one-shot mode this is the reveal (rule 2). `left` counts the participant's interactions still
 * to play; `secondsLeft` is the automatic move on.
 */
export function ResultScreen({ view, total, left, secondsLeft, onNext, embedded, top }) {
  const single = view.mode === 'single';
  const why = single
    ? 'שניכם בחרתם בו־זמנית, ושתי הבחירות נחשפו יחד. זו התוצאה.'
    : view.endedBy === 'me' ? 'השארת את הבחירה שלך, ולכן זו התוצאה הסופית.' : 'השחקן השני השאיר את הבחירה שלו, ולכן זו התוצאה הסופית.';
  const last = left <= 0;
  return <Screen embedded={embedded} testId="result-screen">
    {top}
    <Progress current={view.interactionNumber} total={total} />
    <div className="pt-center" style={{ flex: 'none', gap: 14, paddingTop: 8 }}>
      <span className="pt-badge" aria-hidden="true">{single ? <Eye size={46} strokeWidth={2.6} /> : <Check size={52} strokeWidth={3} />}</span>
      <h1 className="pt-title">{single ? 'הבחירות נחשפו' : 'האינטראקציה הסתיימה'}</h1>
      <p className="pt-lead">{why}</p>
    </div>
    <Players testId="result" final
      mine={{ who: 'את/ה בחרת', label: view.actions.mine[view.myAction], points: view.points?.mine ?? 0 }}
      other={{ who: 'השחקן השני בחר', label: view.actions.other[view.otherAction], points: view.points?.other ?? 0 }} />
    <PayoffGrid rows={view.payoffTable} current={{ myAction: view.myAction, otherAction: view.otherAction }} />
    <div className="pt-note is-grey">{remainingText(view.isTest, left)}</div>
    <div className="pt-spacer" />
    <ActionButton label={`${last ? 'לסיכום הניסוי' : 'לאינטראקציה הבאה'} (${secondsLeft})`} testId="next-interaction"
      next={`המעבר יקרה לבד בעוד ${secondsLeft} שניות`} onClick={() => onNext?.()} />
  </Screen>;
}

/** The final screen (rule 11): the amount, the paid interaction, and how the amount was reached. */
export function FinalScreen({ payment, total, embedded, top }) {
  return <Screen embedded={embedded} testId="final-screen">
    {top}
    <Progress current={total} total={total} />
    <div className="pt-center" style={{ flex: 'none', gap: 14, paddingTop: 8 }}>
      <span className="pt-eyebrow">סיימת את הניסוי</span>
      <h1 className="pt-title">תודה על ההשתתפות!</h1>
    </div>
    <div className="pt-pay">
      <span style={{ fontWeight: 700 }}>התשלום שלך</span>
      <strong className="pt-pay-amount" data-testid="payment-amount" dir="ltr" style={{ textAlign: 'right' }}>{shekels(payment?.amount)}</strong>
      {payment && <span data-testid="paid-interaction">לפי אינטראקציה {payment.interactionNumber} · {payment.isTest ? 'אינטראקציית המבחן' : 'אינטראקציית למידה'}</span>}
    </div>
    {payment && <div className="pt-details">
      <div><span>הבחירה שלך</span><strong>{payment.myAction}</strong></div>
      <div><span>בחירת השחקן השני</span><strong>{payment.otherAction}</strong></div>
      <div><span>הנקודות שלך</span><strong>{pointsText(payment.points)} × {payment.conversion} ₪ לנקודה</strong></div>
    </div>}
    <p className="pt-small" style={{ fontSize: 14, lineHeight: 1.6 }}>אינטראקציה אחת נבחרה לתשלום בהגרלה: לרוב המבחן, ולפעמים אחת מאינטראקציות הלמידה. אפשר לסגור את החלון.</p>
  </Screen>;
}

function Header({ experiment, step }) {
  return <div className="pt-header">
    {step && <span className="pt-step">{step}</span>}
    {experiment && <><h1>{experiment.title}</h1>{experiment.gameTitle && <p>{experiment.gameTitle}</p>}</>}
  </div>;
}

/** Step 1: the identifier (rule 12). */
export function JoinScreen({ experiment, value, onValue, onSubmit, busy, error, canSubmit, embedded, top }) {
  const label = experiment?.identifierLabel || 'קוד משתתף';
  return <Screen embedded={embedded} testId="join-screen">
    {top}
    <Header experiment={experiment} step="שלב 1 מתוך 4 · הזדהות" />
    <form className="pt-card" onSubmit={e => { e.preventDefault(); onSubmit?.(); }}>
      <label className="pt-field">{label}
        <input value={value} onChange={e => onValue?.(e.target.value)} placeholder={label} autoComplete="off" autoFocus={!embedded} />
      </label>
      <p className="pt-small" style={{ textAlign: 'right' }}>אפשר להשתתף פעם אחת בלבד בכל ניסוי.</p>
      {error && <div className="pt-note is-error" role="alert">{error}</div>}
      <button type="submit" className="pt-button is-primary" disabled={busy || !canSubmit}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>{busy ? <Loader2 size={20} className="pt-spin" aria-hidden="true" /> : <ArrowLeft size={20} aria-hidden="true" />}מעבר להוראות</span>
      </button>
    </form>
  </Screen>;
}

/** Step 2: the game's instructions, and its payoff table if the researcher shows it. */
export function InstructionsScreen({ experiment, game, retry, error, onNext, embedded, top }) {
  return <Screen embedded={embedded} testId="instructions-screen">
    {top}
    <Header experiment={experiment} step={`שלב 2 מתוך 4 · הוראות המשחק${retry ? ' · ניסיון שני' : ''}`} />
    {retry && <div className="pt-note is-warning" role="alert">{QUIZ_RETRY_TEXT}</div>}
    <div className="pt-card">
      {game.instructions ? <div className="pt-instructions"><SafeInstructions html={game.instructions} /></div> : <p className="pt-small">טרם נוספו הוראות.</p>}
      {game.show_table && <PayoffGrid rows={payoffTable(game, 1)} current={null} />}
    </div>
    {error && <div className="pt-note is-error" role="alert">{error}</div>}
    <div className="pt-spacer" />
    <ActionButton label="מעבר לבדיקת הבנה" next="אחרי ההוראות יש כמה שאלות קצרות" onClick={() => onNext?.()} />
  </Screen>;
}

/** Step 3: the comprehension check (rule 10). The options only: correct answers never reach this screen. */
export function QuizScreen({ questions, attempts, answers, onAnswer, onBack, onSubmit, busy, error, embedded, top }) {
  const allAnswered = questions.every((_, i) => answers[i] !== undefined);
  return <Screen embedded={embedded} testId="quiz-screen">
    {top}
    <div className="pt-header">
      <span className="pt-step">שלב 3 מתוך 4 · בדיקת הבנה</span>
      <h1>בדיקת הבנה</h1>
      <p>ניסיון {attempts + 1} מתוך 2 · ענו על כל השאלות</p>
    </div>
    {questions.map((q, i) => <fieldset className="pt-card pt-question" key={i} style={{ margin: 0 }}>
      <legend className="pt-heading" style={{ fontSize: 18, lineHeight: 1.35, padding: 0, float: 'right', width: '100%' }}>{i + 1}. {q.question}</legend>
      {q.options.map((opt, j) => <label key={j} className="pt-option">
        <input type="radio" name={`q-${i}`} checked={answers[i] === j} onChange={() => onAnswer?.(i, j)} />{opt}
      </label>)}
    </fieldset>)}
    {error && <div className="pt-note is-error" role="alert">{error}</div>}
    <ActionButton label="בדיקת התשובות" testId="submit-quiz" disabled={busy || !allAnswered}
      next={attempts === 0 ? 'טעות אחת מחזירה להוראות לניסיון נוסף' : 'זה הניסיון האחרון'} onClick={() => onSubmit?.()} />
    <ActionButton variant="secondary" label="חזרה להוראות" onClick={() => onBack?.()} />
  </Screen>;
}

const MESSAGE_ICON = {
  loading: <Loader2 size={40} className="pt-spin" />,
  lock: <Lock size={40} />,
  calendar: <CalendarClock size={40} />,
  users: <Users size={40} />,
  missing: <SearchX size={40} />,
  error: <AlertTriangle size={40} />,
  done: <CheckCircle2 size={40} />,
};

/** A screen with one message: loading, closed, outside the window, full, not found, error, excluded. */
export function MessageScreen({ icon, warning, title, text, textTestId, children, embedded, top, testId }) {
  return <Screen embedded={embedded} testId={testId}>
    {top}
    <div className="pt-center">
      <span className={`pt-icon${warning ? ' is-warning' : ''}`} aria-hidden="true">{MESSAGE_ICON[icon]}</span>
      {title && <h1 className="pt-title">{title}</h1>}
      {text && <p className="pt-lead" data-testid={textTestId}>{text}</p>}
      {children}
    </div>
  </Screen>;
}

export function ExcludedScreen({ reason, embedded, top }) {
  return <MessageScreen icon="error" warning title="ההשתתפות הסתיימה" text={REASON_TEXT[reason] || FALLBACK_REASON} embedded={embedded} top={top} testId="excluded-screen">
    <p className="pt-small">תודה על הזמן שהקדשתם. אפשר לסגור את החלון.</p>
  </MessageScreen>;
}

export function RetryButton({ onClick }) {
  return <button type="button" className="pt-button is-secondary" style={{ maxWidth: 260 }} onClick={onClick}>
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}><RefreshCw size={18} aria-hidden="true" />ניסיון חוזר</span>
  </button>;
}
