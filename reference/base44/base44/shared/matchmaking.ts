// Matchmaking for the polling-based lobby.
// No record locks or multi-record transactions exist, so a participant is
// claimed with a conditional single-id update and the claim is checked by the
// number of updated records.

// A candidate is live only with a heartbeat from the last 30 seconds. The lobby
// samples every 10s, so HEARTBEAT_MS stays well under that window: refreshing
// every ~20s keeps a live participant's last_seen_at at most ~20s old, while a
// window that stopped polling leaves the pool within 30s instead of 90s.
export const HEARTBEAT_MS = 15000;
export const LIVE_WINDOW_MS = 30000;
export const STUCK_MS = 30000;
export const MAX_POOL = 50;

export function isLive(participant, now) {
  if (!participant || !participant.last_seen_at) return false;
  const seen = Date.parse(participant.last_seen_at);
  return Number.isFinite(seen) && now - seen <= LIVE_WINDOW_MS;
}

function claim(entities, participantId) {
  return entities.Participant.updateMany(
    { id: participantId, status: 'waiting' },
    { $set: { status: 'playing' } }
  ).then(res => Number(res?.updated ?? res?.updated_count ?? 0) === 1).catch(() => false);
}

function release(entities, participantId) {
  return entities.Participant.updateMany(
    { id: participantId, status: 'playing' },
    { $set: { status: 'waiting' } }
  ).catch(() => null);
}

function pickPartner(candidates, me) {
  const myStage = me.completed_interactions || 0;
  const sameStage = candidates.filter(p => (p.completed_interactions || 0) === myStage);
  const pool = sameStage.length ? sameStage : candidates;
  const notLastPartner = pool.filter(p => p.last_partner_id !== me.id);
  const usable = notLastPartner.length ? notLastPartner : pool;
  const sorted = usable.slice().sort((a, b) => {
    const at = Date.parse(a.last_seen_at || '') || 0;
    const bt = Date.parse(b.last_seen_at || '') || 0;
    if (at !== bt) return at - bt;
    return a.id < b.id ? -1 : 1;
  });
  return sorted[0] || null;
}

export async function runMatch(entities, participant, now, getExperiment) {
  const page = await entities.Participant.filter(
    { experiment_id: participant.experiment_id, status: 'waiting' },
    { limit: MAX_POOL }
  );
  const items = page?.items || [];
  const live = items.filter(p => isLive(p, now));
  const pooled = live.length;
  const candidates = live.filter(p => p.id !== participant.id);
  if (!candidates.length) return { matched: false, pooled };

  const partner = pickPartner(candidates, participant);
  if (!partner) return { matched: false, pooled };

  // Fixed claim order: the smaller participant id is always claimed first, so
  // two participants reaching for each other at the same moment cannot cancel
  // each other's claim.
  const ordered = [participant, partner].sort((a, b) => (a.id < b.id ? -1 : 1));
  const first = ordered[0];
  const second = ordered[1];

  if (!(await claim(entities, first.id))) return { matched: false, pooled };
  if (!(await claim(entities, second.id))) {
    await release(entities, first.id);
    return { matched: false, pooled };
  }

  const experiment = await getExperiment();
  const stage = Math.min(participant.completed_interactions || 0, partner.completed_interactions || 0);
  const interactionNumber = stage + 1;
  const learningRounds = experiment.learning_rounds || 3;
  const p1 = Math.random() < 0.5 ? first : second;
  const p2 = p1.id === first.id ? second : first;

  const startedAt = new Date(now).toISOString();
  const decisionMs = (experiment.decision_seconds || 30) * 1000;

  let interaction;
  try {
    interaction = await entities.Interaction.create({
      experiment_id: participant.experiment_id,
      interaction_number: interactionNumber,
      is_test: interactionNumber > learningRounds,
      participant1_id: p1.id,
      participant2_id: p2.id,
      // A pair keeps one id across all of its interactions, so the same two
      // people can be grouped without reading their participant ids.
      pair_id: [p1.id, p2.id].sort().join('_'),
      status: 'in_progress',
      mode: experiment.mode,
      decision_seconds: experiment.decision_seconds,
      learning_rounds: experiment.learning_rounds,
      conversion: Number(experiment.conversion ?? experiment.game_snapshot?.conversion ?? 0.1),
      game_snapshot: experiment.game_snapshot,
      started_at: startedAt,
      phase: 'initial',
      second_chance: false,
      current_turn: null,
      owner_seen_at: null,
      turn_started_at: startedAt,
      turn_deadline: new Date(now + decisionMs).toISOString(),
      p1_last_seen: startedAt,
      p2_last_seen: startedAt,
      state_version: 0,
      event_seq: 1,
      change_count: 0
    });
  } catch (error) {
    await release(entities, first.id);
    await release(entities, second.id);
    throw error;
  }

  // The signal id goes on the interaction so a browser can read the signal by
  // id instead of filtering for it on every poll.
  const signal = await entities.RoundSignal
    .create({ interaction_id: interaction.id, version: 0 })
    .catch(() => null);

  await Promise.allSettled([
    signal?.id ? entities.Interaction.update(interaction.id, { signal_id: signal.id }) : Promise.resolve(null),
    entities.Event.create({
      interaction_id: interaction.id,
      experiment_id: participant.experiment_id,
      participant_id: null,
      event_type: 'start',
      sequence: 1,
      is_timeout: false,
      timestamp: startedAt,
      metadata: { decision_seconds: experiment.decision_seconds }
    })
  ]);

  await Promise.allSettled([
    entities.Participant.update(p1.id, { status: 'playing', last_partner_id: p2.id, last_interaction_id: interaction.id }),
    entities.Participant.update(p2.id, { status: 'playing', last_partner_id: p1.id, last_interaction_id: interaction.id })
  ]);

  return {
    matched: true,
    pooled,
    interactionId: interaction.id,
    interactionNumber,
    isTest: interactionNumber > learningRounds,
    role: p1.id === participant.id ? 1 : 2
  };
}