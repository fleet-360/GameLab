// The live monitor (GET /api/admin/experiments/:id/status, server/handlers/admin-monitor.ts)
// through the real pipeline on PGlite: counts by status and reason, live participants, the cap's
// use (rule 16, Q14), interactions in progress with each side's own number, each window's state,
// the participants still entering with whether they can be released (Q23), and the lazy sweep
// that runs first.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pgliteDb } from '../server/db/pglite.js';
import { windowState } from '../server/handlers/admin-monitor.js';
import type { ExperimentMonitor } from '../src/lib/api-types.js';
import { AdminClient, randomAdminEnv } from './helpers/admin.js';
import { createTestDb, type TestDb } from './helpers/db.js';
import {
  createExperimentFixture,
  FIXTURE_ANSWERS,
  ParticipantClient,
  randomParticipantEnv,
  rewindInteraction,
  type FixtureOptions,
} from './helpers/participant.js';

let t: TestDb;
const adminEnv = randomAdminEnv();
const env = randomParticipantEnv();
let admin: AdminClient;

beforeAll(async () => {
  t = await createTestDb();
  admin = new AdminClient(t, adminEnv);
  expect((await admin.login()).status).toBe(200);
});
afterAll(async () => {
  await t.close();
});

const fixture = (options?: FixtureOptions) => createExperimentFixture(t.db, { status: 'active', ...options });
const player = () => new ParticipantClient(() => pgliteDb(t.pg), env, () => 0.25);

async function monitor(id: string): Promise<ExperimentMonitor> {
  const reply = await admin.get(`/api/admin/experiments/${id}/status`);
  expect(reply.status, JSON.stringify(reply.body)).toBe(200);
  return reply.body as unknown as ExperimentMonitor;
}

async function joined(id: string, identifier: string, quiz: 'pass' | 'wrong' | 'none' = 'pass'): Promise<ParticipantClient> {
  const p = player();
  expect((await p.join(id, identifier)).status).toBe(201);
  if (quiz === 'wrong') expect((await p.quiz([0, 0])).body.passed).toBe(false);
  if (quiz === 'pass') expect((await p.quiz([...FIXTURE_ANSWERS])).body.passed).toBe(true);
  return p;
}

const clearSweep = (id: string) => t.db.query('UPDATE experiments SET swept_at = NULL WHERE id = $1', [id]);

describe('GET /api/admin/experiments/:id/status', () => {
  it('needs the admin session', async () => {
    const x = await fixture();
    const reply = await new AdminClient(t, adminEnv).get(`/api/admin/experiments/${x.id}/status`);
    expect(reply.status).toBe(401);
  });

  it('answers 400 for a bad id and 404 for an unknown experiment', async () => {
    expect((await admin.get('/api/admin/experiments/nope/status')).status).toBe(400);
    const reply = await admin.get('/api/admin/experiments/00000000-0000-4000-8000-000000000000/status');
    expect([reply.status, reply.body.code]).toEqual([404, 'experiment_not_found']);
  });

  it('starts at zero, with each window in its state', async () => {
    // Windows may not overlap (Q33): one ended, one in session (joining closed), one upcoming. The
    // class test below has one joining.
    const x = await fixture({ windows: [[-300, -240, -200], [-150, -5, 30], [40, 90, 100]] });
    const m = await monitor(x.id);
    expect(m.participants).toEqual({ total: 0, entering: 0, waiting: 0, playing: 0, done: 0, excluded: 0, dropped: 0 });
    expect(Object.values(m.reasons).every((n) => n === 0)).toBe(true);
    expect(m).toMatchObject({ live: 0, cap: { used: 0, limit: 60 }, interactions: { in_progress: 0, completed: 0, incomplete: 0 }, active: [], entering: [] });
    expect(m.windows.map((w) => [w.window_index, w.state, w.participant_count])).toEqual([
      [0, 'ended', 0], [1, 'session', 0], [2, 'upcoming', 0],
    ]);
    const now = Date.parse(m.serverNow);
    expect(Math.abs(now - Date.now())).toBeLessThan(60_000);
  });

  it('shows a class during a game: statuses, live players, the cap, the game in progress and who can be released', async () => {
    const x = await fixture({ cap: 10 });
    await joined(x.id, 'm-new', 'none');
    await joined(x.id, 'm-wrong', 'wrong');
    const a = await joined(x.id, 'm-a');
    const b = await joined(x.id, 'm-b');
    expect((await a.lobby()).body.status).toBe('playing');
    expect((await b.state()).status).toBe(200);
    const c = await joined(x.id, 'm-c');
    expect((await c.lobby()).body.status).toBe('waiting');

    const m = await monitor(x.id);
    expect(m.participants).toEqual({ total: 5, entering: 2, waiting: 1, playing: 2, done: 0, excluded: 0, dropped: 0 });
    expect(m.live).toBe(5);
    expect(m.cap).toEqual({ used: 5, limit: 10 });
    expect(m.interactions).toEqual({ in_progress: 1, completed: 0, incomplete: 0 });
    expect(m.active).toHaveLength(1);
    const game = m.active[0];
    expect(game).toMatchObject({ mode: 'reactive', phase: 'initial', current_turn: null, change_count: 0 });
    expect([game?.participant1.identifier, game?.participant2.identifier].sort()).toEqual(['m-a', 'm-b']);
    expect(game?.participant1).toMatchObject({ interaction_number: 1, is_test: false });
    const bSide = game?.participant1.identifier === 'm-b' ? game.participant1 : game?.participant2;
    expect(bSide?.last_seen_at).not.toBeNull();
    expect(m.entering.map((e) => [e.identifier, e.quiz_attempts, e.releasable, e.window_index])).toEqual([
      ['m-new', 0, true, 0],
      ['m-wrong', 1, false, 0],
    ]);
    expect(m.windows.map((w) => [w.state, w.participant_count])).toEqual([['joining', 5]]);
    // Correct answers and tokens never appear here.
    expect(JSON.stringify(m)).not.toMatch(/correct|token/);
  });

  it('drops a released participant from the list and the counts (Q23)', async () => {
    const x = await fixture();
    await joined(x.id, 'r-gone', 'none');
    expect((await monitor(x.id)).entering.map((e) => e.identifier)).toEqual(['r-gone']);
    const release = await admin.post(`/api/admin/experiments/${x.id}/participants/release`, { identifier: 'r-gone' });
    expect(release.status).toBe(200);
    const m = await monitor(x.id);
    expect(m.entering).toEqual([]);
    expect(m.participants.total).toBe(0);
  });

  it('runs the lazy sweep first, so a game nobody came back to shows as ended, with its reason', async () => {
    const x = await fixture({ mode: 'single' });
    const a = await joined(x.id, 's-a');
    const b = await joined(x.id, 's-b');
    expect((await a.lobby()).body.status).toBe('playing');
    const interaction = await t.db.query<{ id: string }>('SELECT id FROM interactions WHERE experiment_id = $1', [x.id]);
    await rewindInteraction(t.db, interaction.rows[0]?.id ?? '', 120);
    await clearSweep(x.id);
    const m = await monitor(x.id);
    expect(m.interactions).toEqual({ in_progress: 0, completed: 0, incomplete: 1 });
    expect(m.active).toEqual([]);
    expect(m.participants.dropped + m.participants.excluded).toBe(2);
    expect(Object.values(m.reasons).reduce((sum, n) => sum + n, 0)).toBe(2);
    expect(m.swept_at).not.toBeNull();
    expect(m.live).toBe(0);
    void b;
  });

  it('counts done participants and leaves people who left out of the cap', async () => {
    const x = await fixture({ mode: 'single', learning: 1 });
    const a = await joined(x.id, 'd-a');
    const b = await joined(x.id, 'd-b');
    for (let round = 0; round < 2; round += 1) {
      expect(['waiting', 'playing']).toContain((await a.lobby()).body.status);
      expect((await b.lobby()).body.status).toBe('playing');
      const id = (await a.state()).body.view.interactionId;
      await b.state();
      await a.action({ interactionId: id, kind: 'initial', actionIndex: 0, chance: 1 });
      await b.action({ interactionId: id, kind: 'initial', actionIndex: 1, chance: 1 });
    }
    await joined(x.id, 'd-old', 'none');
    // Q14: an entering participant whose last call is more than 5 minutes old no longer counts.
    await t.db.query(`UPDATE participants SET last_seen_at = now() - interval '6 minutes' WHERE identifier = 'd-old'`);
    const m = await monitor(x.id);
    expect(m.participants).toMatchObject({ total: 3, done: 2, entering: 1 });
    expect(m.interactions.completed).toBe(2);
    expect(m.cap.used).toBe(0);
  });
});

describe('windowState', () => {
  const w = { join_opens_at: new Date(1000), join_closes_at: new Date(2000), session_ends_at: new Date(3000) };
  it('gives each boundary to the state that ends there', () => {
    expect([999, 1000, 2000, 2001, 3000, 3001].map((at) => windowState(w, new Date(at)))).toEqual([
      'upcoming', 'joining', 'joining', 'session', 'session', 'ended',
    ]);
  });
});
