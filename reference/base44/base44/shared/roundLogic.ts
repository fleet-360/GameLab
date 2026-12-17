// Round state machine for the polling-based game.
// The Interaction record holds the live state; every transition is a guarded
// single-id update (state_version) so exactly one caller can apply it.
// Time limits are enforced on read: a deadline that passed is applied by the
// next call, never by a background process.

import { getPayoff, calculatePayment, publicGame } from './gameLogic.ts';

export const TURN_ACK_TIMEOUT_MS = 45000; // turn owner never fetched the new turn
export const OWNER_STALE_MS = 40000; // owner's last heartbeat before the deadline
export const INITIAL_STALE_MS = 45000; // same idea during the initial choice
export const HEARTBEAT_MS = 20000; // how often a client's last_seen is refreshed

export function nowIso(now) {
  return new Date(now).toISOString();
}

export function actionOf(interaction, role) {
  return role === 1 ? interaction.current_action1 : interaction.current_action2;
}

export function participantOf(interaction, role) {
  return role === 1 ? interaction.participant1_id : interaction.participant2_id;
}

export function lastSeenFor(interaction, role) {
  const value = role === 1 ? interaction.p1_last_seen : interaction.p2_last_seen;
  const parsed = value ? Date.parse(value) : 0;
  return Number.isFinite(parsed) ? parsed : 0;
}

// Each player's initial window starts when that player first saw the screen,
// not when the interaction was created, so a player who joined late is not
// charged for the wait.
export function initialWindowMs(interaction) {
  return (interaction.decision_seconds || 30) * 1000;
}

export function initialStartFor(interaction, role) {
  const value = role === 1 ? interaction.initial_start1 : interaction.initial_start2;
  const parsed = value ? Date.parse(value) : 0;
  return Number.isFinite(parsed) ? parsed : 0;
}

// A player who never opened the screen still has to time out, so their window
// falls back to the moment the interaction started.
export function initialWindowStart(interaction, role) {
  return initialStartFor(interaction, role) || (Date.parse(interaction.started_at || '') || 0);
}

export function initialChanceFor(interaction, role) {
  const value = role === 1 ? interaction.initial_chance1 : interaction.initial_chance2;
  return Number(value) >= 2 ? 2 : 1;
}

export function initialDeadlineFor(interaction, role) {
  const start = initialWindowStart(interaction, role);
  if (!start) return null;
  return new Date(start + initialWindowMs(interaction)).toISOString();
}

export function bothChosen(interaction) {
  return interaction.current_action1 !== null && interaction.current_action1 !== undefined
    && interaction.current_action2 !== null && interaction.current_action2 !== undefined;
}

function otherRole(role) {
  return role === 1 ? 2 : 1;
}

const RETRY_ATTEMPTS = 3;
const RETRY_DELAY_MS = 250;

export function isRateLimited(error) {
  const status = error?.status ?? error?.response?.status;
  return status === 429 || /429|rate limit|too many requests/i.test(error?.message || '');
}

// A 429 is transient, so a state write is retried instead of being dropped:
// a swallowed 429 used to look exactly like "another caller got there first".
async function writeWithRetry(fn, label) {
  let lastError = null;
  for (let attempt = 1; attempt <= RETRY_ATTEMPTS; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt < RETRY_ATTEMPTS) {
        await new Promise(resolve => setTimeout(resolve, RETRY_DELAY_MS * attempt));
      }
    }
  }
  const limited = isRateLimited(lastError);
  const message = limited
    ? `עומס זמני בשרת (${label}) — נסו שוב בעוד רגע`
    : `שגיאה בכתיבת מצב המשחק (${label}): ${lastError?.message || 'שגיאה לא ידועה'}`;
  console.error(`[roundLogic] ${label} failed after ${RETRY_ATTEMPTS} attempts: ${lastError?.message || lastError}`);
  const error = new Error(message);
  error.status = limited ? 429 : 500;
  throw error;
}

// Rate-limit hits are recorded so the experiment's status page can show load.
export async function recordRateLimit(entities, source, detail) {
  try {
    await entities.RateLimitEvent.create({ source, detail: String(detail || '').slice(0, 200) });
  } catch (error) {
    console.error(`[roundLogic] could not record a rate limit from ${source}: ${error?.message || error}`);
  }
}

// The signal record's id is stored on the interaction so a participant's
// browser can read it by id (the `get` bucket) instead of filtering for it.
export async function resolveSignalId(entities, interaction) {
  if (interaction.signal_id) return interaction.signal_id;
  const page = await entities.RoundSignal
    .filter({ interaction_id: interaction.id }, { limit: 1 })
    .catch(() => ({ items: [] }));
  let signalId = (page?.items || [])[0]?.id || null;
  if (!signalId && interaction.status === 'in_progress') {
    const created = await entities.RoundSignal
      .create({ interaction_id: interaction.id, version: interaction.state_version || 0 })
      .catch(() => null);
    signalId = created?.id || null;
  }
  if (signalId) await entities.Interaction.update(interaction.id, { signal_id: signalId }).catch(() => null);
  return signalId;
}

// The signal is a plain counter, not a guarded transition: a repeated or
// out-of-order write only costs the partner one refresh, and the 10s poll still
// syncs the screen. Writing it by id keeps it in the cheaper `update` bucket
// instead of spending a second guarded update on every transition.
async function bumpSignal(entities, interaction, version) {
  try {
    const signalId = interaction.signal_id || await resolveSignalId(entities, interaction);
    if (!signalId) return;
    await writeWithRetry(() => entities.RoundSignal.update(signalId, { version }), 'signal');
  } catch (error) {
    // The signal only shortens the partner's wait; the 10s poll still syncs the
    // screen, so the round itself must not fail on it.
    console.error(`[roundLogic] signal bump failed: ${error?.message || error}`);
  }
}

// Guarded transition: applies only if state_version still matches, then writes
// the events with the reserved sequence numbers.
async function transition(entities, interaction, patch, events = []) {
  const version = interaction.state_version || 0;
  const baseSeq = interaction.event_seq || 0;
  const next = { ...patch, state_version: version + 1, event_seq: baseSeq + events.length };
  const res = await writeWithRetry(
    () => entities.Interaction.updateMany({ id: interaction.id, state_version: version }, { $set: next }),
    'interaction'
  );
  // Not a failure: another caller applied a newer state first.
  if (Number(res?.updated ?? 0) !== 1) return null;

  let seq = baseSeq;
  for (const ev of events) {
    seq += 1;
    await writeWithRetry(() => entities.Event.create({
      interaction_id: interaction.id,
      experiment_id: interaction.experiment_id,
      participant_id: ev.participantId || null,
      event_type: ev.type,
      action_index: ev.actionIndex === undefined || ev.actionIndex === null ? null : ev.actionIndex,
      is_timeout: !!ev.isTimeout,
      sequence: seq,
      timestamp: ev.timestamp,
      metadata: ev.metadata || {}
    }), 'event');
  }
  await bumpSignal(entities, interaction, version + 1);
  return { ...interaction, ...next };
}

export function applyState(entities, interaction, patch) {
  return transition(entities, interaction, patch, []);
}

// The decision clock of the turn's owner starts when the turn first reaches
// their screen. Every response that hands the turn to a player stamps seen_at
// once, including the response to that player's own action (a player drawn as
// first mover learns of their turn in the initial choice's response).
// The seen stamp is not a state transition: it changes no game rule, so it is a
// plain update by id, merged with the caller's heartbeat into one write.
export async function markOwnerSeen(entities, interaction, role, now, extraPatch = {}) {
  const patch = { ...extraPatch };
  if (interaction.status === 'in_progress' && interaction.phase === 'turn'
    && interaction.current_turn === role && !interaction.owner_seen_at) {
    patch.owner_seen_at = nowIso(now);
    patch.turn_deadline = nowIso(now + (interaction.decision_seconds || 30) * 1000);
  }
  if (!Object.keys(patch).length) return interaction;
  try {
    await writeWithRetry(() => entities.Interaction.update(interaction.id, patch), 'seen');
    return { ...interaction, ...patch };
  } catch (error) {
    // The clock simply starts on the next call instead of failing the request.
    console.error(`[roundLogic] seen stamp failed: ${error?.message || error}`);
    return interaction;
  }
}

// An interaction created before the live state fields existed gets them on its
// first call, so it can still be played instead of getting stuck.
export async function ensureLiveState(entities, interaction, now) {
  if (interaction.status !== 'in_progress' || interaction.phase) return interaction;
  const startedAt = nowIso(now);
  const patch = {
    phase: 'initial',
    second_chance: false,
    state_version: 0,
    event_seq: 0,
    change_count: interaction.change_count || 0,
    turn_started_at: startedAt,
    turn_deadline: nowIso(now + (interaction.decision_seconds || 30) * 1000),
    initial_start1: startedAt,
    initial_start2: startedAt,
    initial_chance1: 1,
    initial_chance2: 1,
    p1_last_seen: startedAt,
    p2_last_seen: startedAt,
    owner_seen_at: null
  };
  await entities.Interaction.update(interaction.id, patch).catch(() => null);
  return { ...interaction, ...patch };
}

export function applyStep(entities, interaction, patch, events = []) {
  return transition(entities, interaction, patch, events);
}

export async function dropOut(entities, interaction, role, now, reason) {
  const droppedId = participantOf(interaction, role);
  const otherId = participantOf(interaction, otherRole(role));
  const updated = await transition(entities, interaction, {
    status: 'incomplete',
    phase: 'cancelled',
    ended_at: nowIso(now),
    turn_deadline: null,
    owner_seen_at: null
  }, [{
    participantId: droppedId,
    type: 'disconnect',
    timestamp: nowIso(now),
    metadata: { reason: reason || 'dropout', detected_at: nowIso(now) }
  }]);
  if (!updated) return null;
  await entities.Participant.update(droppedId, { status: 'dropped' }).catch(() => null);
  await entities.Participant.update(otherId, { status: 'waiting', last_seen_at: null }).catch(() => null);
  return updated;
}

export async function completeRound(entities, interaction, now, extraEvents = []) {
  const payoff = getPayoff(interaction.game_snapshot, interaction.current_action1, interaction.current_action2);
  const updated = await transition(entities, interaction, {
    status: 'completed',
    phase: 'completed',
    final_action1: interaction.current_action1,
    final_action2: interaction.current_action2,
    final_payoff1: payoff.p1,
    final_payoff2: payoff.p2,
    change_count: interaction.change_count || 0,
    first_mover: interaction.first_mover,
    ended_at: nowIso(now),
    turn_deadline: null,
    owner_seen_at: null
  }, [...extraEvents, { type: 'end', timestamp: nowIso(now) }]);
  if (!updated) return null;

  const totalInteractions = (interaction.learning_rounds || 3) + 1;
  const results = [];
  for (const role of [1, 2]) {
    const participantId = participantOf(interaction, role);
    const participant = await entities.Participant.get(participantId).catch(() => null);
    if (!participant) continue;
    const completed = (participant.completed_interactions || 0) + 1;
    if (completed >= totalInteractions) {
      if (participant.status === 'done') {
        results.push({ role, isLast: true, completedInteractions: completed, payment: { interactionId: participant.payment_interaction_id, amount: participant.payment_amount } });
        continue;
      }
      const page = await entities.Interaction
        .filter({ experiment_id: interaction.experiment_id, status: 'completed' }, { limit: 200 })
        .catch(() => ({ items: [] }));
      const mine = (page.items || []).filter(i => i.participant1_id === participantId || i.participant2_id === participantId);
      const payment = calculatePayment(mine, participantId, interaction.conversion);
      await entities.Participant.update(participantId, {
        status: 'done',
        completed_interactions: completed,
        payment_interaction_id: payment.interactionId,
        payment_amount: payment.amount
      });
      results.push({ role, isLast: true, completedInteractions: completed, payment });
    } else {
      await entities.Participant.update(participantId, { status: 'waiting', completed_interactions: completed, last_seen_at: null });
      results.push({ role, isLast: false, completedInteractions: completed });
    }
  }
  return { interaction: updated, results };
}

// Keeping the current action ends the interaction as soon as any change has
// happened in the round (spec 7.6-7.9: the player who changed gets one response,
// and a keep closes it). Only before the first change do the two keeps act as
// the required double confirmation (7.4-7.5), where the first mover just hands
// the turn over. This is the single place the end rule lives.
export async function keepTurn(entities, interaction, now, extraEvents = []) {
  const role = interaction.current_turn;
  const changed = (interaction.change_count || 0) > 0;
  if (!changed && role === interaction.first_mover) {
    const next = otherRole(role);
    const updated = await transition(entities, interaction, {
      phase: 'turn',
      current_turn: next,
      turn_started_at: nowIso(now),
      owner_seen_at: null,
      turn_deadline: null
    }, [...extraEvents, { type: 'phase', timestamp: nowIso(now), metadata: { phase: 'turn', current_turn: next } }]);
    return updated ? { interaction: updated, completed: false } : null;
  }
  const done = await completeRound(entities, interaction, now, extraEvents);
  return done ? { interaction: done.interaction, completed: true, results: done.results } : null;
}

export async function changeAction(entities, interaction, role, action, now, extraEvents = []) {
  const next = otherRole(role);
  const key = role === 1 ? 'current_action1' : 'current_action2';
  return await transition(entities, interaction, {
    [key]: action,
    change_count: (interaction.change_count || 0) + 1,
    phase: 'turn',
    current_turn: next,
    turn_started_at: nowIso(now),
    owner_seen_at: null,
    turn_deadline: null
  }, [...extraEvents, { type: 'phase', timestamp: nowIso(now), metadata: { phase: 'turn', current_turn: next } }]);
}

// The turn phase opens inside the second initial choice's own write, so the
// round costs one guarded update less.
export function turnPhaseStart(interaction, now, firstMover, choosingRole) {
  const patch = {
    phase: 'turn',
    first_mover: firstMover,
    current_turn: firstMover,
    turn_started_at: nowIso(now),
    owner_seen_at: null,
    turn_deadline: null,
    change_count: 0
  };
  // The player drawn as first mover gets the turn in the reply to their own
  // choice, so their decision clock starts in the same write.
  if (choosingRole === firstMover) {
    patch.owner_seen_at = nowIso(now);
    patch.turn_deadline = nowIso(now + (interaction.decision_seconds || 30) * 1000);
  }
  return patch;
}

export function turnPhaseEvent(now, firstMover, draw) {
  return { type: 'phase', timestamp: nowIso(now), metadata: { phase: 'turn', first_mover: firstMover, draw } };
}

// Applies whatever the clock has made due: a dropout first, then a normal
// timeout. Returns the interaction as it stands afterwards.
export async function advance(entities, interaction, now) {
  let it = interaction;
  if (it.status !== 'in_progress') return it;

  if (it.phase === 'initial') {
    const windowMs = initialWindowMs(it);
    const unchosen = [1, 2].filter(r => actionOf(it, r) === null || actionOf(it, r) === undefined);
    // Both chose but the round never opened (a lost guarded write): finish the
    // job here, so an interaction can never be left stranded in the first phase.
    if (!unchosen.length) {
      if (it.mode === 'single') {
        const done = await completeRound(entities, it, now);
        return done?.interaction || it;
      }
      const draw = Math.random();
      const firstMover = draw < 0.5 ? 1 : 2;
      const opened = await transition(entities, it, turnPhaseStart(it, now, firstMover, null), [turnPhaseEvent(now, firstMover, draw)]);
      return opened || it;
    }

    // Every player has their own initial window; only that player's own
    // window can make their choice late.
    const due = unchosen.filter(r => {
      const start = initialWindowStart(it, r);
      return start && now > start + windowMs;
    });
    if (!due.length) return it;

    const stale = due.find(r => now - lastSeenFor(it, r) > INITIAL_STALE_MS);
    if (stale) return (await dropOut(entities, it, stale, now, 'no_heartbeat')) || it;

    const outOfChances = due.filter(r => initialChanceFor(it, r) >= 2);
    if (!outOfChances.length) {
      const patch = { second_chance: true };
      const events = due.map(r => {
        const start = initialWindowStart(it, r);
        patch[r === 1 ? 'initial_chance1' : 'initial_chance2'] = 2;
        patch[r === 1 ? 'initial_start1' : 'initial_start2'] = nowIso(now);
        return {
          participantId: participantOf(it, r),
          type: 'timeout_second_chance',
          isTimeout: true,
          timestamp: nowIso(start + windowMs),
          metadata: { phase: 'initial', detected_at: nowIso(now), seen_at: nowIso(start), decision_ms: windowMs, chance: 2 }
        };
      });
      const updated = await transition(entities, it, patch, events);
      return updated || it;
    }

    // A player leaves the experiment only once their own second window has
    // passed. A player whose own clock is still running is never excluded
    // because the partner's clock ran out; they go back to the pool.
    const excluded = outOfChances;
    const others = [1, 2].filter(r => !excluded.includes(r));
    const updated = await transition(entities, it, {
      status: 'incomplete',
      phase: 'cancelled',
      ended_at: nowIso(now),
      turn_deadline: null,
      owner_seen_at: null
    }, excluded.map(r => {
      const start = initialWindowStart(it, r);
      return {
        participantId: participantOf(it, r),
        type: 'timeout_excluded',
        isTimeout: true,
        // The real moment this player's own window closed, not the moment
        // another caller happened to notice it.
        timestamp: nowIso(start + windowMs),
        metadata: { phase: 'initial', detected_at: nowIso(now), seen_at: nowIso(start), decision_ms: windowMs, chance: initialChanceFor(it, r) }
      };
    }));
    if (!updated) return it;
    for (const r of excluded) {
      await entities.Participant.update(participantOf(it, r), { status: 'excluded', excluded_reason: 'לא נענו ההחלטות בזמן הנדרש' }).catch(() => null);
    }
    for (const r of others) {
      await entities.Participant.update(participantOf(it, r), { status: 'waiting', last_seen_at: null }).catch(() => null);
    }
    return updated;
  }

  if (it.phase === 'turn') {
    const owner = it.current_turn;
    const startedAt = Date.parse(it.turn_started_at || '') || 0;
    if (!it.owner_seen_at && startedAt && now - startedAt > TURN_ACK_TIMEOUT_MS) {
      return (await dropOut(entities, it, owner, now, 'turn_not_seen')) || it;
    }
    const deadline = Date.parse(it.turn_deadline || '') || 0;
    if (!deadline || now <= deadline) return it;
    if (now - lastSeenFor(it, owner) > OWNER_STALE_MS) {
      return (await dropOut(entities, it, owner, now, 'no_heartbeat')) || it;
    }
    const kept = await keepTurn(entities, it, now, [{
      participantId: participantOf(it, owner),
      type: 'timeout',
      actionIndex: actionOf(it, owner),
      isTimeout: true,
      timestamp: it.turn_deadline,
      metadata: {
        phase: 'turn',
        detected_at: nowIso(now),
        seen_at: it.owner_seen_at,
        decision_ms: it.owner_seen_at ? Date.parse(it.turn_deadline) - Date.parse(it.owner_seen_at) : null
      }
    }]);
    return kept ? kept.interaction : it;
  }

  return it;
}

export function stateFor(interaction, role) {
  const both = bothChosen(interaction);
  const myAction = actionOf(interaction, role);
  const otherAction = actionOf(interaction, otherRole(role));
  const payoff = both ? getPayoff(interaction.game_snapshot, interaction.current_action1, interaction.current_action2) : null;
  const phase = interaction.status === 'completed'
    ? 'completed'
    : interaction.status === 'incomplete'
      ? 'cancelled'
      : (interaction.phase || 'initial');
  const deadline = interaction.status !== 'in_progress'
    ? null
    : interaction.phase === 'initial'
      ? initialDeadlineFor(interaction, role)
      : interaction.owner_seen_at ? interaction.turn_deadline || null : null;

  return {
    status: phase,
    phase: interaction.phase || 'initial',
    role,
    mode: interaction.mode,
    decisionSeconds: interaction.decision_seconds,
    game: publicGame(interaction.game_snapshot),
    interactionNumber: interaction.interaction_number,
    isTest: !!interaction.is_test,
    currentTurn: interaction.current_turn || null,
    firstMover: interaction.first_mover || null,
    changeCount: interaction.change_count || 0,
    turnStartedAt: interaction.turn_started_at || null,
    deadline,
    ownerSeen: !!interaction.owner_seen_at,
    secondChance: interaction.phase === 'initial' ? initialChanceFor(interaction, role) >= 2 : !!interaction.second_chance,
    myAction: myAction === undefined ? null : myAction,
    otherAction: both ? (otherAction === undefined ? null : otherAction) : null,
    myPayoff: payoff ? (role === 1 ? payoff.p1 : payoff.p2) : null,
    otherPayoff: payoff ? (role === 1 ? payoff.p2 : payoff.p1) : null,
    finalAction1: interaction.final_action1 === undefined ? null : interaction.final_action1,
    finalAction2: interaction.final_action2 === undefined ? null : interaction.final_action2,
    finalPayoff1: interaction.final_payoff1 === undefined ? null : interaction.final_payoff1,
    finalPayoff2: interaction.final_payoff2 === undefined ? null : interaction.final_payoff2
  };
}