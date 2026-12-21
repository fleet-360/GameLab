import { maxPayout, validateGame } from '@/engine';

export const statuses = {
  draft: { label: 'טיוטה', className: 'status-draft' },
  submitted: { label: 'ממתין לאישור', className: 'status-pending' },
  returned: { label: 'הוחזר לתיקון', className: 'status-returned' },
  approved: { label: 'מאושר', className: 'status-approved' },
};

export const blankGame = () => ({ title: '', description: '', status: 'draft', actions1: ['פעולה א׳', 'פעולה ב׳'], actions2: ['פעולה א׳', 'פעולה ב׳'], payoffs: [], conversion: '0.1', instructions: '', show_table: true, questions: [], review_note: null, is_example: false });

/** One row per action pair, in order, with the stored cell where there is one. A new cell starts at 0. */
export const rowsFor = (game) => game.actions1.flatMap((_, a1) => game.actions2.map((__, a2) => ({ a1, a2, p1: 0, p2: 0, ...game.payoffs?.find(p => p.a1 === a1 && p.a2 === a2) })));

/** Shekels, from a number or decimal text such as the engine returns. */
export const money = (n) => new Intl.NumberFormat('he-IL', { style: 'currency', currency: 'ILS', maximumFractionDigits: 2 }).format(Number(n) || 0);

export const dateLabel = (date) => new Date(date).toLocaleDateString('he-IL', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Jerusalem' });

const cell = (value) => (value === '' || value === null || value === undefined ? null : Number(value));

/**
 * The body the server takes for a game (src/lib/api-types.ts, GameInput): only the editable fields.
 * An empty payoff cell is sent as null, so that it is reported rather than read as 0.
 */
export const toInput = (g) => ({
  title: g.title,
  description: g.description ?? '',
  actions1: g.actions1,
  actions2: g.actions2,
  payoffs: rowsFor(g).map(p => ({ a1: p.a1, a2: p.a2, p1: cell(p.p1), p2: cell(p.p2) })),
  conversion: String(g.conversion ?? '').trim(),
  instructions: g.instructions ?? '',
  show_table: !!g.show_table,
  questions: g.questions.map(q => ({ question: q.question, options: q.options, correct_index: q.correct_index })),
});

/**
 * The engine's validation, as the server runs it: every failing field (Q28), for a draft (save) or
 * for approval (submit, Q10).
 */
export const gameProblems = (g, purpose = 'save') => {
  const result = validateGame(toInput(g), purpose);
  return result.ok ? [] : result.errors;
};

/** Field problems by field, for the editors. */
export const problemMap = (problems) => new Map(problems.map(p => [p.field, p.message]));

/** The editor step that shows a field. */
export const stepOf = (field) => {
  if (field.startsWith('payoffs') || field === 'conversion') return 1;
  if (field === 'instructions' || field === 'show_table') return 2;
  if (field.startsWith('questions')) return 3;
  return 0;
};

/** The editor's maximum payouts (Q29), or null while the table or the conversion rate is not valid. */
export const payoutLimits = (g) => {
  const input = toInput(g);
  const result = validateGame({ ...input, title: input.title || '-', questions: [] }, 'save');
  if (!result.ok) return null;
  return maxPayout(result.game, result.game.conversion);
};
