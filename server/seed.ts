/**
 * The example games of pnpm db:seed: Prisoner's Dilemma, Coordination and Hawk-Dove, the three
 * the reference offered. The reference export holds its code but not its rows, so their content
 * is written for this port. They are inserted approved, so an experiment can open from one at
 * once, and an example is duplicated to edit like any approved game. An example is skipped when
 * any game already has its title: the seed never changes or duplicates what is there.
 */
import { validateGame, type GameFields } from '../src/engine/index.js';
import { readNow, type Db } from './db/index.js';
import { insertGame } from './handlers/admin-games.js';

/** Advisory lock key of the seed ('SEED'), so two seeds at once still add each game once. */
const SEED_LOCK = 0x53454544;

const ENDING = '<p>התשלום נקבע לפי הנקודות באחת האינטראקציות, שתיבחר בהגרלה בסוף הניסוי.</p>';

const opening = (choice: string) =>
  `<h2>ברוכים הבאים</h2><p>במשחק הזה תשחקו מול משתתף אחר, שזהותו לא תיחשף. ${choice}</p>`;

export const EXAMPLE_GAMES: readonly GameFields[] = [
  {
    title: 'דילמת האסיר',
    description: 'משחק קלאסי על שיתוף פעולה מול אינטרס אישי.',
    actions1: ['שיתוף פעולה', 'בגידה'],
    actions2: ['שיתוף פעולה', 'בגידה'],
    payoffs: [
      { a1: 0, a2: 0, p1: 30, p2: 30 },
      { a1: 0, a2: 1, p1: 0, p2: 50 },
      { a1: 1, a2: 0, p1: 50, p2: 0 },
      { a1: 1, a2: 1, p1: 10, p2: 10 },
    ],
    conversion: '0.2',
    instructions:
      opening('בכל אינטראקציה כל אחד מכם בוחר אחת משתי פעולות: <strong>שיתוף פעולה</strong> או <strong>בגידה</strong>.') +
      '<p>הנקודות של כל אחד מכם תלויות בבחירה שלו ובבחירת השחקן האחר:</p><ul>' +
      '<li>אם שניכם משתפים פעולה, כל אחד מקבל 30 נקודות.</li>' +
      '<li>אם אחד משתף פעולה והשני בוגד, הבוגד מקבל 50 נקודות ומי ששיתף פעולה מקבל 0.</li>' +
      '<li>אם שניכם בוגדים, כל אחד מקבל 10 נקודות.</li></ul>' +
      ENDING,
    show_table: true,
    questions: [
      { question: 'אם שני השחקנים בוחרים בשיתוף פעולה, כמה נקודות מקבל כל אחד?', options: ['0', '10', '30', '50'], correct_index: 2 },
      { question: 'אתם בוחרים בשיתוף פעולה והשחקן האחר בוחר בבגידה. כמה נקודות תקבלו?', options: ['0', '10', '30', '50'], correct_index: 0 },
      { question: 'אם שני השחקנים בוחרים בבגידה, כמה נקודות מקבל כל אחד?', options: ['0', '10', '30', '50'], correct_index: 1 },
    ],
  },
  {
    title: 'משחק תיאום',
    description: 'שני השחקנים מרוויחים רק כשהם בוחרים באותה פעולה.',
    actions1: ['כחול', 'אדום'],
    actions2: ['כחול', 'אדום'],
    payoffs: [
      { a1: 0, a2: 0, p1: 40, p2: 40 },
      { a1: 0, a2: 1, p1: 0, p2: 0 },
      { a1: 1, a2: 0, p1: 0, p2: 0 },
      { a1: 1, a2: 1, p1: 20, p2: 20 },
    ],
    conversion: '0.2',
    instructions:
      opening('כל אחד מכם בוחר צבע: <strong>כחול</strong> או <strong>אדום</strong>.') +
      '<ul><li>אם שניכם בוחרים כחול, כל אחד מקבל 40 נקודות.</li>' +
      '<li>אם שניכם בוחרים אדום, כל אחד מקבל 20 נקודות.</li>' +
      '<li>אם בחרתם צבעים שונים, אף אחד מכם לא מקבל נקודות.</li></ul>' +
      ENDING,
    show_table: true,
    questions: [
      { question: 'שניכם בוחרים אדום. כמה נקודות מקבל כל אחד?', options: ['0', '20', '40'], correct_index: 1 },
      { question: 'אתם בוחרים כחול והשחקן האחר בוחר אדום. כמה נקודות תקבלו?', options: ['0', '20', '40'], correct_index: 0 },
    ],
  },
  {
    title: 'נץ ויונה',
    description: 'מאבק על משאב: מי שמוותר מקבל מעט, ועימות בין שני נצים עולה לשניהם ביוקר.',
    actions1: ['נץ', 'יונה'],
    actions2: ['נץ', 'יונה'],
    payoffs: [
      { a1: 0, a2: 0, p1: 0, p2: 0 },
      { a1: 0, a2: 1, p1: 40, p2: 10 },
      { a1: 1, a2: 0, p1: 10, p2: 40 },
      { a1: 1, a2: 1, p1: 20, p2: 20 },
    ],
    conversion: '0.2',
    instructions:
      opening('שניכם מתחרים על משאב משותף, וכל אחד בוחר אם להתנהג כמו <strong>נץ</strong> (תוקפני) או כמו <strong>יונה</strong> (מוותר).') +
      '<ul><li>נץ מול יונה: הנץ מקבל 40 נקודות והיונה מקבלת 10.</li>' +
      '<li>יונה מול יונה: כל אחד מקבל 20 נקודות.</li>' +
      '<li>נץ מול נץ: העימות עולה ביוקר, ואף אחד לא מקבל נקודות.</li></ul>' +
      ENDING,
    show_table: true,
    questions: [
      { question: 'שניכם בוחרים נץ. כמה נקודות מקבל כל אחד?', options: ['0', '10', '20', '40'], correct_index: 0 },
      { question: 'אתם בוחרים יונה והשחקן האחר בוחר נץ. כמה נקודות תקבלו?', options: ['0', '10', '20', '40'], correct_index: 1 },
    ],
  },
];

export interface SeedResult {
  /** Titles of the example games added now. */
  readonly added: readonly string[];
  /** Titles skipped because a game with that title was already there. */
  readonly skipped: readonly string[];
}

/** Adds each example game that is not there yet, approved, one transaction per game. */
export async function seedExampleGames(db: Db): Promise<SeedResult> {
  const added: string[] = [];
  const skipped: string[] = [];
  for (const example of EXAMPLE_GAMES) {
    const checked = validateGame(example, 'submit');
    if (!checked.ok) {
      throw new Error(`Example game ${example.title} fails validation: ${checked.errors.map((e) => e.field).join(', ')}`);
    }
    const { game } = checked;
    const isNew = await db.transaction(async (tx) => {
      await tx.query('SELECT pg_advisory_xact_lock($1::bigint)', [SEED_LOCK]);
      const { rows } = await tx.query('SELECT 1 FROM games WHERE btrim(title) = $1 LIMIT 1', [game.title]);
      if (rows.length > 0) return false;
      const id = await insertGame(tx, game, true);
      const now = await readNow(tx);
      // The questions are in, so the game can be approved; from here on the database keeps it read-only.
      await tx.query(`UPDATE games SET status = 'approved', submitted_at = $2, approved_at = $2 WHERE id = $1`, [id, now]);
      return true;
    });
    (isNew ? added : skipped).push(game.title);
  }
  return { added, skipped };
}
