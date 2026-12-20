-- 0001_games.sql
-- Games built by researchers, and their comprehension questions.
--
-- Conventions for every migration: uuid keys, timestamptz times (stored UTC,
-- always server time), snake_case names, CHECK constraints instead of enum
-- types, and an action is always stored as its 0-based index into the acting
-- player's own action list.

-- Keeps updated_at current on every UPDATE.
CREATE FUNCTION set_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

-- For append-only tables (comprehension_attempts, events): no UPDATE, DELETE or TRUNCATE.
CREATE FUNCTION forbid_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% rows are append-only', TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TABLE games (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title        text NOT NULL CHECK (btrim(title) <> ''),
  description  text NOT NULL DEFAULT '',
  -- draft -> submitted -> approved; a reviewer may instead return a submitted
  -- game with a review_note (returned), and the author resubmits it.
  status       text NOT NULL DEFAULT 'draft'
               CHECK (status IN ('draft', 'submitted', 'returned', 'approved')),
  -- Action labels of player 1 (actions1) and player 2 (actions2), 2-4 each.
  actions1     text[] NOT NULL CHECK (cardinality(actions1) BETWEEN 2 AND 4),
  actions2     text[] NOT NULL CHECK (cardinality(actions2) BETWEEN 2 AND 4),
  -- One row per action combination, in points:
  -- [{"a1": 0, "a2": 1, "p1": 3, "p2": 0}, ...]
  -- Completeness and value checks live in src/engine (game validation).
  payoffs      jsonb NOT NULL DEFAULT '[]'::jsonb
               CHECK (jsonb_typeof(payoffs) = 'array'),
  -- Shekels per point. Only the default for experiments opened from this game:
  -- payment uses experiments.conversion.
  conversion   numeric NOT NULL DEFAULT 0.1 CHECK (conversion > 0),
  -- Rich-text HTML from the instructions editor; sanitised when rendered.
  instructions text NOT NULL DEFAULT '',
  -- Whether the payoff table is shown below the instructions.
  show_table   boolean NOT NULL DEFAULT true,
  review_note  text,
  is_example   boolean NOT NULL DEFAULT false,
  submitted_at timestamptz,
  approved_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT games_approved_at CHECK ((status = 'approved') = (approved_at IS NOT NULL)),
  CONSTRAINT games_returned_note CHECK (status <> 'returned' OR btrim(coalesce(review_note, '')) <> '')
);

-- An approved game is read-only (duplicate it to change it): experiments, and
-- the data they export, rely on its actions, payoffs and questions never
-- changing.
CREATE FUNCTION games_freeze_approved() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'approved'
     AND (to_jsonb(NEW) - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'updated_at') THEN
    RAISE EXCEPTION 'game % is approved and read-only', OLD.id
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER games_freeze_approved
  BEFORE UPDATE ON games
  FOR EACH ROW EXECUTE FUNCTION games_freeze_approved();

CREATE TRIGGER games_set_updated_at
  BEFORE UPDATE ON games
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE comprehension_questions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  game_id       uuid NOT NULL REFERENCES games (id) ON DELETE CASCADE,
  position      integer NOT NULL CHECK (position >= 0),
  question      text NOT NULL CHECK (btrim(question) <> ''),
  options       text[] NOT NULL CHECK (cardinality(options) >= 2),
  -- Never sent to a participant: only the server grades answers. Admin routes
  -- return it to the game editor.
  correct_index integer NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  -- Deferred so questions can be reordered inside one transaction.
  CONSTRAINT comprehension_questions_position_unique
    UNIQUE (game_id, position) DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT comprehension_questions_correct_in_range
    CHECK (correct_index >= 0 AND correct_index < cardinality(options))
);

-- Questions of an approved game are read-only too. Deleting a whole approved
-- game (allowed only while no experiment uses it) still cascades: by the time
-- the cascade runs, the game row is gone.
CREATE FUNCTION comprehension_questions_freeze_approved() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    IF EXISTS (SELECT 1 FROM games WHERE id = OLD.game_id AND status = 'approved') THEN
      RAISE EXCEPTION 'questions of approved game % are read-only', OLD.game_id
        USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    IF EXISTS (SELECT 1 FROM games WHERE id = NEW.game_id AND status = 'approved') THEN
      RAISE EXCEPTION 'questions of approved game % are read-only', NEW.game_id
        USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER comprehension_questions_freeze_approved
  BEFORE INSERT OR UPDATE OR DELETE ON comprehension_questions
  FOR EACH ROW EXECUTE FUNCTION comprehension_questions_freeze_approved();

CREATE TRIGGER comprehension_questions_set_updated_at
  BEFORE UPDATE ON comprehension_questions
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
