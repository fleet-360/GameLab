import React, { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { previewSamples, previewSeconds } from '@/lib/preview-samples';
import { CUT_SHORT_NOTICE, QUIZ_RETRY_TEXT } from '@/components/participant/copy';
import GameScreen from '@/components/participant/GameScreen';
import { ExcludedScreen, FinalScreen, InstructionsScreen, JoinScreen, MessageScreen, QuizScreen, ResultScreen, WaitingScreen } from '@/components/participant/screens';

/**
 * The researcher's participant preview (spec sections 3, 5 and 15): every participant screen,
 * exactly as a participant of this role sees it, rendered by the live screens' own components and
 * fed with sample states the engine makes (src/lib/preview-samples.ts). The buttons move through the
 * screens as a participant would; the quiz checks the answers here, in the editor. Nothing is sent
 * or saved.
 */
const SCREENS = [
  { id: 'join', label: 'הזדהות' },
  { id: 'instructions', label: 'הוראות' },
  { id: 'quiz', label: 'בדיקת הבנה' },
  { id: 'waiting', label: 'מחפשים שותף' },
  { id: 'choose', label: 'בחירה ראשונה', game: true },
  { id: 'secondChance', label: 'הזדמנות שנייה', game: true },
  { id: 'sent', label: 'הבחירה נשלחה', game: true },
  { id: 'reveal', label: 'חשיפה והגרלה', game: true },
  { id: 'theirTurn', label: 'התור של השחקן השני', game: true },
  { id: 'yourTurn', label: 'התור שלך', game: true },
  { id: 'result', label: 'תוצאה', game: true },
  { id: 'oneShotChoose', label: 'חד־פעמי: בחירה', game: true },
  { id: 'oneShotReveal', label: 'חד־פעמי: חשיפה', game: true },
  { id: 'partnerLeft', label: 'השחקן השני עזב' },
  { id: 'final', label: 'סיום ותשלום', game: true },
  { id: 'excluded', label: 'לא עבר את הבדיקה' },
];

export default function PreviewFlow({ game, role }) {
  const samples = useMemo(() => previewSamples(game, role), [game, role]);
  const [screen, setScreen] = useState('join');
  const [identifier, setIdentifier] = useState('');
  const [attempts, setAttempts] = useState(0);
  const [answers, setAnswers] = useState({});
  const index = SCREENS.findIndex(s => s.id === screen);
  const go = id => setScreen(id);
  const experiment = { title: 'ניסוי לדוגמה', gameTitle: game.title || 'משחק חדש', identifierLabel: 'קוד משתתף' };
  const questions = game.questions ?? [];

  const submitQuiz = () => {
    const correct = questions.every((q, i) => q.correct_index === answers[i]);
    setAnswers({});
    if (correct) { setAttempts(0); go('waiting'); return; }
    if (attempts === 0) { setAttempts(1); go('instructions'); return; }
    setAttempts(0); go('excluded');
  };

  const render = () => {
    const meta = SCREENS[index];
    if (meta.game && !samples) return <MessageScreen embedded icon="error" warning title="אין עדיין מסכי משחק" text="השלימו לכל שחקן לפחות שתי פעולות, ונקודות לכל צירוף פעולות, כדי לראות את מסכי המשחק." />;
    const s = samples;
    const total = s?.total ?? 3;
    const gameScreen = (view, actions = {}) => <GameScreen embedded view={view} total={total} seconds={previewSeconds(view)} {...actions} />;
    switch (screen) {
      case 'join': return <JoinScreen embedded experiment={experiment} value={identifier} onValue={setIdentifier} canSubmit={!!identifier.trim()} onSubmit={() => go('instructions')} />;
      case 'instructions': return <InstructionsScreen embedded experiment={experiment} game={game} retry={attempts === 1} onNext={() => go(questions.length ? 'quiz' : 'waiting')} />;
      case 'quiz': return questions.length
        ? <QuizScreen embedded questions={questions} attempts={attempts} answers={answers} onAnswer={(q, o) => setAnswers(a => ({ ...a, [q]: o }))} onBack={() => go('instructions')} onSubmit={submitQuiz} />
        : <MessageScreen embedded icon="done" title="אין שאלות בדיקה" text="במשחק הזה אין שאלות, והמשתתפים עוברים מההוראות ישר לשידוך." />;
      case 'waiting': return <WaitingScreen embedded total={total} next={{ number: 1, isTest: false }} pooled={3} updatedSeconds={2} />;
      case 'choose': return gameScreen(s.choose, { onInitial: () => go('sent') });
      case 'secondChance': return gameScreen(s.secondChance, { onInitial: () => go('sent') });
      case 'sent': return gameScreen(s.sent);
      case 'reveal': return gameScreen(s.reveal, { onChange: () => go('theirTurn'), onKeep: () => go('theirTurn') });
      case 'theirTurn': return gameScreen(s.theirTurn);
      case 'yourTurn': return gameScreen(s.yourTurn, { onChange: () => go('result'), onKeep: () => go('result') });
      case 'result': return <ResultScreen embedded view={s.result} total={total} left={total - 1} secondsLeft={10} onNext={() => go('final')} />;
      case 'oneShotChoose': return gameScreen(s.oneShotChoose, { onInitial: () => go('oneShotReveal') });
      case 'oneShotReveal': return <ResultScreen embedded view={s.oneShotReveal} total={total} left={total - 1} secondsLeft={10} onNext={() => go('final')} />;
      case 'partnerLeft': return <WaitingScreen embedded total={total} next={{ number: 1, isTest: false }} pooled={2} updatedSeconds={1} notice={CUT_SHORT_NOTICE.no_heartbeat} />;
      case 'final': return <FinalScreen embedded payment={{ ...s.payment, interactionNumber: total, isTest: true }} total={total} />;
      case 'excluded': return <ExcludedScreen embedded reason="quiz_failed" />;
      default: return null;
    }
  };

  return <div className="preview-body preview-participant">
    <div className="preview-screens" role="tablist" aria-label="מסכי המשתתף">
      {SCREENS.map(s => <button key={s.id} type="button" role="tab" aria-selected={s.id === screen} className={s.id === screen ? 'selected' : ''} onClick={() => go(s.id)}>{s.label}</button>)}
    </div>
    <div className="preview-stepper">
      <button type="button" aria-label="המסך הקודם" disabled={index === 0} onClick={() => go(SCREENS[index - 1].id)}><ChevronRight size={18} /></button>
      <span>{index + 1} / {SCREENS.length} · {SCREENS[index].label}{screen === 'instructions' && attempts === 1 ? ` · ${QUIZ_RETRY_TEXT.split('.')[0]}` : ''}</span>
      <button type="button" aria-label="המסך הבא" disabled={index === SCREENS.length - 1} onClick={() => go(SCREENS[index + 1].id)}><ChevronLeft size={18} /></button>
    </div>
    <div className="preview-phone" data-testid="preview-phone" tabIndex={0} role="region" aria-label="המסך כפי שהמשתתף רואה אותו">{render()}</div>
  </div>;
}
