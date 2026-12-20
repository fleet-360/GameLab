// A driver that calls the reducer the way the handlers will: every call a heartbeat, every
// response a seen stamp.
import {
  reduce,
  startInteraction,
  type InteractionInput,
  type InteractionState,
  type PlayerOutcome,
  type ReduceResult,
} from '../../src/engine/index.js';
import type { EventRow, GameRules, Mode, Rng, Role } from '../../src/engine/types.js';
import { at, IDS, noRandom, PD, sec, values } from './engine.js';

export interface PlayOptions {
  /** The rows' ids; IDS by default. */
  ids?: { interaction: string; experiment: string; p1: string; p2: string };
  mode?: Mode;
  decisionSeconds?: number;
  game?: GameRules;
  /** Completed interactions of participant 1 and 2 before this one. */
  completed?: [number, number];
  learning?: number;
}

type RoleInput = Extract<InteractionInput, { role: Role }>;

/**
 * One interaction, started at T0 and driven by calls at T0 + ms. A state call is a heartbeat and
 * then the response's seen stamp; an action call adds the action between them, as the handlers will.
 */
export class Play {
  /** The interaction as the match created it (T1), and its start event. */
  readonly initial: InteractionState;
  readonly startEvent: EventRow;
  state: InteractionState;
  readonly events: EventRow[];
  /** Every reducer call's result in order: what stage 4 writes, one transaction each. */
  readonly history: Array<{ state: InteractionState; events: EventRow[] }> = [];
  readonly ids: { interaction: string; experiment: string; p1: string; p2: string };
  outcomes: Record<Role, PlayerOutcome> | null = null;
  readonly game: GameRules;
  /** The version each player's last response showed: what their next change or keep sends. */
  readonly shown: Record<Role, number> = { 1: 0, 2: 0 };
  /** The initial chance each player's last response showed: what their next initial choice sends. */
  readonly shownChance: Record<Role, 1 | 2> = { 1: 1, 2: 1 };

  constructor(options: PlayOptions = {}) {
    this.game = options.game ?? PD;
    this.ids = options.ids ?? IDS;
    const match = startInteraction({
      interactionId: this.ids.interaction,
      experiment: {
        id: this.ids.experiment,
        mode: options.mode ?? 'reactive',
        decision_seconds: options.decisionSeconds ?? 30,
        learning_interactions: options.learning ?? 3,
      },
      participant1: { id: this.ids.p1, completed_interactions: options.completed?.[0] ?? 0 },
      participant2: { id: this.ids.p2, completed_interactions: options.completed?.[1] ?? 0 },
      now: at(0),
    });
    this.initial = match.interaction;
    this.startEvent = match.start;
    this.state = match.interaction;
    this.events = [match.start];
  }

  /** One reducer call at T0 + ms. */
  apply(input: InteractionInput, ms: number, rng: Rng = noRandom): ReduceResult<InteractionState> {
    const result = reduce(this.state, input, at(ms), rng, this.game);
    this.state = result.state;
    this.events.push(...result.events);
    this.history.push({ state: result.state, events: result.events });
    if (result.outcomes !== null) {
      if (this.outcomes !== null) throw new Error('the interaction ended twice');
      this.outcomes = result.outcomes;
    }
    return result;
  }

  /** The sweep or another request applying due limits only. */
  clock(ms: number): ReduceResult<InteractionState> {
    return this.apply({ type: 'clock' }, ms);
  }

  /** A state call from a player. */
  poll(role: Role, ms: number): void {
    this.apply({ type: 'heartbeat', role }, ms);
    this.apply({ type: 'seen', role }, ms);
    this.remember(role);
  }

  /** An action call: heartbeat, the action, the response's seen stamp. Returns the action's result. */
  act(input: RoleInput, ms: number, rng: Rng = noRandom): ReduceResult<InteractionState> {
    this.apply({ type: 'heartbeat', role: input.role }, ms);
    const result = this.apply(input, ms, rng);
    this.apply({ type: 'seen', role: input.role }, ms);
    this.remember(input.role);
    return result;
  }

  /** What a response just showed the player: the version and the initial chance their next action sends. */
  private remember(role: Role): void {
    this.shown[role] = this.state.version;
    this.shownChance[role] = role === 1 ? this.state.p1_initial_chance : this.state.p2_initial_chance;
  }

  /** An initial choice for the chance the player's last response showed, or another one. */
  choose(
    role: Role,
    actionIndex: number,
    ms: number,
    rng: Rng = noRandom,
    chance: 1 | 2 = this.shownChance[role],
  ): ReduceResult<InteractionState> {
    return this.act({ type: 'initial', role, actionIndex, chance }, ms, rng);
  }

  keep(role: Role, ms: number): ReduceResult<InteractionState> {
    return this.act({ type: 'keep', role, version: this.shown[role] }, ms);
  }

  change(role: Role, actionIndex: number, ms: number): ReduceResult<InteractionState> {
    return this.act({ type: 'change', role, actionIndex, version: this.shown[role] }, ms);
  }

  /** Event types in order, start included. */
  get types(): string[] {
    return this.events.map((event) => event.event_type);
  }

  /** The events after the first `count`. */
  after(count: number): EventRow[] {
    return this.events.slice(count);
  }

  /** The participant id of a role. */
  id(role: Role): string {
    return role === 1 ? this.ids.p1 : this.ids.p2;
  }
}

/**
 * Starts a reactive interaction and plays the initial choices: both players see the decision at
 * T0, role 1 chooses action1 at 1 s and role 2 chooses action2 at 2 s; the draw picks firstMover.
 * Returns the time of the reveal.
 */
export function reveal(play: Play, firstMover: Role, action1 = 0, action2 = 0): number {
  play.poll(1, 0);
  play.poll(2, 0);
  play.choose(1, action1, sec(1));
  play.choose(2, action2, sec(2), values(firstMover === 1 ? 0.25 : 0.75));
  return sec(2);
}
