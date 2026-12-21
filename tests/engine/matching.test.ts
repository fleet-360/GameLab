// The matching pick (rule 8, Q3, Q30) and the interaction it starts (T1).
import { describe, expect, it } from 'vitest';
import {
  isLive,
  matchParticipant,
  pickPartner,
  startInteraction,
  type MatchExperiment,
  type PoolParticipant,
} from '../../src/engine/index.js';
import { at, noRandom, sec, seeded, values } from '../helpers/engine.js';

const EXPERIMENT: MatchExperiment = { id: 'e', status: 'active', mode: 'reactive', decision_seconds: 30, learning_interactions: 3 };
const NOW = at(sec(600));

/** A waiting participant whose last heartbeat was `ago` ms before NOW. */
function waiting(id: string, options: { ago?: number | null; lastPartner?: string; completed?: number } = {}): PoolParticipant {
  const ago = options.ago === undefined ? sec(5) : options.ago;
  return {
    id,
    last_seen_at: ago === null ? null : new Date(NOW.getTime() - ago),
    last_partner_id: options.lastPartner ?? null,
    completed_interactions: options.completed ?? 0,
  };
}

const CALLER = waiting('m', { ago: 0, lastPartner: 'b' });

describe('who can be matched (rule 8)', () => {
  it('only participants with a heartbeat in the last 30 s, 30 s included (Q25)', () => {
    expect(isLive(waiting('a', { ago: sec(30) }), NOW)).toBe(true);
    expect(isLive(waiting('a', { ago: sec(30) + 1 }), NOW)).toBe(false);
    expect(isLive(waiting('a', { ago: null }), NOW)).toBe(false);
    expect(pickPartner(CALLER, [waiting('a', { ago: sec(31) }), waiting('c', { ago: null })], EXPERIMENT, NOW, noRandom)).toBeNull();
  });

  it('never the caller themselves, nor a participant who has played every interaction', () => {
    const pool = [CALLER, waiting('a', { completed: 4 })];
    expect(pickPartner(CALLER, pool, EXPERIMENT, NOW, noRandom)).toBeNull();
    expect(pickPartner(CALLER, [...pool, waiting('c', { completed: 3 })], EXPERIMENT, NOW, values(0))?.id).toBe('c');
  });
});

describe('the pick (Q3, Q30)', () => {
  it('pairs the last partner again when nobody else is waiting', () => {
    expect(pickPartner(CALLER, [waiting('b', { lastPartner: 'm' })], EXPERIMENT, NOW, values(0.99))?.id).toBe('b');
  });

  it('never pairs the last partner again while someone else is waiting', () => {
    const pool = [waiting('b', { lastPartner: 'm' }), waiting('c'), waiting('d')];
    const rng = seeded(7);
    const picked = new Map<string, number>();
    for (let draw = 0; draw < 2000; draw++) {
      const id = pickPartner(CALLER, pool, EXPERIMENT, NOW, rng)?.id ?? 'none';
      picked.set(id, (picked.get(id) ?? 0) + 1);
    }
    expect(picked.has('b')).toBe(false);
    // Uniform among the others.
    expect(Math.abs((picked.get('c') ?? 0) - 1000)).toBeLessThan(100);
    expect(Math.abs((picked.get('d') ?? 0) - 1000)).toBeLessThan(100);
  });

  it('counts a repeat on either side\'s record', () => {
    const caller = waiting('m', { ago: 0 }); // no last partner on the caller's side
    const pool = [waiting('b', { lastPartner: 'm' }), waiting('c')];
    for (const value of [0, 0.5, 0.99]) expect(pickPartner(caller, pool, EXPERIMENT, NOW, values(value))?.id).toBe('c');
  });

  it('draws uniformly among the candidates ordered by id, whatever order they come in', () => {
    const pool = [waiting('z'), waiting('c'), waiting('k')];
    expect([0, 0.34, 0.67].map((value) => pickPartner(waiting('m', { ago: 0 }), pool, EXPERIMENT, NOW, values(value))?.id)).toEqual(['c', 'k', 'z']);
  });

  it('someone with a stale heartbeat does not count as someone else waiting', () => {
    const pool = [waiting('b', { lastPartner: 'm' }), waiting('c', { ago: sec(45) })];
    expect(pickPartner(CALLER, pool, EXPERIMENT, NOW, values(0))?.id).toBe('b');
  });
});

describe('the match', () => {
  const pool = [waiting('b', { lastPartner: 'm' }), waiting('c', { completed: 3 })];

  it('draws the partner, then the roles', () => {
    const asOne = matchParticipant({ caller: CALLER, waiting: pool, experiment: EXPERIMENT, interactionId: 'i', now: NOW, rng: values(0, 0.49) });
    expect(asOne?.interaction).toMatchObject({ participant1_id: 'm', participant2_id: 'c' });
    const asTwo = matchParticipant({ caller: CALLER, waiting: pool, experiment: EXPERIMENT, interactionId: 'i', now: NOW, rng: values(0, 0.5) });
    expect(asTwo?.interaction).toMatchObject({ participant1_id: 'c', participant2_id: 'm' });
  });

  it('gives each side its own interaction number and test flag', () => {
    const match = matchParticipant({ caller: CALLER, waiting: pool, experiment: EXPERIMENT, interactionId: 'i', now: NOW, rng: values(0, 0.2) });
    expect(match?.interaction).toMatchObject({
      participant1_interaction_number: 1,
      participant1_is_test: false,
      participant2_interaction_number: 4,
      participant2_is_test: true,
    });
  });

  it('opens nothing when the experiment is closed (Q6), the caller is done, or nobody is waiting', () => {
    const base = { caller: CALLER, waiting: pool, experiment: EXPERIMENT, interactionId: 'i', now: NOW, rng: noRandom };
    expect(matchParticipant({ ...base, experiment: { ...EXPERIMENT, status: 'closed' } })).toBeNull();
    expect(matchParticipant({ ...base, caller: { ...CALLER, completed_interactions: 4 } })).toBeNull();
    expect(matchParticipant({ ...base, waiting: [] })).toBeNull();
    expect(matchParticipant({ ...base, experiment: { ...EXPERIMENT, status: 'planned' }, rng: values(0, 0) })).not.toBeNull();
  });
});

describe('the new interaction (T1)', () => {
  it('opens both initial decisions at the match, unseen, and records the start', () => {
    const { interaction, start } = startInteraction({
      interactionId: 'i',
      experiment: { id: 'e', mode: 'single', decision_seconds: 45, learning_interactions: 2 },
      participant1: { id: 'p', completed_interactions: 2 },
      participant2: { id: 'q', completed_interactions: 1 },
      now: NOW,
    });
    expect(interaction).toMatchObject({
      id: 'i',
      experiment_id: 'e',
      mode: 'single',
      decision_seconds: 45,
      status: 'in_progress',
      phase: 'initial',
      participant1_interaction_number: 3,
      participant1_is_test: true,
      participant2_interaction_number: 2,
      participant2_is_test: false,
      p1_opened_at: NOW,
      p1_seen_at: null,
      p1_deadline: null,
      p1_initial_chance: 1,
      p1_last_seen_at: null,
      p2_opened_at: NOW,
      p2_initial_chance: 1,
      version: 0,
      event_seq: 1,
      change_count: 0,
      started_at: NOW,
      ended_at: null,
    });
    expect(start).toEqual({
      experiment_id: 'e',
      interaction_id: 'i',
      participant_id: null,
      event_type: 'start',
      action_index: null,
      is_timeout: false,
      seen_at: null,
      decision_ms: null,
      sequence: 1,
      occurred_at: NOW,
      recorded_at: NOW,
      metadata: { decision_seconds: 45 },
    });
  });

  it('refuses a participant playing themselves', () => {
    expect(() =>
      startInteraction({
        interactionId: 'i',
        experiment: EXPERIMENT,
        participant1: { id: 'p', completed_interactions: 0 },
        participant2: { id: 'p', completed_interactions: 0 },
        now: NOW,
      }),
    ).toThrow(RangeError);
  });
});
