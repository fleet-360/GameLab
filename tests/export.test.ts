// The CSV exports (GET /api/admin/experiments/:id/export/:file, server/export) through the real
// pipeline on PGlite: a scripted class plays a whole experiment (a completed game with a change,
// a turn timeout, both missed initial chances, a turn never seen, a failed check, a participant
// who never answered it, the payment draws), and the three files are read during the session and
// after it, parsed with a CSV parser, and checked against the database, the columns in CLAUDE.md
// and every item of spec section 13. Hebrew text, commas, quotes and formula-like identifiers go
// through the BOM, the quoting and the formula guard.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ClosableDb } from '../server/db/index.js';
import { pgliteDb } from '../server/db/pglite.js';
import { contentDisposition, formatCell, guardFormula, quoteField } from '../server/export/csv.js';
import { exportChunks, exportColumns, EXPORT_FILES } from '../server/export/files.js';
import { handleApiRequest } from '../server/http.js';
import type { PlayerView } from '../src/lib/api-types.js';
import { AdminClient, randomAdminEnv } from './helpers/admin.js';
import { createTestDb, type TestDb } from './helpers/db.js';
import {
  checkSpec13,
  EXPECTED_COLUMNS,
  guarded,
  parseExportFile,
  spec13Problems,
  type ExportFileName,
  type ExportFiles,
} from './helpers/export-check.js';
import { ParticipantClient, randomParticipantEnv, rewindInteraction, type ParticipantReply } from './helpers/participant.js';

let t: TestDb;
const adminEnv = randomAdminEnv();
const participantEnv = randomParticipantEnv();
let admin: AdminClient;

beforeAll(async () => {
  t = await createTestDb();
  admin = new AdminClient(t, adminEnv);
  expect((await admin.login()).status).toBe(200);
});
afterAll(async () => {
  await t.close();
});

const TITLE = 'כיתה א׳: "דילמה", גרסה 2';
const ACTIONS1 = ['שיתוף', '=בגידה'];
const ACTIONS2 = ['שיתוף, רך', '"בגידה"'];
const CONVERSION = '0.125';
const ANSWERS = [1, 2];
const GAME_TITLE = 'משחק הייצוא';
/** The game of the last class fixture: every export row names it (Q42). */
let fixtureGameId = '';

/** An approved game with Hebrew labels (one formula-like, one with a comma, one quoted) and decimal and negative payoffs. */
async function classFixture(options: { mode?: 'reactive' | 'single' } = {}): Promise<string> {
  const game = await t.db.query<{ id: string }>(
    `INSERT INTO games (title, actions1, actions2, payoffs, instructions)
     VALUES ($6, ARRAY[$1, $2], ARRAY[$3, $4], $5::jsonb, '<p>הוראות</p>') RETURNING id`,
    [
      ...ACTIONS1,
      ...ACTIONS2,
      JSON.stringify([
        { a1: 0, a2: 0, p1: 3.5, p2: 3.5 },
        { a1: 0, a2: 1, p1: -1.25, p2: 5 },
        { a1: 1, a2: 0, p1: 5, p2: -1.25 },
        { a1: 1, a2: 1, p1: 0.4, p2: 0.4 },
      ]),
      GAME_TITLE,
    ],
  );
  const gameId = game.rows[0]?.id ?? '';
  fixtureGameId = gameId;
  await t.db.query(
    `INSERT INTO comprehension_questions (game_id, position, question, options, correct_index)
     VALUES ($1, 0, 'ראשונה?', ARRAY['x', 'y'], 1), ($1, 1, 'שנייה?', ARRAY['x', 'y', 'z'], 2)`,
    [gameId],
  );
  await t.db.query(`UPDATE games SET status = 'approved', approved_at = now() WHERE id = $1`, [gameId]);
  const experiment = await t.db.query<{ id: string }>(
    `INSERT INTO experiments (game_id, title, learning_interactions, decision_seconds, mode, conversion, identifier_label, status)
     VALUES ($1, $2, 1, 30, $3, $4, 'קוד', 'active') RETURNING id`,
    [gameId, TITLE, options.mode ?? 'reactive', CONVERSION],
  );
  const id = experiment.rows[0]?.id ?? '';
  await t.db.query(
    `INSERT INTO participation_windows (experiment_id, window_index, join_opens_at, join_closes_at, session_ends_at)
     VALUES ($1, 0, now() - interval '1 minute', now() + interval '1 hour', now() + interval '2 hours')`,
    [id],
  );
  return id;
}

class Player extends ParticipantClient {
  draws: number[] = [];
  constructor(readonly identifier: string) {
    super(() => pgliteDb(t.pg), participantEnv, () => this.draws.shift() ?? 0.5);
  }
}

function view(reply: ParticipantReply): PlayerView {
  expect(reply.status, JSON.stringify(reply.body)).toBe(200);
  return reply.body.view;
}

async function joined(experimentId: string, identifier: string, quiz: 'pass' | 'fail-once' | 'fail-twice' | 'none' = 'pass'): Promise<Player> {
  const p = new Player(identifier);
  expect((await p.join(experimentId, identifier)).status).toBe(201);
  if (quiz === 'none') return p;
  if (quiz !== 'pass') expect((await p.quiz([0, 0])).body.passed).toBe(false);
  if (quiz === 'fail-twice') {
    expect((await p.quiz([0, 0])).body.passed).toBe(false);
    return p;
  }
  expect((await p.quiz(ANSWERS)).body.passed).toBe(true);
  return p;
}

interface Game {
  id: string;
  role: Record<1 | 2, Player>;
}

/** Two waiting players matched by their lobby calls; each makes one state call (their decision is seen). */
async function match(a: Player, b: Player): Promise<Game> {
  expect(['waiting', 'playing']).toContain((await a.lobby()).body.status);
  expect((await b.lobby()).body.status).toBe('playing');
  const va = view(await a.state());
  const vb = view(await b.state());
  expect(vb.interactionId).toBe(va.interactionId);
  return { id: va.interactionId, role: va.role === 1 ? { 1: a, 2: b } : { 1: b, 2: a } };
}

const initial = (g: Game, role: 1 | 2, actionIndex: number, chance: 1 | 2 = 1) =>
  g.role[role].action({ interactionId: g.id, kind: 'initial', actionIndex, chance });
const keep = async (g: Game, role: 1 | 2) =>
  g.role[role].action({ interactionId: g.id, kind: 'keep', version: view(await g.role[role].state()).version });
const change = async (g: Game, role: 1 | 2, actionIndex: number) =>
  g.role[role].action({ interactionId: g.id, kind: 'change', actionIndex, version: view(await g.role[role].state()).version });

async function download(experimentId: string, file: string): Promise<Response> {
  return admin.download(`/api/admin/experiments/${experimentId}/export/${file}`);
}

/** The body as the bytes say: Response.text() would drop the BOM, which the file must keep. */
async function bodyText(response: Response): Promise<string> {
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await response.arrayBuffer());
}

async function exportAll(experimentId: string): Promise<{ files: ExportFiles; texts: Record<ExportFileName, string> }> {
  const texts = {} as Record<ExportFileName, string>;
  for (const file of EXPORT_FILES) {
    const response = await download(experimentId, file);
    expect(response.status).toBe(200);
    texts[file] = await bodyText(response);
  }
  return {
    texts,
    files: {
      participants: parseExportFile('participants.csv', texts['participants.csv']),
      interactions: parseExportFile('interactions.csv', texts['interactions.csv']),
      events: parseExportFile('events.csv', texts['events.csv']),
    },
  };
}

/** Lets the next request claim the lazy sweep, as if 15 seconds had passed since the last one. */
const clearSweep = (experimentId: string) => t.db.query('UPDATE experiments SET swept_at = NULL WHERE id = $1', [experimentId]);

describe('a whole class, exported (spec sections 13 and 14)', () => {
  let x = '';
  let duringSession: ExportFiles;
  let after: ExportFiles;
  let texts: Record<ExportFileName, string>;
  const names = { dana: 'דנה', minus: '-12', at: '@כהן', quoted: 'x,"y"', failer: '=1+1', idle: 'רק-נכנס', gal: 'גל' };

  beforeAll(async () => {
    x = await classFixture();
    // Dana and -12: a learning game with a change, then the test game with a turn timeout; both finish and are paid.
    const dana = await joined(x, names.dana);
    const minus = await joined(x, names.minus);
    const g1 = await match(dana, minus);
    await initial(g1, 1, 0);
    g1.role[2].draws = [0.25]; // role 1 moves first
    await initial(g1, 2, 1);
    await change(g1, 1, 1);
    expect(view(await keep(g1, 2)).status).toBe('completed');

    const g2 = await match(dana, minus);
    await initial(g2, 1, 0);
    g2.role[2].draws = [0.75]; // role 2 moves first
    await initial(g2, 2, 0);
    expect(view(await g2.role[2].state()).turn).toBe('me');
    await rewindInteraction(t.db, g2.id, 35); // role 2's turn deadline passes: a timeout, as if they kept
    expect(view(await g2.role[1].state()).turn).toBe('me');
    // The last keep ends both players' last interaction: the first payment draw picks the test
    // interaction (0.1), the second a learning one (0.95, then 0.0).
    g2.role[1].draws = [0.1, 0.95, 0.0];
    expect(view(await keep(g2, 1)).status).toBe('completed');

    // @כהן and x,"y" (who failed the check once): x,"y" misses both initial chances and is excluded.
    const at = await joined(x, names.at);
    const quoted = await joined(x, names.quoted, 'fail-once');
    const g3 = await match(at, quoted);
    const atRole = g3.role[1] === at ? 1 : 2;
    const quotedRole = atRole === 1 ? 2 : 1;
    await initial(g3, atRole, 1);
    await rewindInteraction(t.db, g3.id, 35);
    expect(view(await g3.role[quotedRole].state()).myDecision).toMatchObject({ secondChance: true });
    await rewindInteraction(t.db, g3.id, 35);
    expect(view(await g3.role[atRole].state()).status).toBe('incomplete');

    // =1+1 fails the check twice; רק-נכנס never answers it.
    await joined(x, names.failer, 'fail-twice');
    await joined(x, names.idle, 'none');

    // @כהן (whose incomplete game did not count) and גל: the first mover never sees their turn.
    const gal = await joined(x, names.gal);
    const g4 = await match(at, gal);
    await initial(g4, 1, 0);
    g4.role[2].draws = [0.25]; // role 1 moves first, and has not seen the turn
    await initial(g4, 2, 1);
    duringSession = (await exportAll(x)).files;
    // Nobody calls again: the export's lazy sweep applies the 45 s limit (rule 7).
    await rewindInteraction(t.db, g4.id, 50);
    await clearSweep(x);
    const all = await exportAll(x);
    after = all.files;
    texts = all.texts;
  });

  it('serves each file with its type, name and no caching', async () => {
    const response = await download(x, 'events.csv');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(response.headers.get('cache-control')).toBe('no-store');
    const disposition = response.headers.get('content-disposition') ?? '';
    expect(disposition).toContain('attachment; filename="events.csv"');
    expect(decodeURIComponent(disposition.split("filename*=UTF-8''")[1] ?? '')).toBe('כיתה א׳_ _דילמה_, גרסה 2_events.csv');
    await response.body?.cancel();
  });

  it('writes exactly the CLAUDE.md columns, the BOM once, and CRLF after every row', () => {
    for (const file of EXPORT_FILES) {
      expect(exportColumns(file)).toEqual(EXPECTED_COLUMNS[file]);
      const text = texts[file];
      expect(text.charCodeAt(0)).toBe(0xfeff);
      expect(text.split('\r\n').length - 1).toBe(text.split('\n').length - 1);
    }
  });

  it('ends every file with the experiment\'s game: game_id and game_title (spec section 13, Q42)', () => {
    for (const [file, rows] of [['participants.csv', after.participants], ['interactions.csv', after.interactions], ['events.csv', after.events]] as const) {
      expect(EXPECTED_COLUMNS[file].slice(-2)).toEqual(['game_id', 'game_title']);
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) expect([row.game_id, row.game_title]).toEqual([fixtureGameId, GAME_TITLE]);
    }
  });

  it('keeps the Hebrew, quotes commas and quotes, and guards formula-like text', () => {
    const p = after.participants;
    expect(p.map((row) => row.experiment_title)).toEqual(p.map(() => TITLE));
    expect(texts['participants.csv']).toContain(`"${TITLE.split('"').join('""')}"`);
    expect(p.map((row) => row.identifier).sort()).toEqual(Object.values(names).map(guarded).sort());
    expect(texts['participants.csv']).toContain(",'-12,");
    expect(texts['participants.csv']).toContain(`,"x,""y""",`);
    const labels = new Set(after.events.map((e) => e.action_label).filter((l) => l !== ''));
    expect([...labels].sort()).toEqual([...ACTIONS1.map(guarded), ...ACTIONS2].sort());
    expect(texts['events.csv']).toContain(",'=בגידה,");
    expect(texts['events.csv']).toContain(',"""בגידה""",');
  });

  it('matches the database row for row', async () => {
    const counts = await t.db.query<{ p: number; i: number; e: number }>(
      `SELECT (SELECT count(*) FROM participants WHERE experiment_id = $1)::int AS p,
              (SELECT count(*) FROM interactions WHERE experiment_id = $1)::int AS i,
              (SELECT count(*) FROM events WHERE experiment_id = $1)::int AS e`,
      [x],
    );
    expect([after.participants.length, after.interactions.length, after.events.length]).toEqual(Object.values(counts.rows[0] ?? {}));
    const stored = await t.db.query<{ id: string; status: string; payment_amount: string | null; drop_reason: string | null; excluded_reason: string | null }>(
      'SELECT id, status, payment_amount, drop_reason, excluded_reason FROM participants WHERE experiment_id = $1',
      [x],
    );
    for (const row of stored.rows) {
      const exported = after.participants.find((p) => p.participant_id === row.id);
      expect(exported).toMatchObject({
        status: row.status,
        payment_amount: row.payment_amount === null ? '' : String(Number(row.payment_amount)),
        reason: row.excluded_reason ?? row.drop_reason ?? '',
      });
    }
  });

  it('records what each participant did', () => {
    const by = (name: string) => after.participants.find((p) => p.identifier === guarded(name));
    expect(by(names.dana)).toMatchObject({ status: 'done', quiz_attempts: '1', quiz_passed: 'true', completed_interactions: '2' });
    expect(by(names.minus)).toMatchObject({ status: 'done', completed_interactions: '2' });
    expect(by(names.quoted)).toMatchObject({ status: 'excluded', quiz_attempts: '2', quiz_passed: 'true', excluded_reason: 'missed_both_chances', reason: 'missed_both_chances' });
    expect(by(names.failer)).toMatchObject({ status: 'excluded', quiz_attempts: '2', quiz_passed: 'false', reason: 'quiz_failed' });
    expect(by(names.idle)).toMatchObject({ status: 'entering', quiz_attempts: '0', quiz_passed: 'false', reason: '', payment_amount: '' });
    expect(by(names.idle)?.last_seen_at).toBe(by(names.idle)?.created_date); // the join was their last call
    // Whoever held the unseen turn was dropped; the other is back in the pool.
    const dropped = [by(names.at), by(names.gal)].filter((p) => p?.status === 'dropped');
    expect(dropped.map((p) => p?.reason)).toEqual(['turn_not_seen']);
    // One payment from the test interaction, one from a learning interaction (the scripted draws).
    const paid = [by(names.dana), by(names.minus)].map((p) => after.interactions.find((i) => i.interaction_id === p?.payment_interaction_id)?.interaction_number);
    expect(paid.sort()).toEqual(['1', '2']);
  });

  it('shows an interaction in progress during the session, and its end once the sweep applied it', () => {
    const live = duringSession.interactions.filter((i) => i.status === 'in_progress');
    expect(live).toHaveLength(1);
    expect(live[0]).toMatchObject({ ended_at: '', end_reason: '', final_payoff1: '', final_payoff2: '' });
    const ended = after.interactions.find((i) => i.interaction_id === live[0]?.interaction_id);
    expect(ended).toMatchObject({ status: 'incomplete', end_reason: 'turn_not_seen', final_payoff1: '', first_mover: '1' });
    expect(after.events.filter((e) => e.interaction_id === live[0]?.interaction_id).map((e) => e.event_type)).toEqual([
      'start', 'initial_choice', 'initial_choice', 'phase', 'disconnect',
    ]);
    // @כהן's earlier interaction was incomplete, so it did not count (rule 7): both sides are on their first.
    expect([ended?.interaction_number, ended?.participant1_interaction_number, ended?.participant2_interaction_number]).toEqual(['1', '1', '1']);
  });

  it('records every item of spec section 13 in a column, with data to check for each', () => {
    const items = checkSpec13(after, { experimentId: x, experimentTitle: TITLE, gameId: fixtureGameId, gameTitle: GAME_TITLE, conversion: CONVERSION });
    expect(items.map((entry) => entry.item)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    expect(spec13Problems(items)).toEqual([]);
    for (const entry of items) expect(entry.checked, `item ${entry.item} had nothing to check`).toBeGreaterThan(0);
    // The same holds mid-session, with an interaction still in progress.
    expect(spec13Problems(checkSpec13(duringSession, { experimentId: x, experimentTitle: TITLE, gameId: fixtureGameId, gameTitle: GAME_TITLE, conversion: CONVERSION }))).toEqual([]);
  });

  it('allows files downloaded seconds apart to differ on an interaction in progress, and only then', () => {
    // interactions.csv taken just before the second initial choice, events.csv just after it, and
    // participants.csv before a newcomer passed the check and was matched.
    const running = duringSession.interactions.find((i) => i.status === 'in_progress');
    expect(running?.initial_action2).not.toBe('');
    const skewed = {
      ...duringSession,
      interactions: duringSession.interactions.map((i) =>
        i === running ? { ...i, initial_action2_index: '', initial_action2: '', first_mover: '' } : i,
      ),
      participants: duringSession.participants.map((p) =>
        p.participant_id === running?.participant2_id ? { ...p, status: 'entering', quiz_passed: 'false' } : p,
      ),
    };
    const context = { experimentId: x, experimentTitle: TITLE, gameId: fixtureGameId, gameTitle: GAME_TITLE, conversion: CONVERSION };
    const failing = checkSpec13(skewed, context).filter((entry) => entry.problems.length > 0).map((entry) => entry.item);
    expect(failing).toEqual([6, 7, 15]);
    expect(spec13Problems(checkSpec13(skewed, { ...context, live: true }))).toEqual([]);
    // A settled interaction is still compared with its events in live mode.
    const done = duringSession.interactions.find((i) => i.status === 'completed');
    const broken = { ...duringSession, interactions: duringSession.interactions.map((i) => (i === done ? { ...i, change_count: '9' } : i)) };
    expect(spec13Problems(checkSpec13(broken, { ...context, live: true })).join('\n')).toContain('item 13');
  });

  it('pages through the rows in the same order whatever the page size', async () => {
    for (const file of EXPORT_FILES) {
      const db = pgliteDb(t.pg);
      const read = async (pageRows: number) => {
        let text = '';
        for await (const chunk of exportChunks(db, file, x, pageRows)) text += chunk;
        return text;
      };
      const whole = await read(1000);
      expect(await read(1)).toBe(whole);
      expect(await read(2)).toBe(whole);
      expect(whole).toBe(texts[file]);
    }
  });
});

describe('the export route', () => {
  it('needs the admin session', async () => {
    const x = await classFixture();
    const stranger = new AdminClient(t, adminEnv);
    const response = await stranger.download(`/api/admin/experiments/${x}/export/participants.csv`);
    expect(response.status).toBe(401);
    expect(response.headers.get('content-type')).toContain('application/json');
  });

  it('answers 400 for a bad id, and 404 for an unknown experiment or file', async () => {
    const x = await classFixture();
    expect((await download('not-a-uuid', 'events.csv')).status).toBe(400);
    expect((await download('00000000-0000-4000-8000-000000000000', 'events.csv')).status).toBe(404);
    for (const file of ['games.csv', 'events', 'Events.csv', '..%2Fevents.csv']) {
      const response = await download(x, file);
      expect(response.status, file).toBe(404);
    }
  });

  it('exports an experiment nobody joined as headers only', async () => {
    const x = await classFixture({ mode: 'single' });
    for (const file of EXPORT_FILES) {
      const response = await download(x, file);
      expect(await bodyText(response)).toBe(`${String.fromCharCode(0xfeff)}${EXPECTED_COLUMNS[file].join(',')}\r\n`);
    }
  });

  it('runs the lazy sweep before reading', async () => {
    const x = await classFixture({ mode: 'single' });
    const a = await joined(x, 'sweep-a');
    const b = await joined(x, 'sweep-b');
    const g = await match(a, b);
    await rewindInteraction(t.db, g.id, 120);
    await clearSweep(x);
    const rows = parseExportFile('interactions.csv', await bodyText(await download(x, 'interactions.csv')));
    expect(rows.map((row) => row.status)).toEqual(['incomplete']);
    const swept = await t.db.query<{ swept_at: Date | null }>('SELECT swept_at FROM experiments WHERE id = $1', [x]);
    expect(swept.rows[0]?.swept_at).toBeInstanceOf(Date);
  });
});

describe('streaming (server/http.ts)', () => {
  /** A Db that records whether it was ended, over the test PGlite. */
  function trackedDb(): { db: ClosableDb; ended: () => boolean } {
    const inner = pgliteDb(t.pg);
    let ended = false;
    return {
      db: { ...inner, query: inner.query.bind(inner), transaction: inner.transaction.bind(inner), end: async () => { ended = true; await inner.end(); } },
      ended: () => ended,
    };
  }

  async function exportWith(tracked: { db: ClosableDb }, x: string): Promise<Response> {
    const headers: Record<string, string> = {
      cookie: [...admin.cookies].map(([name, value]) => `${name}=${value}`).join('; '),
      'x-forwarded-for': admin.address,
    };
    return handleApiRequest(new Request(`http://localhost/api/admin/experiments/${x}/export/participants.csv`, { headers }), {
      group: 'admin',
      env: adminEnv,
      openDb: () => tracked.db,
    });
  }

  it('keeps the Db open until the last chunk is read, then ends it', async () => {
    const x = await classFixture();
    await joined(x, 'stream-1');
    const tracked = trackedDb();
    const response = await exportWith(tracked, x);
    expect(response.status).toBe(200);
    expect(tracked.ended()).toBe(false);
    expect(await response.text()).toContain('stream-1');
    expect(tracked.ended()).toBe(true);
  });

  it('ends the Db when the client stops reading', async () => {
    const x = await classFixture();
    const tracked = trackedDb();
    const response = await exportWith(tracked, x);
    const reader = response.body?.getReader();
    await reader?.read();
    await reader?.cancel();
    expect(tracked.ended()).toBe(true);
  });

  it('errors the body, not the status, when a page fails after the header', async () => {
    const x = await classFixture();
    const tracked = trackedDb();
    let calls = 0;
    const failing: ClosableDb = {
      ...tracked.db,
      query: (async (sql: string, params?: unknown[]) => {
        // The session check, the experiment, the sweep claim: then the first page fails.
        if (sql.includes('LIMIT $4') && ++calls === 1) throw new Error('connection lost');
        return tracked.db.query(sql, params as never);
      }) as ClosableDb['query'],
    };
    const errors: unknown[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => errors.push(args);
    try {
      const response = await exportWith({ db: failing }, x);
      expect(response.status).toBe(200);
      await expect(response.text()).rejects.toThrow();
    } finally {
      console.error = original;
    }
    expect(tracked.ended()).toBe(true);
    expect(errors.length).toBeGreaterThan(0);
  });
});

describe('CSV cells (server/export/csv.ts)', () => {
  it('quotes only what needs it, and doubles inner quotes', () => {
    expect(quoteField('plain')).toBe('plain');
    expect(quoteField('a,b')).toBe('"a,b"');
    expect(quoteField('say "hi"')).toBe('"say ""hi"""');
    expect(quoteField('line\nbreak')).toBe('"line\nbreak"');
    expect(quoteField('cr\rhere')).toBe('"cr\rhere"');
    expect(quoteField('')).toBe('');
  });

  it('guards text that a spreadsheet would read as a formula', () => {
    for (const start of ['=', '+', '-', '@', '\t', '\r']) expect(guardFormula(`${start}x`)).toBe(`'${start}x`);
    expect(guardFormula('x=1')).toBe('x=1');
    expect(guardFormula('')).toBe('');
    expect(guardFormula("'quoted")).toBe("'quoted");
  });

  it('prints each kind of cell one way', () => {
    expect(formatCell('text', '-1')).toBe("'-1");
    expect(formatCell('code', 'no_heartbeat')).toBe('no_heartbeat');
    expect(formatCell('int', 0)).toBe('0');
    expect(formatCell('decimal', '0.40')).toBe('0.4');
    expect(formatCell('decimal', '-1.25')).toBe('-1.25');
    expect(formatCell('decimal', '100000.00')).toBe('100000');
    expect(formatCell('decimal', '-0')).toBe('0');
    expect(formatCell('decimal', 2.5)).toBe('2.5');
    expect(formatCell('time', new Date('2026-03-01T09:30:00.120Z'))).toBe('2026-03-01T09:30:00.120Z');
    expect(formatCell('bool', false)).toBe('false');
    expect(formatCell('test_flag', true)).toBe('test');
    expect(formatCell('test_flag', false)).toBe('learning');
    for (const kind of ['text', 'int', 'decimal', 'time', 'bool', 'test_flag'] as const) {
      expect(formatCell(kind, null)).toBe('');
      expect(formatCell(kind, undefined)).toBe('');
    }
  });

  it('refuses a value of the wrong kind rather than print it', () => {
    expect(() => formatCell('text', 5)).toThrow();
    expect(() => formatCell('code', 5)).toThrow();
    expect(() => formatCell('int', 1.5)).toThrow();
    expect(() => formatCell('decimal', 'abc')).toThrow();
    expect(() => formatCell('time', '2026-01-01')).toThrow();
    expect(() => formatCell('bool', 'true')).toThrow();
    expect(() => formatCell('test_flag', 1)).toThrow();
  });

  it('names the file after the experiment, safely and in RFC 5987 form', () => {
    expect(contentDisposition('ניסוי', 'events.csv')).toBe(
      `attachment; filename="events.csv"; filename*=UTF-8''${encodeURIComponent('ניסוי_events.csv')}`,
    );
    const odd = contentDisposition(` a/b\\c:d*e?f"g<h>i|j${String.fromCharCode(1)}k `, 'x.csv');
    expect(decodeURIComponent(odd.split("''")[1] ?? '')).toBe('a_b_c_d_e_f_g_h_i_j_k_x.csv');
    expect(contentDisposition('   ', 'x.csv')).toContain("UTF-8''experiment_x.csv");
    expect(contentDisposition("it's (1)", 'x.csv')).toContain("UTF-8''it%27s%20%281%29_x.csv");
  });
});
