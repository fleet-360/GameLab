import { createClientFromRequest } from 'npm:@base44/sdk@0.8.54';
import { advance, ensureLiveState } from '../../shared/roundLogic.ts';

const WAITING_SILENCE_MS = 5 * 60 * 1000;

export default async function (req) {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch(() => null);
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    if (user.role !== 'admin') return Response.json({ error: 'Forbidden' }, { status: 403 });

    const entities = base44.asServiceRole.entities;
    const now = Date.now();
    const page = await entities.Interaction.filter({ status: 'in_progress' }, { limit: 200 });
    let closed = 0;
    let advancedCount = 0;

    for (const interaction of page.items || []) {
      const live = await ensureLiveState(entities, interaction, now);
      const after = await advance(entities, live, now);
      if (after.status !== 'in_progress') closed += 1;
      else if ((after.state_version || 0) !== (live.state_version || 0)) advancedCount += 1;
    }

    // A participant still marked waiting after five minutes without a single
    // touch, or after their experiment's last window closed, has left the pool.
    const waitingPage = await entities.Participant.filter({ status: 'waiting' }, { limit: 500 });
    const experiments = new Map();
    const toDrop = [];
    for (const person of waitingPage.items || []) {
      // Once a participant has polled the lobby, only their own heartbeat
      // counts. Before the first poll, the record's own timestamps keep a
      // freshly registered participant from being dropped in the gap.
      const heartbeat = Date.parse(person.last_seen_at || '') || 0;
      const registered = Math.max(
        Date.parse(person.created_date || '') || 0,
        Date.parse(person.updated_date || '') || 0
      );
      const lastTouch = heartbeat || registered;
      if (!lastTouch || now - lastTouch > WAITING_SILENCE_MS) { toDrop.push(person.id); continue; }
      let experiment = experiments.get(person.experiment_id);
      if (experiment === undefined) {
        experiment = await entities.Experiment.get(person.experiment_id).catch(() => null);
        experiments.set(person.experiment_id, experiment);
      }
      const lastClose = Math.max(0, ...((experiment?.windows || []).map(w => Date.parse(w.closes_at) || 0)));
      if (lastClose && now > lastClose) toDrop.push(person.id);
    }
    if (toDrop.length) {
      await entities.Participant.updateMany(
        { id: { $in: toDrop } },
        { $set: { status: 'dropped', excluded_reason: 'left_while_waiting' } }
      );
    }

    return Response.json({ checked: (page.items || []).length, closed, advanced: advancedCount, dropped: toDrop.length });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
}