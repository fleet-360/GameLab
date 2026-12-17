import { Actor } from 'base44:runtime/actors';
import { calculatePayment } from '../../shared/gameLogic.ts';

// Re-sync the actor deployment; connection and matchmaking behavior are unchanged.
// A participant who drops (socket blip, reload, hibernation) keeps their place
// in the pool for this long before being removed.
const DISCONNECT_GRACE_MS = 60000;

export default class Lobby extends Actor {
  experimentId = null;
  experiment = null;
  // participantId -> { participantId, connId, completedInteractions, lastPartnerId }
  waiting = new Map();

  async handleStart() {
    const saved = await this.storage.get('state');
    if (!saved) return;
    this.experimentId = saved.experimentId;
    this.experiment = saved.experiment;
    this.waiting = new Map(saved.waiting || []);
    const live = new Set(this.getConnections().map(c => c.id));
    for (const entry of this.waiting.values()) {
      if (entry.connId && !live.has(entry.connId)) entry.connId = null;
    }
  }

  async saveState() {
    await this.storage.put('state', {
      experimentId: this.experimentId,
      experiment: this.experiment,
      waiting: [...this.waiting.entries()]
    });
  }

  async loadExperiment(experimentId) {
    if (this.experiment && this.experimentId === experimentId) return;
    this.experimentId = experimentId;
    this.experiment = await this.client.asServiceRole.entities.Experiment.get(experimentId);
  }

  connectionFor(entry) {
    if (!entry || !entry.connId) return null;
    return this.getConnections().find(c => c.id === entry.connId) || null;
  }

  async handleMessage(conn, msg) {
    if (typeof msg !== 'object' || msg === null) return;
    if (msg.type === 'join' && typeof msg.participantId === 'string' && typeof msg.experimentId === 'string') {
      await this.handleJoin(conn, msg);
    }
  }

  async handleJoin(conn, msg) {
    await this.loadExperiment(msg.experimentId);
    if (!this.experiment) { conn.send({ type: 'error', message: 'ניסוי לא נמצא' }); return; }

    const participant = await this.client.asServiceRole.entities.Participant.get(msg.participantId);
    if (!participant || participant.experiment_id !== msg.experimentId) {
      conn.send({ type: 'error', message: 'משתתף לא נמצא' });
      return;
    }
    if (participant.status === 'excluded' || participant.status === 'dropped') {
      conn.send({ type: 'excluded', reason: participant.excluded_reason || 'הוצא מהניסוי' });
      return;
    }

    const totalInteractions = (this.experiment.learning_rounds || 3) + 1;
    if ((participant.completed_interactions || 0) >= totalInteractions) {
      if (participant.status !== 'done') {
        await this.finalizePayment(participant);
      }
      conn.send({ type: 'done', payment: { interactionId: participant.payment_interaction_id, amount: participant.payment_amount }, completedInteractions: participant.completed_interactions, totalInteractions });
      return;
    }

    this.cancelSchedule('grace_' + participant.id);
    const rejoin = this.waiting.has(participant.id);
    this.waiting.set(participant.id, {
      participantId: participant.id,
      connId: conn.id,
      completedInteractions: participant.completed_interactions || 0,
      lastPartnerId: participant.last_partner_id || null
    });
    console.log(`[Lobby ${this.experimentId}] join ${participant.identifier || participant.id} conn=${conn.id} completed=${participant.completed_interactions || 0} pool=${this.waiting.size}${rejoin ? ' (rejoin)' : ''}`);

    conn.send({ type: 'waiting', completedInteractions: participant.completed_interactions || 0, totalInteractions, pooled: this.waiting.size });
    await this.tryMatch();
    await this.saveState();
  }

  async tryMatch() {
    // Only pair participants whose socket is live right now.
    const pool = [...this.waiting.values()].filter(w => this.connectionFor(w));
    if (pool.length < 2) return;
    for (let stage = 0; stage <= 10; stage++) {
      const atStage = pool.filter(w => w.completedInteractions === stage);
      if (atStage.length < 2) continue;
      let pair = null;
      for (let i = 0; i < atStage.length; i++) {
        for (let j = i + 1; j < atStage.length; j++) {
          if (atStage[i].lastPartnerId !== atStage[j].participantId) { pair = [atStage[i], atStage[j]]; break; }
        }
        if (pair) break;
      }
      if (!pair) pair = [atStage[0], atStage[1]];
      await this.matchPair(pair[0], pair[1], stage);
      return;
    }
  }

  async matchPair(p1, p2, completedInteractions) {
    const interactionNumber = completedInteractions + 1;
    const isTest = interactionNumber > (this.experiment.learning_rounds || 3);
    const roomId = crypto.randomUUID();
    const pairId = crypto.randomUUID();

    const interaction = await this.client.asServiceRole.entities.Interaction.create({
      experiment_id: this.experimentId,
      interaction_number: interactionNumber,
      is_test: isTest,
      participant1_id: p1.participantId,
      participant2_id: p2.participantId,
      pair_id: pairId,
      status: 'in_progress',
      mode: this.experiment.mode,
      decision_seconds: this.experiment.decision_seconds,
      learning_rounds: this.experiment.learning_rounds,
      game_snapshot: this.experiment.game_snapshot,
      started_at: new Date().toISOString()
    });

    await this.client.asServiceRole.entities.Participant.update(p1.participantId, { status: 'playing', last_partner_id: p2.participantId, last_interaction_id: interaction.id });
    await this.client.asServiceRole.entities.Participant.update(p2.participantId, { status: 'playing', last_partner_id: p1.participantId, last_interaction_id: interaction.id });

    const conn1 = this.connectionFor(p1);
    const conn2 = this.connectionFor(p2);
    this.waiting.delete(p1.participantId);
    this.waiting.delete(p2.participantId);

    console.log(`[Lobby ${this.experimentId}] match interaction=${interaction.id} #${interactionNumber}${isTest ? ' (test)' : ''} ${p1.participantId} <-> ${p2.participantId} delivered=${!!conn1}/${!!conn2}`);

    if (conn1) conn1.send({ type: 'matched', roomId, interactionId: interaction.id, interactionNumber, isTest, role: 1 });
    if (conn2) conn2.send({ type: 'matched', roomId, interactionId: interaction.id, interactionNumber, isTest, role: 2 });

    await this.saveState();
  }

  async finalizePayment(participant) {
    const interactions = await this.client.asServiceRole.entities.Interaction.filter({ experiment_id: this.experimentId, status: 'completed' });
    const myInteractions = interactions.filter(i => i.participant1_id === participant.id || i.participant2_id === participant.id);
    const result = calculatePayment(myInteractions, participant.id, this.experiment.conversion);
    await this.client.asServiceRole.entities.Participant.update(participant.id, {
      status: 'done', payment_interaction_id: result.interactionId, payment_amount: result.amount
    });
  }

  async handleClose(conn) {
    for (const entry of this.waiting.values()) {
      if (entry.connId === conn.id) {
        entry.connId = null;
        this.schedule('grace_' + entry.participantId, Date.now() + DISCONNECT_GRACE_MS);
        console.log(`[Lobby ${this.experimentId}] disconnect ${entry.participantId} conn=${conn.id} — kept in pool for ${DISCONNECT_GRACE_MS / 1000}s`);
      }
    }
    await this.saveState();
  }

  async handleWake(key) {
    if (!key.startsWith('grace_')) return;
    const participantId = key.slice(6);
    const entry = this.waiting.get(participantId);
    if (entry && !this.connectionFor(entry)) {
      this.waiting.delete(participantId);
      console.log(`[Lobby ${this.experimentId}] grace expired, removed ${participantId} from pool`);
      await this.saveState();
    }
  }
}