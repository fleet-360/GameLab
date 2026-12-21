/**
 * Error codes shared by the HTTP layer, with the Hebrew text the screens show. An error body is
 * { error, code } (docs/port-map.md, "API layout"); screens show `error` and branch on `code`.
 */
export const ERROR_TEXT = {
  bad_request: 'הבקשה אינה תקינה.',
  body_too_large: 'הבקשה גדולה מדי.',
  not_found: 'הכתובת לא נמצאה.',
  method_not_allowed: 'הפעולה אינה נתמכת בכתובת זו.',
  internal: 'אירעה שגיאה בשרת. נסו שוב בעוד רגע.',
  misconfigured: 'השרת אינו מוגדר כראוי. פנו לצוות הניסוי.',
  db_unavailable: 'מסד הנתונים אינו זמין כרגע. נסו שוב בעוד רגע.',
  // Admin area (stage 2).
  unauthorized: 'נדרשת כניסת מנהל. היכנסו שוב.',
  wrong_password: 'סיסמה שגויה',
  too_many_logins: 'יותר מדי ניסיונות כניסה שגויים. נסו שוב בעוד כמה דקות.',
  invalid_input: 'יש לתקן את השדות המסומנים.',
  game_not_found: 'המשחק לא נמצא.',
  experiment_not_found: 'הניסוי לא נמצא.',
  game_read_only: 'המשחק אושר ולכן אינו ניתן לשינוי. שכפלו אותו כדי לערוך עותק.',
  game_wrong_status: 'לא ניתן לבצע את הפעולה במצב הנוכחי של המשחק.',
  experiment_frozen: 'משתתפים כבר הצטרפו לניסוי, ולכן אי אפשר לשנות את המשחק, מצב ההפעלה, זמן ההחלטה, מספר אינטראקציות הלמידה ויחס ההמרה.',
  window_in_use: 'משתתפים כבר הצטרפו לחלון הזה, ולכן אי אפשר להסיר אותו.',
  participant_not_found: 'לא נמצא משתתף עם המזהה הזה בניסוי.',
  release_refused: 'אפשר לשחרר רק משתתף שעדיין לא ענה על בדיקת ההבנה.',
  // Participant area (stage 3).
  identifier_invalid: 'לא ניתן לקבל את המזהה. הקלידו אותו ידנית, עד 64 תווים, בלי להעתיק ולהדביק.',
  already_joined: 'השתתפת כבר בניסוי זה. אין אפשרות להשתתף פעם נוספת.',
  full: 'הניסוי מלא כרגע, נסו שוב בעוד כמה דקות',
  outside_window: 'ההצטרפות לניסוי אינה פתוחה כרגע.',
  experiment_closed: 'הניסוי סגור, ולא ניתן להצטרף אליו.',
  token_invalid: 'פרטי ההשתתפות שנשמרו בדפדפן אינם תקפים. היכנסו שוב מקישור הניסוי.',
  token_expired: 'תוקף ההשתתפות שנשמרה בדפדפן הסתיים.',
  quiz_closed: 'בדיקת ההבנה אינה פתוחה עבורכם כעת.',
  quiz_not_passed: 'יש לעבור את בדיקת ההבנה לפני ההמתנה לשידוך.',
  // Live play (stage 4). The action refusals are the engine's ActionError codes (ACTION_ERROR_STATUS);
  // their 409 replies also carry the current state. Two keep the reference's wording (Q8).
  no_interaction: 'עדיין לא שובצתם לאינטראקציה.',
  ended: 'האינטראקציה כבר הסתיימה, והבחירה לא נקלטה.',
  initial_already_chosen: 'הבחירה הראשונית כבר נקבעה ואינה ניתנת לשינוי',
  not_your_turn: 'לא תורך כרגע',
  stale_version: 'המצב השתנה לפני שהבחירה נקלטה. בדקו את המצב העדכני ובחרו שוב.',
  stale_chance: 'הזמן לבחירה נגמר לפני שהיא נקלטה.',
  not_seen: 'ההחלטה עוד לא הוצגה לכם. בדקו את המצב העדכני ובחרו שוב.',
  invalid_action: 'הפעולה שנבחרה אינה חלק מהמשחק.',
  // The cron route (GET /api/sweep).
  sweep_unauthorized: 'נדרש המפתח של הניקוי המתוזמן.',
} as const;

export type ErrorCode = keyof typeof ERROR_TEXT;

export function errorBody(code: ErrorCode): { error: string; code: ErrorCode } {
  return { error: ERROR_TEXT[code], code };
}

/**
 * What the server logs about an error: its name, code, message and stack, then the same for the
 * error that caused it, never its other fields.
 * Logging the object itself would print them all, and some carry secrets: a URL error keeps the
 * whole connection string, password included, in `input`.
 */
export function errorForLog(error: unknown): string {
  return describe(error, 0);
}

function describe(error: unknown, depth: number): string {
  if (!(error instanceof Error)) {
    if (typeof error !== 'object' || error === null) return `a thrown ${typeof error}`;
    // The Neon driver rejects with the WebSocket's error event when it cannot connect: name it,
    // and log the error it holds.
    const { constructor: maker, type, error: inner } = error as { constructor?: unknown; type?: unknown; error?: unknown };
    const name = typeof maker === 'function' && maker.name !== '' ? maker.name : 'object';
    return `a thrown ${name}${typeof type === 'string' ? ` (type ${type})` : ''}${inner instanceof Error ? `; error: ${describe(inner, depth + 1)}` : ''}`;
  }
  const code = (error as { code?: unknown }).code;
  const head = `${error.name}${typeof code === 'string' ? ` [${code}]` : ''}: ${error.message}`;
  const frames = error.stack?.split('\n').slice(1).join('\n');
  const text = frames ? `${head}\n${frames}` : head;
  // The error behind this one, such as the statement that failed after a migration ended the run.
  if (error.cause === undefined || depth >= 3) return text;
  return `${text}\ncaused by: ${describe(error.cause, depth + 1)}`;
}
