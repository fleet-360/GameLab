/**
 * Game validation for the editor and the server, with one error per field. Ported from the
 * reference's gameError (src/components/lab/gameHelpers.js:6-14), which stops at the first problem
 * and returns one sentence. Adds the checks the schema leaves to the engine (one payoff cell per
 * action pair, numeric payoffs: db/migrations/0001_games.sql), the reference editor's limits (2-4
 * actions, which its entity schema also declares; 2-6 answers and 20 questions, only in the
 * browser), Q10 and the ranges of Q28, with the reference schemas' conversion minimum.
 * Refuses text Postgres cannot store, so a save the validation passes never fails in the database.
 */
import {
  CONVERSION_DECIMALS,
  MAX_ACTIONS,
  MAX_CONVERSION,
  MAX_PAYOFF_POINTS,
  MAX_QUESTION_OPTIONS,
  MAX_QUESTIONS,
  MIN_ACTIONS,
  MIN_CONVERSION,
  MIN_QUESTION_OPTIONS,
  PAYOFF_DECIMALS,
} from './constants.js';
import { isPlainDecimal } from './decimal.js';
import type { PayoffRow } from './types.js';

/** save: a draft (the reference's gameError(g)). submit: for approval (gameError(g, true), and Q10). */
export type GamePurpose = 'save' | 'submit';

export interface QuestionFields {
  question: string;
  options: string[];
  /** Index into options; only admin routes ever return it (rule 10). */
  correct_index: number;
}

/** A validated game, normalised: texts trimmed, payoffs ordered by a1 and then a2. */
export interface GameFields {
  title: string;
  description: string;
  actions1: string[];
  actions2: string[];
  payoffs: PayoffRow[];
  /** Shekels per point as decimal text, the form a numeric column takes. */
  conversion: string;
  /** Rich-text HTML, kept as sent. */
  instructions: string;
  show_table: boolean;
  questions: QuestionFields[];
}

export type ValidationCode =
  | 'invalid'
  | 'required'
  | 'too_few'
  | 'too_many'
  | 'duplicate'
  | 'missing'
  | 'not_a_number'
  | 'out_of_range'
  | 'too_precise';

/**
 * One problem. field is a dotted path into the input: "title", "actions1.2", "payoffs.0.1" (the cell
 * for actions1[0] and actions2[1]), "payoffs.0.1.p2", "questions.0.options.1". "" is the whole body.
 */
export interface FieldError {
  field: string;
  code: ValidationCode;
  message: string;
}

export type GameValidation = { ok: true; game: GameFields } | { ok: false; errors: FieldError[] };

/** The Hebrew texts the editor shows next to each field. */
export const VALIDATION_TEXT = {
  invalid: 'הערך שנשלח אינו תקין.',
  text_unstorable: 'הטקסט מכיל תו שאי אפשר לשמור.',
  title_required: 'יש להזין שם למשחק.',
  actions_too_few: `לכל שחקן צריכות להיות לפחות ${MIN_ACTIONS} פעולות.`,
  actions_too_many: `לכל שחקן יכולות להיות לכל היותר ${MAX_ACTIONS} פעולות.`,
  action_required: 'יש להזין שם לפעולה.',
  action_duplicate: 'לפעולות של אותו שחקן צריכים להיות שמות שונים.',
  payoff_missing: 'יש להזין מספר בכל תא תשלום.',
  payoff_not_a_number: 'יש להזין מספר בכל תא תשלום.',
  payoff_out_of_range: 'מספר הנקודות בתא צריך להיות בין מינוס 100,000 ל-100,000.',
  payoff_too_precise: 'אפשר להזין עד שתי ספרות אחרי הנקודה העשרונית.',
  payoff_duplicate: 'לכל שילוב פעולות צריכה להיות שורת תשלום אחת בלבד.',
  payoff_unknown_action: 'שורת התשלום מתייחסת לפעולה שאינה קיימת.',
  conversion_not_a_number: 'יש להזין מספר ביחס ההמרה.',
  conversion_too_low: `יחס ההמרה צריך להיות לפחות ${MIN_CONVERSION} ₪ לנקודה.`,
  conversion_too_high: `יחס ההמרה יכול להיות לכל היותר ${MAX_CONVERSION} ₪ לנקודה.`,
  conversion_too_precise: `יחס ההמרה יכול לכלול עד ${CONVERSION_DECIMALS} ספרות אחרי הנקודה העשרונית.`,
  instructions_required: 'לפני הגשה לאישור יש להוסיף הוראות למשתתפים.',
  questions_required: 'לפני הגשה לאישור יש להוסיף לפחות שאלת הבנה אחת.',
  questions_too_many: `אפשר להוסיף לכל היותר ${MAX_QUESTIONS} שאלות הבנה.`,
  question_required: 'יש להזין את נוסח השאלה.',
  options_too_few: `לכל שאלה צריכות להיות לפחות ${MIN_QUESTION_OPTIONS} תשובות אפשריות.`,
  options_too_many: `לכל שאלה יכולות להיות לכל היותר ${MAX_QUESTION_OPTIONS} תשובות אפשריות.`,
  option_required: 'יש להזין את נוסח התשובה.',
  correct_index_invalid: 'יש לסמן את התשובה הנכונה.',
} as const;

type Fail = (field: string, code: ValidationCode, message: string) => void;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Whether Postgres can store the text as sent. A NUL character fails in text and in JSON; an
 * unpaired surrogate fails in JSON, the form lists are sent in, and in text the driver refuses or
 * replaces it. In a u-flag pattern a surrogate pair is one character, so \p{Cs} finds only an
 * unpaired surrogate; unlike String.prototype.isWellFormed, it also runs in older browsers.
 */
function storable(text: string): boolean {
  return !text.includes('\0') && !/\p{Cs}/u.test(text);
}

/** A trimmed text that must not be empty. */
function requiredText(value: unknown, field: string, message: string, fail: Fail): string {
  if (value !== undefined && typeof value !== 'string') {
    fail(field, 'invalid', VALIDATION_TEXT.invalid);
    return '';
  }
  const text = (value ?? '').trim();
  if (!storable(text)) fail(field, 'invalid', VALIDATION_TEXT.text_unstorable);
  else if (text === '') fail(field, 'required', message);
  return text;
}

/** A text that may be missing (then ''), kept as sent. */
function optionalText(value: unknown, field: string, fail: Fail): string {
  if (value === undefined) return '';
  if (typeof value !== 'string') {
    fail(field, 'invalid', VALIDATION_TEXT.invalid);
    return '';
  }
  if (!storable(value)) fail(field, 'invalid', VALIDATION_TEXT.text_unstorable);
  return value;
}

/** 2-4 trimmed, non-empty labels, distinct within the player. Returns null when the list itself is unusable. */
function actionList(value: unknown, field: string, fail: Fail): string[] | null {
  if (!Array.isArray(value)) {
    fail(field, 'invalid', VALIDATION_TEXT.invalid);
    return null;
  }
  const items: unknown[] = value;
  const labels = items.map((item, index) =>
    requiredText(item, `${field}.${index}`, VALIDATION_TEXT.action_required, fail),
  );
  labels.forEach((label, index) => {
    if (label !== '' && labels.indexOf(label) < index) {
      fail(`${field}.${index}`, 'duplicate', VALIDATION_TEXT.action_duplicate);
    }
  });
  if (labels.length < MIN_ACTIONS) {
    fail(field, 'too_few', VALIDATION_TEXT.actions_too_few);
    return null;
  }
  if (labels.length > MAX_ACTIONS) {
    fail(field, 'too_many', VALIDATION_TEXT.actions_too_many);
    return null;
  }
  return labels;
}

/** A payoff in points: a finite number within ±MAX_PAYOFF_POINTS with at most 2 decimals (Q28). */
function points(value: unknown, field: string, fail: Fail): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    fail(field, 'not_a_number', VALIDATION_TEXT.payoff_not_a_number);
    return 0;
  }
  if (Math.abs(value) > MAX_PAYOFF_POINTS) {
    fail(field, 'out_of_range', VALIDATION_TEXT.payoff_out_of_range);
  } else if (!isPlainDecimal(String(value), PAYOFF_DECIMALS, true)) {
    fail(field, 'too_precise', VALIDATION_TEXT.payoff_too_precise);
  }
  return value === 0 ? 0 : value;
}

/**
 * One cell per action pair, each with two payoffs. With a usable action list on both sides, a cell
 * outside it is refused and every missing pair reported; otherwise only the cells are checked.
 */
function payoffGrid(value: unknown, count1: number | null, count2: number | null, fail: Fail): PayoffRow[] {
  if (!Array.isArray(value)) {
    fail('payoffs', 'invalid', VALIDATION_TEXT.invalid);
    return [];
  }
  const items: unknown[] = value;
  const cells = new Map<string, PayoffRow>();
  items.forEach((item, index) => {
    if (!isRecord(item) || !isActionIndex(item.a1) || !isActionIndex(item.a2)) {
      fail(`payoffs.${index}`, 'invalid', VALIDATION_TEXT.invalid);
      return;
    }
    const { a1, a2 } = item;
    if ((count1 !== null && a1 >= count1) || (count2 !== null && a2 >= count2)) {
      fail(`payoffs.${index}`, 'out_of_range', VALIDATION_TEXT.payoff_unknown_action);
      return;
    }
    const key = `${a1}.${a2}`;
    if (cells.has(key)) {
      fail(`payoffs.${key}`, 'duplicate', VALIDATION_TEXT.payoff_duplicate);
      return;
    }
    cells.set(key, { a1, a2, p1: points(item.p1, `payoffs.${key}.p1`, fail), p2: points(item.p2, `payoffs.${key}.p2`, fail) });
  });
  if (count1 !== null && count2 !== null) {
    for (let a1 = 0; a1 < count1; a1++) {
      for (let a2 = 0; a2 < count2; a2++) {
        if (!cells.has(`${a1}.${a2}`)) fail(`payoffs.${a1}.${a2}`, 'missing', VALIDATION_TEXT.payoff_missing);
      }
    }
  }
  return [...cells.values()].sort((x, y) => x.a1 - y.a1 || x.a2 - y.a2);
}

function isActionIndex(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < MAX_ACTIONS;
}

/**
 * Shekels per point (Q28): from MIN_CONVERSION, the reference's minimum, to MAX_CONVERSION, with at
 * most 6 decimals. A JSON number, or plain decimal text as a numeric column returns it.
 */
function conversionText(value: unknown, fail: Fail, field = 'conversion'): string {
  const text = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : '';
  const number = typeof value === 'number' ? value : isPlainDecimal(text, Number.POSITIVE_INFINITY, true) ? Number(text) : Number.NaN;
  if (!Number.isFinite(number)) {
    fail(field, 'not_a_number', VALIDATION_TEXT.conversion_not_a_number);
  } else if (number < MIN_CONVERSION) {
    fail(field, 'out_of_range', VALIDATION_TEXT.conversion_too_low);
  } else if (number > MAX_CONVERSION) {
    fail(field, 'out_of_range', VALIDATION_TEXT.conversion_too_high);
  } else if (!isPlainDecimal(text, CONVERSION_DECIMALS)) {
    // Also a number that carries float noise, such as 0.1 + 0.2.
    fail(field, 'too_precise', VALIDATION_TEXT.conversion_too_precise);
  }
  return text;
}

/**
 * An experiment's conversion rate, with a game's bounds (Q28): the trimmed text, or the problem,
 * reported on the given field.
 */
export function validateConversion(
  value: unknown,
  field = 'conversion',
): { ok: true; conversion: string } | { ok: false; error: FieldError } {
  const errors: FieldError[] = [];
  const conversion = conversionText(value, (f, code, message) => errors.push({ field: f, code, message }), field);
  const [error] = errors;
  return error ? { ok: false, error } : { ok: true, conversion };
}

/** Whether rich-text HTML has any visible text. */
function hasText(html: string): boolean {
  return html.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').trim() !== '';
}

function questionList(value: unknown, purpose: GamePurpose, fail: Fail): QuestionFields[] {
  if (value === undefined) value = [];
  if (!Array.isArray(value)) {
    fail('questions', 'invalid', VALIDATION_TEXT.invalid);
    return [];
  }
  const items: unknown[] = value;
  // Q10: rule 10's check cannot run without a question.
  if (purpose === 'submit' && items.length === 0) fail('questions', 'too_few', VALIDATION_TEXT.questions_required);
  if (items.length > MAX_QUESTIONS) fail('questions', 'too_many', VALIDATION_TEXT.questions_too_many);
  return items.map((item, index) => {
    const field = `questions.${index}`;
    if (!isRecord(item)) {
      fail(field, 'invalid', VALIDATION_TEXT.invalid);
      return { question: '', options: [], correct_index: 0 };
    }
    const question = requiredText(item.question, `${field}.question`, VALIDATION_TEXT.question_required, fail);
    let options: string[] = [];
    if (!Array.isArray(item.options)) {
      fail(`${field}.options`, 'invalid', VALIDATION_TEXT.invalid);
    } else {
      const raw: unknown[] = item.options;
      options = raw.map((option, i) => requiredText(option, `${field}.options.${i}`, VALIDATION_TEXT.option_required, fail));
      if (options.length < MIN_QUESTION_OPTIONS) fail(`${field}.options`, 'too_few', VALIDATION_TEXT.options_too_few);
      else if (options.length > MAX_QUESTION_OPTIONS) fail(`${field}.options`, 'too_many', VALIDATION_TEXT.options_too_many);
    }
    const correct = item.correct_index;
    const correctIndex = typeof correct === 'number' && Number.isInteger(correct) ? correct : -1;
    if (correctIndex < 0 || correctIndex >= options.length) {
      fail(`${field}.correct_index`, 'out_of_range', VALIDATION_TEXT.correct_index_invalid);
    }
    return { question, options, correct_index: correctIndex };
  });
}

/**
 * Checks a game as the editor sends it, for a draft (save) or for approval (submit). Returns every
 * problem, each with its field, or the normalised game.
 */
export function validateGame(input: unknown, purpose: GamePurpose): GameValidation {
  const errors: FieldError[] = [];
  const fail: Fail = (field, code, message) => {
    errors.push({ field, code, message });
  };
  if (!isRecord(input)) {
    fail('', 'invalid', VALIDATION_TEXT.invalid);
    return { ok: false, errors };
  }
  const title = requiredText(input.title, 'title', VALIDATION_TEXT.title_required, fail);
  const description = optionalText(input.description, 'description', fail);
  const actions1 = actionList(input.actions1, 'actions1', fail);
  const actions2 = actionList(input.actions2, 'actions2', fail);
  const payoffs = payoffGrid(input.payoffs, actions1?.length ?? null, actions2?.length ?? null, fail);
  const conversion = conversionText(input.conversion, fail);
  const instructions = optionalText(input.instructions, 'instructions', fail);
  if (purpose === 'submit' && !hasText(instructions)) {
    fail('instructions', 'required', VALIDATION_TEXT.instructions_required);
  }
  let showTable = true;
  if (typeof input.show_table === 'boolean') showTable = input.show_table;
  else if (input.show_table !== undefined) fail('show_table', 'invalid', VALIDATION_TEXT.invalid);
  const questions = questionList(input.questions, purpose, fail);

  if (errors.length > 0 || actions1 === null || actions2 === null) return { ok: false, errors };
  return {
    ok: true,
    game: { title, description, actions1, actions2, payoffs, conversion, instructions, show_table: showTable, questions },
  };
}
