// A bot participant: one browser tab driving the participant API over HTTP as the join page does,
// with random choices, random timeouts, stale and double clicks, closed tabs (for good, or reopened
// later) and refreshes. It keeps every state and action call with its reply, so the invariants can
// replay each interaction through the engine.
import type {
  ActionBody,
  ApiErrorBody,
  GameReply,
  JoinReply,
  LobbyReply,
  ParticipantSession,
  ParticipantStatus,
  PlayerView,
  QuizReply,
} from '../../src/lib/api-types.js';
import { send } from './client.js';

/** How often a bot does each thing (probabilities), and how long it takes (seconds). */
export interface Behaviour {
  /** A first quiz attempt with a wrong answer; of those, a second wrong one too (quiz_failed). */
  quizFailOnce: number;
  quizFailTwice: number;
  /** The tab closes for good before the quiz is passed: the participant stays entering (Q38). */
  leaveWhileEntering: number;
  /** Per lobby poll or game step: the tab closes. It reopens later with this share. */
  closeTab: number;
  reopenShare: number;
  closedSeconds: [number, number];
  /** Per lobby poll or game step: a refresh (the session call, then the screen's own call). */
  refresh: number;
  /** Per decision: no decision, so its time runs out. */
  timeout: number;
  /** The time a decision takes, as a share of the decision time; past 1 the click comes after the deadline. */
  decideShare: [number, number];
  /** Per decision: a stale click first (an old version, the other chance or an earlier interaction). */
  staleClick: number;
  /** Per decision: the same click sent twice at once, as a double click before the buttons lock. */
  doubleClick: number;
  /** Per turn decision: keep rather than change. */
  keep: number;
  /** Time on the result screen (it moves on by itself after 10 seconds, Q21). */
  resultSeconds: [number, number];
}

export const DEFAULT_BEHAVIOUR: Behaviour = {
  quizFailOnce: 0.1,
  quizFailTwice: 0.3,
  leaveWhileEntering: 0.02,
  closeTab: 0.012,
  reopenShare: 0.4,
  closedSeconds: [3, 50],
  refresh: 0.01,
  timeout: 0.1,
  decideShare: [0.03, 1.1],
  staleClick: 0.05,
  doubleClick: 0.05,
  keep: 0.55,
  resultSeconds: [0.3, 3],
};

/** A state or action call as the bot saw it. */
export interface CallRecord {
  kind: 'state' | 'action';
  body: ActionBody | null;
  /** 0 when no answer arrived. */
  status: number;
  code: string | null;
  /** The state in the reply, a refused action's included: the view and the transaction's time. */
  reply: GameReply | null;
}

/** What the bot is doing, for the harness's end condition. */
export type Activity = 'starting' | 'entering' | 'lobby' | 'game' | 'result' | 'closed' | 'gone' | 'finished';

const FINAL: ReadonlySet<string> = new Set(['done', 'excluded', 'dropped']);

export class Bot {
  readonly calls: CallRecord[] = [];
  readonly problems: string[] = [];
  /** How often each behaviour happened, for the run's summary. */
  readonly did: Record<string, number> = {};
  joined = false;
  status: ParticipantStatus | null = null;
  activity: Activity = 'starting';
  private token = '';
  private stopped = false;
  private earlierInteraction: string | null = null;

  constructor(
    private readonly base: string,
    private readonly experimentId: string,
    readonly identifier: string,
    private readonly answers: { correct: number[]; wrong: number[] },
    private readonly behaviour: Behaviour,
    private readonly random: () => number,
  ) {}

  stop(): void {
    this.stopped = true;
  }

  async run(): Promise<void> {
    try {
      await this.live();
    } catch (error) {
      this.problems.push(`${this.identifier}: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      if (this.activity !== 'gone') this.activity = 'finished';
    }
  }

  private chance(p: number): boolean {
    return this.random() < p;
  }

  private between([low, high]: [number, number]): number {
    return low + this.random() * (high - low);
  }

  private jitter(ms: number): number {
    return ms * (0.9 + 0.2 * this.random());
  }

  /** Waits, in short steps so that stop() ends it. */
  private async pause(ms: number): Promise<void> {
    const end = Date.now() + ms;
    while (!this.stopped && Date.now() < end) {
      await new Promise((resolve) => setTimeout(resolve, Math.min(200, end - Date.now())));
    }
  }

  private problem(text: string): void {
    this.problems.push(`${this.identifier}: ${text}`);
  }

  private async live(): Promise<void> {
    this.activity = 'entering';
    const joined = await send<JoinReply>(this.base, 'POST', '/api/participant/join', {
      body: { experimentId: this.experimentId, identifier: this.identifier },
    });
    if (joined.status !== 201) throw new Error(`join answered ${joined.status}`);
    this.joined = true;
    this.token = joined.body.token;
    this.status = joined.body.session.status;

    // The instructions, then the comprehension check (rule 10).
    await this.pause(this.between([0.2, 2]) * 1000);
    if (this.chance(this.behaviour.leaveWhileEntering)) {
      this.count('left_before_check');
      this.activity = 'gone';
      return;
    }
    const failOnce = this.chance(this.behaviour.quizFailOnce);
    const failTwice = failOnce && this.chance(this.behaviour.quizFailTwice);
    for (const wrong of [failOnce, failTwice]) {
      if (wrong) this.count('wrong_check_answers');
      const reply = await send<QuizReply>(this.base, 'POST', '/api/participant/quiz', {
        token: this.token,
        body: { answers: wrong ? this.answers.wrong : this.answers.correct },
      });
      if (reply.status !== 200) throw new Error(`quiz answered ${reply.status}`);
      this.status = reply.body.session.status;
      if (reply.body.passed !== !wrong) this.problem(`quiz: passed ${reply.body.passed} for ${wrong ? 'wrong' : 'right'} answers`);
      if (this.status !== 'entering') break;
      await this.pause(this.between([0.2, 1.5]) * 1000);
    }

    while (!this.stopped && !this.gone()) {
      if (this.status === 'waiting') await this.lobby();
      else if (this.status === 'playing') await this.game();
      else break;
    }
    if (this.status !== null && !FINAL.has(this.status) && !this.gone() && !this.stopped) {
      this.problem(`stopped with status ${this.status}`);
    }
  }

  /** Read through a method: the calls above change the activity behind the compiler's back. */
  private gone(): boolean {
    return this.activity === 'gone';
  }

  private count(what: string): void {
    this.did[what] = (this.did[what] ?? 0) + 1;
  }

  /** A refresh: the page calls the session again, and resumes from the status. */
  private async refresh(): Promise<void> {
    const reply = await send<ParticipantSession>(this.base, 'GET', '/api/participant/session', { token: this.token });
    if (reply.status === 200) this.status = reply.body.status;
    else this.problem(`session answered ${reply.status}`);
  }

  /** Maybe the tab closes now: for good (true), or for a while, then it reloads. Or a refresh. */
  private async maybeLeave(): Promise<boolean> {
    if (this.chance(this.behaviour.refresh)) {
      this.count('refreshes');
      await this.refresh();
    }
    if (!this.chance(this.behaviour.closeTab)) return false;
    this.count('closed_tabs');
    if (!this.chance(this.behaviour.reopenShare)) {
      this.count('closed_for_good');
      this.activity = 'gone';
      return true;
    }
    const before = this.activity;
    this.activity = 'closed';
    await this.pause(this.between(this.behaviour.closedSeconds) * 1000);
    this.activity = before;
    await this.refresh();
    return false;
  }

  private async lobby(): Promise<void> {
    this.activity = 'lobby';
    while (!this.stopped && this.status === 'waiting') {
      if (await this.maybeLeave()) return;
      if (this.status !== 'waiting') return;
      const reply = await send<LobbyReply & ApiErrorBody>(this.base, 'POST', '/api/participant/lobby', { token: this.token });
      if (reply.status === 200) this.status = reply.body.status;
      else this.problem(`lobby answered ${reply.status} ${reply.body?.code ?? ''}`);
      if (this.status !== 'waiting') return;
      await this.pause(this.jitter(1500));
    }
  }

  private async stateCall(): Promise<GameReply | null> {
    const reply = await send<GameReply & ApiErrorBody>(this.base, 'POST', '/api/participant/state', { token: this.token });
    const ok = reply.status === 200;
    this.calls.push({ kind: 'state', body: null, status: reply.status, code: ok ? null : (reply.body?.code ?? null), reply: ok ? reply.body : null });
    if (!ok) this.problem(`state answered ${reply.status} ${reply.body?.code ?? ''}`);
    return ok ? reply.body : null;
  }

  private async action(body: ActionBody): Promise<GameReply | null> {
    const reply = await send<GameReply & ApiErrorBody>(this.base, 'POST', '/api/participant/action', { token: this.token, body });
    const ok = reply.status === 200;
    const state = ok ? reply.body : (reply.body?.state ?? null);
    this.calls.push({ kind: 'action', body, status: reply.status, code: ok ? null : (reply.body?.code ?? null), reply: state });
    if (!ok && reply.status !== 409) this.problem(`action answered ${reply.status} ${reply.body?.code ?? ''}`);
    if (!ok && state === null) this.problem(`a refused action without the state (${reply.status})`);
    return state;
  }

  /** Rule 1 from the player's side: nothing of the other player's choice before both have chosen. */
  private checkView(view: PlayerView): void {
    if (!view.revealed && (view.otherAction !== null || view.points !== null)) {
      this.problem(`interaction ${view.interactionId}: the other player's choice showed before the reveal`);
    }
  }

  private async game(): Promise<void> {
    this.activity = 'game';
    let planKey: string | null = null;
    let actAt: number | null = null;
    let fresh: GameReply | null = null;
    while (!this.stopped && this.status === 'playing') {
      if (fresh === null) {
        if (await this.maybeLeave()) return;
        if (this.status !== 'playing') return;
        fresh = await this.stateCall();
        if (fresh === null) {
          await this.pause(1500);
          continue;
        }
      }
      const reply: GameReply = fresh;
      fresh = null;
      const view = reply.view;
      this.status = reply.status;
      this.checkView(view);
      if (view.status !== 'in_progress') {
        await this.afterEnd(reply);
        return;
      }
      const decision = view.myDecision;
      if (decision === null || decision.deadline === null) {
        // The other player decides: every 1.5 seconds.
        await this.pause(this.jitter(1500));
        continue;
      }
      // A decision of the player's own, known by its deadline: decide once, or let it run out.
      const key = `${view.interactionId}:${decision.deadline}`;
      if (planKey !== key) {
        planKey = key;
        actAt = this.chance(this.behaviour.timeout) ? null : Date.now() + this.between(this.behaviour.decideShare) * view.decisionSeconds * 1000;
        this.count('decisions');
        if (actAt === null) this.count('let_time_run_out');
        else if (actAt > Date.parse(decision.deadline)) this.count('clicks_after_deadline');
      }
      const cadence = this.jitter(5000);
      if (actAt === null || actAt - Date.now() > cadence) {
        await this.pause(actAt === null ? cadence : Math.min(cadence, actAt - Date.now()));
        continue;
      }
      await this.pause(Math.max(0, actAt - Date.now()));
      if (this.stopped) return;
      actAt = null;
      planKey = `${key}:sent`;
      fresh = await this.decide(view);
    }
  }

  private async decide(view: PlayerView): Promise<GameReply | null> {
    const decision = view.myDecision;
    if (decision === null) return null;
    const count = view.actions.mine.length;
    const base = { interactionId: view.interactionId };
    let body: ActionBody;
    if (decision.phase === 'initial') {
      body = { ...base, kind: 'initial', actionIndex: Math.floor(this.random() * count), chance: decision.secondChance ? 2 : 1 };
    } else if (this.chance(this.behaviour.keep)) {
      body = { ...base, kind: 'keep', version: view.version };
    } else {
      // Mostly another action; now and then the current one, which the engine takes as a keep.
      const current = view.myAction ?? 0;
      const other = (current + 1 + Math.floor(this.random() * (count - 1))) % count;
      body = { ...base, kind: 'change', actionIndex: this.chance(0.15) ? current : other, version: view.version };
    }
    if (this.chance(this.behaviour.staleClick)) {
      this.count('stale_clicks');
      await this.action(this.stale(body));
    }
    if (this.chance(this.behaviour.doubleClick)) {
      this.count('double_clicks');
      const replies = (await Promise.all([this.action(body), this.action(body)])).filter((r): r is GameReply => r !== null);
      return replies.sort((a, b) => b.view.version - a.view.version)[0] ?? null;
    }
    return this.action(body);
  }

  /** A click the server must refuse: made on an earlier interaction, on the other chance, or an old version. */
  private stale(body: ActionBody): ActionBody {
    if (this.earlierInteraction !== null && this.chance(0.3)) return { ...body, interactionId: this.earlierInteraction };
    if (body.kind === 'initial') return { ...body, chance: body.chance === 1 ? 2 : 1 };
    return { ...body, version: Math.max(0, body.version - 1) };
  }

  private async afterEnd(reply: GameReply): Promise<void> {
    this.earlierInteraction = reply.view.interactionId;
    if (reply.view.status === 'completed') {
      this.activity = 'result';
      await this.pause(this.between(this.behaviour.resultSeconds) * 1000);
    }
    this.status = reply.status;
    this.activity = this.status === 'waiting' ? 'lobby' : 'finished';
  }
}
