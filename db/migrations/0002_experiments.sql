-- 0002_experiments.sql
-- Experiments opened from approved games, and their participation windows.

CREATE TABLE experiments (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  game_id               uuid NOT NULL REFERENCES games (id),
  title                 text NOT NULL CHECK (btrim(title) <> ''),
  -- 1-5 learning interactions, always followed by exactly one test interaction.
  learning_interactions integer NOT NULL CHECK (learning_interactions BETWEEN 1 AND 5),
  -- Time limit for every decision (game rule 3).
  decision_seconds      integer NOT NULL CHECK (decision_seconds BETWEEN 5 AND 3600),
  -- reactive (spec section 7) or single (one-shot: choose, reveal, end).
  mode                  text NOT NULL CHECK (mode IN ('reactive', 'single')),
  -- Shekels per point used for payment (game rule 11); copied from the game's
  -- default when the experiment is created.
  conversion            numeric NOT NULL CHECK (conversion > 0),
  -- Label of the identifier field on the join page.
  identifier_label      text NOT NULL CHECK (btrim(identifier_label) <> ''),
  -- Cap on concurrent participants (game rule 16).
  participant_cap       integer NOT NULL DEFAULT 60 CHECK (participant_cap >= 2),
  status                text NOT NULL DEFAULT 'planned'
                        CHECK (status IN ('planned', 'active', 'closed')),
  -- Last lazy sweep of this experiment; claimed atomically so that it runs at
  -- most once every 15 seconds per experiment.
  swept_at              timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX experiments_game_id_idx ON experiments (game_id);

-- Only an approved (and therefore read-only) game can open an experiment.
CREATE FUNCTION experiments_require_approved_game() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM games WHERE id = NEW.game_id AND status = 'approved') THEN
    RAISE EXCEPTION 'game % is not approved', NEW.game_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER experiments_require_approved_game
  BEFORE INSERT OR UPDATE OF game_id ON experiments
  FOR EACH ROW EXECUTE FUNCTION experiments_require_approved_game();

CREATE TRIGGER experiments_set_updated_at
  BEFORE UPDATE ON experiments FOR EACH ROW  -- a sweep claim (swept_at only) is not an edit
  WHEN (OLD.swept_at IS NOT DISTINCT FROM NEW.swept_at) EXECUTE FUNCTION set_updated_at();

-- 1-3 windows per experiment. New participants may join between
-- join_opens_at and join_closes_at; play may continue until session_ends_at
-- (game rule 9: a participant still waiting after it is dropped).
CREATE TABLE participation_windows (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  experiment_id   uuid NOT NULL REFERENCES experiments (id) ON DELETE CASCADE,
  -- 0-based, as in the reference export's window_index.
  window_index    integer NOT NULL CHECK (window_index BETWEEN 0 AND 2),
  join_opens_at   timestamptz NOT NULL,
  join_closes_at  timestamptz NOT NULL,
  session_ends_at timestamptz NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT participation_windows_join_order CHECK (join_closes_at > join_opens_at),
  CONSTRAINT participation_windows_session_order CHECK (session_ends_at >= join_closes_at),
  CONSTRAINT participation_windows_index_unique UNIQUE (experiment_id, window_index),
  -- Target of composite foreign keys that keep a participant's window inside
  -- the participant's own experiment.
  CONSTRAINT participation_windows_experiment_id_unique UNIQUE (experiment_id, id)
);

CREATE TRIGGER participation_windows_set_updated_at
  BEFORE UPDATE ON participation_windows
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
