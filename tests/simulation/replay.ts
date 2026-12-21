// Replays one interaction through the engine and compares the result with what the server stored.
// The interaction starts as matching made it (startInteraction at started_at). Then come, in order of
// the transaction's time (the view's serverNow), every state and action call whose reply showed it,
// with the same inputs the server derives from a call (server/interactions.ts, inputsOf). A due
// limit that no call applied was applied by a sweep: every such transaction wrote events, all with
// its time as recorded_at, so a clock at each of those times stands for it. A sweep that found
// nothing due changed nothing. The first mover is drawn from the recorded draw.
//
// Every stored event must come out of the engine, in order and field by field; the final row must be
// the engine's; and every reply must show the engine's view of that moment. Two transactions can
// read the same millisecond: their order is then searched, keeping every order that explains what
// was stored.
import { isDeepStrictEqual } from 'node:util';
import { INTERACTION_COLUMNS } from '../../server/interactions.js';
import {
  type EventRow,
  type GameRules,
  type InteractionInput,
  type InteractionState,
  type Mode,
  playerView,
  reduce,
  type Role,
  startInteraction,
} from '../../src/engine/index.js';
import type { ActionBody, PlayerView } from '../../src/lib/api-types.js';

/** A state or action call that reached this interaction, with the reply's view. */
export interface ReplayCall {
  role: Role;
  kind: 'state' | 'action';
  body: ActionBody | null;
  view: PlayerView;
}

export interface ReplayInput {
  /** The stored row: every column the engine fills. */
  row: InteractionState;
  /** The stored events, by sequence. */
  events: EventRow[];
  game: GameRules;
  experiment: { id: string; mode: Mode; decision_seconds: number; learning_interactions: number };
  calls: ReplayCall[];
}

export interface ReplayResult {
  problems: string[];
  /** Transactions that read the same millisecond as another one on this interaction. */
  ties: number;
  /** Sweep transactions that changed it. */
  sweeps: number;
}

interface Entry {
  at: number;
  /** null: a sweep's clock. */
  call: ReplayCall | null;
  index: number;
}

interface Candidate {
  state: InteractionState;
  events: EventRow[];
}

/** The engine inputs of one call: as server/interactions.ts derives them. */
function inputsOf(call: ReplayCall): InteractionInput[] {
  const { role, body } = call;
  const heartbeat: InteractionInput = { type: 'heartbeat', role };
  const seen: InteractionInput = { type: 'seen', role };
  // A click on an earlier interaction counts as a state call on the current one (gameAction).
  if (call.kind === 'state' || body === null || body.interactionId !== call.view.interactionId) return [heartbeat, seen];
  switch (body.kind) {
    case 'initial':
      return [heartbeat, { type: 'initial', role, actionIndex: body.actionIndex, chance: body.chance }, seen];
    case 'change':
      return [heartbeat, { type: 'change', role, actionIndex: body.actionIndex, version: body.version }, seen];
    case 'keep':
      return [heartbeat, { type: 'keep', role, version: body.version }, seen];
  }
}

/** As JSON carries it: dates as text, no undefined. */
function asJson(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value)) as unknown;
}

function eventText(event: EventRow): string {
  return `#${event.sequence} ${event.event_type}${event.participant_id === null ? '' : ` by ${event.participant_id.slice(0, 8)}`}`;
}

function eventProblem(made: EventRow | undefined, stored: EventRow | undefined): string | null {
  if (made === undefined && stored === undefined) return null;
  if (made === undefined) return `stored event ${eventText(stored as EventRow)} has no engine counterpart`;
  if (stored === undefined) return `the engine made ${eventText(made)}, which was not stored`;
  const a = asJson(made) as Record<string, unknown>;
  const b = asJson(stored) as Record<string, unknown>;
  const fields = Object.keys(a).filter((key) => !isDeepStrictEqual(a[key], b[key]));
  if (fields.length === 0) return null;
  return `event ${eventText(stored)} differs from the engine's in ${fields.map((f) => `${f} (${JSON.stringify(b[f])} stored, ${JSON.stringify(a[f])} by the engine)`).join(', ')}`;
}

function rowProblems(made: InteractionState, stored: InteractionState): string[] {
  const problems: string[] = [];
  for (const column of INTERACTION_COLUMNS) {
    const a: unknown = made[column];
    const b: unknown = stored[column];
    let same: boolean;
    if (a instanceof Date || b instanceof Date) same = a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
    else if ((column === 'final_payoff1' || column === 'final_payoff2') && a !== null && b !== null) same = Number(a) === Number(b);
    else same = a === b;
    if (!same) problems.push(`column ${column}: ${JSON.stringify(b)} stored, ${JSON.stringify(a)} by the engine`);
  }
  return problems;
}

/** Every order of items, the given order first. */
function* orders<T>(items: readonly T[]): Generator<T[]> {
  if (items.length <= 1) {
    yield [...items];
    return;
  }
  for (let i = 0; i < items.length; i++) {
    const rest = [...items.slice(0, i), ...items.slice(i + 1)];
    for (const tail of orders(rest)) yield [items[i] as T, ...tail];
  }
}

/** Applies one group of same-time entries in one order; problems if it does not explain the store. */
function applyGroup(
  start: Candidate,
  group: readonly Entry[],
  input: ReplayInput,
  rng: () => number,
): { next: Candidate; problems: string[] } {
  let state = start.state;
  const events = [...start.events];
  const problems: string[] = [];
  for (const entry of group) {
    const now = new Date(entry.at);
    const steps: InteractionInput[] = entry.call === null ? [{ type: 'clock' }] : inputsOf(entry.call);
    for (const step of steps) {
      const result = reduce(state, step, now, rng, input.game);
      state = result.state;
      events.push(...result.events);
    }
    if (entry.call !== null) {
      const view = asJson(playerView(state, entry.call.role, input.game, now));
      if (!isDeepStrictEqual(view, asJson(entry.call.view))) {
        const a = view as Record<string, unknown>;
        const b = asJson(entry.call.view) as Record<string, unknown>;
        const fields = Object.keys(b).filter((key) => !isDeepStrictEqual(a[key], b[key]));
        problems.push(`the reply at ${now.toISOString()} to player ${entry.call.role} (${entry.call.kind}) differs from the engine's view in ${fields.join(', ')}`);
      }
    }
  }
  for (let i = start.events.length; i < events.length; i++) {
    const problem = eventProblem(events[i], input.events[i]);
    if (problem !== null) problems.push(problem);
  }
  return { next: { state, events }, problems };
}

export function replayInteraction(input: ReplayInput): ReplayResult {
  const { row, events: stored } = input;
  const problems: string[] = [];
  const started = startInteraction({
    interactionId: row.id,
    experiment: input.experiment,
    participant1: { id: row.participant1_id, completed_interactions: row.participant1_interaction_number - 1 },
    participant2: { id: row.participant2_id, completed_interactions: row.participant2_interaction_number - 1 },
    now: row.started_at,
  });
  const startProblem = eventProblem(started.start, stored[0]);
  if (startProblem !== null) problems.push(startProblem);

  const draws = stored.flatMap((event) => (event.event_type === 'phase' && typeof event.metadata.draw === 'number' ? [event.metadata.draw] : []));
  const rng = (): number => {
    const [value] = draws;
    if (value === undefined) throw new Error('the engine drew a first mover the server did not record');
    return value;
  };

  const callTimes = new Set(input.calls.map((call) => Date.parse(call.view.serverNow)));
  const sweepTimes = [...new Set(stored.slice(1).map((event) => event.recorded_at.getTime()))].filter((at) => !callTimes.has(at));
  const entries: Entry[] = [
    ...input.calls.map((call, index) => ({ at: Date.parse(call.view.serverNow), call, index })),
    ...sweepTimes.map((at, i) => ({ at, call: null, index: input.calls.length + i })),
  ];
  // Within one millisecond the reply's version orders most transactions; the search does the rest.
  entries.sort((a, b) => a.at - b.at || (a.call?.view.version ?? -1) - (b.call?.view.version ?? -1) || a.index - b.index);

  let candidates: Candidate[] = [{ state: started.interaction, events: [started.start] }];
  let ties = 0;
  for (let i = 0; i < entries.length; ) {
    let j = i + 1;
    while (j < entries.length && (entries[j] as Entry).at === (entries[i] as Entry).at) j++;
    const group = entries.slice(i, j);
    if (group.length > 1) ties += group.length;
    const next = new Map<string, Candidate>();
    let firstProblems: string[] | null = null;
    for (const candidate of candidates) {
      const tried = group.length <= 6 ? orders(group) : [group][Symbol.iterator]();
      for (const order of tried) {
        const { next: made, problems: found } = applyGroup(candidate, order, input, rng);
        if (found.length === 0) next.set(JSON.stringify(asJson(made.state)), made);
        else firstProblems ??= found;
      }
    }
    if (next.size === 0) {
      problems.push(...(firstProblems ?? ['no order of the calls explains the store']));
      return { problems, ties, sweeps: sweepTimes.length };
    }
    candidates = [...next.values()];
    i = j;
  }

  const ends = candidates.map((candidate) => {
    const found = rowProblems(candidate.state, row);
    for (let i = candidate.events.length; i < stored.length; i++) {
      found.push(`stored event ${eventText(stored[i] as EventRow)} has no engine counterpart`);
    }
    return found;
  });
  if (!ends.some((found) => found.length === 0)) problems.push(...(ends[0] ?? []));
  return { problems, ties, sweeps: sweepTimes.length };
}
