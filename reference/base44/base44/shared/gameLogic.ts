// The correct answers never leave the server: every response that carries a
// game snapshot goes through this first.
export function publicGame(game) {
  if (!game) return game;
  const { questions, ...rest } = game;
  if (!Array.isArray(questions)) return rest;
  return {
    ...rest,
    questions: questions.map(({ correct, ...question }) => question)
  };
}

export function getPayoff(game, a1, a2) {
  if (!game || !Array.isArray(game.payoffs)) return { p1: 0, p2: 0 };
  const row = game.payoffs.find(p => p.a1 === a1 && p.a2 === a2);
  return { p1: row ? Number(row.p1) : 0, p2: row ? Number(row.p2) : 0 };
}

export function getParticipantPayoff(interaction, participantId) {
  if (!interaction) return 0;
  if (interaction.participant1_id === participantId) return Number(interaction.final_payoff1 || 0);
  if (interaction.participant2_id === participantId) return Number(interaction.final_payoff2 || 0);
  return 0;
}

export function calculatePayment(interactions, participantId, conversion) {
  const test = interactions.find(i => i.is_test);
  const learning = interactions.filter(i => !i.is_test);
  const useTest = Math.random() < 0.8;
  let chosen;
  if (useTest && test) {
    chosen = test;
  } else if (learning.length > 0) {
    chosen = learning[Math.floor(Math.random() * learning.length)];
  } else {
    chosen = test;
  }
  if (!chosen) return { interactionId: null, amount: 0 };
  const payoff = getParticipantPayoff(chosen, participantId);
  return { interactionId: chosen.id, amount: Math.round(payoff * Number(conversion || 0) * 100) / 100 };
}

export function isInWindow(windows, now) {
  const t = now || new Date();
  for (let i = 0; i < (windows || []).length; i++) {
    if (t >= new Date(windows[i].opens_at) && t <= new Date(windows[i].closes_at)) return i;
  }
  return -1;
}

export function getNextWindow(windows, now) {
  const t = now || new Date();
  for (let i = 0; i < (windows || []).length; i++) {
    if (t < new Date(windows[i].opens_at)) return { index: i, window: windows[i] };
  }
  return null;
}

export function csvEscape(val) {
  if (val === null || val === undefined) return '';
  const s = String(val);
  if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

function blank(val) {
  return val === undefined || val === null ? '' : val;
}

// The action a participant chose, by its name in that participant's own list.
function actionLabel(interaction, participantId, index) {
  if (!interaction || index === undefined || index === null || !participantId) return '';
  const g = interaction.game_snapshot || {};
  const actions = interaction.participant1_id === participantId ? g.actions1 : g.actions2;
  return actions && actions[index] !== undefined ? actions[index] : '';
}

// Why an interaction ended without being completed: the disconnect cause, or
// the timeout that closed it.
function endReasonFor(events, interactionId) {
  const relevant = (events || [])
    .filter(e => e.interaction_id === interactionId && (e.event_type === 'disconnect' || e.event_type === 'timeout_excluded'))
    .sort((a, b) => (a.sequence || 0) - (b.sequence || 0));
  const last = relevant[relevant.length - 1];
  if (!last) return '';
  return last.metadata?.reason || (last.event_type === 'timeout_excluded' ? 'missed_both_chances' : last.event_type);
}

export function buildSummaryCsv(interactions, participants, events) {
  const pMap = {};
  (participants || []).forEach(p => { pMap[p.id] = p; });
  const headers = [
    'interaction_id', 'experiment_id', 'interaction_number', 'is_test', 'status', 'mode',
    'window_index',
    'participant1_id', 'participant1_identifier', 'participant2_id', 'participant2_identifier',
    'pair_id', 'first_mover',
    'initial_action1_index', 'initial_action1', 'initial_action2_index', 'initial_action2',
    'final_action1_index', 'final_action1', 'final_action2_index', 'final_action2',
    'final_payoff1', 'final_payoff2',
    'change_count', 'started_at', 'ended_at', 'end_reason'
  ];
  const rows = [headers.join(',')];
  (interactions || []).forEach(it => {
    const p1 = pMap[it.participant1_id] || {};
    const p2 = pMap[it.participant2_id] || {};
    const g = it.game_snapshot || {};
    const label = (actions, idx) => (actions && idx !== undefined && idx !== null && actions[idx] !== undefined ? actions[idx] : '');
    rows.push([
      it.id, it.experiment_id, it.interaction_number, it.is_test ? 'test' : 'learning', it.status, it.mode,
      blank(p1.window_index !== undefined ? p1.window_index : p2.window_index),
      it.participant1_id, p1.identifier || '', it.participant2_id, p2.identifier || '',
      it.pair_id, blank(it.first_mover),
      blank(it.initial_action1), label(g.actions1, it.initial_action1),
      blank(it.initial_action2), label(g.actions2, it.initial_action2),
      blank(it.final_action1), label(g.actions1, it.final_action1),
      blank(it.final_action2), label(g.actions2, it.final_action2),
      it.final_payoff1 || 0, it.final_payoff2 || 0,
      it.change_count || 0, it.started_at || '', it.ended_at || '',
      endReasonFor(events, it.id)
    ].map(csvEscape).join(','));
  });
  return rows.join('\n');
}

export function buildEventsCsv(events, interactions, participants) {
  const itMap = {};
  (interactions || []).forEach(it => { itMap[it.id] = it; });
  const pMap = {};
  (participants || []).forEach(p => { pMap[p.id] = p; });
  const headers = [
    'event_id', 'interaction_id', 'interaction_number', 'experiment_id',
    'participant_id', 'participant_identifier', 'event_type',
    'action_index', 'action_label', 'is_timeout',
    'seen_at', 'decision_ms', 'sequence', 'timestamp'
  ];
  const rows = [headers.join(',')];
  (events || []).forEach(ev => {
    const it = itMap[ev.interaction_id] || {};
    const p = pMap[ev.participant_id] || {};
    rows.push([
      ev.id, ev.interaction_id, it.interaction_number || '', ev.experiment_id || '',
      ev.participant_id || '', p.identifier || '',
      ev.event_type,
      blank(ev.action_index), actionLabel(it, ev.participant_id, ev.action_index),
      ev.is_timeout ? 'true' : 'false',
      ev.metadata?.seen_at || '', blank(ev.metadata?.decision_ms),
      ev.sequence || 0, ev.timestamp
    ].map(csvEscape).join(','));
  });
  return rows.join('\n');
}

export function buildParticipantsCsv(participants, events) {
  // A dropped participant carries no reason on the record; the cause is in the
  // disconnect event of the interaction they left.
  const dropReasons = {};
  (events || [])
    .filter(e => e.event_type === 'disconnect' && e.participant_id)
    .sort((a, b) => (a.sequence || 0) - (b.sequence || 0))
    .forEach(e => { dropReasons[e.participant_id] = e.metadata?.reason || 'dropout'; });

  const headers = [
    'participant_id', 'experiment_id', 'experiment_title', 'identifier', 'window_index',
    'quiz_attempts', 'quiz_passed', 'status', 'completed_interactions',
    'payment_interaction_id', 'payment_amount', 'excluded_reason', 'reason', 'last_seen_at', 'created_date'
  ];
  const rows = [headers.join(',')];
  (participants || []).forEach(p => {
    rows.push([
      p.id, p.experiment_id, p.experiment_title || '',
      p.identifier, p.window_index || 0, p.quiz_attempts || 0, p.quiz_passed ? 'true' : 'false',
      p.status, p.completed_interactions || 0, p.payment_interaction_id || '',
      p.payment_amount || 0, p.excluded_reason || '',
      p.excluded_reason || dropReasons[p.id] || '',
      // A participant who left while waiting keeps the heartbeat of their last
      // lobby poll here, which is how an abandoned "waiting" row is spotted.
      p.last_seen_at || '',
      p.created_date || ''
    ].map(csvEscape).join(','));
  });
  return rows.join('\n');
}