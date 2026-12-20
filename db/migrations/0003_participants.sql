-- 0003_participants.sql
-- Participants and their comprehension-check attempts.

CREATE TABLE participants (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  experiment_id          uuid NOT NULL REFERENCES experiments (id),
  -- The window the participant joined in (exported as window_index).
  window_id              uuid NOT NULL,
  -- Normalised by the server before insert: trimmed and lower-cased (game
  -- rule 12). One participant per identifier per experiment, across all of the
  -- experiment's windows: see participants_experiment_identifier_unique.
  identifier             text NOT NULL,
  -- entering: joined, reading the instructions or answering the check
  -- waiting:  in the matching pool       playing: in an interaction
  -- done:     every interaction played   excluded, dropped: terminal
  status                 text NOT NULL DEFAULT 'entering'
                         CHECK (status IN ('entering', 'waiting', 'playing', 'done', 'excluded', 'dropped')),
  -- Completed interactions only: an interaction cut short by a dropout does not
  -- count toward the remaining partner's quota (game rule 7).
  completed_interactions integer NOT NULL DEFAULT 0 CHECK (completed_interactions >= 0),
  -- Avoids pairing the same two again in a row when others wait (game rule 8).
  last_partner_id        uuid,
  -- The current or most recent interaction (foreign key added in 0004).
  last_interaction_id    uuid,
  -- Drawn once, when the last interaction completes (game rule 11; foreign key
  -- added in 0004).
  payment_interaction_id uuid,
  payment_amount         numeric(10, 2) CHECK (payment_amount >= 0),
  excluded_reason        text CHECK (excluded_reason IN ('quiz_failed', 'missed_both_chances')),
  drop_reason            text CHECK (drop_reason IN ('no_heartbeat', 'turn_not_seen', 'left_while_waiting')),
  -- Heartbeat (game rules 7-9); cleared when an interaction returns the participant to the pool.
  last_seen_at           timestamptz,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  -- Game rule 12, checked again by the join handler: trimmed and lowercased, at
  -- most 64 characters, no space character other than U+0020 and none at either
  -- end, and no ';' (a spreadsheet that splits CSV on semicolons would start a
  -- new cell there). Refused as control or invisible: C0 and C1 controls, every
  -- Unicode Default_Ignorable_Code_Point (zero-width and bidi marks, fillers,
  -- variation selectors, tags), the other space, line and paragraph separators,
  -- and the interlinear annotation marks.
  CONSTRAINT participants_identifier_normalized CHECK (
    identifier <> ''
    AND char_length(identifier) <= 64
    AND identifier = lower(identifier)
    AND identifier !~ '^ | $'
    AND identifier !~ '[\x01-\x1f\x7f-\xa0\xad\u034f\u061c\u115f\u1160\u1680\u17b4\u17b5\u180b-\u180f\u2000-\u200f\u2028-\u202f\u205f-\u206f\u3000\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffb\U0001bca0-\U0001bca3\U0001d173-\U0001d17a\U000e0000-\U000e0fff;]'),
  CONSTRAINT participants_experiment_identifier_unique UNIQUE (experiment_id, identifier),
  -- Target of composite foreign keys that keep related rows inside one experiment.
  CONSTRAINT participants_experiment_id_unique UNIQUE (experiment_id, id),
  CONSTRAINT participants_window_fk FOREIGN KEY (experiment_id, window_id)
    REFERENCES participation_windows (experiment_id, id),
  CONSTRAINT participants_last_partner_fk FOREIGN KEY (experiment_id, last_partner_id)
    REFERENCES participants (experiment_id, id),
  CONSTRAINT participants_excluded_reason CHECK ((status = 'excluded') = (excluded_reason IS NOT NULL)),
  CONSTRAINT participants_drop_reason CHECK ((status = 'dropped') = (drop_reason IS NOT NULL)),
  CONSTRAINT participants_payment CHECK (
    (status = 'done') = (payment_interaction_id IS NOT NULL)
    AND (payment_interaction_id IS NULL) = (payment_amount IS NULL))
);

CREATE INDEX participants_experiment_status_idx ON participants (experiment_id, status);
CREATE INDEX participants_window_id_idx ON participants (window_id);

CREATE TRIGGER participants_set_updated_at
  BEFORE UPDATE ON participants
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- At most two attempts (game rule 10). A wrong answer sends the participant
-- back to the instructions; a failed second attempt excludes them with
-- excluded_reason quiz_failed.
CREATE TABLE comprehension_attempts (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  participant_id uuid NOT NULL REFERENCES participants (id) ON DELETE CASCADE,
  attempt_number smallint NOT NULL CHECK (attempt_number IN (1, 2)),
  -- One entry per question, in question order:
  -- [{"question_id": "...", "selected_index": 1, "correct": true}, ...]
  answers        jsonb NOT NULL CHECK (jsonb_typeof(answers) = 'array'),
  correct_count  integer NOT NULL CHECK (correct_count >= 0),
  question_count integer NOT NULL CHECK (question_count >= correct_count),
  passed         boolean NOT NULL,
  submitted_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT comprehension_attempts_number_unique UNIQUE (participant_id, attempt_number),
  CONSTRAINT comprehension_attempts_passed CHECK (passed = (correct_count = question_count))
);

-- Also blocks the cascade from deleting a participant who has attempts.
CREATE TRIGGER comprehension_attempts_append_only
  BEFORE UPDATE OR DELETE ON comprehension_attempts
  FOR EACH ROW EXECUTE FUNCTION forbid_change();

CREATE TRIGGER comprehension_attempts_no_truncate
  BEFORE TRUNCATE ON comprehension_attempts
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();
