-- 0004_interactions.sql
-- Interactions (one match of two participants) and their event log.
--
-- Every change to an interaction row happens in one transaction that first
-- locks the row (SELECT ... FOR UPDATE) and writes, in that same transaction,
-- the events that record the change.

CREATE TABLE interactions (
  id                              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  experiment_id                   uuid NOT NULL REFERENCES experiments (id),
  -- Role 1 plays actions1 and role 2 plays actions2; roles are drawn at random.
  participant1_id                 uuid NOT NULL,
  participant2_id                 uuid NOT NULL,
  -- Stable for the same two participants across all of their interactions.
  pair_id                         text GENERATED ALWAYS AS (
                                    least(participant1_id, participant2_id)::text || '_'
                                    || greatest(participant1_id, participant2_id)::text
                                  ) STORED,
  -- Numbering is per participant (game rule 8): each side's own interaction
  -- number, and whether this is that side's test interaction.
  participant1_interaction_number integer NOT NULL CHECK (participant1_interaction_number >= 1),
  participant1_is_test            boolean NOT NULL,
  participant2_interaction_number integer NOT NULL CHECK (participant2_interaction_number >= 1),
  participant2_is_test            boolean NOT NULL,
  -- Interaction-level number and flag, kept from the reference export: the
  -- lower of the two numbers, and test only when it is both sides' test.
  interaction_number              integer GENERATED ALWAYS AS (
                                    least(participant1_interaction_number, participant2_interaction_number)
                                  ) STORED,
  is_test                         boolean GENERATED ALWAYS AS (
                                    participant1_is_test AND participant2_is_test
                                  ) STORED,
  -- Copied from the experiment when the interaction starts.
  mode                            text NOT NULL CHECK (mode IN ('reactive', 'single')),
  decision_seconds                integer NOT NULL CHECK (decision_seconds BETWEEN 5 AND 3600),
  status                          text NOT NULL DEFAULT 'in_progress'
                                  CHECK (status IN ('in_progress', 'completed', 'incomplete')),
  -- Engine phase: initial (simultaneous choice) and turn (reactive only) while
  -- in progress; completed or cancelled once ended.
  phase                           text NOT NULL DEFAULT 'initial'
                                  CHECK (phase IN ('initial', 'turn', 'completed', 'cancelled')),
  end_reason                      text
                                  CHECK (end_reason IN ('no_heartbeat', 'turn_not_seen', 'missed_both_chances')),
  -- Role drawn to move first after the reveal (reactive only; the draw itself
  -- is also recorded as a phase event).
  first_mover                     smallint CHECK (first_mover IN (1, 2)),
  current_turn                    smallint CHECK (current_turn IN (1, 2)),
  initial_action1_index           smallint CHECK (initial_action1_index BETWEEN 0 AND 3),
  initial_action2_index           smallint CHECK (initial_action2_index BETWEEN 0 AND 3),
  current_action1_index           smallint CHECK (current_action1_index BETWEEN 0 AND 3),
  current_action2_index           smallint CHECK (current_action2_index BETWEEN 0 AND 3),
  final_action1_index             smallint CHECK (final_action1_index BETWEEN 0 AND 3),
  final_action2_index             smallint CHECK (final_action2_index BETWEEN 0 AND 3),
  final_payoff1                   numeric,
  final_payoff2                   numeric,
  change_count                    integer NOT NULL DEFAULT 0 CHECK (change_count >= 0),
  -- Live decision state, one set per role (game rules 3, 6 and 7):
  --   pN_opened_at       when a decision became pending for that player
  --   pN_seen_at         server time of the first response that showed it to them
  --   pN_deadline        pN_seen_at + decision_seconds
  --   pN_initial_chance  1, or 2 after timeout_second_chance
  --   pN_last_seen_at    heartbeat: that player's last state or action call
  p1_opened_at                    timestamptz,
  p1_seen_at                      timestamptz,
  p1_deadline                     timestamptz,
  p1_initial_chance               smallint NOT NULL DEFAULT 1 CHECK (p1_initial_chance IN (1, 2)),
  p1_last_seen_at                 timestamptz,
  p2_opened_at                    timestamptz,
  p2_seen_at                      timestamptz,
  p2_deadline                     timestamptz,
  p2_initial_chance               smallint NOT NULL DEFAULT 1 CHECK (p2_initial_chance IN (1, 2)),
  p2_last_seen_at                 timestamptz,
  -- Incremented on every transition and seen stamp, never by a heartbeat.
  version                         integer NOT NULL DEFAULT 0 CHECK (version >= 0),
  -- Last event sequence number used for this interaction.
  event_seq                       integer NOT NULL DEFAULT 0 CHECK (event_seq >= 0),
  started_at                      timestamptz NOT NULL DEFAULT now(),
  ended_at                        timestamptz,
  updated_at                      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT interactions_two_participants CHECK (participant1_id <> participant2_id),
  CONSTRAINT interactions_participant1_fk FOREIGN KEY (experiment_id, participant1_id)
    REFERENCES participants (experiment_id, id),
  CONSTRAINT interactions_participant2_fk FOREIGN KEY (experiment_id, participant2_id)
    REFERENCES participants (experiment_id, id),
  CONSTRAINT interactions_experiment_id_unique UNIQUE (experiment_id, id),
  CONSTRAINT interactions_phase_status CHECK (
    (status = 'in_progress' AND phase IN ('initial', 'turn'))
    OR (status = 'completed' AND phase = 'completed')
    OR (status = 'incomplete' AND phase = 'cancelled')),
  CONSTRAINT interactions_ended_at CHECK ((status = 'in_progress') = (ended_at IS NULL)),
  CONSTRAINT interactions_end_reason CHECK ((status = 'incomplete') = (end_reason IS NOT NULL)),
  CONSTRAINT interactions_completed_result CHECK (
    (status = 'completed') = (final_action1_index IS NOT NULL)
    AND (status = 'completed') = (final_action2_index IS NOT NULL)
    AND (status = 'completed') = (final_payoff1 IS NOT NULL) AND (status = 'completed') = (final_payoff2 IS NOT NULL)),
  -- One-shot mode has no turns, no first mover and no changes (game rule 2).
  CONSTRAINT interactions_turns_reactive_only CHECK (
    mode = 'reactive' OR (first_mover IS NULL AND current_turn IS NULL AND change_count = 0)),
  CONSTRAINT interactions_turn_phase CHECK (
    phase <> 'turn'
    OR (first_mover IS NOT NULL AND current_turn IS NOT NULL
        AND initial_action1_index IS NOT NULL AND initial_action2_index IS NOT NULL)),
  -- A deadline exists only once its decision has been seen (game rule 3).
  CONSTRAINT interactions_p1_deadline CHECK (
    p1_deadline IS NULL OR (p1_seen_at IS NOT NULL AND p1_deadline > p1_seen_at)),
  CONSTRAINT interactions_p2_deadline CHECK (
    p2_deadline IS NULL OR (p2_seen_at IS NOT NULL AND p2_deadline > p2_seen_at)),
  CONSTRAINT interactions_p1_seen CHECK (p1_seen_at IS NULL OR p1_opened_at IS NOT NULL),
  CONSTRAINT interactions_p2_seen CHECK (p2_seen_at IS NULL OR p2_opened_at IS NOT NULL)
);

CREATE INDEX interactions_experiment_status_idx ON interactions (experiment_id, status);
CREATE INDEX interactions_participant1_idx ON interactions (participant1_id);
CREATE INDEX interactions_participant2_idx ON interactions (participant2_id);
CREATE INDEX interactions_pair_idx ON interactions (pair_id);

CREATE TRIGGER interactions_set_updated_at
  BEFORE UPDATE ON interactions
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE participants
  ADD CONSTRAINT participants_last_interaction_fk FOREIGN KEY (experiment_id, last_interaction_id)
    REFERENCES interactions (experiment_id, id),
  ADD CONSTRAINT participants_payment_interaction_fk FOREIGN KEY (experiment_id, payment_interaction_id)
    REFERENCES interactions (experiment_id, id);

CREATE TABLE events (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  experiment_id  uuid NOT NULL,
  interaction_id uuid NOT NULL,
  -- NULL for interaction-level events (start, phase, end).
  participant_id uuid,
  event_type     text NOT NULL CHECK (event_type IN (
                   'start', 'initial_choice', 'phase', 'change', 'keep', 'timeout',
                   'timeout_second_chance', 'timeout_excluded', 'disconnect', 'end')),
  -- The acting player's action, as an index into their own action list.
  action_index   smallint CHECK (action_index BETWEEN 0 AND 3),
  is_timeout     boolean NOT NULL DEFAULT false,
  -- Decision events: when this player was first shown the decision, and how
  -- long they took (a timeout: the full decision time).
  seen_at        timestamptz,
  decision_ms    integer CHECK (decision_ms >= 0),
  -- 1, 2, 3 ... per interaction, in the order the events were applied.
  sequence       integer NOT NULL CHECK (sequence >= 1),
  -- When it happened (for a timeout or a dropout, the moment its limit passed).
  -- Exported as "timestamp".
  occurred_at    timestamptz NOT NULL,
  -- When it was written (a timeout is applied by the next request or sweep).
  recorded_at    timestamptz NOT NULL DEFAULT now(),
  -- Event details: phase, reason, the first-mover draw, chance number...
  metadata       jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
  CONSTRAINT events_interaction_fk FOREIGN KEY (experiment_id, interaction_id)
    REFERENCES interactions (experiment_id, id) ON DELETE CASCADE,
  CONSTRAINT events_participant_fk FOREIGN KEY (experiment_id, participant_id)
    REFERENCES participants (experiment_id, id),
  CONSTRAINT events_sequence_unique UNIQUE (interaction_id, sequence),
  -- Game rule 5: a timeout is never recorded as a keep; only timeouts carry the flag.
  CONSTRAINT events_timeout_flag CHECK (
    is_timeout = (event_type IN ('timeout', 'timeout_second_chance', 'timeout_excluded'))),
  -- Game rule 3: every decision event names its player and stores seen_at and
  -- decision_ms.
  CONSTRAINT events_decision_timing CHECK (
    event_type NOT IN ('initial_choice', 'change', 'keep', 'timeout',
                       'timeout_second_chance', 'timeout_excluded')
    OR (participant_id IS NOT NULL AND seen_at IS NOT NULL AND decision_ms IS NOT NULL)),
  CONSTRAINT events_action CHECK (
    event_type NOT IN ('initial_choice', 'change', 'keep', 'timeout') OR action_index IS NOT NULL),
  CONSTRAINT events_disconnect_participant CHECK (
    event_type <> 'disconnect' OR participant_id IS NOT NULL)
);

CREATE INDEX events_experiment_idx ON events (experiment_id);
CREATE INDEX events_participant_idx ON events (participant_id);

-- Also blocks the cascade from deleting an interaction, so a recorded
-- interaction (and its experiment) can never be deleted.
CREATE TRIGGER events_append_only
  BEFORE UPDATE OR DELETE ON events
  FOR EACH ROW EXECUTE FUNCTION forbid_change();

CREATE TRIGGER events_no_truncate
  BEFORE TRUNCATE ON events
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();
