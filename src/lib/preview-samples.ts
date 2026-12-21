/**
 * Sample states for the researcher's participant preview (spec sections 3, 5 and 15): every game
 * screen as one participant would see it, for either role, made by the engine itself (startInteraction,
 * reduce, playerView) on a fixed clock and a fixed draw. The preview renders the live screens with
 * these views, so it cannot drift from what participants see. Nothing is sent or saved.
 */
import { paymentAmount, playerView, reduce, startInteraction } from '../engine/index.js';
import type { InteractionState } from '../engine/state.js';
import type { GameRules, Mode, Role } from '../engine/types.js';
import type { PlayerView } from '../engine/view.js';

/** A game as the editor holds it: payoffs may still be strings or empty while being typed. */
export interface PreviewGame {
  actions1: readonly string[];
  actions2: readonly string[];
  payoffs: readonly { a1: number; a2: number; p1: number | string | null; p2: number | string | null }[];
  conversion?: number | string | null;
}

export interface PreviewPayment {
  amount: string;
  interactionNumber: number;
  isTest: boolean;
  myAction: string;
  otherAction: string;
  points: string;
  conversion: string;
}

export interface PreviewSamples {
  /** The participant's interactions in the sample experiment: two learning, then the test. */
  total: number;
  decisionSeconds: number;
  choose: PlayerView;
  secondChance: PlayerView;
  sent: PlayerView;
  /** Both choices shown; the viewer was drawn to decide first. */
  reveal: PlayerView;
  /** The other player's turn, after the viewer changed. */
  theirTurn: PlayerView;
  /** The viewer's turn again, after the other player changed. */
  yourTurn: PlayerView;
  /** Completed reactive interaction, ended by the other player's keep. */
  result: PlayerView;
  /** One-shot mode: the choice, then the reveal, which is the result (rule 2). */
  oneShotChoose: PlayerView;
  oneShotReveal: PlayerView;
  payment: PreviewPayment;
}

export const PREVIEW_TOTAL = 3;
const DECISION_SECONDS = 30;
const T0 = Date.parse('2026-01-01T08:00:00.000Z');
const at = (seconds: number): Date => new Date(T0 + seconds * 1000);

/** The editor's game as engine rules; null while an action pair has no numeric payoffs yet. */
export function previewRules(game: PreviewGame): GameRules | null {
  if (game.actions1.length < 2 || game.actions2.length < 2) return null;
  const payoffs = [];
  for (let a1 = 0; a1 < game.actions1.length; a1 += 1) {
    for (let a2 = 0; a2 < game.actions2.length; a2 += 1) {
      const cell = game.payoffs.find((row) => row.a1 === a1 && row.a2 === a2);
      const p1 = cell?.p1 === '' || cell?.p1 === null ? NaN : Number(cell?.p1);
      const p2 = cell?.p2 === '' || cell?.p2 === null ? NaN : Number(cell?.p2);
      if (!Number.isFinite(p1) || !Number.isFinite(p2)) return null;
      payoffs.push({ a1, a2, p1, p2 });
    }
  }
  return { actions1: game.actions1, actions2: game.actions2, payoffs };
}

/** One sample interaction between the viewer and the other player, stepped through the reducer. */
class Sample {
  state: InteractionState;

  constructor(
    private readonly rules: GameRules,
    mode: Mode,
    private readonly viewer: Role,
  ) {
    const other: Role = viewer === 1 ? 2 : 1;
    this.other = other;
    this.state = startInteraction({
      interactionId: `preview-${mode}`,
      experiment: { id: 'preview', mode, decision_seconds: DECISION_SECONDS, learning_interactions: PREVIEW_TOTAL - 1 },
      participant1: { id: 'preview-1', completed_interactions: 0 },
      participant2: { id: 'preview-2', completed_interactions: 0 },
      now: at(0),
    }).interaction;
  }

  readonly other: Role;

  /** The draw picks the viewer as the first mover (value below 0.5 is role 1). */
  private readonly rng = (): number => (this.viewer === 1 ? 0.25 : 0.75);

  private apply(input: Parameters<typeof reduce>[1], seconds: number): void {
    const result = reduce(this.state, input, at(seconds), this.rng, this.rules);
    if (result.error) throw new Error(`preview sample refused: ${result.error}`);
    this.state = result.state;
  }

  /** A state call by this player: heartbeat, then the decision counts as seen (rule 3). */
  poll(role: Role, seconds: number): this {
    this.apply({ type: 'heartbeat', role }, seconds);
    this.apply({ type: 'seen', role }, seconds);
    return this;
  }

  initial(role: Role, actionIndex: number, seconds: number, chance: 1 | 2 = 1): this {
    this.apply({ type: 'heartbeat', role }, seconds);
    this.apply({ type: 'initial', role, actionIndex, chance }, seconds);
    return this;
  }

  change(role: Role, actionIndex: number, seconds: number): this {
    this.apply({ type: 'heartbeat', role }, seconds);
    this.apply({ type: 'change', role, actionIndex, version: this.state.version }, seconds);
    return this;
  }

  keep(role: Role, seconds: number): this {
    this.apply({ type: 'heartbeat', role }, seconds);
    this.apply({ type: 'keep', role, version: this.state.version }, seconds);
    return this;
  }

  clock(seconds: number): this {
    this.apply({ type: 'clock' }, seconds);
    return this;
  }

  view(seconds: number): PlayerView {
    return playerView(this.state, this.viewer, this.rules, at(seconds));
  }
}

/** Every sample screen for this game and viewer; null while the game has no complete payoffs. */
export function previewSamples(game: PreviewGame, viewer: Role): PreviewSamples | null {
  const rules = previewRules(game);
  if (!rules) return null;
  const other: Role = viewer === 1 ? 2 : 1;
  const mine = viewer === 1 ? rules.actions1 : rules.actions2;
  const theirs = viewer === 1 ? rules.actions2 : rules.actions1;

  const play = new Sample(rules, 'reactive', viewer).poll(1, 0).poll(2, 0);
  const choose = play.view(6);
  play.initial(viewer, 0, 8).poll(viewer, 8);
  const sent = play.view(13);
  play.initial(other, 0, 15).poll(viewer, 15);
  const reveal = play.view(16);
  play.change(viewer, 1, 20).poll(other, 20).poll(viewer, 20);
  const theirTurn = play.view(24);
  play.change(other, 1 % theirs.length, 28).poll(viewer, 28);
  const yourTurn = play.view(31);
  play.change(viewer, 0, 35).poll(other, 35);
  play.keep(other, 38);
  const result = play.view(38);

  // A missed first deadline: the other player has chosen; the viewer gets a second chance (rule 6).
  const late = new Sample(rules, 'reactive', viewer).poll(1, 0).poll(2, 0).initial(other, 0, 5);
  late.clock(DECISION_SECONDS + 0.5).poll(viewer, DECISION_SECONDS + 0.5);
  const secondChance = late.view(DECISION_SECONDS + 4);

  const single = new Sample(rules, 'single', viewer).poll(1, 0).poll(2, 0);
  const oneShotChoose = single.view(6);
  single.initial(viewer, 0, 9).initial(other, 1 % theirs.length, 12);
  const oneShotReveal = single.view(12);

  const conversion = String(Number(game.conversion) > 0 ? Number(game.conversion) : 1);
  const points = result.points?.mine ?? 0;
  return {
    total: PREVIEW_TOTAL,
    decisionSeconds: DECISION_SECONDS,
    choose,
    secondChance,
    sent,
    reveal,
    theirTurn,
    yourTurn,
    result,
    oneShotChoose,
    oneShotReveal,
    payment: {
      amount: paymentAmount(points, conversion),
      interactionNumber: result.interactionNumber,
      isTest: result.isTest,
      myAction: mine[result.myAction ?? 0] ?? '',
      otherAction: theirs[result.otherAction ?? 0] ?? '',
      points: String(points),
      conversion,
    },
  };
}

/** The seconds a view's countdown shows, against its own server time. */
export function previewSeconds(view: PlayerView): number | null {
  if (!view.countdown) return null;
  return Math.max(0, Math.ceil((Date.parse(view.countdown.deadline) - Date.parse(view.serverNow)) / 1000));
}
