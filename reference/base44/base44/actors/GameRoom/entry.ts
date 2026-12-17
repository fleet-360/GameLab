import { Actor } from 'base44:runtime/actors';
import { getPayoff, calculatePayment } from '../../shared/gameLogic.ts';

// Re-sync the actor deployment; game rules and persisted data are unchanged.
const GRACE_MS = 15000;

export default class GameRoom extends Actor {
  interactionId = null;
  experimentId = null;
  game = null;
  mode = 'reactive';
  decisionSeconds = 30;
  learningRounds = 3;
  totalInteractions = 4;
  conversion = 0.1;

  players = new Map();
  connByParticipant = new Map();
  phase = 'waiting';
  firstMover = null;
  currentTurn = null;
  events = [];
  changeCount = 0;
  sequence = 0;
  initialTimeoutUsed = new Set();
  deadline = null;
  started = false;
  interactionLoaded = false;

  async handleStart() {
    const saved = await this.storage.get('state');
    if (saved) {
      Object.assign(this, saved);
      this.players = new Map(saved.players || []);
      this.connByParticipant = new Map(saved.connByParticipant || []);
      this.events = saved.events || [];
      this.initialTimeoutUsed = new Set(saved.initialTimeoutUsed || []);
    }
    const live = new Set(this.getConnections().map(c => c.id));
    for (const id of [...this.players.keys()]) {
      if (!live.has(id)) {
        const player = this.players.get(id);
        if (player && this.phase !== 'completed' && this.phase !== 'cancelled' && !player.graceScheduled) {
          player.graceScheduled = true;
          this.schedule('grace_' + id, Date.now() + GRACE_MS);
        }
      }
    }
  }

  async saveState() {
    await this.storage.put('state', {
      interactionId: this.interactionId, experimentId: this.experimentId, game: this.game,
      mode: this.mode, decisionSeconds: this.decisionSeconds, learningRounds: this.learningRounds,
      totalInteractions: this.totalInteractions, conversion: this.conversion,
      players: [...this.players.entries()].map(([id, p]) => [id, { ...p, graceScheduled: undefined }]),
      connByParticipant: [...this.connByParticipant.entries()],
      phase: this.phase, firstMover: this.firstMover, currentTurn: this.currentTurn,
      events: this.events, changeCount: this.changeCount, sequence: this.sequence,
      initialTimeoutUsed: [...this.initialTimeoutUsed], started: this.started, interactionLoaded: this.interactionLoaded
    });
  }

  async handleMessage(conn, msg) {
    if (typeof msg !== 'object' || msg === null) return;
    if (msg.type === 'join') await this.handleJoin(conn, msg);
    else if (msg.type === 'choose') await this.handleChoose(conn, msg);
    else if (msg.type === 'keep') await this.handleKeep(conn);
  }

  async handleConnect(conn) {
    if (this.players.has(conn.id)) {
      this.cancelSchedule('grace_' + conn.id);
      this.players.get(conn.id).connected = true;
      await this.sendCurrentState(conn);
    }
  }

  async handleJoin(conn, msg) {
    if (!msg.participantId || !msg.interactionId) return;
    if (!this.interactionLoaded) {
      this.interactionId = msg.interactionId;
      const interaction = await this.client.asServiceRole.entities.Interaction.get(msg.interactionId);
      if (!interaction || interaction.status !== 'in_progress') {
        conn.send({ type: 'error', message: 'האינטראקציה אינה פעילה' });
        return;
      }
      this.experimentId = interaction.experiment_id;
      this.game = interaction.game_snapshot;
      this.mode = interaction.mode;
      this.decisionSeconds = interaction.decision_seconds;
      this.learningRounds = interaction.learning_rounds;
      this.totalInteractions = this.learningRounds + 1;
      const experiment = await this.client.asServiceRole.entities.Experiment.get(this.experimentId);
      this.conversion = Number(experiment?.conversion ?? this.game?.conversion ?? 0.1);
      this.interactionLoaded = true;
    }

    const interaction = await this.client.asServiceRole.entities.Interaction.get(this.interactionId);
    let role = null;
    if (interaction.participant1_id === msg.participantId) role = 1;
    else if (interaction.participant2_id === msg.participantId) role = 2;
    if (!role) { conn.send({ type: 'error', message: 'אינך שייך לאינטראקציה זו' }); return; }

    if (this.connByParticipant.has(msg.participantId)) {
      const oldConnId = this.connByParticipant.get(msg.participantId);
      if (oldConnId !== conn.id) this.players.delete(oldConnId);
    }
    this.players.set(conn.id, { participantId: msg.participantId, role, action: null, initialAction: null, connected: true });
    this.connByParticipant.set(msg.participantId, conn.id);
    this.cancelSchedule('grace_' + conn.id);

    conn.send({ type: 'joined', role, game: this.game, mode: this.mode, decisionSeconds: this.decisionSeconds });

    if (this.players.size >= 2 && !this.started) {
      await this.startGame();
    } else if (!this.started) {
      conn.send({ type: 'waiting_for_opponent' });
    } else {
      await this.sendCurrentState(conn);
    }
    await this.saveState();
  }

  async sendCurrentState(conn) {
    const player = this.players.get(conn.id);
    if (!player) return;
    const players = [...this.players.values()];
    const p1 = players.find(p => p.role === 1);
    const p2 = players.find(p => p.role === 2);
    if (!p1 || !p2 || p1.action === null || p2.action === null) return;
    const payoff = getPayoff(this.game, p1.action, p2.action);
    conn.send({
      type: 'phase', phase: this.phase, currentTurn: this.currentTurn, firstMover: this.firstMover,
      action1: p1.action, action2: p2.action, payoff1: payoff.p1, payoff2: payoff.p2, deadline: this.deadline
    });
  }

  async startGame() {
    this.started = true;
    this.phase = 'initial';
    this.logEvent(null, 'start', null, false);
    this.deadline = Date.now() + this.decisionSeconds * 1000;
    this.schedule('deadline', this.deadline);
    this.broadcast({ type: 'phase', phase: 'initial', deadline: this.deadline });
    await this.saveState();
  }

  async handleChoose(conn, msg) {
    const player = this.players.get(conn.id);
    if (!player) return;
    const action = Number(msg.action);
    const maxActions = player.role === 1 ? (this.game?.actions1?.length || 0) : (this.game?.actions2?.length || 0);
    if (!Number.isInteger(action) || action < 0 || action >= maxActions) return;

    if (this.phase === 'initial') {
      player.action = action;
      player.initialAction = action;
      this.logEvent(player.participantId, 'initial_choice', action, false);
      conn.send({ type: 'choice_recorded' });
      const allChosen = [...this.players.values()].every(p => p.action !== null);
      if (allChosen) await this.afterInitialChoices();
    } else if (this.phase === 'turn' && this.currentTurn === player.role) {
      this.cancelSchedule('deadline');
      if (action !== player.action) {
        player.action = action;
        this.changeCount++;
        this.logEvent(player.participantId, 'change', action, false);
        await this.switchTurn();
      } else {
        this.logEvent(player.participantId, 'keep', action, false);
        await this.processKeep();
      }
    }
    await this.saveState();
  }

  async handleKeep(conn) {
    const player = this.players.get(conn.id);
    if (!player) return;
    if (this.phase === 'turn' && this.currentTurn === player.role) {
      this.cancelSchedule('deadline');
      this.logEvent(player.participantId, 'keep', player.action, false);
      await this.processKeep();
    }
    await this.saveState();
  }

  async afterInitialChoices() {
    this.cancelSchedule('deadline');
    const players = [...this.players.values()];
    const p1 = players.find(p => p.role === 1);
    const p2 = players.find(p => p.role === 2);
    await this.client.asServiceRole.entities.Interaction.update(this.interactionId, {
      initial_action1: p1.initialAction, initial_action2: p2.initialAction
    });
    if (this.mode === 'single') {
      await this.complete();
    } else {
      this.firstMover = Math.random() < 0.5 ? 1 : 2;
      this.currentTurn = this.firstMover;
      this.phase = 'turn';
      this.deadline = Date.now() + this.decisionSeconds * 1000;
      this.schedule('deadline', this.deadline);
      const payoff = getPayoff(this.game, p1.action, p2.action);
      this.broadcast({
        type: 'phase', phase: 'turn', currentTurn: this.currentTurn, firstMover: this.firstMover,
        action1: p1.action, action2: p2.action, payoff1: payoff.p1, payoff2: payoff.p2, deadline: this.deadline
      });
    }
  }

  async switchTurn() {
    this.currentTurn = this.currentTurn === 1 ? 2 : 1;
    this.deadline = Date.now() + this.decisionSeconds * 1000;
    this.schedule('deadline', this.deadline);
    const players = [...this.players.values()];
    const p1 = players.find(p => p.role === 1);
    const p2 = players.find(p => p.role === 2);
    const payoff = getPayoff(this.game, p1.action, p2.action);
    this.broadcast({
      type: 'phase', phase: 'turn', currentTurn: this.currentTurn,
      action1: p1.action, action2: p2.action, payoff1: payoff.p1, payoff2: payoff.p2, deadline: this.deadline
    });
  }

  async processKeep(isTimeout = false) {
    if (this.currentTurn === this.firstMover) {
      this.currentTurn = this.currentTurn === 1 ? 2 : 1;
      this.deadline = Date.now() + this.decisionSeconds * 1000;
      this.schedule('deadline', this.deadline);
      const players = [...this.players.values()];
      const p1 = players.find(p => p.role === 1);
      const p2 = players.find(p => p.role === 2);
      const payoff = getPayoff(this.game, p1.action, p2.action);
      this.broadcast({
        type: 'phase', phase: 'turn', currentTurn: this.currentTurn,
        action1: p1.action, action2: p2.action, payoff1: payoff.p1, payoff2: payoff.p2, deadline: this.deadline
      });
    } else {
      await this.complete();
    }
  }

  async complete() {
    this.phase = 'completed';
    this.cancelSchedule('deadline');
    const players = [...this.players.values()];
    const p1 = players.find(p => p.role === 1);
    const p2 = players.find(p => p.role === 2);
    const payoff = getPayoff(this.game, p1.action, p2.action);
    this.logEvent(null, 'end', null, false);

    await this.client.asServiceRole.entities.Interaction.update(this.interactionId, {
      status: 'completed', final_action1: p1.action, final_action2: p2.action,
      final_payoff1: payoff.p1, final_payoff2: payoff.p2, change_count: this.changeCount,
      first_mover: this.firstMover, ended_at: new Date().toISOString()
    });
    await this.flushEvents();

    const part1 = await this.client.asServiceRole.entities.Participant.get(p1.participantId);
    const part2 = await this.client.asServiceRole.entities.Participant.get(p2.participantId);
    const new1 = (part1.completed_interactions || 0) + 1;
    const new2 = (part2.completed_interactions || 0) + 1;
    const isLast1 = new1 >= this.totalInteractions;
    const isLast2 = new2 >= this.totalInteractions;

    let payment1 = null, payment2 = null;
    if (isLast1) {
      const ints = await this.client.asServiceRole.entities.Interaction.filter({ experiment_id: this.experimentId, status: 'completed' });
      const mine = ints.filter(i => i.participant1_id === p1.participantId || i.participant2_id === p1.participantId);
      payment1 = calculatePayment(mine, p1.participantId, this.conversion);
      await this.client.asServiceRole.entities.Participant.update(p1.participantId, {
        status: 'done', completed_interactions: new1, payment_interaction_id: payment1.interactionId, payment_amount: payment1.amount
      });
    } else {
      await this.client.asServiceRole.entities.Participant.update(p1.participantId, { status: 'waiting', completed_interactions: new1 });
    }
    if (isLast2) {
      const ints = await this.client.asServiceRole.entities.Interaction.filter({ experiment_id: this.experimentId, status: 'completed' });
      const mine = ints.filter(i => i.participant1_id === p2.participantId || i.participant2_id === p2.participantId);
      payment2 = calculatePayment(mine, p2.participantId, this.conversion);
      await this.client.asServiceRole.entities.Participant.update(p2.participantId, {
        status: 'done', completed_interactions: new2, payment_interaction_id: payment2.interactionId, payment_amount: payment2.amount
      });
    } else {
      await this.client.asServiceRole.entities.Participant.update(p2.participantId, { status: 'waiting', completed_interactions: new2 });
    }

    this.sendToParticipant(p1.participantId, { type: 'completed', role: 1, action1: p1.action, action2: p2.action, payoff1: payoff.p1, payoff2: payoff.p2, isLast: isLast1, payment: payment1, completedInteractions: new1, totalInteractions: this.totalInteractions });
    this.sendToParticipant(p2.participantId, { type: 'completed', role: 2, action1: p1.action, action2: p2.action, payoff1: payoff.p1, payoff2: payoff.p2, isLast: isLast2, payment: payment2, completedInteractions: new2, totalInteractions: this.totalInteractions });
    await this.saveState();
  }

  async handleWake(key) {
    if (key === 'deadline') {
      if (this.phase === 'initial') await this.handleInitialTimeout();
      else if (this.phase === 'turn') {
        const player = [...this.players.values()].find(p => p.role === this.currentTurn);
        if (player) {
          this.logEvent(player.participantId, 'timeout', player.action, true);
          await this.processKeep(true);
          await this.saveState();
        }
      }
    } else if (key.startsWith('grace_')) {
      const connId = key.slice(6);
      const player = this.players.get(connId);
      if (player && this.phase !== 'completed' && this.phase !== 'cancelled') {
        await this.handleDropout(player);
      }
    }
  }

  async handleInitialTimeout() {
    const unchosen = [...this.players.values()].filter(p => p.action === null);
    let excluded = false;
    for (const player of unchosen) {
      if (!this.initialTimeoutUsed.has(player.participantId)) {
        this.initialTimeoutUsed.add(player.participantId);
        this.logEvent(player.participantId, 'timeout_second_chance', null, true);
        this.sendToParticipant(player.participantId, { type: 'timeout_second_chance' });
      } else {
        this.logEvent(player.participantId, 'timeout_excluded', null, true);
        await this.excludePlayer(player, 'timeout');
        excluded = true;
      }
    }
    if (excluded) { await this.saveState(); return; }
    const allChosen = [...this.players.values()].filter(p => p.action !== null).length === 2;
    if (allChosen) await this.afterInitialChoices();
    else {
      this.deadline = Date.now() + this.decisionSeconds * 1000;
      this.schedule('deadline', this.deadline);
      this.broadcast({ type: 'phase', phase: 'initial', deadline: this.deadline, secondChance: true });
    }
    await this.saveState();
  }

  async excludePlayer(player, reason) {
    await this.client.asServiceRole.entities.Interaction.update(this.interactionId, { status: 'incomplete', ended_at: new Date().toISOString() });
    await this.flushEvents();
    await this.client.asServiceRole.entities.Participant.update(player.participantId, { status: 'excluded', excluded_reason: reason });
    const other = [...this.players.values()].find(p => p.role !== player.role);
    if (other) {
      await this.client.asServiceRole.entities.Participant.update(other.participantId, { status: 'waiting' });
      this.sendToParticipant(other.participantId, { type: 'cancelled', reason: 'השחקן האחר הוצא מהניסוי' });
    }
    this.sendToParticipant(player.participantId, { type: 'excluded', reason: 'לא נענו ההחלטות בזמן הנדרש' });
    this.phase = 'cancelled';
    this.cancelSchedule('deadline');
  }

  async handleClose(conn) {
    const player = this.players.get(conn.id);
    if (!player) return;
    player.connected = false;
    if (this.phase !== 'completed' && this.phase !== 'cancelled') {
      this.schedule('grace_' + conn.id, Date.now() + GRACE_MS);
    }
    await this.saveState();
  }

  async handleDropout(player) {
    this.logEvent(player.participantId, 'disconnect', null, false);
    await this.client.asServiceRole.entities.Interaction.update(this.interactionId, { status: 'incomplete', ended_at: new Date().toISOString() });
    await this.flushEvents();
    await this.client.asServiceRole.entities.Participant.update(player.participantId, { status: 'dropped' });
    const other = [...this.players.values()].find(p => p.role !== player.role);
    if (other) {
      await this.client.asServiceRole.entities.Participant.update(other.participantId, { status: 'waiting' });
      this.sendToParticipant(other.participantId, { type: 'cancelled', reason: 'השחקן האחר התנתק באמצע האינטראקציה' });
    }
    this.phase = 'cancelled';
    this.cancelSchedule('deadline');
    await this.saveState();
  }

  async flushEvents() {
    for (const ev of this.events) {
      await this.client.asServiceRole.entities.Event.create({
        interaction_id: this.interactionId, experiment_id: this.experimentId,
        participant_id: ev.participantId, event_type: ev.event_type,
        action_index: ev.action_index, is_timeout: ev.is_timeout,
        sequence: ev.sequence, timestamp: ev.timestamp
      });
    }
    this.events = [];
  }

  sendToParticipant(participantId, msg) {
    const connId = this.connByParticipant.get(participantId);
    if (!connId) return;
    const conn = this.getConnections().find(c => c.id === connId);
    if (conn) conn.send(msg);
  }

  logEvent(participantId, event_type, action_index, is_timeout) {
    this.events.push({
      participantId, event_type,
      action_index: action_index !== undefined && action_index !== null ? action_index : null,
      is_timeout: !!is_timeout, sequence: this.sequence++, timestamp: new Date().toISOString()
    });
  }
}