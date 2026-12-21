// The participant screens' fixed texts. Those a rule or a settled question fixes are kept word for
// word, marked with it; the rest follow the mockups in docs/design/participant.

// Rule 13: the two texts after a click.
export const SENDING_TEXT = 'הבחירה נשלחת…';
export const chosenText = label => `בחרת: ${label} · ממתינים לשחקן השני`;

// Texts by reason code (docs/port-map.md, "JoinExperiment reason texts"); left_while_waiting uses Q37's text.
export const REASON_TEXT = {
  quiz_failed: 'לא עברתם את בדיקת ההבנה בשני הניסיונות',
  no_heartbeat: 'החיבור שלכם לא היה פעיל כשהגיע תורכם להחליט',
  turn_not_seen: 'ההחלטה לא נפתחה אצלכם בזמן',
  left_while_waiting: 'ההמתנה לשידוך הסתיימה: לא הייתם מחוברים כמה דקות, או שזמן המפגש הסתיים.',
  missed_both_chances: 'לא נענו ההחלטות בזמן הנדרש',
};
export const FALLBACK_REASON = 'לא ניתן להמשיך בניסוי.';
export const QUIZ_RETRY_TEXT = 'לפחות תשובה אחת אינה נכונה. קראו שוב את ההוראות ונסו פעם נוספת.'; // Q18
export const FULL_TEXT = 'הניסוי מלא כרגע, נסו שוב בעוד כמה דקות'; // rule 16
export const SECOND_CHANCE_TEXT = 'הזמן נגמר לפני שבחרתם פעולה. זוהי הזדמנות נוספת ואחרונה.'; // rule 6

// Q17: the notice above the waiting screen after an interaction was cut short, by end_reason.
const DROPOUT_NOTICE = 'השחקן השני התנתק באמצע האינטראקציה, והיא לא תיספר. מחפשים לכם שחקן חדש.';
export const CUT_SHORT_NOTICE = {
  no_heartbeat: DROPOUT_NOTICE,
  turn_not_seen: DROPOUT_NOTICE,
  missed_both_chances: 'השחקן השני לא בחר פעולה בזמן, והאינטראקציה לא תיספר. מחפשים לכם שחקן חדש.',
};

/** Seconds as m:ss, for the countdowns. */
export const clockText = seconds => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

/** Points as the engine gives them (a number), in the table's form: no trailing zeros. */
export const pointsText = points => String(Number(points));

export const shekels = amount => `₪ ${(Number(amount) || 0).toFixed(2)}`;
