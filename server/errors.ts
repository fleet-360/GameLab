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
