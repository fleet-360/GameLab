import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { maxPayout, validateGame } from '../src/engine/index.js';
import { pgliteDb } from '../server/db/pglite.js';
import { EXAMPLE_GAMES, seedExampleGames } from '../server/seed.js';
import { createTestDb, type TestDb } from './helpers/db.js';

const TITLES = ['דילמת האסיר', 'משחק תיאום', 'נץ ויונה'];

interface SeededRow {
  id: string;
  title: string;
  status: string;
  is_example: boolean;
  approved_at: Date | null;
  submitted_at: Date | null;
  updated_at: Date;
  questions: number;
}

const readGames = async (t: TestDb) =>
  (
    await t.db.query<SeededRow>(
      `SELECT g.id, g.title, g.status, g.is_example, g.approved_at, g.submitted_at, g.updated_at,
              (SELECT count(*)::int FROM comprehension_questions q WHERE q.game_id = g.id) AS questions
         FROM games g ORDER BY g.created_at, g.title`,
    )
  ).rows;

describe('the example games', () => {
  it('are the three games of the reference, each ready for approval (Q10), with modest payouts (Q29)', () => {
    expect(EXAMPLE_GAMES.map((g) => g.title)).toEqual(TITLES);
    const payouts = [
      { player1: '10.00', player2: '10.00', pair: '12.00' },
      { player1: '8.00', player2: '8.00', pair: '16.00' },
      { player1: '8.00', player2: '8.00', pair: '10.00' },
    ];
    EXAMPLE_GAMES.forEach((example, i) => {
      const checked = validateGame(example, 'submit');
      expect(checked.ok, example.title).toBe(true);
      if (!checked.ok) return;
      expect(checked.game.questions.length).toBeGreaterThanOrEqual(2);
      expect(maxPayout(checked.game, checked.game.conversion)).toEqual(payouts[i]);
    });
  });

  it('keep the games their names promise', () => {
    const [dilemma, coordination, hawkDove] = EXAMPLE_GAMES;
    const pay = (g: (typeof EXAMPLE_GAMES)[number] | undefined, a1: number, a2: number) =>
      g?.payoffs.find((p) => p.a1 === a1 && p.a2 === a2)?.p1 ?? Number.NaN;
    // Prisoner's Dilemma: temptation > reward > punishment > sucker, and mutual cooperation pays best.
    expect(pay(dilemma, 1, 0)).toBeGreaterThan(pay(dilemma, 0, 0));
    expect(pay(dilemma, 0, 0)).toBeGreaterThan(pay(dilemma, 1, 1));
    expect(pay(dilemma, 1, 1)).toBeGreaterThan(pay(dilemma, 0, 1));
    // Coordination: matching pays, and one match pays more than the other.
    expect(pay(coordination, 0, 0)).toBeGreaterThan(pay(coordination, 1, 1));
    expect(pay(coordination, 1, 1)).toBeGreaterThan(pay(coordination, 0, 1));
    // Hawk-Dove: the best answer to a hawk is a dove, and to a dove a hawk.
    expect(pay(hawkDove, 1, 0)).toBeGreaterThan(pay(hawkDove, 0, 0));
    expect(pay(hawkDove, 0, 1)).toBeGreaterThan(pay(hawkDove, 1, 1));
  });
});

describe('seedExampleGames', () => {
  let t: TestDb;
  beforeEach(async () => {
    t = await createTestDb();
  });
  afterEach(async () => {
    await t.close();
  });

  it('adds the three games approved, with their questions, and marks them as examples', async () => {
    expect(await seedExampleGames(t.db)).toEqual({ added: TITLES, skipped: [] });
    const games = await readGames(t);
    expect(games.map((g) => g.title).sort()).toEqual([...TITLES].sort());
    for (const game of games) {
      expect(game).toMatchObject({ status: 'approved', is_example: true });
      expect(game.approved_at).toBeInstanceOf(Date);
      expect(game.submitted_at).toEqual(game.approved_at);
      expect(game.questions).toBeGreaterThanOrEqual(2);
    }
    // Approved means read-only: the database refuses a change.
    await expect(t.db.query(`UPDATE games SET title = 'x' WHERE id = $1`, [games[0]?.id ?? ''])).rejects.toThrow();
  });

  it('leaves what is there alone when run again', async () => {
    await seedExampleGames(t.db);
    const before = await readGames(t);
    expect(await seedExampleGames(t.db)).toEqual({ added: [], skipped: TITLES });
    expect(await readGames(t)).toEqual(before);
  });

  it('skips an example whose title a game already has, and changes nothing in that game', async () => {
    const { rows } = await t.db.query<{ id: string }>(
      `INSERT INTO games (title, actions1, actions2) VALUES ('  נץ ויונה ', ARRAY['x', 'y'], ARRAY['x', 'y']) RETURNING id`,
    );
    const mine = (await readGames(t)).find((g) => g.id === rows[0]?.id);
    expect(await seedExampleGames(t.db)).toEqual({ added: ['דילמת האסיר', 'משחק תיאום'], skipped: ['נץ ויונה'] });
    const after = await readGames(t);
    expect(after).toHaveLength(3);
    expect(after.find((g) => g.id === rows[0]?.id)).toEqual(mine);
  });

  it('adds each game once when two seeds run at once', async () => {
    // Two Db objects, as two processes would have.
    const [a, b] = await Promise.all([seedExampleGames(pgliteDb(t.pg)), seedExampleGames(pgliteDb(t.pg))]);
    expect([...(a?.added ?? []), ...(b?.added ?? [])].sort()).toEqual([...TITLES].sort());
    expect(await readGames(t)).toHaveLength(3);
  });
});
