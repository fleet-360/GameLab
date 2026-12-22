# Port map: Base44 to GameLab

This document maps every part of the Base44 app in `reference/base44` (entities, functions, shared logic, screens, packages and configuration) to what replaces it in the new app. It also lists every place where the reference contradicts the game rules in `CLAUDE.md`. The rules win; each difference is recorded here. The questions they raised are in [Open questions](#open-questions): all 24 were settled at the end of stage 0, each as proposed, and `docs/decisions.md` records the answers. At the start of stage 1, Q19 was revised and Q4 extended. Porting the engine in stage 1 raised Q25-Q32, settled at the start of stage 2.

It was written in stage 0 and brought up to date in stage 1. Stage 0 also built the schema in `db/migrations` and its runner (`server/migrate.ts`), the database layer (`server/db`), the request pipeline (`server/http.ts`, `server/routes.ts`) and `/api/health`. Stage 1 ported the game engine to `src/engine` (see [The engine](#the-engine)). The other routes and the frontend port do not exist yet, so their route, handler and file names below are the plan for stages 2 to 6.

## Conventions

- Reference paths are relative to `reference/base44/` and carry line numbers, for example `base44/shared/roundLogic.ts:397` or `src/pages/JoinExperiment.jsx:11-12`. The reference keeps its backend (`base44/entities`, `base44/functions`, `base44/shared`, `base44/workflows`) next to its React app (`src/`).
- A bare `:line` means a line in the last full path before it in the same table cell or sentence. If the cell has no full path before it and the table's first column names a file, it means a line in that row's file.
- New-app paths are relative to the repo root: `api/`, `server/`, `src/`, `db/migrations/`.
- `base44/actors` in the reference is dead code from a version that never worked. It is not mapped.
- Questions are numbered Q1, Q2, and so on, and other sections refer to them by number. Where the port's behaviour depends on a question, the text describes the proposal; every proposal was accepted (`docs/decisions.md`), and where an answer was revised later, the text describes the revised answer.

## Contents

1. [Data model](#data-model)
2. [CSV export](#csv-export)
3. [Server: functions and shared logic](#server-functions-and-shared-logic)
4. [Frontend: routes, screens and packages](#frontend-routes-screens-and-packages)
5. [Where the reference contradicts the rules](#where-the-reference-contradicts-the-rules)
6. [Open questions](#open-questions)

## Data model

Reference entities are defined in `base44/entities/*.jsonc`. The port's schema is `db/migrations/0001_games.sql` to `db/migrations/0004_interactions.sql`. All four apply cleanly on PGlite, and the constraint and trigger names below are the ones Postgres reports for them. `server/migrate.ts` applies pending files in one transaction and records each in `schema_migrations` (name, checksum, time); it refuses an edited, missing or out-of-order file. `tests/schema.test.ts` checks the constraints and triggers below. "Rule n" is a game rule in CLAUDE.md. "Qn" is an item in "## Open questions". `base44/actors` is dead code, and nothing in it is mapped.

### Overview

| Entity | Port | Reason |
|---|---|---|
| Game | `games`, `comprehension_questions` | Questions become rows, so `correct_index` sits in one server-only column. Approved games become read-only. |
| Experiment | `experiments`, `participation_windows` | Windows become rows with a session end. The copies of the game go. |
| Participant | `participants`, `comprehension_attempts` | Quiz attempts become append-only rows. Exclusion and drop reasons become codes on the record. |
| Interaction | `interactions` | Still one row per match. Adds numbering per participant, one decision clock per player and a stored end reason. |
| Event | `events` | The same log. seen_at, decision_ms and the detection time become columns. Append-only. |
| RateLimitEvent | removed | Records Base44 429 errors (`base44/shared/roundLogic.ts:74-77`, `:103-110`). The port has no Base44 rate limit to record. |
| RoundSignal | removed | A realtime nudge for the browser. The port polls. |
| User | removed | Base44 platform accounts. The port has one shared admin password (rule 15). Participants have no account. |

### Entities

Every jsonc property is listed. "Port" gives the column it becomes, a derived expression, or the reason it is dropped. In cell citations, a bare `:line` after a full path means a line in the same file. In port column names, N is the role: 1 or 2.

#### Game

Properties: `base44/entities/Game.jsonc:4-106`. Required: title, actions1, actions2, conversion (`base44/entities/Game.jsonc:107-112`).

| Property | Reference | Port |
|---|---|---|
| title | string, required | `games.title`, not blank |
| description | string | `games.description`, default empty |
| status | draft, pending or approved; default draft | `games.status`: draft, submitted (was pending), returned or approved; default draft (see Status and reason values) |
| actions1 | string array, 2-4 items, required | `games.actions1` text[], 2-4 items |
| actions2 | string array, 2-4 items, required | `games.actions2` text[], 2-4 items |
| payoffs | array of {a1 integer, a2 integer, p1 number, p2 number}, all four required | `games.payoffs` jsonb array with the same items, default empty; `src/engine` checks completeness and values |
| conversion | number, min 0.001, default 0.1, required | `games.conversion`, > 0, default 0.1; only the default for a new experiment |
| instructions | string | `games.instructions`, default empty |
| show_table | boolean, default true | `games.show_table`, default true |
| questions | array of {text, options string array, correct integer}, all required | one `comprehension_questions` row per item: text to `question`, options to `options`, correct to `correct_index`, array position to `position` |
| review_note | string | `games.review_note`; required when status is returned |
| is_example | boolean, default false | `games.is_example`, default false |

#### Experiment

Properties: `base44/entities/Experiment.jsonc:4-72`. Required: all but game_title, game_snapshot and status (`base44/entities/Experiment.jsonc:73-82`).

| Property | Reference | Port |
|---|---|---|
| title | string, required | `experiments.title`, not blank |
| game_id | string, required | `experiments.game_id`, foreign key to `games`; the game must be approved |
| game_title | string; the editor copies the game's title (`src/components/lab/ExperimentForm.jsx:22`); the join and public reads return it (`base44/functions/joinExperiment/entry.ts:22`, `:49`; `base44/functions/experimentPublic/entry.ts:41`) | dropped: join `games.title` |
| game_snapshot | object, any keys; the editor copies the game's fields through cleanGame (`src/components/lab/ExperimentForm.jsx:22`, `src/components/lab/gameHelpers.js:15`). The quiz grades against it and matching copies it (`base44/functions/submitQuiz/entry.ts:16-20`, `base44/shared/matchmaking.ts:103`) | dropped: an approved game is read-only, so `experiments.game_id` gives the same content |
| learning_rounds | integer 1-5, required | `experiments.learning_interactions`, 1-5 |
| decision_seconds | integer, min 5, required | `experiments.decision_seconds`, 5-3600 |
| mode | reactive or single, required | `experiments.mode`, same values |
| conversion | number, min 0.001, required | `experiments.conversion`, > 0; used for payment (rule 11) |
| identifier_label | string, required | `experiments.identifier_label`, not blank |
| windows | required array of 1-3 items {opens_at, closes_at}, both date-time and required | one `participation_windows` row per item: array position to `window_index` (0-2), opens_at to `join_opens_at`, closes_at to `join_closes_at`; new `session_ends_at` |
| status | planned, active or closed; default planned | `experiments.status`, same values, default planned |

#### Participant

Properties: `base44/entities/Participant.jsonc:4-85`. Required: experiment_id, identifier (`base44/entities/Participant.jsonc:86-89`).

| Property | Reference | Port |
|---|---|---|
| experiment_id | string, required | `participants.experiment_id`, foreign key |
| experiment_title | string; copied at join (`base44/functions/joinExperiment/entry.ts:38`); read only by the CSV builder (`base44/shared/gameLogic.ts:172`) | dropped: join `experiments.title` |
| identifier | string, required; trimmed at join (`base44/functions/joinExperiment/entry.ts:9`) | `participants.identifier`, trimmed and lowercased |
| identifier_label | string; copied at join, falling back to 'קוד משתתף' (`base44/functions/joinExperiment/entry.ts:40`); never read back | dropped: `experiments.identifier_label` |
| window_index | integer, default 0 | `participants.window_id`, foreign key to the window; exported as that window's `window_index` |
| quiz_attempts | integer, default 0 | derived: number of `comprehension_attempts` rows |
| quiz_passed | boolean, default false; the latest attempt's result (`base44/functions/submitQuiz/entry.ts:26`) | derived: `bool_or(comprehension_attempts.passed)` |
| quiz_results | array of {attempt integer, answers integer array, passed boolean}; read only to append (`base44/functions/submitQuiz/entry.ts:21`) | one `comprehension_attempts` row per attempt: attempt to `attempt_number` (1-2), answers to `answers`, passed to `passed`; new `correct_count`, `question_count`, `submitted_at` |
| status | entering, waiting, playing, done, excluded or dropped; default entering | `participants.status`, same values, default entering |
| completed_interactions | integer, default 0 | `participants.completed_interactions`, >= 0 |
| last_partner_id | string | `participants.last_partner_id`, foreign key within the experiment |
| last_interaction_id | string | `participants.last_interaction_id`, foreign key within the experiment |
| payment_interaction_id | string | `participants.payment_interaction_id`, foreign key within the experiment |
| payment_amount | number, default 0 | `participants.payment_amount` numeric(10,2), >= 0, NULL until the draw |
| excluded_reason | string, free text | `participants.excluded_reason` (quiz_failed or missed_both_chances) plus the new `participants.drop_reason` (see Status and reason values) |
| last_seen_at | date-time | `participants.last_seen_at` |

The reference stored only the chosen indexes for each attempt. The port's `answers` holds one entry per question, in question order, with question_id, selected_index and correct (`db/migrations/0003_participants.sql:76-78`). That shape is a comment: the database checks only that `answers` is a JSON array (`comprehension_attempts_answers_check`).

#### Interaction

Properties: `base44/entities/Interaction.jsonc:4-157`. Required: experiment_id, interaction_number, participant1_id, participant2_id, pair_id, mode, started_at (`base44/entities/Interaction.jsonc:158-166`).

| Property | Reference | Port |
|---|---|---|
| experiment_id | string, required | `interactions.experiment_id` |
| interaction_number | integer, required; the lower completed count of the two, plus 1 (`base44/shared/matchmaking.ts:78-79`) | generated `interactions.interaction_number`: the lower of `participant1_interaction_number` and `participant2_interaction_number` |
| is_test | boolean, default false; number > learning_rounds, 3 if missing (`base44/shared/matchmaking.ts:80`, `:92`) | generated `interactions.is_test`: `participant1_is_test AND participant2_is_test` |
| participant1_id | string, required | `interactions.participant1_id`, foreign key within the experiment |
| participant2_id | string, required | `interactions.participant2_id`, foreign key within the experiment |
| pair_id | string, required; both ids sorted and joined by "_" (`base44/shared/matchmaking.ts:97`) | generated `interactions.pair_id`, same format |
| signal_id | string; the RoundSignal id (`base44/shared/matchmaking.ts:130`, `base44/shared/roundLogic.ts:126`) | dropped with RoundSignal |
| status | in_progress, completed or incomplete; default in_progress | `interactions.status`, same values |
| mode | reactive or single, required | `interactions.mode`, copied from the experiment at match |
| decision_seconds | integer, min 5 | `interactions.decision_seconds`, 5-3600, copied at match |
| learning_rounds | integer; copied at match (`base44/shared/matchmaking.ts:101`); read at completion, 3 if missing (`base44/shared/roundLogic.ts:273`) | dropped: `experiments.learning_interactions` |
| conversion | number; copied at match (`base44/shared/matchmaking.ts:102`) | dropped: payment uses `experiments.conversion` |
| game_snapshot | object, any keys; copied at match (`base44/shared/matchmaking.ts:103`); source of action bounds, payoffs and labels (`base44/functions/gameAction/entry.ts:46`, `:115`; `base44/shared/roundLogic.ts:257`, `:486`, `:504`; `base44/shared/gameLogic.ts:75`, `:108`) | dropped: the experiment's game (see Denormalised copies) |
| phase | initial, turn, completed or cancelled; default initial | `interactions.phase`, same values |
| second_chance | boolean, default false | dropped: `interactions.pN_initial_chance` |
| first_mover | integer | `interactions.first_mover`, 1 or 2 |
| initial_action1, initial_action2 | integer | `interactions.initial_action1_index`, `initial_action2_index`, 0-3 |
| current_action1, current_action2 | integer | `interactions.current_action1_index`, `current_action2_index`, 0-3 |
| current_turn | integer | `interactions.current_turn`, 1 or 2 |
| turn_started_at | date-time; set at match and at each hand-over (`base44/shared/matchmaking.ts:109`; `base44/shared/roundLogic.ts:318`, `:336`, `:349`) | `interactions.pN_opened_at` of the turn holder |
| owner_seen_at | date-time; when the turn first reached its holder (`base44/shared/roundLogic.ts:182-194`, `:356-359`) | `interactions.pN_seen_at` of the turn holder |
| turn_deadline | date-time; set with owner_seen_at (`base44/shared/roundLogic.ts:193`, `:358`); also set at match but unused in the initial phase (`base44/shared/matchmaking.ts:110`) | `interactions.pN_deadline` of the turn holder |
| initial_start1, initial_start2 | date-time; the player's first game-state poll in the initial phase (`base44/functions/gameState/entry.ts:30-37`), or their click if that came first (`base44/functions/gameAction/entry.ts:68-70`); reset at a second chance (`base44/shared/roundLogic.ts:406`) | `interactions.p1_seen_at`, `p2_seen_at` during the initial phase |
| initial_chance1, initial_chance2 | integer, default 1 | `interactions.p1_initial_chance`, `p2_initial_chance`, 1 or 2 |
| p1_last_seen, p2_last_seen | date-time; refreshed by game-state calls at most every 20 seconds and by the initial choice (`base44/functions/gameState/entry.ts:44-46`, `base44/shared/roundLogic.ts:12`, `base44/functions/gameAction/entry.ts:66`) | `interactions.p1_last_seen_at`, `p2_last_seen_at` |
| state_version | integer, default 0; guards every transition (`base44/shared/roundLogic.ts:148-157`) | `interactions.version`, >= 0; no longer a write guard, because the row lock is (see New columns) |
| event_seq | integer, default 0; 1 after the start event (`base44/shared/matchmaking.ts:114`) | `interactions.event_seq`, >= 0 |
| final_action1, final_action2 | integer | `interactions.final_action1_index`, `final_action2_index`, 0-3 |
| final_payoff1, final_payoff2 | number | `interactions.final_payoff1`, `final_payoff2`, numeric |
| change_count | integer, default 0 | `interactions.change_count`, >= 0 |
| started_at | date-time, required | `interactions.started_at` |
| ended_at | date-time | `interactions.ended_at` |

#### Event

Properties: `base44/entities/Event.jsonc:4-49`. Required: interaction_id, event_type, timestamp (`base44/entities/Event.jsonc:50-54`).

| Property | Reference | Port |
|---|---|---|
| interaction_id | string, required | `events.interaction_id`, foreign key within the experiment |
| experiment_id | string; always written (`base44/shared/roundLogic.ts:164`, `base44/shared/matchmaking.ts:133`) | `events.experiment_id`, required |
| participant_id | string | `events.participant_id`; NULL for start, phase and end |
| event_type | 11 values | `events.event_type`, 10 values: start, initial_choice, phase, change, keep, timeout, timeout_second_chance, timeout_excluded, disconnect, end. 'match' is dropped: it appears only in the enum (`base44/entities/Event.jsonc:24`), and nothing writes it, not even `base44/actors` |
| action_index | integer | `events.action_index`, 0-3; required on initial_choice, change, keep and timeout |
| is_timeout | boolean, default false | `events.is_timeout`, true exactly for the three timeout types |
| sequence | integer, default 0 | `events.sequence`, >= 1, unique per interaction |
| timestamp | date-time, required | `events.occurred_at`, exported as `timestamp` |
| metadata | object, any keys | `events.metadata` jsonb object; three keys become columns (next table) |

Metadata keys the reference writes:

| Key | Written on | Port |
|---|---|---|
| seen_at | initial_choice, keep, change and the three timeouts (`base44/functions/gameAction/entry.ts:83`, `:105`; `base44/shared/roundLogic.ts:412`, `:439`, `:472`) | `events.seen_at` |
| decision_ms | the same events (same lines; `base44/shared/roundLogic.ts:473` for timeout) | `events.decision_ms` |
| detected_at | disconnect and the three timeouts (`base44/shared/roundLogic.ts:248`, `:412`, `:439`, `:471`) | `events.recorded_at` |
| reason | disconnect (`base44/shared/roundLogic.ts:248`) | metadata; also `interactions.end_reason` and `participants.drop_reason` |
| phase | phase events and the three timeouts (`base44/shared/roundLogic.ts:321`, `:339`, `:364`, `:412`, `:439`, `:470`) | metadata, on every event except start and end |
| first_mover, draw | the phase event that records the first-mover draw (`base44/shared/roundLogic.ts:364`) | metadata (rule 1: record the draw) |
| current_turn | phase events when the turn passes (`base44/shared/roundLogic.ts:321`, `:339`) | metadata, on every phase event, the reveal's included |
| chance | timeout_second_chance, timeout_excluded (`base44/shared/roundLogic.ts:412`, `:439`) | metadata, also on initial_choice: the chance the decision was on, so `timeout_second_chance` records 1 where the reference wrote 2 |
| previous | change (`base44/functions/gameAction/entry.ts:120`) | metadata |
| decision_seconds | start (`base44/shared/matchmaking.ts:139`) | metadata |

The end event carries no metadata (`base44/shared/roundLogic.ts:270`).

#### RateLimitEvent

Properties: `base44/entities/RateLimitEvent.jsonc:4-17`. Required: source (`base44/entities/RateLimitEvent.jsonc:18-20`). recordRateLimit writes one (`base44/shared/roundLogic.ts:104-110`) when gameAction or gameState fails with a 429 (`base44/functions/gameAction/entry.ts:130`, `base44/functions/gameState/entry.ts:53`). The browser reports its own through reportLoad (`base44/functions/reportLoad/entry.ts:31-36`). The status page counts the last 10 minutes, across all experiments (`base44/functions/experimentOverview/entry.ts:31-33`). The whole table is removed.

| Property | Reference | Port |
|---|---|---|
| source | string, required | dropped |
| detail | string | dropped |
| participant_id | string | dropped |
| interaction_id | string | dropped |

#### RoundSignal

Properties: `base44/entities/RoundSignal.jsonc:4-12`. Required: both (`base44/entities/RoundSignal.jsonc:13-16`). Matching creates it (`base44/shared/matchmaking.ts:125-127`), or resolveSignalId creates it later (`base44/shared/roundLogic.ts:114-128`). Every transition bumps it (`base44/shared/roundLogic.ts:134-144`, `:174`). The browser reads it and subscribes to it (`src/components/lab/ParticipantGame.jsx:112`, `:137`). The whole table is removed.

| Property | Reference | Port |
|---|---|---|
| interaction_id | string, required | dropped |
| version | integer, default 0, required | dropped; `interactions.version` lets a polling client skip a re-render |

#### User

Properties: `base44/entities/User.jsonc:2-11`. Required: role (`base44/entities/User.jsonc:12-14`). Read through `base44.auth.me()` (`src/lib/AuthContext.jsx:84`; `src/lib/PageNotFound.jsx:14`, role at `:43`) and by `base44/functions/closeStaleInteractions/entry.ts:9-11`. The whole table is removed.

| Property | Reference | Port |
|---|---|---|
| role | admin or user, required | dropped: the admin signs in with the shared password and gets a signed cookie (rule 15) |

#### Implicit Base44 fields

Base44 adds these to every entity. The jsonc does not list them.

| Field | Where the reference reads it | Port |
|---|---|---|
| id | every entity; ids are compared and sorted as strings, for example in pair_id (`base44/shared/matchmaking.ts:97`) | `id`, uuid, default `gen_random_uuid()`, on every table |
| created_date | Participant: heartbeat fallback (`base44/functions/closeStaleInteractions/entry.ts:37`), stuck check (`base44/functions/lobbyJoin/entry.ts:105`), participants.csv (`base44/shared/gameLogic.ts:180`). Event: newest disconnect (`base44/functions/lobbyJoin/entry.ts:31`). RateLimitEvent: time window (`base44/functions/experimentOverview/entry.ts:32`, `base44/functions/reportLoad/entry.ts:27`). Game: list date (`src/components/lab/GamesTable.jsx:8`) | `created_at` on games, comprehension_questions, experiments, participation_windows and participants; `participants.created_at` is exported as created_date. The other tables have their own times: `comprehension_attempts.submitted_at`, `interactions.started_at`, `events.recorded_at` |
| updated_date | Participant: heartbeat fallback (`base44/functions/closeStaleInteractions/entry.ts:38`), stuck check (`base44/functions/lobbyJoin/entry.ts:105`). Game and Experiment: list order (`base44/functions/adminGames/entry.ts:20`, `base44/functions/adminExperiments/entry.ts:20`). Game: list date (`src/components/lab/GamesTable.jsx:8`) | `updated_at` on every table except the append-only ones, set by the `*_set_updated_at` triggers. Heartbeats move to `participants.last_seen_at` and `interactions.pN_last_seen_at` |
| created_by, created_by_id | never read | none |

### New columns

Columns with no reference field, or whose reference counterpart was a single shared field or a metadata key.

| Column | Purpose | Rule |
|---|---|---|
| `games.submitted_at`, `games.approved_at` | When the game was submitted and approved; `games_approved_at` ties approved_at to the approved status | none (review flow) |
| `comprehension_questions.game_id`, `participation_windows.experiment_id`, `comprehension_attempts.participant_id` | Foreign keys that replace the reference's nested arrays | none |
| `comprehension_questions.id`, `position` | An id that attempt answers can name; position keeps the question order | 10 |
| `experiments.participant_cap` | Cap on concurrent participants, default 60 | 16 |
| `experiments.swept_at` | Last lazy sweep, claimed atomically, at most once every 15 seconds per experiment. A claim does not move `updated_at` (`experiments_set_updated_at` skips it) | none (the sweep that applies rules 5-7 and 9) |
| `participation_windows.id`, `session_ends_at` | A window gets an id; a participant still waiting after the session end is dropped (default: Q9) | 9 |
| `participants.drop_reason` | Why a participant was dropped: no_heartbeat, turn_not_seen or left_while_waiting | 7, 9 |
| `comprehension_attempts.correct_count`, `question_count`, `submitted_at`; question_id and correct inside `answers` | The grading record of each attempt | 10 |
| `interactions.participant1_interaction_number`, `participant1_is_test`, `participant2_interaction_number`, `participant2_is_test` | Each side's own interaction number and test flag | 8 |
| `interactions.end_reason` | Why an incomplete interaction ended: no_heartbeat, turn_not_seen or missed_both_chances | 6, 7 |
| `interactions.p1_opened_at`, `p2_opened_at` | When a decision became pending for that player; the 45-second turn_not_seen check counts from it. The reference had one turn_started_at for the turn holder, and the initial window fell back to started_at (`base44/shared/roundLogic.ts:47-49`) | 3, 7 |
| `interactions.p1_seen_at`, `p2_seen_at` | Server time of the first response that showed that player the decision. Was initial_startN in the initial phase and one owner_seen_at for the turn holder | 3 |
| `interactions.p1_deadline`, `p2_deadline` | pN_seen_at + decision_seconds, per player, in both phases. Was one turn_deadline; the initial deadline was computed on read (`base44/shared/roundLogic.ts:56-60`) | 3, 6 |
| `interactions.p1_initial_chance`, `p2_initial_chance` | 1, or 2 after timeout_second_chance. Was initial_chanceN plus the shared second_chance flag | 6 |
| `interactions.p1_last_seen_at`, `p2_last_seen_at` | That player's last state or action call while the interaction is in progress. Was pN_last_seen | 7 |
| `interactions.version` | Bumped on every transition and every seen stamp, never by a heartbeat. A polling client skips a re-render when it is unchanged; a turn action carries the version it answers, and a stale one gets 409 with the current state | none (polling; the row lock guards writes) |
| `events.seen_at`, `events.decision_ms` | Were optional metadata keys; now columns, required on every decision event | 3 |
| `events.recorded_at` | When the row was written. A timeout or dropout is applied by the next request or sweep, so it can be later than occurred_at. Was metadata.detected_at, on disconnects and timeouts only | 5-7 |

Columns with DEFAULT now() (created_at, started_at, submitted_at, recorded_at, and updated_at through `set_updated_at()`) would take the transaction start, not the `now` read after the locks. So handlers write the transaction's `now` into every time column they set: started_at, ended_at, occurred_at, recorded_at, submitted_at, last_seen_at, the per-player timing columns and the participant's created_at. A change driven by the clock (a deadline, or a dropout limit) is the exception: it takes effect at the moment its condition was met, so its events' occurred_at, interactions.ended_at and the next decision's pN_opened_at get that moment, and recorded_at keeps the transaction's `now`. The defaults only cover rows written outside a handler (seeds, tests). updated_at keeps the trigger's transaction time; no game decision reads it.

### Access

- **Reference RLS.**
  - Game, Experiment, Participant, Interaction, Event and RateLimitEvent: read, create, update and delete only for a Base44 user with role admin (`base44/entities/Game.jsonc:113-134`, `base44/entities/Experiment.jsonc:83-104`, `base44/entities/Participant.jsonc:90-111`, `base44/entities/Interaction.jsonc:167-188`, `base44/entities/Event.jsonc:55-76`, `base44/entities/RateLimitEvent.jsonc:21-42`).
  - RoundSignal: anyone may read it (`base44/entities/RoundSignal.jsonc:18`); only admins write (`base44/entities/RoundSignal.jsonc:19-33`).
  - User: no rls block (`base44/entities/User.jsonc:1-17`); the platform manages it.
- **RLS mostly bypassed.**
  - Every function that touches an entity uses `base44.asServiceRole.entities`, which bypasses RLS. The code says Participant and Experiment are closed to the browser and served through functions (`base44/functions/experimentPublic/entry.ts:4-6`, `src/pages/ExperimentStatus.jsx:15-16`).
  - The app's admin is a shared password that functions compare (`base44/shared/adminAuth.ts:5-15`, `base44/functions/exportData/entry.ts:9-12`), not the Base44 admin role. Only closeStaleInteractions asks for a Base44 admin user (`base44/functions/closeStaleInteractions/entry.ts:9-11`).
  - Apart from `base44.auth.me()`, the browser reads one entity directly: RoundSignal (`src/components/lab/ParticipantGame.jsx:112`, `:137`).
- **Participant data left the server more widely than needed.**
  - experimentPublic returns part of a participant's record (identifier, status, quiz fields, excluded_reason and payment fields) to any caller who sends the participant id with its experiment id (`base44/functions/experimentPublic/entry.ts:20-35`). The id is the participant's only credential (Q7).
  - publicGame strips only `correct` (`base44/shared/gameLogic.ts:3-11`). The join, public and game responses therefore carried the rest of the copied game (`base44/functions/joinExperiment/entry.ts:54`, `base44/functions/experimentPublic/entry.ts:49`, `base44/shared/roundLogic.ts:504`), including fields a participant has no use for, such as status, review_note and is_example (`src/components/lab/gameHelpers.js:15`).
- **Port.**
  - The browser never reaches the database. `DATABASE_URL` exists only in the server's environment, and every read and write goes through a handler.
  - Admin routes check the signed httpOnly cookie on every request (rule 15). Participant routes check the signed participant token sent as `Authorization: Bearer`.
  - A participant response carries only what that participant may see, so it is built from a list of fields, not from whole rows. It covers their own record, the public game fields and the interaction state they may see. The partner's choice stays hidden until both have chosen (rule 1), as in the reference (`base44/shared/roundLogic.ts:515`). Response shapes belong to "## Server: functions and shared logic".
  - Correct answers never reach a participant. No participant route returns `comprehension_questions.correct_index`; the quiz handler reads it only to grade. Per-question correctness in `comprehension_attempts.answers` stays on the server too: with two options it gives the answer away. The reference's quiz response carried only passed, attempt, maxAttempts and excluded (`base44/functions/submitQuiz/entry.ts:33-38`).
  - The admin editor marks the correct option, and its preview grades in the browser (`src/components/lab/QuestionsEditor.jsx:5`, `src/components/lab/QuizPreview.jsx:4`). Admin game routes therefore return `correct_index`, behind the admin cookie. This reads rule 10 as a rule about what reaches participants (see "Decided without asking" in "## Open questions").

### Integrity the database now enforces

The jsonc types single fields only. Everything below is new.

| Rule | Constraint or trigger | Reference |
|---|---|---|
| One participant per identifier per experiment, across all windows (rule 12) | `participants_experiment_identifier_unique` | read, then create (`base44/functions/joinExperiment/entry.ts:27-43`); two joins at once could both pass |
| Identifier stored trimmed and lowercased (rule 12), 1-64 characters, with no control or invisible character, no space other than U+0020 and no `;` (Q24) | `participants_identifier_normalized` | trimmed only (`base44/functions/joinExperiment/entry.ts:9`) |
| An approved game and its questions are read-only | `games_freeze_approved`, `comprehension_questions_freeze_approved` | saving an approved game sent it back to draft or pending (`src/pages/GameEditor.jsx:21`, `:26`) |
| Only an approved game can open an experiment | `experiments_require_approved_game` | the editor lists approved games only (`src/pages/ExperimentEditor.jsx:13`); the save function accepts any game_id (`base44/functions/adminExperiments/entry.ts:31-37`) |
| A game used by an experiment cannot be deleted | `experiments_game_id_fkey` (no cascade) | no code deletes rows; adminGames has no delete action (`base44/functions/adminGames/entry.ts:19-40`) |
| Game status agrees with its approval time, and a returned game has a non-blank note | `games_approved_at`, `games_returned_note` | none |
| Questions are well formed: text, at least two options, correct index in range, one per position | `comprehension_questions_question_check`, `comprehension_questions_options_check`, `comprehension_questions_correct_in_range`, `comprehension_questions_position_unique` | UI check only (`src/components/lab/gameHelpers.js:11`) |
| Rows of an experiment point only at rows of the same experiment | `participants_window_fk`, `participants_last_partner_fk`, `participants_last_interaction_fk`, `participants_payment_interaction_fk`, `interactions_participant1_fk`, `interactions_participant2_fk`, `events_interaction_fk`, `events_participant_fk` | plain string ids, never checked |
| At most three windows; a window closes after it opens; the session ends no earlier than the join close; one row per index | `participation_windows_window_index_check`, `participation_windows_join_order`, `participation_windows_session_order`, `participation_windows_index_unique` | jsonc maxItems 3 (`base44/entities/Experiment.jsonc:44`); order and overlap checked in the UI only (`src/components/lab/ExperimentForm.jsx:18-20`) |
| Reasons are codes, present exactly when excluded or dropped | `participants_excluded_reason_check`, `participants_drop_reason_check`, `participants_excluded_reason`, `participants_drop_reason` | free text; an in-game dropout left no reason on the record, only in the disconnect event (`base44/shared/roundLogic.ts:248`, `:251`) |
| A payment exactly when done | `participants_payment` | done could be set with no payment interaction (`base44/shared/gameLogic.ts:38`; `base44/shared/roundLogic.ts:290-295`; `base44/functions/lobbyJoin/entry.ts:46-50`) |
| At most two quiz attempts; passed matches the counts (rule 10) | `comprehension_attempts_number_unique`, `comprehension_attempts_attempt_number_check`, `comprehension_attempts_check`, `comprehension_attempts_passed` | no guard; submitQuiz checks neither status nor count (`base44/functions/submitQuiz/entry.ts:19-31`) |
| Attempts and events are never edited or deleted | `comprehension_attempts_append_only`, `events_append_only` (UPDATE and DELETE), `comprehension_attempts_no_truncate`, `events_no_truncate` (TRUNCATE) | RLS let a Base44 admin update and delete events and participant records (`base44/entities/Event.jsonc:66-75`, `base44/entities/Participant.jsonc:101-110`) |
| Two different participants | `interactions_two_participants` | code only (`base44/shared/matchmaking.ts:58`) |
| Status, phase, ended_at, end_reason and the result agree; only a completed interaction has a final result | `interactions_phase_status`, `interactions_ended_at`, `interactions_end_reason`, `interactions_end_reason_check`, `interactions_completed_result` | kept in step by code (`base44/shared/roundLogic.ts:238-243`, `:258-269`, `:424-429`) |
| One-shot mode has no turns, first mover or changes (rule 2); the turn phase needs both initial actions | `interactions_turns_reactive_only`, `interactions_turn_phase` | code only (`base44/functions/gameAction/entry.ts:74-75`, `base44/shared/roundLogic.ts:379-382`) |
| A deadline exists only after its decision was seen (rule 3) | `interactions_p1_deadline`, `interactions_p2_deadline`, `interactions_p1_seen`, `interactions_p2_seen` | none: a deadline was written at match (`base44/shared/matchmaking.ts:110`), and the initial window fell back to started_at (`base44/shared/roundLogic.ts:47-49`) |
| Numbering, test flag and pair id cannot be written | generated `interaction_number`, `is_test`, `pair_id` | written at creation (`base44/shared/matchmaking.ts:91-97`) |
| Event sequence unique per interaction | `events_sequence_unique` | numbers reserved by the state_version guard; events written after the update, not atomically (`base44/shared/roundLogic.ts:148-173`) |
| A timeout is flagged and never recorded as a keep (rule 5) | `events_timeout_flag` | code only (`base44/shared/roundLogic.ts:168`, `:410`, `:435`, `:467`) |
| Every decision event has its participant, seen_at and decision_ms (rule 3); action events have an action; a disconnect names its participant | `events_decision_timing`, `events_action`, `events_disconnect_participant` | optional metadata; the code allows a turn timeout with no seen_at or decision_ms (`base44/shared/roundLogic.ts:472-473`) |

Limits that remain:

- An unused approved game can still be deleted, and its questions cascade. The API allows DELETE only for unused games that are not approved.
- The append-only triggers block UPDATE, DELETE and TRUNCATE, so the cascades stop there too: an interaction that has events (`events_interaction_fk`) and a participant who has attempts (`comprehension_attempts_participant_id_fkey`) cannot be deleted. An experiment that has participants cannot be deleted either, because `participants_experiment_id_fkey` has no cascade. `releaseParticipant` (Q23) deletes only an entering participant with no attempt.
- `events_participant_fk` keeps an event's participant inside the experiment, not inside the interaction's pair.
- `experiments_require_approved_game` checks only that the game is approved, so `game_id` can change to another approved game at any time (see Denormalised copies; Q6).
- An experiment may have no window. Windows are not checked against each other for order or overlap; the server does that on save (see "## Server: functions and shared logic").
- The database does not check `completed_interactions` against `interactions`, nor that a participant has at most one interaction in progress.

### Denormalised copies

| Copy | Written by the reference | Port |
|---|---|---|
| Experiment.game_title | experiment save (`src/components/lab/ExperimentForm.jsx:22`) | dropped; join `games` |
| Experiment.game_snapshot | experiment save (`src/components/lab/ExperimentForm.jsx:22`). Needed because an approved game could still be edited; the editor says experiments keep "עותק נפרד של המשחק" (`src/pages/GameEditor.jsx:26`) | dropped; approved games are read-only |
| Interaction.game_snapshot | match (`base44/shared/matchmaking.ts:103`); action bounds, payoffs and labels come from it (`base44/functions/gameAction/entry.ts:46`, `base44/shared/roundLogic.ts:257`, `base44/shared/gameLogic.ts:108`) | dropped; the experiment's game. Past interactions keep their labels and payoffs only while `experiments.game_id` stays fixed once play starts; the database does not prevent a change (Q6) |
| Interaction.learning_rounds | match (`base44/shared/matchmaking.ts:101`); read at completion (`base44/shared/roundLogic.ts:273`) | dropped; `experiments.learning_interactions`, read live, so a change mid-run changes every participant's total (Q6) |
| Interaction.conversion | match, falling back to the snapshot's value, then 0.1 (`base44/shared/matchmaking.ts:102`). Payment at completion uses it (`base44/shared/roundLogic.ts:289`); the lobby path uses the experiment's value instead (`base44/functions/lobbyJoin/entry.ts:45`) | dropped; payment always uses `experiments.conversion` at the draw (rule 11) |
| Interaction.mode, decision_seconds | match (`base44/shared/matchmaking.ts:99-100`) | kept: `interactions.mode`, `interactions.decision_seconds` |
| Interaction.interaction_number, is_test, pair_id | match (`base44/shared/matchmaking.ts:91-97`) | generated columns |
| Interaction.final_payoff1, final_payoff2 | completion (`base44/shared/roundLogic.ts:263-264`) | kept as the stored result |
| Interaction.change_count, event_seq | each transition (`base44/shared/roundLogic.ts:151`, `:333`) | kept |
| Participant.experiment_title | join (`base44/functions/joinExperiment/entry.ts:38`) | dropped; join `experiments` |
| Participant.identifier_label | join (`base44/functions/joinExperiment/entry.ts:40`) | dropped; `experiments.identifier_label` |
| Participant.window_index | join (`base44/functions/joinExperiment/entry.ts:41`). It is a position in Experiment.windows, which the editor re-sorts on every save (`src/components/lab/ExperimentForm.jsx:18`) | `participants.window_id`, a foreign key |
| Participant.quiz_attempts, quiz_passed | quiz (`base44/functions/submitQuiz/entry.ts:25-26`), next to quiz_results | derived from `comprehension_attempts` |
| Participant.completed_interactions | completion (`base44/shared/roundLogic.ts:279-298`) | kept; updated in the completion transaction; the database does not check it against `interactions` |
| Participant.last_partner_id, last_interaction_id | match (`base44/shared/matchmaking.ts:144-145`) | kept, with composite foreign keys |
| Event.experiment_id | every event (`base44/shared/roundLogic.ts:164`, `base44/shared/matchmaking.ts:133`) | kept; `events_interaction_fk` makes it match the interaction's experiment |

### Value ranges

Every bound marked "new" comes from the migrations and has no counterpart in the jsonc.

| Field | jsonc | Migrations |
|---|---|---|
| Game and experiment title, identifier_label | string | not blank (new) |
| Question text | string | not blank (new) |
| Game status | 3 values | 4 values: pending becomes submitted, returned is added |
| Game and experiment conversion | min 0.001 | > 0 (looser) |
| Payoff items | {a1, a2 integers; p1, p2 numbers}, all required | a jsonb array only; `src/engine` checks the items |
| Options per question | no bound | at least 2 (new); no maximum (the UI allows 2-6, `src/components/lab/QuestionsEditor.jsx:5`) |
| correct | integer | 0 to the number of options minus 1 (new) |
| Question position | array index | >= 0, unique per game (new) |
| decision_seconds (experiment and interaction) | min 5 | 5-3600 (new maximum; the UI input already stops at 3600, `src/components/lab/ExperimentSettings.jsx:5`) |
| Windows | 1-3 items; opens_at and closes_at required | window_index 0-2, unique per experiment; join_closes_at after join_opens_at (new); session_ends_at not before join_closes_at (new); no minimum count; no order or overlap check across windows |
| participant_cap | none | >= 2, default 60 (new) |
| identifier | string | not empty, trimmed, lowercase, at most 64 characters, no control or invisible character, no space other than U+0020, no `;` (new, Q24) |
| Quiz attempts | integer, no bound | 0-2 (new) |
| payment_amount | number, default 0 | numeric(10,2), >= 0 (new), at most 99,999,999.99, NULL until the draw |
| excluded_reason | any string | quiz_failed or missed_both_chances (new) |
| completed_interactions, change_count, version, event_seq | integer | >= 0 (new) |
| Interaction numbers | integer | >= 1 (new) |
| first_mover, current_turn, initial chance | integer | 1 or 2 (new) |
| Action indexes (interactions and events) | integer | 0-3 (new; fits the 4-action maximum) |
| sequence | integer, default 0 | >= 1, no default, unique per interaction (new) |
| decision_ms | untyped metadata | integer >= 0 (new) |
| event_type | 11 values | 10 values |

Notes:

- **Unchanged:** 2-4 actions per player; 1-5 learning interactions; the mode values; the experiment, participant and interaction statuses; the phase values.
- **Negative payoffs:** payoffs and final payoffs may be negative in both. The editor checks only that each payoff is a number (`src/components/lab/gameHelpers.js:10`). A negative payoff can give a negative draw (`base44/shared/gameLogic.ts:39-40`), which `participants_payment_amount_check` rejects, so the move to done would fail. Q13 settles this.
- **Conversion:** the game editor's own check is > 0 (`src/components/lab/gameHelpers.js:9`); the inputs set min 0.001 (`src/components/lab/PayoffEditor.jsx:4`, `src/components/lab/ExperimentSettings.jsx:5`).
- **Questions:** neither the jsonc nor the migrations limit the number of questions; the editor stops at 20 (`src/components/lab/QuestionsEditor.jsx:5`). Zero questions is Q10.
- **Window index:** window_index is 0-based in both. The editor labels windows 01-03 (`src/components/lab/WindowsEditor.jsx:7`).

### Status and reason values

#### Games

| Reference | Port |
|---|---|
| draft | draft |
| pending, after "הגשה לבדיקה" (`src/pages/GameEditor.jsx:26`) | submitted |
| draft with a review_note, after "החזרה לתיקון", which needs a note (`src/pages/GameEditor.jsx:26`) | returned; `games_returned_note` requires a non-blank review_note |
| approved, after "אישור המשחק" (`src/pages/GameEditor.jsx:26`) | approved; read-only (`games_freeze_approved`); to change it, duplicate it |
| an approved game edited and saved goes back to draft or pending (`src/pages/GameEditor.jsx:21`, `:26`) | not possible |

#### Experiments

planned, active and closed keep their names. In the reference only closed changes behaviour: it refuses new joins (`base44/functions/joinExperiment/entry.ts:14`). Every save resets the status to planned (`src/components/lab/ExperimentForm.jsx:22`). What each status allows in the port is Q6.

#### Participants

The six statuses keep their names and meaning. Reasons map as follows:

| Reference record | Port |
|---|---|
| excluded, excluded_reason 'quiz_failed' (`base44/functions/submitQuiz/entry.ts:30`) | excluded, excluded_reason quiz_failed |
| excluded, excluded_reason 'לא נענו ההחלטות בזמן הנדרש' (`base44/shared/roundLogic.ts:444`) | excluded, excluded_reason missed_both_chances |
| dropped, excluded_reason 'left_while_waiting' (`base44/functions/closeStaleInteractions/entry.ts:50-55`) | dropped, drop_reason left_while_waiting; excluded_reason stays empty (Q5) |
| dropped with no reason on the record (`base44/shared/roundLogic.ts:251`); disconnect event reason 'no_heartbeat' (`:398`, `:461`) | dropped, drop_reason no_heartbeat |
| dropped; disconnect event reason 'turn_not_seen' (`base44/shared/roundLogic.ts:456`) | dropped, drop_reason turn_not_seen |
| 'dropout': the fallback when a disconnect has no reason (`base44/shared/roundLogic.ts:248`, `base44/shared/gameLogic.ts:162`); all three live callers pass one (`base44/shared/roundLogic.ts:398`, `:456`, `:461`) | none |
| 'test_cleanup': display text only (`base44/functions/lobbyJoin/entry.ts:16`); nothing writes it | none |

How the reference's reasons break the rules is covered in "## Where the reference contradicts the rules". Values written only in `base44/actors` (dead code) are not mapped. Examples are its excluded_reason 'timeout' (`base44/actors/GameRoom/entry.ts:325`, `:343`) and its random pair_id (`base44/actors/Lobby/entry.ts:115`).

#### Interactions

- status (in_progress, completed, incomplete) and phase (initial, turn, completed, cancelled) keep their names.
- `interactions_phase_status` now ties them together: in_progress goes with initial or turn, completed with completed, incomplete with cancelled. The reference kept them in step in code (`base44/shared/roundLogic.ts:239-240`, `:259-260`, `:425-426`).

| Reference end_reason, derived at export (`base44/shared/gameLogic.ts:82-89`) | Port `interactions.end_reason`, stored |
|---|---|
| last disconnect with reason no_heartbeat | no_heartbeat |
| last disconnect with reason turn_not_seen | turn_not_seen |
| last event timeout_excluded (its metadata has no reason) gives 'missed_both_chances' | missed_both_chances |
| a disconnect whose reason is 'dropout' or missing gives that value or 'disconnect' | none (no live writer) |
| no such event (completed or in progress) gives empty | NULL, exported empty; set exactly when status is incomplete (`interactions_end_reason`) |

#### Events

event_type keeps its names. 'match' is dropped because nothing writes it.

## CSV export

- **Port.** Three admin routes: `GET /api/admin/experiments/:id/export/{participants|interactions|events}.csv`. Each route checks the admin cookie, runs the lazy sweep so that due timeouts and dropouts appear, then streams one file. The CSV code lives in `server/export`. Built in stage 5; [`docs/data-dictionary.md`](data-dictionary.md) is the researcher's description of every column and its values.
- **Streaming.** A handler may return `stream`, an async iterable of text chunks (`server/handlers/types.ts`). `server/http.ts` then hands the request's `Db` to the stream, which ends it when the last chunk is read, when a chunk fails, or when the client cancels. A failure after the status was sent errors the body, so the client sees a broken transfer, never a file that looks complete. Rows are read in keyset pages of 1000, each its own query, so no transaction stays open while the client reads. The key is the sort order below; its time is passed back as Postgres text and cast to `timestamptz`, so microseconds are kept. Every row that existed when the download began appears once; the three files are separate downloads, so taken during a session they can differ by a few seconds of play.
- **Reference.** One exportData call builds all three files as strings (`base44/functions/exportData/entry.ts:16-31`). The browser then saves them (`src/pages/ExperimentStatus.jsx:28-38`).
- **Columns.** Names and order follow CLAUDE.md. They match the reference builders, plus four new columns at the end of interactions.csv and two at the end of events.csv (Q4), and then game_id and game_title at the end of all three files (Q42). Draft queries for all three files, run on PGlite against the migrations, return exactly these columns in this order. The "Port source" column below comes from those queries.
- **Rows.** Each file covers the whole experiment, whatever the status of each row, as in the reference (`base44/functions/exportData/entry.ts:17-19`).

### participants.csv

The reference builder is buildParticipantsCsv (`base44/shared/gameLogic.ts:155-184`).

| Column | Port source | Reference | Change |
|---|---|---|---|
| participant_id | `participants.id` | `p.id` (`base44/shared/gameLogic.ts:172`) | uuid instead of a Base44 id |
| experiment_id | `participants.experiment_id` | `p.experiment_id` (`base44/shared/gameLogic.ts:172`) | uuid |
| experiment_title | `experiments.title` | `p.experiment_title`, empty if missing (`base44/shared/gameLogic.ts:172`) | the current title, not a copy made at join |
| identifier | `participants.identifier` | `p.identifier` (`base44/shared/gameLogic.ts:173`) | lowercased (rule 12) |
| window_index | `window_index` of the participant's `participation_windows` row | `p.window_index`, 0 if missing (`base44/shared/gameLogic.ts:173`) | none; the same 0-based index |
| quiz_attempts | number of `comprehension_attempts` rows, 0 if none | `p.quiz_attempts`, 0 if missing (`base44/shared/gameLogic.ts:173`) | never above 2 |
| quiz_passed | `bool_or(passed)` over the attempts, false if none | `p.quiz_passed` as true or false (`base44/shared/gameLogic.ts:173`) | any attempt passed, instead of the latest attempt (`base44/functions/submitQuiz/entry.ts:26`); the same in the normal flow |
| status | `participants.status` | `p.status` (`base44/shared/gameLogic.ts:174`) | none |
| completed_interactions | `participants.completed_interactions` | `p.completed_interactions`, 0 if missing (`base44/shared/gameLogic.ts:174`) | none |
| payment_interaction_id | `participants.payment_interaction_id` | `p.payment_interaction_id`, empty if missing (`base44/shared/gameLogic.ts:174`) | set exactly for a done participant (`participants_payment`) |
| payment_amount | `participants.payment_amount` | `p.payment_amount`, 0 if missing (`base44/shared/gameLogic.ts:175`) | empty until the draw (was 0); never negative |
| excluded_reason | `participants.excluded_reason` | `p.excluded_reason`, empty if missing (`base44/shared/gameLogic.ts:175`) | codes only: the Hebrew sentence becomes missed_both_chances; left_while_waiting moves to reason (Q5) |
| reason | `coalesce(excluded_reason, drop_reason)` | excluded_reason; otherwise the reason on the participant's disconnect event, 'dropout' if that event has none (`base44/shared/gameLogic.ts:158-162`, `:176`) | read from the record, not from events; 'dropout' cannot occur |
| last_seen_at | `participants.last_seen_at` | `p.last_seen_at`, empty if missing (`base44/shared/gameLogic.ts:179`) | the participant's last heartbeat (see "## Server: functions and shared logic"). As in the reference, it is cleared when an interaction returns the participant to the pool, so it stays empty until their next lobby or session call (Q21). The reference stored lobby polls only, at most every 15 seconds (`base44/functions/lobbyJoin/entry.ts:121-126`, `base44/shared/matchmaking.ts:10`, `base44/shared/roundLogic.ts:252`, `:298`, `:447`) |
| created_date | `participants.created_at` | Base44's `p.created_date`, empty if missing (`base44/shared/gameLogic.ts:180`) | ISO 8601 UTC with milliseconds; the format of the reference value is unknown from the export |
| game_id | `experiments.game_id` | none | new (Q42): the experiment's game, on every row |
| game_title | `games.title` | none | new (Q42): the game's title, formula-guarded |

### interactions.csv

The reference builder is buildSummaryCsv (`base44/shared/gameLogic.ts:91-125`), with 27 columns; exportData returns it as `summary` (`base44/functions/exportData/entry.ts:27`). The port adds the last four.

| Column | Port source | Reference | Change |
|---|---|---|---|
| interaction_id | `interactions.id` | `it.id` (`base44/shared/gameLogic.ts:111`) | uuid |
| experiment_id | `interactions.experiment_id` | `it.experiment_id` (`base44/shared/gameLogic.ts:111`) | uuid |
| interaction_number | `interactions.interaction_number`, generated: the lower of the two sides' numbers | `it.interaction_number` (`base44/shared/gameLogic.ts:111`) | none; each side's own number is in the last four columns |
| is_test | `interactions.is_test`, generated: true only when it is both sides' test | `test` or `learning` (`base44/shared/gameLogic.ts:111`) | none |
| status | `interactions.status` | `it.status` (`base44/shared/gameLogic.ts:111`) | none |
| mode | `interactions.mode` | `it.mode` (`base44/shared/gameLogic.ts:111`) | none |
| window_index | participant 1's window | participant 1's window_index, else participant 2's (`base44/shared/gameLogic.ts:112`) | none; never empty |
| participant1_id | `interactions.participant1_id` | `it.participant1_id` (`base44/shared/gameLogic.ts:113`) | uuid |
| participant1_identifier | participant 1's `participants.identifier` | `p1.identifier`, empty if missing (`base44/shared/gameLogic.ts:113`) | lowercased |
| participant2_id | `interactions.participant2_id` | `it.participant2_id` (`base44/shared/gameLogic.ts:113`) | uuid |
| participant2_identifier | participant 2's `participants.identifier` | `p2.identifier`, empty if missing (`base44/shared/gameLogic.ts:113`) | lowercased |
| pair_id | `interactions.pair_id`, generated | `it.pair_id` (`base44/shared/gameLogic.ts:114`) | same format, made of two uuids; stable for the same two participants whatever their roles, as before |
| first_mover | `interactions.first_mover` | `it.first_mover`, empty if missing (`base44/shared/gameLogic.ts:114`) | none; always empty in one-shot mode |
| initial_action1_index | `interactions.initial_action1_index` | `it.initial_action1`, empty if missing (`base44/shared/gameLogic.ts:115`) | none |
| initial_action1 | `games.actions1[initial_action1_index + 1]` of the experiment's game | the label in the interaction's game_snapshot, empty if missing (`base44/shared/gameLogic.ts:108-109`, `:115`) | label from the experiment's approved game |
| initial_action2_index | `interactions.initial_action2_index` | `it.initial_action2`, empty if missing (`base44/shared/gameLogic.ts:116`) | none |
| initial_action2 | `games.actions2[initial_action2_index + 1]` | snapshot label (`base44/shared/gameLogic.ts:116`) | as initial_action1 |
| final_action1_index | `interactions.final_action1_index` | `it.final_action1`, empty if missing (`base44/shared/gameLogic.ts:117`) | none |
| final_action1 | `games.actions1[final_action1_index + 1]` | snapshot label (`base44/shared/gameLogic.ts:117`) | as initial_action1 |
| final_action2_index | `interactions.final_action2_index` | `it.final_action2`, empty if missing (`base44/shared/gameLogic.ts:118`) | none |
| final_action2 | `games.actions2[final_action2_index + 1]` | snapshot label (`base44/shared/gameLogic.ts:118`) | as initial_action1 |
| final_payoff1 | `interactions.final_payoff1` | `it.final_payoff1`, 0 if missing (`base44/shared/gameLogic.ts:119`) | set exactly when the interaction completed (`interactions_completed_result`), otherwise NULL, printed empty (the reference printed 0) |
| final_payoff2 | `interactions.final_payoff2` | `it.final_payoff2`, 0 if missing (`base44/shared/gameLogic.ts:119`) | as final_payoff1 |
| change_count | `interactions.change_count` | `it.change_count`, 0 if missing (`base44/shared/gameLogic.ts:120`) | none |
| started_at | `interactions.started_at` | `it.started_at`, empty if missing (`base44/shared/gameLogic.ts:120`) | database clock |
| ended_at | `interactions.ended_at` | `it.ended_at`, empty if missing (`base44/shared/gameLogic.ts:120`) | set exactly when the interaction is no longer in progress (`interactions_ended_at`). For an ending applied lazily the reference stored the detection time (`base44/shared/roundLogic.ts:241`, `:267`, `:427`). The port stores the moment the ending condition was met. For a completed interaction, that is the time of its last keep or choice, or the turn deadline when a timeout ends it (T11). For an incomplete one, it is the second deadline that passed (`missed_both_chances`), 45 s after the unseen decision opened (`turn_not_seen`), or 40 s after the later of its seen stamp and the player's last heartbeat (`no_heartbeat`; for a second chance not yet shown, 40 s after the last heartbeat, Q27). That is the `occurred_at` of the event that ended it; the other player's events can carry a later one (Q20, Q27). `events.recorded_at` keeps the detection time |
| end_reason | `interactions.end_reason` | derived from the last disconnect or timeout_excluded event (`base44/shared/gameLogic.ts:82-89`, `:121`) | stored, not derived; only no_heartbeat, turn_not_seen or missed_both_chances |
| participant1_interaction_number | `interactions.participant1_interaction_number` | none | new: participant 1's own number (rule 8) |
| participant1_is_test | `interactions.participant1_is_test` | none | new: participant 1's own test flag |
| participant2_interaction_number | `interactions.participant2_interaction_number` | none | new: participant 2's own number |
| participant2_is_test | `interactions.participant2_is_test` | none | new: participant 2's own test flag |
| game_id | `experiments.game_id` | none | new (Q42): the experiment's game, on every row |
| game_title | `games.title` | none | new (Q42): the game's title, formula-guarded |

When partners are at different stages, interaction_number and is_test keep the reference's pair-level meaning. The four new columns give each side's own number and flag.

### events.csv

The reference builder is buildEventsCsv (`base44/shared/gameLogic.ts:127-153`).

| Column | Port source | Reference | Change |
|---|---|---|---|
| event_id | `events.id` | `ev.id` (`base44/shared/gameLogic.ts:143`) | uuid |
| interaction_id | `events.interaction_id` | `ev.interaction_id` (`base44/shared/gameLogic.ts:143`) | uuid |
| interaction_number | `interactions.interaction_number`, generated | the interaction's number, empty if missing (`base44/shared/gameLogic.ts:143`) | none: it keeps the interaction-level number, the lower of the two (Q4); the participant's own number is participant_interaction_number |
| experiment_id | `events.experiment_id` | `ev.experiment_id`, empty if missing (`base44/shared/gameLogic.ts:143`) | never empty |
| participant_id | `events.participant_id` | `ev.participant_id`, empty if missing (`base44/shared/gameLogic.ts:144`) | none; empty for start, phase and end |
| participant_identifier | `participants.identifier` (left join) | `p.identifier`, empty if missing (`base44/shared/gameLogic.ts:144`) | lowercased |
| event_type | `events.event_type` | `ev.event_type` (`base44/shared/gameLogic.ts:145`) | none |
| action_index | `events.action_index` | `ev.action_index`, empty if missing (`base44/shared/gameLogic.ts:146`) | none |
| action_label | the acting player's `games.actions1` or `actions2` at `action_index + 1` | the snapshot label for the acting player's role (`base44/shared/gameLogic.ts:73-78`, `:146`) | label from the experiment's approved game; empty if the participant is neither player, where the reference used actions2 (`base44/shared/gameLogic.ts:76`) |
| is_timeout | `events.is_timeout` | `true` or `false` (`base44/shared/gameLogic.ts:147`) | none; the database ties it to the three timeout types |
| seen_at | `events.seen_at` | `ev.metadata.seen_at`, empty if missing (`base44/shared/gameLogic.ts:148`) | follows rule 3 (see below) |
| decision_ms | `events.decision_ms` | `ev.metadata.decision_ms`, empty if missing (`base44/shared/gameLogic.ts:148`) | present on every decision event |
| sequence | `events.sequence` | `ev.sequence`, 0 if missing (`base44/shared/gameLogic.ts:149`) | unique per interaction (`events_sequence_unique`); the reference also started at 1 (`base44/shared/matchmaking.ts:136`) but did not enforce it |
| timestamp | `events.occurred_at` | `ev.timestamp` (`base44/shared/gameLogic.ts:149`) | none; for a timeout it is still the moment the deadline passed (`base44/shared/roundLogic.ts:411`, `:438`, `:468`) |
| participant_interaction_number | `interactions.participant1_interaction_number` or `participant2_interaction_number`, from the side that `events.participant_id` names; empty when it is null | none | new (Q4, stage 1): the event participant's own number, which differs from interaction_number for the further-along player of a mixed-stage pair; empty for start, phase and end |
| participant_is_test | `interactions.participant1_is_test` or `participant2_is_test`, from the same side; empty when `events.participant_id` is null | none | new (Q4, stage 1): `test` or `learning`, the event participant's own flag; empty for start, phase and end |
| game_id | `experiments.game_id` | none | new (Q42): the experiment's game, on every row |
| game_title | `games.title` | none | new (Q42): the game's title, formula-guarded |

How seen_at changes:

- **Turns.** The reference already stamped the first response that handed the turn over, including the response to the player's own action (`base44/shared/roundLogic.ts:182-194`, `:356-359`).
- **Initial choice.** The reference stamped the player's first game-state poll in the initial phase (`base44/functions/gameState/entry.ts:30-37`).
- **Second chance.** The reference used the moment the timeout was detected (`base44/shared/roundLogic.ts:406`), which can be before the player saw the new chance.
- **No stamp.** When no stamp existed at the click, the reference used the click time, so decision_ms was 0 (`base44/functions/gameAction/entry.ts:62`, `:104`).
- **Never seen.** A player who never opened the initial screen had their window start at started_at (`base44/shared/roundLogic.ts:47-49`), and their timeout events carry that as seen_at (`:412`, `:439`). See Q1.
- **Port.** seen_at is always the server time of the first response that showed the decision.

### Format

| Aspect | Reference | Port |
|---|---|---|
| Delivery | One exportData call (`base44.functions.invoke`, `src/pages/ExperimentStatus.jsx:34`) returns JSON with the three files as strings, plus counts (`base44/functions/exportData/entry.ts:26-31`) | Three GET routes, one file each, streamed with no row limit |
| Admin check | Shared password in the request body, kept in sessionStorage (`src/pages/ExperimentStatus.jsx:33-34`, `base44/functions/exportData/entry.ts:9-12`) | Signed httpOnly cookie (rule 15) |
| Sweep first | No: exportData reads the rows as they stand (`base44/functions/exportData/entry.ts:16-24`) | Yes, the lazy sweep |
| Encoding and BOM | UTF-8; the browser adds the BOM (`src/pages/ExperimentStatus.jsx:28`) | UTF-8; the server writes the BOM |
| Line endings | LF between rows, none after the last (`base44/shared/gameLogic.ts:124`, `:152`, `:183`) | CRLF after every row, the last one included |
| Quoting | A field is quoted only if it holds a comma, quote, CR or LF; inner quotes are doubled (`base44/shared/gameLogic.ts:59-66`). The header row is joined without escaping (`base44/shared/gameLogic.ts:104`, `:138`, `:169`) | RFC 4180, which is the same rule |
| Formula guard | None | Text cells only; never numbers, because payoffs can be negative |
| Row order | Whatever Base44 returns: `filter()` gets no sort (`base44/functions/exportData/entry.ts:17-19`), and no builder sorts rows; unknown from the export | participants by created_at, then id; interactions by started_at, then id; events by their interaction's started_at, then interaction id, then sequence |
| Row limit | None passed (`base44/functions/exportData/entry.ts:17-19`); the SDK's default page size is unknown from the export, so large experiments may have been cut short | None |
| Booleans | is_test: `test` for true, `learning` for false (`base44/shared/gameLogic.ts:111`). quiz_passed and is_timeout: `true` or `false`, lowercase (`base44/shared/gameLogic.ts:173`, `:147`) | The same strings. participant1_is_test, participant2_is_test and events.csv participant_is_test use `test` or `learning`, like is_test |
| Numbers | `String(n)` (`base44/shared/gameLogic.ts:61`): `.` as decimal point, no thousands separator, no trailing zeros (`0.4`), `-` for negatives. Payment is rounded to 2 decimals first (`base44/shared/gameLogic.ts:40`) | The same. Postgres drivers return numeric values as text (PGlite gives `0.40` for 0.4 in numeric(10,2)), so the writer converts them through Number first |
| Times | Stored strings. The functions write them with `toISOString()` (`base44/shared/roundLogic.ts:14-16`, `base44/shared/matchmaking.ts:84`), for example `2026-03-01T09:30:00.000Z`. created_date is in Base44's own format, unknown from the export | ISO 8601 UTC with milliseconds, in the same `toISOString()` shape, created_date included. Times come from the database clock, not the function's. Postgres's text form (`2026-03-01 09:30:00.123+00`) must not reach the file |
| File names | `<experiment title>_interactions.csv`, `_events.csv` and `_participants.csv`, saved 500 ms apart (`src/pages/ExperimentStatus.jsx:36-38`) | The same names, sent in Content-Disposition with RFC 5987 encoding (`filename*=UTF-8''...`), because titles are Hebrew |
| Content type | A Blob of type `text/csv;charset=utf-8` (`src/pages/ExperimentStatus.jsx:28`) | `text/csv; charset=utf-8` |
| Counts | Shown after the download (`src/pages/ExperimentStatus.jsx:39`) | Not in the files; see "## Frontend: routes, screens and packages" |

Missing values:

- **Reference zeros.** The reference writes 0, not empty, when these values are missing (`|| 0`):
  - participants.csv: window_index, quiz_attempts, completed_interactions, payment_amount (`base44/shared/gameLogic.ts:173-175`);
  - interactions.csv: final_payoff1, final_payoff2, change_count (`base44/shared/gameLogic.ts:119-120`);
  - events.csv: sequence (`base44/shared/gameLogic.ts:149`).
- **Reference flags.** A missing flag prints `false`, or `learning` for is_test (`base44/shared/gameLogic.ts:111`, `:147`, `:173`).
- **Reference empties.** Every other missing value is empty. `blank()` empties only null or undefined and keeps 0 (`base44/shared/gameLogic.ts:68-70`); `|| ''` empties any falsy value; csvEscape prints null and undefined as empty (`base44/shared/gameLogic.ts:60`).
- **Port.** window_index, quiz_attempts, quiz_passed, completed_interactions, change_count, sequence and every flag are never NULL. payment_amount is NULL until the draw and prints empty. final_payoff1 and final_payoff2 are NULL unless the interaction completed, and print empty. Other NULLs print empty, as in the reference.

Formula guard:

- **Columns.** The free-text cells are experiment_title, game_title, identifier, participant1_identifier, participant2_identifier, participant_identifier and the five label columns (initial_action1, initial_action2, final_action1, final_action2, action_label). Ids, times and fixed codes such as status, mode, event_type and the reasons never start with a trigger character.
- **Rule.** A text cell that starts with `=`, `+`, `-`, `@`, a tab or a carriage return gets a leading apostrophe. An identifier such as "-12" therefore appears as "'-12" in the file, so the researcher documentation states the rule.
- **Identifiers.** An identifier cannot hold `;` or a control character (`participants_identifier_normalized`), so a spreadsheet that splits on semicolons cannot start a new cell, and dodge the guard, in the middle of one.

### Never exported

| Data | Never exported, in the reference or the port |
|---|---|
| Game (`games`, `comprehension_questions`) | everything except the id, the title and the action labels: description, payoffs, conversion, instructions, show_table, questions and their correct answers, review_note, is_example, status, and the implicit fields. Port-only: submitted_at, approved_at, position, correct_index, created_at, updated_at |
| Experiment (`experiments`, `participation_windows`) | everything except the id, the title and the game (window_index and mode reach the files through participants and interactions; game_id and the game's title through Q42's columns): the reference's game_title copy, game_snapshot, learning interactions, decision_seconds, conversion, identifier_label, window times, status. Port-only: participant_cap, swept_at, session_ends_at |
| Participant (`participants`, `comprehension_attempts`) | identifier_label, quiz_results (the chosen answers), last_partner_id, last_interaction_id, updated_date. Port-only: window_id (exported as window_index), drop_reason (it appears only inside reason), updated_at, and the attempt rows (only their count and bool_or are exported) |
| Interaction | signal_id, decision_seconds, learning_rounds, conversion, game_snapshot (except the labels), phase, second_chance, current_action1, current_action2, current_turn, turn_started_at, owner_seen_at, turn_deadline, initial_start1, initial_start2, initial_chance1, initial_chance2, p1_last_seen, p2_last_seen, state_version, event_seq, created_date, updated_date. In the port: phase, the current_* columns, every pN_ column, version, event_seq, decision_seconds, updated_at |
| Event | metadata other than seen_at and decision_ms (reason reaches the files only through end_reason and reason), created_date. In the port: recorded_at, metadata |
| RateLimitEvent, RoundSignal, User | everything; the port has no such tables |

The port adds no column beyond the lists in CLAUDE.md, so everything above stays out of the files. Correct answers appear in no export.

## Server: functions and shared logic

This section maps the Base44 server code to the port. That code is the 13 functions in `base44/functions`, the scheduled workflow, and the four modules in `base44/shared`. Other sections own the rest:

- tables and columns: "## Data model"
- CSV columns and format: "## CSV export"
- screens, polling and client texts: "## Frontend: routes, screens and packages"
- behaviour that changes because the reference contradicts the rules: "## Where the reference contradicts the rules"
- Q1 onward: "## Open questions"

Reference citations are relative to `reference/base44`. Port paths are relative to the repo root. Handler, engine and server file names that `CLAUDE.md` does not fix are proposals.

### API layout

- There are four function files: `api/health.ts`, `api/sweep.ts`, `api/admin.ts`, `api/participant.ts`.
- Why four: on Vercel Hobby every file in `api/` is a separate function, and one deployment may hold at most 12. Grouping the routes keeps well under that limit, and all participant traffic shares one warm function.
- `vercel.json` rewrites send each group's sub-paths to its file. They arrive with `api/admin.ts` (stage 2) and `api/participant.ts` (stage 3); stage 0's `vercel.json` only sets `maxDuration`, the Other preset (`"framework": null`) and `public/` as the output folder. Each file exports the Web-standard `{ fetch(request) }`, and the function still sees the original path in `request.url`: check this on the first preview deployment that has a rewrite.

| Source | Destination |
|---|---|
| `/api/admin/:path*` | `/api/admin` |
| `/api/participant/:path*` | `/api/participant` |

- `server/routes.ts` matches method and path and calls one handler in `server/handlers/<name>.ts`. An unknown path gets 404; a wrong method gets 405.
- An `api/` file only parses the request, builds the dependencies (the `Db`, secrets, a random source) and writes the result. The `Db` wraps a Neon `Pool` that is created inside the request and ended before it returns. Handlers take `(input, deps)`, so Vitest can run them on PGlite.
- Stage 0 built that pipeline in `server/http.ts`, which every `api/` file calls with its group: match the route (404, or 405 with `Allow`), check the variables the route declares (500 `misconfigured`), read the body (every POST, PUT and PATCH must declare `application/json`, even with no body; at most 256 KB; otherwise 400 or 413), open the `Db`, run the handler, write JSON, and end the `Db` in `finally`. The error texts are in `server/errors.ts`, and logs name an error's type, code, message and stack only, then the same for the error that caused it (`errorForLog`), never its other fields.
- `pnpm dev` runs `scripts/dev-api.ts`, which listens on 127.0.0.1, port 3001. It serves every group through the same `server/http.ts` and `server/routes.ts`, with `DATABASE_URL` when it is set and otherwise a PGlite database in `.pglite/` (`PGLITE_DATA_DIR` overrides it), migrated at start. Once the frontend is copied in, Vite proxies `/api` to it. Playwright starts it on an in-memory PGlite.
- Each handler checks its body and path parameters with a `zod` schema; a mismatch gets 400 (proposal). The reference lists `zod` in `package.json:79` but never imports it.
- Bodies are JSON, except the CSV exports. Every response carries `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`. Every successful participant response carries `serverNow`, the server time: the join page's experiment info at its top level, and the session, join, quiz and lobby replies in the participant's progress. Error bodies carry only their text and code, except the 409s that carry the session (`quiz_closed`) or the next window (`outside_window`).
- Heartbeats (rules 7-9). A participant's heartbeat is the server time of their last call that counts as one:
  - `participantSession` writes `participants.last_seen_at` for an `entering`, `waiting` or `playing` participant, and `submitQuiz` for an `entering` one (Q14 counts entering participants by it).
  - `lobby` writes it for a `waiting` caller, after the rule 9 check.
  - `gameState` and `gameAction` write it, on the interaction row and on the participant row, while the interaction is live. A call that finds the interaction ended writes none (Q21).
  - Nothing writes one for a `done`, `excluded` or `dropped` participant.
  - The end of an interaction clears it for each player it returns to the pool, so rule 9's 5 minutes count from `ended_at` (see "Interaction state machine").
- An error body is `{ "error": "<Hebrew text>", "code": "<code>" }`. Screens show `error` (see "## Frontend: routes, screens and packages"). A screen that needs a specific state, such as full or outside the window after a join, branches on `code` (proposal).

| Status | Used for |
|---|---|
| 400 | Malformed body or invalid value |
| 401 | Missing or invalid cookie, token or cron secret |
| 404 | Unknown id or path |
| 405 | Wrong method |
| 409 | Conflict with the current state; the body carries that state where one exists |
| 413 | Body over 256 KB, code `body_too_large` |
| 429 | Failed admin logins only |
| 500 | Unexpected error, logged on the server. The body never carries the error message, SQL detail or a stack trace. A missing or too short secret also gets 500, with code `misconfigured` (see "Environment variables") |
| 503 | `/api/health` only, when the database does not answer: code `db_unavailable` |

#### Route table

| Method | Path | Handler (`server/handlers/<name>.ts`) | Auth | Lazy sweep | Replaces |
|---|---|---|---|---|---|
| POST | `/api/admin/login` | `adminLogin` | password | no | adminLogin |
| POST | `/api/admin/logout` | `adminLogout` | cookie | no | new |
| GET | `/api/admin/session` | `adminSession` | cookie | no | new |
| GET | `/api/admin/games` | `listGames` | cookie | no | adminGames `list` |
| POST | `/api/admin/games` | `createGame` | cookie | no | adminGames `save`, no id |
| GET | `/api/admin/games/:id` | `getGame` | cookie | no | adminGames `get` |
| PUT | `/api/admin/games/:id` | `updateGame` | cookie | no | adminGames `save`, with id |
| DELETE | `/api/admin/games/:id` | `deleteGame` | cookie | no | new |
| POST | `/api/admin/games/:id/submit` | `submitGame` | cookie | no | adminGames `save`, `pending` |
| POST | `/api/admin/games/:id/approve` | `approveGame` | cookie | no | adminGames `save`, `approved` |
| POST | `/api/admin/games/:id/return` | `returnGame` | cookie | no | adminGames `save`, `draft` + note |
| POST | `/api/admin/games/:id/duplicate` | `duplicateGame` | cookie | no | new |
| GET | `/api/admin/experiments` | `listExperiments` | cookie | no | adminExperiments `list` |
| POST | `/api/admin/experiments` | `createExperiment` | cookie | no | adminExperiments `save`, no id |
| GET | `/api/admin/experiments/:id` | `getExperiment` | cookie | no | adminExperiments `get` |
| PUT | `/api/admin/experiments/:id` | `updateExperiment` | cookie | no | adminExperiments `save`, with id |
| PATCH | `/api/admin/experiments/:id/status` | `setExperimentStatus` | cookie | no | adminExperiments `set_status` |
| GET | `/api/admin/experiments/:id/status` | `experimentMonitor` | cookie | yes | experimentOverview |
| GET | `/api/admin/experiments/:id/export/:file` | `exportCsv` | cookie | yes | exportData |
| POST | `/api/admin/experiments/:id/participants/release` | `releaseParticipant` | cookie | no | new (Q23) |
| GET | `/api/participant/experiments/:id` | `publicExperiment` | none | no | experimentPublic |
| POST | `/api/participant/join` | `join` | none | no | joinExperiment |
| GET | `/api/participant/session` | `participantSession` | token | no | experimentPublic, lobbyJoin reason |
| POST | `/api/participant/quiz` | `submitQuiz` | token | no | submitQuiz |
| POST | `/api/participant/lobby` | `lobby` | token | yes | lobbyJoin |
| POST | `/api/participant/state` | `gameState` | token | yes | gameState |
| POST | `/api/participant/action` | `gameAction` | token | no; own interaction only | gameAction |
| GET | `/api/sweep` | `cronSweep` | cron secret | every experiment | closeStaleInteractions |
| GET | `/api/health` | `health` | none | no | new |

- `:file` is `participants.csv`, `interactions.csv` or `events.csv`.
- "Own interaction only": the state and action routes always bring the caller's interaction up to date in their own transaction, whatever the sweep throttle says. Only the state route also runs the experiment's lazy sweep, as `CLAUDE.md` lists. An action waits only for its own interaction.
- `health` runs `SELECT 1` through the `Db` interface and answers 200 `{ "ok": true }`, or 503 with code `db_unavailable` when the database does not answer. It is public, so it reports nothing else. It was built in stage 0.
- reportLoad gets no route (see "reportLoad").

### Base44 functions

Each subsection covers four things: what the function does today, who calls it, where each sub-action goes, and what changes in the port.

#### adminLogin

Today:
- Reads `ADMIN_PASSWORD` with `secrets.get` from `base44:runtime` and makes no SDK call (`base44/functions/adminLogin/entry.ts:1`, `base44/functions/adminLogin/entry.ts:6`).
- Compares `body.password` with it using `!==` (`base44/functions/adminLogin/entry.ts:7`).
  - A wrong password gets 401 `{ok: false, error: 'סיסמה שגויה'}` (`base44/functions/adminLogin/entry.ts:8`).
  - A right one gets `{ok: true}` (`base44/functions/adminLogin/entry.ts:10`).
  - No session is created.
- A body that is not JSON gets 500 (`base44/functions/adminLogin/entry.ts:5`, `base44/functions/adminLogin/entry.ts:11-13`).

Callers: `src/pages/AdminLogin.jsx:14`. On success the page stores a flag and the plaintext password in sessionStorage (`src/pages/AdminLogin.jsx:16-17`). Every later admin call sends that password (`src/lib/labAdmin.js:5-9`).

Mapping: login → `POST /api/admin/login` (`adminLogin`). Logout and the session check are new routes.

Port:
- Auth: the password is compared in constant time. Success sets the signed httpOnly cookie (see "Auth"). The password never reaches browser storage.
- Status codes: a malformed body gets 400, a wrong password 401, too many failures 429 (Q22).
- Response: `{ok: true}` with `Set-Cookie`.

#### adminGames

Today:
- Gate: `isAdmin(body)` compares `body.admin_password` before the action is read, so a wrong password gets 403 'סיסמת מנהל שגויה' even for an unknown action (`base44/functions/adminGames/entry.ts:14`, `base44/functions/adminGames/entry.ts:17`, `base44/shared/adminAuth.ts:17-19`).
- `list`: at most 500 games, newest update first (`base44/functions/adminGames/entry.ts:19-22`).
- `get`: 400 without an id, 404 when missing (`base44/functions/adminGames/entry.ts:24-29`).
- `save`: keeps whitelisted fields, requires a title, then updates by id or creates (`base44/functions/adminGames/entry.ts:5-8`, `base44/functions/adminGames/entry.ts:31-38`).
  - The whitelist lets `null` values through (`base44/shared/adminAuth.ts:24`).
  - The client sets `status`, so approval is just a save with `approved`.
  - An approved game stays editable.
- An unknown action gets 400 'פעולה לא מוכרת'; any error gets 500 (`base44/functions/adminGames/entry.ts:40-44`).
- Every game check runs only in the browser (`src/components/lab/gameHelpers.js:6-14`).

Callers:
- `list`: `src/pages/Dashboard.jsx:12`, `src/pages/Games.jsx:10`, `src/pages/ExperimentEditor.jsx:9`.
- `get`: `src/pages/GameEditor.jsx:16`.
- `save`: `src/pages/GameEditor.jsx:21`, from the buttons at `src/pages/GameEditor.jsx:26`.
  - The review panel, shown only for `pending`, saves `approved`, or `draft` with a review note.
  - The footer saves `draft` ('שמירת טיוטה') or `pending` ('הגשה לבדיקה').

| Sub-action | Route | Handler |
|---|---|---|
| `list` | `GET /api/admin/games` | `listGames` |
| `get` | `GET /api/admin/games/:id` | `getGame` |
| `save`, no id | `POST /api/admin/games` | `createGame` |
| `save`, `draft`, footer | `PUT /api/admin/games/:id` | `updateGame` |
| `save`, `pending` | `PUT`, then `POST /api/admin/games/:id/submit` | `updateGame`, `submitGame` |
| `save`, `approved` | `PUT`, then `POST /api/admin/games/:id/approve` | `updateGame`, `approveGame` |
| `save`, `draft` + note, review panel | `PUT`, then `POST /api/admin/games/:id/return` | `updateGame`, `returnGame` |
| none | `DELETE /api/admin/games/:id` | `deleteGame` |
| none | `POST /api/admin/games/:id/duplicate` | `duplicateGame` |

Port:
- Auth: the cookie is checked on every route. A failure gets 401, not 403.
- Status changes only through the transition routes:
  - draft or returned → submitted
  - submitted → approved
  - submitted → returned, with a non-blank note (`games_returned_note`)

  Any other change gets 409.
- Review, as in the reference: PUT is allowed on a draft, returned or submitted game, so the reviewer can still correct a submitted game. Today the review panel's buttons save the edited game together with the new status (`src/pages/GameEditor.jsx:26`). In the port they first save it with PUT, then call approve or return. `approveGame` runs the submit validation again inside its own transaction, so an edit made after submit cannot approve an invalid game. `returnGame` stores the note.
- An approved game and its questions are read-only, enforced by database triggers (see "## Data model"). PUT or DELETE on one gets 409; duplicate it instead. DELETE also requires that no experiment uses the game.
- Validation: `validateGame` in `src/engine/validation.ts` runs the editor's checks on the server for every save, and before submit also requires instructions and at least one question (Q10). A failure gets 400 with every failing field (see [The engine](#the-engine)).
- Atomicity: the game row and its question rows are written in one transaction.
- Caps: the list returns every game, newest first, with no silent 500 cap.

#### adminExperiments

Today:
- Uses the same body-password gate (`base44/functions/adminExperiments/entry.ts:14`).
- `list`: at most 500, newest update first (`base44/functions/adminExperiments/entry.ts:19-22`).
- `get`: 400 or 404 (`base44/functions/adminExperiments/entry.ts:24-29`).
- `save` (`base44/functions/adminExperiments/entry.ts:4-7`, `base44/functions/adminExperiments/entry.ts:31-38`):
  - keeps whitelisted fields, including a `game_snapshot` built by the client, and `status`;
  - requires a title and a game id, then updates or creates;
  - checks neither the game's approval nor the windows.

  The form checks windows in the browser (`src/components/lab/ExperimentForm.jsx:17-20`) and always sends `status: 'planned'` (`src/components/lab/ExperimentForm.jsx:22`).
- `set_status`: accepts any of planned, active, closed (`base44/functions/adminExperiments/entry.ts:8`, `base44/functions/adminExperiments/entry.ts:40-46`).
- An unknown action gets 400; any error gets 500 (`base44/functions/adminExperiments/entry.ts:48-52`).

Callers:
- `list`: `src/pages/Experiments.jsx:9`.
- `get`: `src/pages/ExperimentEditor.jsx:10`; `src/pages/ExperimentStatus.jsx:14`, every 5 s.
- `save`: `src/components/lab/ExperimentForm.jsx:22`.
- `set_status`: `src/pages/Experiments.jsx:11` (buttons at `src/pages/Experiments.jsx:13`) and `src/pages/ExperimentStatus.jsx:24` (buttons at `src/pages/ExperimentStatus.jsx:51`).

| Sub-action | Route | Handler |
|---|---|---|
| `list` | `GET /api/admin/experiments` | `listExperiments` |
| `get`, editor and status page | `GET /api/admin/experiments/:id` | `getExperiment` |
| `save`, no id | `POST /api/admin/experiments` | `createExperiment` |
| `save`, with id | `PUT /api/admin/experiments/:id` | `updateExperiment` |
| `set_status` | `PATCH /api/admin/experiments/:id/status` | `setExperimentStatus` |

Port:
- Auth: the cookie; a failure gets 401.
- No snapshot: the experiment points at an approved game (a database trigger enforces this). The client sends neither `game_title` nor `game_snapshot`.
- Validation on the server (a failure gets 400):
  - 1-3 windows; each closes after it opens; no overlap from join opening to session end (Q33); session end not before join close (default: join close + 60 min, Q9)
  - `decision_seconds` 5-3600
  - `learning_interactions` 1-5
  - `conversion` from 0.001 to 100 shekels per point, with at most 6 decimals (Q28)
  - `participant_cap` from 2 to 1000 (Q34)
  - a non-blank identifier label
- Atomicity: the experiment and its window rows are written in one transaction.
- Windows are matched by id. Before anyone has joined, a save may replace them freely, and they are numbered 0-2 by `join_opens_at`. After the first join, a window that has participants keeps its `window_index` and cannot be removed (409), though its times stay editable (Q6). A new window takes the lowest free index. The form sends each window's id with its times. Today it sorts the windows and sends them without ids (`src/components/lab/ExperimentForm.jsx:18`, `src/components/lab/ExperimentForm.jsx:21`).
- Status: saving never changes it. `setExperimentStatus` accepts `planned`, `active` or `closed`, as today; anything else gets 400. Gameplay settings freeze once a participant has joined; a later change gets 409 (Q6).
- Caps: the list has no silent 500 cap.

#### experimentOverview

Today:
- Compares `admin_password` with `!==`. A failure gets 403 'סיסמה שגויה'; a missing id gets 400 (`base44/functions/experimentOverview/entry.ts:8-13`). It never checks that the experiment exists.
- Reads at most 500 interactions and 500 participants (`base44/functions/experimentOverview/entry.ts:16-17`, `base44/functions/experimentOverview/entry.ts:22-24`).
  - Participants are counted as waiting, playing, done, and excluded with dropped in one bucket; `entering` appears only in the total (`base44/functions/experimentOverview/entry.ts:25-29`).
  - Interactions are counted by status (`base44/functions/experimentOverview/entry.ts:35-43`).
- Counts RateLimitEvent rows from the last 10 minutes for the whole app, not this experiment. A failed count reads as 0 (`base44/functions/experimentOverview/entry.ts:31-33`).
- Any error gets 500 (`base44/functions/experimentOverview/entry.ts:44-46`).

Caller: `src/pages/ExperimentStatus.jsx:17`, every 5 s. The 429 panel shows that count and a hint that many participants may share one IP (`src/pages/ExperimentStatus.jsx:57-62`).

Mapping: → `GET /api/admin/experiments/:id/status` (`experimentMonitor`). The page keeps its separate 5 s experiment read through `getExperiment` (see "adminExperiments" and "## Frontend: routes, screens and packages").

Port:
- Auth: the cookie; a failure gets 401. An unknown experiment gets 404.
- Runs the lazy sweep first, so the counts include due timeouts and drops.
- Counts come from `GROUP BY` queries with no cap. `entering` gets its own count. Excluded and dropped are counted separately, each split by reason code.
- The 429 counter is replaced (see "reportLoad").
- Response:
  - participant counts by status and reason
  - interaction counts by status
  - participants counted toward the cap (Q14), against `participant_cap`
  - the `entering` participants: identifier, join time, last call, and whether they have a quiz attempt, so the researcher can release one (Q23)
  - live participants (heartbeat in the last 30 s)
  - `swept_at`
  - each window with its state (upcoming, joining, session, ended) and its participant count
  - the interactions in progress: each side's identifier, own number and test flag (rule 8), last call, the phase and the turn holder

#### exportData

Today:
- Uses SDK 0.8.44 and a strict `req.json()`. Compares the password with `!==` and answers 403 on a mismatch (`base44/functions/exportData/entry.ts:1`, `base44/functions/exportData/entry.ts:8-12`).
- Reads all of the experiment's interactions, events and participants, with no limit or order (`base44/functions/exportData/entry.ts:16-20`).
- Builds three CSV strings in memory and returns them in one JSON body with counts (`base44/functions/exportData/entry.ts:22-31`).
- The browser adds the BOM and saves three files (`src/pages/ExperimentStatus.jsx:28`, `src/pages/ExperimentStatus.jsx:36-38`).

Caller: `src/pages/ExperimentStatus.jsx:34`, which reads the password from sessionStorage (`src/pages/ExperimentStatus.jsx:33`).

Mapping: → `GET /api/admin/experiments/:id/export/:file` (`exportCsv`), one file per request.

Port:
- Auth: the cookie; a failure gets 401.
- Runs the lazy sweep first.
- Queries rows in a fixed order and streams them as CSV, with the BOM added by the server and no row limit (see "Streaming" in "## CSV export").
- An unknown file name gets 404 `not_found`; an unknown experiment 404 `experiment_not_found`.
- `end_reason` comes from the interaction row, not from events.
- Columns and format: "## CSV export".

#### experimentPublic

Today:
- Takes `experiment_id` and an optional `participant_id`. A missing experiment id gets 400; an unknown one gets 404 (`base44/functions/experimentPublic/entry.ts:10-17`).
- Returns (`base44/functions/experimentPublic/entry.ts:19-51`):
  - experiment fields, including status and all windows;
  - the game, passed through `publicGame`;
  - a whitelisted copy of the caller's participant row, when that id belongs to this experiment.
- `publicGame` removes only the correct answers. The snapshot is the admin's copy of the game, so fields such as `status` and `review_note` reach participants (`base44/shared/gameLogic.ts:3-11`, `src/components/lab/gameHelpers.js:15`).
- Any error gets 500 (`base44/functions/experimentPublic/entry.ts:52-55`).
- The participant id from sessionStorage is the only credential (`src/pages/JoinExperiment.jsx:33-34`).

Caller: `src/pages/JoinExperiment.jsx:34`.

| Part | Route | Handler |
|---|---|---|
| Experiment and game | `GET /api/participant/experiments/:id` | `publicExperiment` |
| Caller's participant row | `GET /api/participant/session` | `participantSession` |

Port:
- `publicExperiment` needs no auth and returns only what the join screen needs:
  - title, game title and identifier label
  - status: `closed` (the closed screen) or open to joins (`planned` or `active`, Q15)
  - window state: open, next window, or over
  - whether the experiment is full (rule 16; Q14 decides who counts)

  It no longer returns the rest of the game or the raw windows. An unknown or malformed experiment id gets 404.
- `participantSession` needs the token. It returns:
  - where the participant is: instructions, quiz, lobby, game, done, excluded or dropped
  - the reason code; the client maps codes to texts (see "## Frontend: routes, screens and packages")
  - the payment, once done
  - the number of quiz attempts so far (0 or 1 while the participant is in instructions or quiz), so a reload keeps ' · ניסיון שני' (rule 10)
  - `completedInteractions` and `totalInteractions` (`learning_interactions` + 1), for the lobby's progress line
  - the experiment title and the game title
  - the identifier, masked by the server to its first and last two characters, or to its first character if it has 5 characters or fewer (Q7). The full identifier is not sent.
  - the game for the instructions and the quiz, as a whitelist: the title, both action lists, the payoffs, the instructions, `show_table`, and each question's text and options. Correct answers are not on the list (rule 10).
- `participantSession` writes the heartbeat for an `entering`, `waiting` or `playing` participant, never for a `done`, `excluded` or `dropped` one (see "Heartbeats" above). For a `waiting` caller it first applies rule 9, as the lobby does (see "lobbyJoin"), so a reload cannot revive a participant who was silent for 5 minutes. The instructions and quiz screens call it every 60 seconds, so an entering participant who is still reading keeps counting toward the cap (Q14).
- `participantSession` also replaces the extra lobbyJoin call that the join page made to fetch an exclusion reason (`src/pages/JoinExperiment.jsx:43-51`).

#### joinExperiment

Today:
- Trims the identifier but does not lowercase it. Missing fields get 400 'חסרים פרטים' (`base44/functions/joinExperiment/entry.ts:9-10`).
- Reads the experiment with no catch, so a bad id can surface as 500. An unknown experiment gets 404; a closed one gets 403 'הניסוי סגור להצטרפות' (`base44/functions/joinExperiment/entry.ts:12-14`). A planned experiment accepts joins.
- Checks the windows against the function's own clock (`base44/functions/joinExperiment/entry.ts:16-17`). Outside every window it answers 200 `{status: 'outside_window', nextWindow}` (`base44/functions/joinExperiment/entry.ts:18-25`).
- Checks for the identifier, then creates (`base44/functions/joinExperiment/entry.ts:27-34`):
  - an excluded or dropped participant gets 403 'השתתפותך בניסוי זה הסתיימה.';
  - anyone else gets 409 'השתתפת כבר בניסוי זה. אין אפשרות להשתתף פעם נוספת.';
  - nothing stops two concurrent joins from both creating a row.
- Creates the participant as `entering`. Returns the whole row, the experiment and the public game (`base44/functions/joinExperiment/entry.ts:36-55`).

Caller: `src/pages/JoinExperiment.jsx:69`. The page keeps the returned id in sessionStorage (`src/pages/JoinExperiment.jsx:74`).

Mapping: → `POST /api/participant/join` (`join`). The outside-window answer also becomes part of `publicExperiment`'s window state.

Port:
- Validation: the identifier is trimmed and lowercased (rule 12), then checked: not empty, at most 64 characters, no control or invisible characters, no space other than U+0020, no `;`. A failure gets 400 with code `identifier_invalid`. `participants_identifier_normalized` refuses the same values, and Q24 keeps this rule until the class's identifier type is decided. The experiment id must be a uuid.
- Pre-checks without locks: an unknown or closed experiment, a time outside every window, or an identifier that already exists is answered from plain reads, without the advisory lock, so a burst of repeated joins does not queue behind matching. The locked transaction checks everything again.
- Atomicity: one transaction under the experiment's advisory lock:
  1. reads `now`;
  2. checks the status: `closed` is refused, `planned` accepts joins (Q15);
  3. checks that a window is open at `now`, and records it as the participant's window;
  4. counts the participants who count toward the cap (Q14) against `participant_cap` (rule 16);
  5. inserts the participant.

  The unique constraint makes a duplicate impossible.
- Join runs no sweep of its own. While a class plays, the other participants' lobby and state calls sweep the experiment about every 15 s.
- Status codes: all 409, with a Hebrew `error` and one of these values in `code`:
  - `already_joined`: the identifier exists in this experiment, whatever that participant's status. One code for all of them, so typing someone else's identifier does not reveal whether they finished or were excluded. A participant who lost their token before answering the quiz can be released by the researcher (Q23).
  - `full`: the join page shows the rule 16 message
  - `outside_window`: sent with the next window
  - `closed`
- Response: the participant token (see "Auth") and the same payload as `participantSession`, not the whole row.
- `releaseParticipant` (admin route, Q23) takes `{identifier}`, normalised the same way. Under the experiment's advisory lock it deletes that participant only if they are still `entering` and have no quiz attempt, so the identifier can join again. Anyone else gets 409: attempts and events are append-only, and rule 12 keeps one participant per identifier.

#### submitQuiz

Today:
- Takes `participant_id` and `answers` with a strict `req.json()`. Answers 400 or 404 on bad input (`base44/functions/submitQuiz/entry.ts:6-15`). It checks only that `answers` is an array, not that it holds one answer per question (`base44/functions/submitQuiz/entry.ts:9`, `base44/functions/submitQuiz/entry.ts:20`).
- Grades against the experiment's snapshot with `every(q.correct === answers[i])`. An empty question list passes (`base44/functions/submitQuiz/entry.ts:16-22`).
- Writes attempts, results and status without checking the current status (`base44/functions/submitQuiz/entry.ts:24-31`):
  - a pass sets `waiting`;
  - a second failure sets `excluded` with `quiz_failed`;
  - anything else sets `entering`.

  So a participant in any status, excluded or playing included, can resubmit and become `waiting`.
- Returns `{passed, attempt, maxAttempts: 2, excluded}` (`base44/functions/submitQuiz/entry.ts:33-38`).

Caller: `src/pages/JoinExperiment.jsx:84`.

Mapping: → `POST /api/participant/quiz` (`submitQuiz`).

Port:
- Auth: the token, not an id in the body.
- Atomicity: one transaction locks the participant row.
  - Only an `entering` participant with fewer than two attempts may submit; anyone else gets 409.
  - The attempt row (unique per attempt number), the status change and the heartbeat are written together.
- Validation: one option index per question, each in range, or 400. `src/engine/quiz.ts` grades; correct answers stay on the server (rule 10).
- Response: `{passed, attempt, excluded}`.

#### lobbyJoin

Today:
- Takes `participant_id`. A missing one gets 400 with an English message; an unknown one gets 404 (`base44/functions/lobbyJoin/entry.ts:58-68`).
- What it answers, by the participant's status:
  - Excluded or dropped: `{status: 'excluded', reason}`, with Hebrew text taken from `excluded_reason` or the last disconnect event (`base44/functions/lobbyJoin/entry.ts:15-35`, `base44/functions/lobbyJoin/entry.ts:70-76`).
  - Done: the payment (`base44/functions/lobbyJoin/entry.ts:77-83`).
  - Playing: its active interaction (`base44/functions/lobbyJoin/entry.ts:94-104`). With no live interaction, the participant stays `playing` until the row is 30 s old (`STUCK_MS`, counted from `updated_date`), then goes back to `waiting` (`base44/functions/lobbyJoin/entry.ts:105-110`).
- Payment fallback: for a participant who has finished every interaction, it draws the payment here, from at most 200 completed interactions of the experiment and with the live `experiment.conversion` (`base44/functions/lobbyJoin/entry.ts:37-52`, `base44/functions/lobbyJoin/entry.ts:112-119`).
- Heartbeat: writes `waiting` and `last_seen_at` when the status is not `waiting` or the last write is over 15 s old. It does not check the stored status first (`base44/functions/lobbyJoin/entry.ts:121-126`). Two bugs follow:
  - an `entering` participant who never passed the quiz enters the pool;
  - a participant matched since the read goes back to `waiting`.
- It never checks the experiment's status or windows (`base44/functions/lobbyJoin/entry.ts:54-150`).
- Runs `runMatch`, then answers `matched`, or `waiting` with the pool size (`base44/functions/lobbyJoin/entry.ts:128-146`). Any error gets 500 with the error's message, or 'שגיאה בשידוך' when it has none (`base44/functions/lobbyJoin/entry.ts:147-149`).

Callers:
- `src/components/lab/ParticipantLobby.jsx:17`, every 10 s (`src/components/lab/ParticipantLobby.jsx:4`, `src/components/lab/ParticipantLobby.jsx:41`).
- `src/pages/JoinExperiment.jsx:46`, only to read an exclusion reason.

| Part | Route | Handler |
|---|---|---|
| Heartbeat and matching | `POST /api/participant/lobby` | `lobby` |
| Exclusion reason, payment | `GET /api/participant/session`, also in the lobby reply | `participantSession`, `lobby` |

Port:
- Auth: the token.
- Runs the lazy sweep first, as every lobby request does (see "The sweep"). The claim is one statement, and the sweep takes the advisory lock only when the claim wins, at most once every 15 s per experiment.
- Then a check without locks: read the caller's status. A caller who is not `waiting` gets their status back (below) with no transaction of its own. A `waiting` caller whose heartbeat is under 1 s old gets `{status: "waiting", completedInteractions, totalInteractions}` with no matching attempt, so a client that polls too fast, or a script, cannot keep the experiment's advisory lock busy.
- Only a `waiting` participant gets a heartbeat or a match. The others get:
  - `playing`: its interaction id
  - `done`: the status and the payment
  - `excluded`, `dropped`: the status and the reason code
  - `entering`: 409, because no attempt has passed (rule 10)
- Rule 9 for the caller: the sweep may have skipped this request under its 15 s throttle, so the handler checks the caller before the heartbeat. A `waiting` caller is dropped as `left_while_waiting` when either holds:
  - their heartbeat is over 5 minutes old, or, while it is cleared, their last interaction ended over 5 minutes ago;
  - their own window's session has ended (Q9).
- The heartbeat is written under the experiment's advisory lock and the caller's row lock, and only for a `waiting` caller, so it can never undo a match. Matching is in `server/matching.ts` (see "Transactions and locking").
- No stuck-claim path: the claim and the interaction insert commit together.
- No payment fallback: the transaction that completes the last interaction draws the payment (rule 11).
- No 50-row cap: the pool is read in SQL.
- Response: `{status, interactionId?, reason?, payment?, pooled?, completedInteractions, totalInteractions}`, with reason codes. `matched` and `playing` merge into one `playing` status; the lobby screen already treats them alike (`src/components/lab/ParticipantLobby.jsx:26`).

#### gameState

Today:
- Takes `interaction_id` and `participant_id`. Answers 400, 404 or 403 on bad input (`base44/functions/gameState/entry.ts:9-23`).
- Patches rows that have no phase, and finds or creates the RoundSignal (`base44/functions/gameState/entry.ts:25-27`).
- On first view, stamps the start of the player's initial window with a guarded write that bumps `state_version` (`base44/functions/gameState/entry.ts:32-37`). A partner's initial choice written at the same moment then loses its write (`base44/functions/gameAction/entry.ts:90-91`).
- `advance` applies at most one due transition (`base44/functions/gameState/entry.ts:39`).
- Refreshes the heartbeat only when it is over 20 s old. Then stamps the turn owner's seen time with a plain update (`base44/functions/gameState/entry.ts:43-48`).
- Records a 429 as a RateLimitEvent and answers 429 (`base44/functions/gameState/entry.ts:50-55`).

Caller: `src/components/lab/ParticipantGame.jsx:76`. It runs:
- on mount and every 10 s (`src/components/lab/ParticipantGame.jsx:95-96`);
- when the RoundSignal version changes (`src/components/lab/ParticipantGame.jsx:112-119`);
- on each realtime signal (`src/components/lab/ParticipantGame.jsx:137-140`).

Mapping: → `POST /api/participant/state` (`gameState`).

Port:
- Auth: the token. The server reads the interaction from `participants.last_interaction_id`, so the client sends no ids.
- Runs the lazy sweep first. Then one `changeInteraction` call, in this order:
  1. applies every due transition, in time order, judged on the stored heartbeat;
  2. writes the heartbeat: `pN_last_seen_at` and `participants.last_seen_at` (`db/migrations/0003_participants.sql:31-32`);
  3. stamps `seen_at` for any decision this reply shows (rule 3).

  If the interaction ends in this call, the participant's heartbeat stays cleared (see "Interaction state machine").
- Every state call on a live interaction is a heartbeat (rule 7); there is no 20 s throttle. A call that finds the interaction already ended writes none (Q21).
- No RoundSignal, no patching of old rows, no 429 bookkeeping.
- Response (`GameReply` in `src/lib/api-types.ts`):
  - the participant's view, from `src/engine/view.ts`: whose turn it is and the deadline to count down (rule 13); while the player waits, the other player's deadline (Q16)
  - its `version`
  - `serverNow`, for the countdown (rule 13): the transaction's `now`, the same time the view was built with
  - the caller's progress, as the lobby sends it: status and reason, completed and total interactions, and once done the payment with the paid interaction's own number and test flag (rule 11)
- A cancelled interaction's view carries its end reason (`endReason`). The view cannot tell which player left, because the interaction row is the same for both, so the response, like every action response, also carries the caller's own `status` and reason from `participants`. The partner then sees the message rule 7 requires (text: Q17), and a player who was dropped or excluded gets the excluded screen.
- For an interaction that has already ended, the route returns its final view and writes nothing, not even the heartbeat (see "Interaction state machine").

#### gameAction

Today:
- Makes the same 400, 404 and 403 checks (`base44/functions/gameAction/entry.ts:14-26`). Patches the row and resolves the signal (`base44/functions/gameAction/entry.ts:28-30`), then applies a due transition first (`base44/functions/gameAction/entry.ts:34`).
- An interaction that has ended gets 200 with its state and no error (`base44/functions/gameAction/entry.ts:35`).
- Initial phase:
  - An invalid action gets 400 (`base44/functions/gameAction/entry.ts:43-49`).
  - A second choice gets 409 'הבחירה הראשונית כבר נקבעה ואינה ניתנת לשינוי' and writes no event (`base44/functions/gameAction/entry.ts:55-60`).
  - The choice is the only action that writes the heartbeat (`base44/functions/gameAction/entry.ts:66`).
  - In reactive mode the second choice also opens the turn phase and draws the first mover with `Math.random()`, in the same guarded write (`base44/functions/gameAction/entry.ts:62-88`).
  - If that write loses, the handler reloads and the click is lost with no error (`base44/functions/gameAction/entry.ts:90-91`).
  - One-shot mode completes once both players have chosen (`base44/functions/gameAction/entry.ts:93-96`).
- Turn phase:
  - Not your turn gets 409 'לא תורך כרגע' (`base44/functions/gameAction/entry.ts:101-103`).
  - `keep`, a missing action, or the current action counts as keep; anything else is a change (`base44/functions/gameAction/entry.ts:107-123`).
  - A lost write also reloads silently here (`base44/functions/gameAction/entry.ts:111`, `base44/functions/gameAction/entry.ts:122`).
  - The request carries no version. `seen_at` falls back to now when the turn was never stamped (`base44/functions/gameAction/entry.ts:104-105`).
- Every reply stamps the owner's seen time but writes no heartbeat (`base44/functions/gameAction/entry.ts:33`). A 429 is recorded and returned (`base44/functions/gameAction/entry.ts:127-132`).

Caller: `src/components/lab/ParticipantGame.jsx:163`.

| Sub-action | Route and body | Handler |
|---|---|---|
| Initial choice | `POST /api/participant/action {interactionId, kind: 'initial', actionIndex, chance}` | `gameAction` |
| Change | `POST /api/participant/action {interactionId, kind: 'change', actionIndex, version}` | `gameAction` |
| Keep | `POST /api/participant/action {interactionId, kind: 'keep', version}` | `gameAction` |

Port:
- Auth: the token. The interaction is the participant's current one.
- `interactionId` names the interaction the click was made on (stage 4). A click from an earlier interaction's screen, sent after the next match, gets 409 `ended` and is never applied to the new interaction; the call still counts as a state call on the current one, whose view the reply carries. `version` alone cannot tell the two interactions apart, because both start at version 0.
- Atomicity: one `changeInteraction` call does four things in order: apply due transitions, write the heartbeat, apply the action, stamp seen for the caller's next decision. It returns the new state with the caller's own participant `status` and reason, as the state route does, because an action can be the first call to find the caller excluded or dropped.
- Every action on a live interaction is a heartbeat (rule 7). An action that finds the interaction already ended gets 409 and writes nothing, not even the heartbeat, like the state route (Q21).
- `kind` is explicit, so a missing action is never treated as a keep. The client sends `keep` for a click on the current action (see "## Frontend: routes, screens and packages"), because the ported screen shows that action as a button (`src/components/lab/ParticipantGame.jsx:232-238`). A `change` naming the current action is still treated as a keep, as today (`base44/functions/gameAction/entry.ts:107`).
- Status codes:
  - 400: a bad body or action index, including an initial choice whose `chance` is missing or other than 1 or 2. The server never fills in a missing `chance` from the row, which would let a click made on the first chance count as the second chance's choice.
  - 409, with the current state, when:
    - the initial choice was already made (rule 4; no event is written);
    - it is not the caller's turn;
    - `version` is stale;
    - the chance an initial choice answers is no longer open (`stale_chance`);
    - the decision has not been shown to the caller yet;
    - the interaction has ended.
- A late action is not applied: the timeout is applied first (Q11).
- No RoundSignal, no 429 bookkeeping.

#### closeStaleInteractions

Today:
- Requires a signed-in Base44 user with role `admin`; anyone else gets 401 or 403 (`base44/functions/closeStaleInteractions/entry.ts:9-11`).
- Advances at most 200 in-progress interactions across all experiments, one after another (`base44/functions/closeStaleInteractions/entry.ts:15-24`).
- Reads at most 500 waiting participants (`base44/functions/closeStaleInteractions/entry.ts:28`) and drops (`base44/functions/closeStaleInteractions/entry.ts:4`, `base44/functions/closeStaleInteractions/entry.ts:31-49`):
  - anyone silent for 5 minutes, using the row's own dates when it has no heartbeat;
  - anyone still waiting after the experiment's last window has closed.
- Sets all of them to `dropped` with `excluded_reason: 'left_while_waiting'`, in one update by id with no status check (`base44/functions/closeStaleInteractions/entry.ts:50-55`).
- Returns counts. Any error aborts the rest of the run (`base44/functions/closeStaleInteractions/entry.ts:57-60`).

Caller: only the workflow (`base44/workflows/CloseStaleInteractions.jsonc:14`).

| Part | Port |
|---|---|
| Interaction pass | `server/sweep.ts`, step 1 |
| Waiting drop | `server/sweep.ts`, step 2 |
| Scheduled entry | `GET /api/sweep` (`cronSweep`) |

Port:
- Auth: the route needs `Authorization: Bearer CRON_SECRET`. The lazy sweep needs no caller identity.
- Scope: each `sweepExperiment` call covers one experiment, claimed through `swept_at`; `GET /api/sweep` calls it for every experiment with in-progress interactions or waiting participants (see "The cron route"). No 200 or 500 caps.
- Atomicity:
  - Each interaction gets its own `changeInteraction` transaction. A failure is logged and the sweep moves on.
  - The waiting drop is one guarded update under the advisory lock.
- Rule 9 uses `session_ends_at` of the participant's own window (Q9) and writes `drop_reason`, not `excluded_reason` (Q5).
- Details: "The sweep".

#### CloseStaleInteractions workflow

- Calls `closeStaleInteractions` with empty args (`base44/workflows/CloseStaleInteractions.jsonc:14-15`) every 5 minutes, on Jerusalem time (`base44/workflows/CloseStaleInteractions.jsonc:33-35`). Its description mentions only open interactions (`base44/workflows/CloseStaleInteractions.jsonc:26`).
- Whether the scheduled call passed the function's admin check is unknown from the export.
- Port: a `crons` entry in `vercel.json` for `/api/sweep`, daily on Hobby and every minute on Pro. Vercel sends `CRON_SECRET` as the bearer token. Correctness does not depend on the cron.

#### reportLoad

Today:
- Checks that the caller belongs to the interaction, keeps at most one report per participant per minute, and writes a RateLimitEvent (`base44/functions/reportLoad/entry.ts:6`, `base44/functions/reportLoad/entry.ts:14-37`).

Caller: `src/components/lab/ParticipantGame.jsx:38`, through `reportRateLimit` (`src/components/lab/ParticipantGame.jsx:33-39`). That helper runs on a 429 at `src/components/lab/ParticipantGame.jsx:87`, `src/components/lab/ParticipantGame.jsx:129` and `src/components/lab/ParticipantGame.jsx:172`.

Port: dropped, together with the RateLimitEvent entity. The port does not run under Base44's per-minute limits, so the 429s it counted do not happen. The monitor shows these instead:
- participants counted toward the cap (Q14), against `participant_cap`;
- live participants (heartbeat in the last 30 s);
- `swept_at`, the experiment's last sweep;
- for errors, the handlers' log lines, which Vercel keeps in its function logs.

### Shared modules

In each table, "Lines" refers to the file named in the heading. "Base44 plumbing" marks code that exists only to work around Base44 (no transactions, rate limits, the RoundSignal realtime nudge); none of it is ported. "Reducer" means `reduce` in `src/engine/interaction.ts` (see [The engine](#the-engine)): it takes the row, an input, `now`, a random source and the game, and returns the new row, its events and each player's outcome.

#### base44/shared/roundLogic.ts

| Symbol | Lines | What it does | Port |
|---|---|---|---|
| `TURN_ACK_TIMEOUT_MS` | 9 | 45 s for a turn its owner never fetched | `src/engine/constants.ts`: 45 s for any unseen decision (rule 7, Q12) |
| `OWNER_STALE_MS` | 10 | 40 s heartbeat age, checked only after the deadline | `src/engine/constants.ts`: 40 s while a seen decision is pending (rule 7, Q2) |
| `INITIAL_STALE_MS` | 11 | 45 s heartbeat age, initial phase | Dropped: 40 s in both phases (Q2) |
| `HEARTBEAT_MS` | 12 | 20 s heartbeat write throttle | Dropped: every state or action call on a live interaction writes the heartbeat (rule 7); none after the end (Q21) |
| `nowIso` | 14-16 | Time as ISO text | Dropped: `now` comes from the database |
| `actionOf`, `participantOf` | 18-24 | Role accessors | `SIDE` in `src/engine/state.ts` |
| `lastSeenFor` | 26-30 | A player's heartbeat | `limitsOf` in `src/engine/interaction.ts`, from `pN_last_seen_at` and `pN_seen_at` |
| `initialWindowMs` | 35-37 | Decision time, 30 s default | `src/engine/interaction.ts`, no default |
| `initialStartFor` | 39-43 | Start of the initial window | Replaced by `pN_seen_at` |
| `initialWindowStart` | 47-49 | Start, or `started_at` if never seen | Dropped: no deadline before seen (rule 3, Q1) |
| `initialChanceFor` | 51-54 | Chance 1 or 2 | Replaced by `pN_initial_chance` |
| `initialDeadlineFor` | 56-60 | Initial deadline | Replaced by `pN_deadline` |
| `bothChosen` | 62-65 | Both initial actions set | `chooseInitial` in `src/engine/interaction.ts` |
| `otherRole` (internal) | 67-69 | The other role | `otherRole` in `src/engine/state.ts` |
| `RETRY_ATTEMPTS`, `RETRY_DELAY_MS` (internal) | 71-72 | 3 tries; waits 250 ms, then 500 ms | Dropped, Base44 plumbing |
| `isRateLimited` | 74-77 | Detects a 429 | Dropped, Base44 plumbing |
| `writeWithRetry` (internal) | 81-101 | Retries a write, then throws 429 or 500. A retried guarded update that had landed reads as a lost race | Dropped, Base44 plumbing: a failed transaction rolls back and returns 500 |
| `recordRateLimit` | 104-110 | Writes a RateLimitEvent | Dropped, Base44 plumbing |
| `resolveSignalId` | 114-128 | Finds or creates the RoundSignal | Dropped, Base44 plumbing |
| `bumpSignal` (internal) | 134-144 | Bumps the RoundSignal version; swallows failures (lines 139-143) | Dropped, Base44 plumbing: clients poll `version` |
| `transition` (internal) | 148-176 | Guarded `updateMany`, then events, then the signal | `changeInteraction` in `server/interactions.ts` |
| `applyState` | 178-180 | Transition without events | Absorbed into `changeInteraction` |
| `markOwnerSeen` | 188-204 | Plain update of the owner's seen time and deadline; swallows failures (lines 196-203) | `markSeen` in the reducer, from the `seen` input, for every pending decision, under the row lock (rule 3) |
| `ensureLiveState` | 208-229 | Gives phase-less rows a live state. Only the dead actors create such rows (`base44/actors/Lobby/entry.ts:117-130`) | Dropped, Base44 plumbing: rows are created complete |
| `applyStep` | 231-233 | Alias of `transition` | `changeInteraction` |
| `dropOut` | 235-254 | Cancels, writes `disconnect`, then best-effort participant writes. The reason stays in the event; the dropped row gets none (lines 248, 251) | `endCancelled` in the reducer; its outcomes give each player's `drop_reason` or return, written in the same transaction (rule 7, Q20) |
| `completeRound` | 256-303 | Completes, writes `end`, updates participants, draws payment with the interaction's copy of the conversion (line 289) | `complete` in the reducer; its outcomes and, for a player's last interaction, `drawPayment` are written in the same transaction, the payment floored at 0 (rule 11, Q13) |
| `keepTurn` | 310-326 | The end rule | `decideTurn` and `passOrComplete` in the reducer (rule 1) |
| `changeAction` | 328-340 | Change and pass the turn | `decideTurn` and `passTurn` in the reducer (rule 1) |
| `turnPhaseStart` | 344-361 | Opens the turn phase | `chooseInitial` in the reducer; the first mover's seen stamp comes from the `seen` input |
| `turnPhaseEvent` | 363-365 | `phase` event with the draw | `chooseInitial` in the reducer; the event also carries `current_turn` (rule 1) |
| `advance` | 369-480 | Applies one due transition, a dropout before a timeout (lines 367-368) | `applyDue` in the reducer, looping in time order; the recovery branch (376-387) is dropped |
| `stateFor` | 482-523 | A player's view | `playerView` in `src/engine/view.ts`, plus `serverNow`, `version` and `endReason` (see [The engine](#the-engine)) |

#### base44/shared/gameLogic.ts

| Symbol | Lines | What it does | Port |
|---|---|---|---|
| `publicGame` | 3-11 | Strips `correct` from questions; every other snapshot field, admin ones included, passes through | `playerView` in `src/engine/view.ts` carries only the play screen's fields; the instructions and questions screen gets its own whitelist, `readSession` in `server/participants.ts` (stage 3, rule 10) |
| `getPayoff` | 13-17 | Payoff of an action pair, 0/0 if missing | `payoffOf` in `src/engine/game.ts`; a missing cell throws instead of paying 0, because validation requires every cell before approval |
| `getParticipantPayoff` | 19-24 | A participant's payoff | `drawPayment` in `src/engine/payment.ts` reads the participant's own `final_payoffN` |
| `calculatePayment` | 26-41 | 80/20 draw with `Math.random()`, rounded to 2 decimals, with no floor, so it can be negative (line 40) | `drawPayment` in `src/engine/payment.ts`, with injected randomness, exact rounding and a floor at 0 (rule 11, Q13, Q31, Q32) |
| `isInWindow` | 43-49 | Index of the open window, in array order, bounds included; defaults to `new Date()` | `windowsAt` in `src/engine/participant.ts` (stage 3): the window open at `now`, which is passed in, bounds included |
| `getNextWindow` | 51-57 | Next window, in array order | `windowsAt` in `src/engine/participant.ts` (stage 3): the earliest window that opens after `now` |
| `csvEscape` | 59-66 | CSV quoting | `server/export` ("## CSV export") |
| `blank` (internal) | 68-70 | Null to empty cell | `server/export` |
| `actionLabel` (internal) | 73-78 | Action name for a participant | `server/export` |
| `endReasonFor` (internal) | 82-89 | End reason derived from events | Dropped: `interactions.end_reason` |
| `buildSummaryCsv` | 91-125 | Interactions CSV | `server/export` |
| `buildEventsCsv` | 127-153 | Events CSV | `server/export` |
| `buildParticipantsCsv` | 155-184 | Participants CSV | `server/export` |

- `calculatePayment` picks the test interaction by the interaction-level `is_test` (`base44/shared/gameLogic.ts:27`).
- It gets two different conversions. `completeRound` passes the interaction's copy, which falls back to 0.1 at match time (`base44/shared/roundLogic.ts:289`, `base44/shared/matchmaking.ts:102`). lobbyJoin's fallback passes the live experiment value (`base44/functions/lobbyJoin/entry.ts:45`).
- The port uses the participant's own test flag and `experiments.conversion`.

#### base44/shared/matchmaking.ts

| Symbol | Lines | What it does | Port |
|---|---|---|---|
| `HEARTBEAT_MS` | 10 | 15 s lobby heartbeat throttle; the comment at lines 6-9 says about 20 s | Dropped: a waiting caller's lobby call writes the heartbeat; only a call within 1 s of the last skips it (see "lobbyJoin") |
| `LIVE_WINDOW_MS` | 11 | 30 s liveness | `src/engine/constants.ts` (rule 8) |
| `STUCK_MS` | 12 | 30 s before a stuck claim is freed | Dropped: the claim and the insert are atomic |
| `MAX_POOL` | 13 | Reads 50 waiting rows | Dropped: SQL reads the whole live pool |
| `isLive` | 15-19 | Heartbeat within 30 s | `isLive` in `src/engine/matching.ts`, 30 s included (Q25); `server/matching.ts` may read the pool with the same condition in SQL |
| `claim` (internal) | 21-26 | Guarded `updateMany`, waiting to playing; any error counts as a lost race (line 25) | Dropped: advisory lock and row locks |
| `release` (internal) | 28-33 | Undoes a claim; errors are swallowed (line 32) | Dropped: rollback |
| `pickPartner` (internal) | 35-48 | Same stage first, one-sided last-partner check, oldest heartbeat | `pickPartner` in `src/engine/matching.ts`: uniform random; a repeat pair, by either side's last partner, only when no other live candidate is left; no stage preference (rule 8, Q3, Q30) |
| `runMatch` | 50-156 | Reads the pool, claims, creates the interaction, the signal, the start event and the links | `server/matching.ts`: one transaction under the advisory lock; reads the live pool and inserts what `matchParticipant` in `src/engine/matching.ts` returns: the partner (`pickPartner`), roles drawn with the injected random source, and the row and `start` event that `startInteraction` builds, with each side's interaction number and test flag and both decisions opened at `now` (rule 8) |

#### base44/shared/adminAuth.ts

| Symbol | Lines | What it does | Port |
|---|---|---|---|
| `isAdmin` | 5-15 | Compares `body.admin_password`; returns early on a length mismatch (line 9) | `server/auth`: cookie check on every admin route; the password is compared once, at login, in constant time |
| `forbidden` | 17-19 | 403 'סיסמת מנהל שגויה' | 401 helper in `server/auth` |
| `pickFields` | 21-27 | Field whitelist; `null` values pass (line 24) | Dropped: each handler validates its own body |

- The module reads the password through `secrets` from `base44:runtime` (line 3). The port reads environment variables.
- Only adminGames and adminExperiments import the module (`base44/functions/adminGames/entry.ts:2`, `base44/functions/adminExperiments/entry.ts:2`).

### The engine

Stage 1 ported the game rules to `src/engine`, imported through `src/engine/index.ts`. It is pure TypeScript: no I/O, no clock and no `Math.random`, which ESLint enforces for the folder. The caller passes `now`, read once per transaction from the database, and a random source: a function that returns a number from 0 up to but not including 1. The handlers of stages 3 and 4 call the engine and write what it returns.

| File | What it holds | Ported from |
|---|---|---|
| `types.ts` | `InteractionRow` and `EventRow`, one field per column of `interactions` and `events` (`db/migrations/0004_interactions.sql`), typed as the `Db` returns them; `GameRules` | the entities |
| `constants.ts` | the 45 s, 40 s, 30 s and 5 min limits, the 80% share, and the value ranges of the schema, the reference editor and Q28 | `base44/shared/roundLogic.ts:9-12`, `base44/shared/matchmaking.ts:11` |
| `state.ts` | `InteractionState`, the row without its generated columns and `updated_at`, and `MUTABLE_COLUMNS`, the columns the reducer may change | `base44/shared/roundLogic.ts:18-30` |
| `interaction.ts` | `reduce`, the reducer, and `nextLimit`, the moment an interaction would next change by itself | `base44/shared/roundLogic.ts:188-480`, `base44/functions/gameAction/entry.ts:40-124` |
| `view.ts` | `playerView`, what one participant may see | `base44/shared/roundLogic.ts:482-523` |
| `game.ts` | `payoffOf`, `payoffTable` from each player's point of view, and `maxPayout` | `base44/shared/gameLogic.ts:13-24`, `src/components/lab/PayoffTable.jsx:4-6` |
| `validation.ts` | `validateGame`, with field-level errors | `src/components/lab/gameHelpers.js:3-15` |
| `matching.ts` | `isLive`, `partnerCandidates` (the live candidates, which the lobby checks before it takes the experiment's lock; stage 3), `pickPartner`, `matchParticipant` and `startInteraction` (T1) | `base44/shared/matchmaking.ts:15-19`, `:35-48`, `:77-140` |
| `participant.ts` | stage 3: `normalizeIdentifier` and `stripDirectionMarks` (rule 12, Q24), `gradeQuiz` and `quizOutcome` (rule 10, Q18), `windowsAt` (Q15, Q33), `leftWhileWaiting` (rule 9, Q21), `countsTowardCap` and `isFull` (rule 16, Q14) | `base44/functions/joinExperiment/entry.ts:9`, `base44/functions/submitQuiz/entry.ts:19-22`, `base44/shared/gameLogic.ts:43-57`, `base44/functions/closeStaleInteractions/entry.ts:35-41` |
| `payment.ts` | `drawPayment` | `base44/shared/gameLogic.ts:19-41` |
| `decimal.ts` | exact decimal arithmetic for points and shekels (Q31) | `base44/shared/gameLogic.ts:40` |
| `random.ts` | draws from the injected source | none |

Stage 3 put what the entry routes decide in one file, `participant.ts`, instead of the `windows.ts` and `quiz.ts` planned here.

#### The reducer

`reduce(state, input, now, rng, game)` returns `{ state, events, error, outcomes }`.

| Input | Sent when |
|---|---|
| `initial` | a player makes their initial choice (rule 4); carries the `chance` the client acted on (see "Stale-action protection") |
| `change`, `keep` | the turn holder decides; carries the `version` the client acted on (see "Stale-action protection") |
| `seen` | a response is about to show the player a pending decision; the first one stamps `pN_seen_at` and `pN_deadline` (rule 3) |
| `heartbeat` | the player makes a state or action call (rule 7) |
| `clock` | the interaction must be brought up to date without a player, as by the sweep |

- Every call first applies each limit that has passed by `now`, earliest first, then the input. So a late action meets the state its timing allows, and a heartbeat cannot undo a dropout that was already due.
- The handlers compose the inputs inside one transaction: a state call is `heartbeat`, then `seen`; an action call is `heartbeat`, the action, then `seen` for the decision the reply shows next. A refused action still gets its `seen`, so the 409 reply shows the current decision with its deadline.
- `state` is the row to write: stage 4 updates the columns in `MUTABLE_COLUMNS`. A match's row comes from `startInteraction` and is inserted whole. The database generates `pair_id`, `interaction_number` and `is_test`.
- `events` are rows of `events` as they are inserted, numbered on from `event_seq`. Only `id` is left to the database.
- `error` names a refused input: `initial_already_chosen`, `not_your_turn`, `stale_version`, `stale_chance`, `not_seen` and `ended` get 409, and `invalid_action` gets 400 (`ACTION_ERROR_STATUS`). A refused input writes no event of its own (rule 4), but the result keeps the due transitions applied before it.
- `outcomes` is set when the call ended the interaction. For each player it says `completed` (with `last` when it was their test interaction, so the payment is drawn now), `returned` to the pool uncounted, `dropped` with a reason, or `excluded`. Stage 4 updates both participants from it in the same transaction.
- `tests/engine-schema.test.ts` writes the rows and events of several scenarios through the schema, on PGlite and on Postgres 18, and reads them back unchanged.

#### The view

`playerView(state, role, game, now)` is built after the response's `seen` stamp.
- It never holds the other player's initial choice before both have chosen (rule 1). From the reveal on, it holds both current actions and `points.mine` and `points.other`, each player's current points, which become the final points at the end (Q19).
- It holds whose turn it is, the viewer's pending decision with its deadline, the `countdown` (Q16), `serverNow` for the countdown (rule 13), `version`, `endReason` for the remaining player's notice (Q17), and the viewer's own interaction number and test flag (rule 8).
- `actions.mine` and `actions.other` are the two lists of labels. `payoffTable` is the full table from the viewer's side, always: spec section 8 puts it on the game screen, and `show_table` only adds it to the instructions page (spec section 3), as the editor's label says. Stage 1 hid it with `show_table`; stage 4 corrected that.
- It holds no participant id, and nothing says which player left: the interaction row is the same for both, so every state and action response adds the caller's own participant status (see "gameState" and "gameAction").
- `version` goes up with every transition and seen stamp, so before the reveal it can tell a client that the other player has seen the decision or chosen, never which action. Rule 1 hides only the choice.

#### Differences from the reference

Every place where the engine behaves differently from `base44/shared`, from the parts of `base44/functions/gameAction/entry.ts` it absorbs, or from the payoff and validation helpers in `src/components/lab`. Where a numbered rule is involved, "## Where the reference contradicts the rules" has the details.

| Reference | Engine | Why |
|---|---|---|
| An unseen initial decision has a deadline counted from `started_at` (`base44/shared/roundLogic.ts:45-49`, `:391-394`) | No deadline until a response shows it; a player who has not received it 45 s after it opened is dropped as `turn_not_seen` | Rule 3, Q1, Q12 |
| A second chance starts when someone notices the expiry (`base44/shared/roundLogic.ts:406`) | It opens at the missed deadline, and its clock starts when a response shows it | Rules 3 and 6 |
| Staleness is checked only after a deadline: 45 s in the initial phase, 40 s in turns (`base44/shared/roundLogic.ts:397`, `:458-462`) | 40 s without a heartbeat while a seen decision is pending, in both phases, deadline or not, and while a second chance has not been shown yet | Rule 7, Q2, Q27 |
| One transition per call (`base44/shared/roundLogic.ts:369-480`) | Every limit passed by `now`, earliest first | "Time and version" |
| Timeout events already carry the deadline (`base44/shared/roundLogic.ts:411`, `:438`, `:468`), but `disconnect`, the `phase` or `end` event after a turn timeout, the start of the next turn or of a second chance, and `ended_at` carry the time of detection (`base44/shared/roundLogic.ts:247`, `:321`, `:270`, `:318`, `:406`, `:241`, `:267`, `:427`) | All of them carry the moment the limit passed; `recorded_at` keeps the time of detection | Decided without asking |
| Two silent players: role 1 is dropped and the other returned (`base44/shared/roundLogic.ts:397-398`) | The other player's limits that passed by `now` apply as they would have in play, each with its own event and outcome; `end_reason` comes from the limit that ended the interaction | Q20, Q27 |
| Two expiries found at once: only the exclusion is recorded (`base44/shared/roundLogic.ts:400`, `:419-449`) | Both get their event; the other player's first deadline is recorded as `timeout_second_chance` and opens nothing | Rule 6, Q27 |
| Limits pass once exceeded (`base44/shared/roundLogic.ts:393`, `:455`, `:459`) | The same for every limit, to the millisecond: an action at exactly its deadline counts | Q11, Q25 |
| At one moment, a dropout before a timeout (`base44/shared/roundLogic.ts:367-368`) | The same, then role 1 before role 2 | Q26 |
| A click on a decision no response has shown is accepted, with `seen_at` = now and `decision_ms` = 0 (`base44/functions/gameAction/entry.ts:104-105`) | Refused with 409 `not_seen` | Rule 3 |
| A turn action applies to whatever turn is current (`base44/functions/gameAction/entry.ts:100-124`) | It carries `version`; a stale one gets 409 `stale_version` | "Stale-action protection" |
| An initial choice applies to whichever chance is open, so after the deadline a click made on the first chance becomes the second chance's choice (`base44/functions/gameAction/entry.ts:34`, `:62`) | It carries `chance`; a click for a chance that is no longer open gets 409 `stale_chance` | "Stale-action protection" |
| A repeated initial choice gets 400 when its body is invalid, and after the reveal it becomes a turn action (`base44/functions/gameAction/entry.ts:43-60`, `:100-124`) | 409 `initial_already_chosen` in any live phase, whatever it sends | Rule 4 |
| A keep in the initial phase gets 400 (`base44/functions/gameAction/entry.ts:43-44`) | 409 `not_your_turn`, as does a `change` | 400 only for a malformed action |
| An action on an ended interaction gets 200 with the state (`base44/functions/gameAction/entry.ts:35`) | 409 `ended`, with the final state | The reply says the click was not applied |
| `seen_at`, `decision_ms` and `detected_at` go in the metadata (`base44/functions/gameAction/entry.ts:83`, `:105`; `base44/shared/roundLogic.ts:412`, `:439`, `:469-473`) | The columns `seen_at`, `decision_ms` and `recorded_at` | The schema |
| `timeout_second_chance` records `chance: 2`, the new chance (`base44/shared/roundLogic.ts:412`) | `chance: 1`, the chance that ran out, as `timeout_excluded` records 2; `initial_choice` records the chance it was made on | One meaning per key |
| The reveal's `phase` event carries `first_mover` and `draw` (`base44/shared/roundLogic.ts:364`) | Also `current_turn`, like every other `phase` event | One meaning per key |
| `initial_choice`, `keep` and `change` carry no `phase` (`base44/functions/gameAction/entry.ts:83`, `:105`, `:120`); the timeout events do (`base44/shared/roundLogic.ts:412`, `:439`, `:470`) | `phase` on every event except `start` and `end` | Events read on their own |
| `disconnect` records `reason`, `dropout` by default, and `detected_at` (`base44/shared/roundLogic.ts:248`) | `phase`, and `reason`: `turn_not_seen` or `no_heartbeat` | Rule 7 |
| The turn's seen stamp leaves `state_version` alone (`base44/shared/roundLogic.ts:188-204`); the initial one raises it (`base44/functions/gameState/entry.ts:32-37`) | Both raise `version`, like every transition | "Time and version" |
| A missing payoff cell pays 0 (`base44/shared/gameLogic.ts:13-17`) | It throws: validation requires every cell before approval | Rule 11 |
| `decision_ms` is now minus `seen_at` (`base44/functions/gameAction/entry.ts:105`) | The same, but never below 0 | A clock that steps back |
| The match sets the first deadline and both heartbeats (`base44/shared/matchmaking.ts:110-112`) | Both decisions open at the match, unseen, with no deadline and no heartbeat | Rule 3, Q1 |
| Partners: same stage first, then not the candidate's last partner, then the oldest heartbeat (`base44/shared/matchmaking.ts:35-48`) | Uniform among live candidates ordered by id; a repeat pair, by either side's record, only when no other live candidate is left | Rule 8, Q3, Q30 |
| Both players get the number and test flag of the lower stage (`base44/shared/matchmaking.ts:78-80`) | Each side gets its own | Rule 8 |
| The role draw places the participant with the smaller id (`base44/shared/matchmaking.ts:67-69`, `:81-82`) | It places the caller | None: both are uniform |
| A closed experiment still matches (`base44/functions/lobbyJoin/entry.ts:54-150`) | No match | Q6 |
| Only `waiting` rows are read (`base44/shared/matchmaking.ts:51-54`) | The handler reads the same; the engine also skips a candidate who has played every interaction | A guard |
| The view returns both payoffs, but every screen shows only the player's own (`src/components/lab/ParticipantGame.jsx:218-222`, `src/pages/JoinExperiment.jsx:123`) | `points.mine` and `points.other` from the reveal to the result | Q19 |
| The interaction's number and test flag (`base44/shared/roundLogic.ts:505-506`) | The viewer's own | Rule 8 |
| After the initial choice, the player's own deadline (`base44/shared/roundLogic.ts:492-496`) | The other player's deadline | Q16 |
| Deadlines counted against the browser's clock (`src/components/lab/ParticipantGame.jsx:150-156`) | `serverNow` in every view | Rule 13 |
| The same `cancelled` status for both players (`base44/shared/roundLogic.ts:487-491`) | `endReason` | Q17 |
| The game snapshot minus the correct answers (`base44/shared/roundLogic.ts:504`, `base44/shared/gameLogic.ts:3-11`) | A fixed list of fields: the labels and, if shown, the payoff table | Rule 10 |
| `secondChance` in the turn phase repeats the interaction's `second_chance` flag (`base44/shared/roundLogic.ts:513`) | Set only for an initial decision on its second chance | Rule 6 |
| Player 2's payoff table follows player 1's actions (`src/components/lab/PayoffTable.jsx:6`) | Each player's rows follow their own actions | Easier to read |
| Maximum payouts: the highest p1, p2 and p1 + p2, of any sign, formatted with `Intl.NumberFormat` (`src/components/lab/PayoffTable.jsx:6`, `src/components/lab/gameHelpers.js:4`) | A negative payoff counts as 0; amounts are rounded exactly to agorot | Q13, Q29, Q31 |
| Validation stops at the first error and returns one sentence (`src/components/lab/gameHelpers.js:6-14`) | Every error, each with its field path, a code and a Hebrew text | Stage 2's editor |
| A payoff is anything `Number()` reads; a missing cell becomes 0/0 and is saved so (`src/components/lab/gameHelpers.js:3`, `:10`, `:15`) | JSON numbers within ±100,000 with at most 2 decimals; a missing, repeated or unknown cell is an error | Q28 |
| The entity schemas set a conversion minimum of 0.001 (`base44/entities/Game.jsonc:62-66`, `base44/entities/Experiment.jsonc:34-37`), but the game editor's own check is only above 0 (`src/components/lab/gameHelpers.js:9`) | From 0.001 to 100, with at most 6 decimals, checked on the server | Q28 |
| Instructions count as written once tags are stripped, so `&nbsp;` alone counts (`src/components/lab/gameHelpers.js:12`) | `&nbsp;` and white space alone count as empty | Rule 10 |
| No question is needed (`src/components/lab/gameHelpers.js:11`). The entity schema and the editor allow 2-4 actions (`base44/entities/Game.jsonc:25-26`, `:33-34`, `src/components/lab/GameBasics.jsx:7`); only the editor limits answers to 2-6 and questions to 20 (`src/components/lab/QuestionsEditor.jsx:5`) | At least one question to submit; the same limits, checked on the server | Q10 |
| Any non-blank text passes (`src/components/lab/gameHelpers.js:7-11`), and the save checks only that a title exists (`base44/functions/adminGames/entry.ts:33`) | A NUL character or an unpaired surrogate in any text field is refused, with code `invalid` | The schema: Postgres refuses a NUL in text and in JSON, and an unpaired surrogate in a JSON list |
| The test interaction is the one with the interaction's flag; learning ones come in the order read; with none of either it falls back or pays 0 (`base44/shared/gameLogic.ts:27-39`) | The participant's own flag; learning ones ordered by the participant's own number; exactly one completed test interaction and at least one learning one are required | Rule 8, Q32 |
| `Math.round(x × 100) / 100` in floating point, with no floor (`base44/shared/gameLogic.ts:40`) | Exact decimal arithmetic, half away from zero, floored at 0 | Q13, Q31 |

### Interaction state machine

Terms used below:
- Status and phase:
  - status `in_progress` has phase `initial` or `turn`;
  - `completed` has phase `completed`;
  - `incomplete` has phase `cancelled` and an `end_reason`: `no_heartbeat`, `turn_not_seen` or `missed_both_chances`.
- Pending decision: a decision is pending for player N while `pN_opened_at` is set.
  - The first reply that shows the decision to N sets `pN_seen_at` and `pN_deadline` (rule 3). That reply can be a state reply or an action reply.
  - All three fields are cleared when N acts or when the decision ends.
- Limit: a player's deadline, the 45 s unseen check, or the 40 s heartbeat check.
- Modes: one-shot mode uses only `initial` (rule 2). Reactive mode adds `turn` (rule 1).
- Who does what: `startInteraction` in `src/engine/matching.ts` computes T1 and `server/matching.ts` writes it. The reducer applies the other transitions, and `server/interactions.ts` writes the result.

| # | From | Trigger | To | Events | Rules |
|---|---|---|---|---|---|
| T1 | none | Lobby match | `initial`, both decisions opened | `start` | 8 |
| T2 | `initial`, `turn` | First reply showing player N a pending decision | Same phase; sets `pN_seen_at`, `pN_deadline` | none | 3 |
| T3 | `initial` | N chooses; the other has not | `initial` | `initial_choice` | 1, 2, 3, 4 |
| T4 | `initial` | Second choice, one-shot | `completed` | `initial_choice`, `end` | 2 |
| T5 | `initial` | Second choice, reactive | `turn`; first mover drawn and opened | `initial_choice`, `phase` (first mover, draw) | 1 |
| T6 | `initial` | N's first deadline passes | `initial`; N's second chance opened | `timeout_second_chance` | 6 |
| T7 | `initial` | N's second deadline passes | `cancelled`, `missed_both_chances` | `timeout_excluded`, then the other player's passed limits (see "Time and version") | 6, Q27 |
| T8 | `turn` | Holder keeps; no change yet; holder is first mover | `turn`, other player opened | `keep`, `phase` | 1 |
| T9 | `turn` | Holder keeps, any other case | `completed` | `keep`, `end` | 1 |
| T10 | `turn` | Holder changes | `turn`, other player opened | `change`, `phase` | 1 |
| T11 | `turn` | Holder's deadline passes | As T8 or T9 | `timeout`, then `phase` or `end` | 5 |
| T12 | `initial`, `turn` | A pending decision still unseen 45 s after it opened | `cancelled`, `turn_not_seen` | `disconnect`, then the other player's passed limits (see "Time and version") | 7, Q12, Q20, Q27 |
| T13 | `initial`, `turn` | A seen pending decision, or a second chance not yet shown, with no heartbeat for 40 s | `cancelled`, `no_heartbeat` | `disconnect`, then the other player's passed limits (see "Time and version") | 7, Q2, Q20, Q27 |

Event details:
- Decision events (`initial_choice`, `keep`, `change`, `timeout`, `timeout_second_chance`, `timeout_excluded`) carry the player, `seen_at` and `decision_ms`.
- For a timeout, `decision_ms` is the full decision time and `occurred_at` is the deadline.
- `phase` events carry the new turn. At T5 they also carry the first mover and the draw.
- `end` is written only for completed interactions, as in the reference (`base44/shared/roundLogic.ts:270`). A cancelled interaction ends with its `disconnect` or `timeout_excluded` events.

When an interaction ends, the same transaction updates both participants:
- Completed (T4, T9, T11):
  - each player's `completed_interactions` goes up by one;
  - a player who has now played every interaction becomes `done`, with the payment drawn (rule 11) and floored at 0 (Q13), which keeps it within the `payment_amount >= 0` check;
  - a player with interactions left goes back to `waiting`.
- Excluded (T7): each excluded player gets `excluded_reason = 'missed_both_chances'`.
- Dropped (T12, T13): each dropped player gets their own `drop_reason` and cannot rejoin (rule 7, Q20).
- A player who was neither excluded nor dropped goes back to `waiting`. An interaction cut short does not count for them (rule 7).
- A player sent back to `waiting` has `participants.last_seen_at` cleared, as in the reference (`base44/shared/roundLogic.ts:252`, `base44/shared/roundLogic.ts:298`, `base44/shared/roundLogic.ts:447`). Matching skips them until their next lobby or session call, so nobody is matched while still on the result screen (Q21). The state route writes no heartbeat once the interaction has ended. In the transaction that ends it, the participant updates come after the caller's heartbeat, so the heartbeat ends up cleared whichever call ends the interaction. Rule 9's 5 minutes of silence then count from `ended_at`.

Time and version:
- The reducer finds the earliest due moment: a deadline, an unseen decision reaching 45 s, or a heartbeat reaching 40 s. The 40 s heartbeat limit applies to a seen decision and to a second chance not yet shown, where it keeps counting from the first chance (Q27). An unseen first decision or turn has only the 45 s limit (rule 7, Q1). It applies that transition and repeats until nothing is due at `now`. The reference applied only one transition per call (`base44/shared/roundLogic.ts:369-480`).
- Due transitions are applied before the caller's heartbeat is recorded, so a heartbeat that arrives late cannot undo a dropout that was already due.
- A limit passes once `now` is later than it, so an action that arrives exactly at its deadline counts (Q25).
- When a dropout and a timeout fall due at the same moment, the dropout applies first, as in the reference (`base44/shared/roundLogic.ts:367-368`); then role 1 before role 2 (Q26). When both limits of an unseen second chance fall together, the 40 s heartbeat limit applies first. Only the reducer itself can get there: it takes a heartbeat 5 s after the missed deadline from a call that showed nothing, and the state and action calls, the only ones that write `pN_last_seen_at`, always show the pending decision.
- A clock-driven transition takes effect at its due moment:
  - `occurred_at` is that moment, and so is `ended_at` or the next decision's `pN_opened_at`;
  - `recorded_at` is `now`.

  So event times do not depend on which poll or sweep noticed them.
- When a transition ends the interaction, the other player's limits that have passed by `now` still apply, as they would have in play (Q20, Q27):
  - their earliest passed limit comes first;
  - a dropout limit drops them, with their own `disconnect` event and reason;
  - a second deadline excludes them, with `timeout_excluded`;
  - a first deadline is recorded as `timeout_second_chance` and opens nothing. The second chance it would have opened is one no response ever showed, so its limits apply too, as in play: the 40 s heartbeat limit, which keeps counting from their last heartbeat, and 45 s from that deadline. Once either has passed, they are dropped, as `no_heartbeat` or `turn_not_seen` (Q12, Q27). Otherwise they return to the pool.

  `ended_at` and `end_reason` come from the limit that ended the interaction, so the other player's events can carry a later `occurred_at`. See also rule 6 in "## Where the reference contradicts the rules".
- `version` goes up on every transition and every seen stamp. Heartbeats never change it.
- Edge case: a player who leaves right after seeing the initial decision is dropped as `no_heartbeat` 40 s after their last call, whatever the decision time (Q27).
  - With `decision_seconds` under 40, T6 first records `timeout_second_chance` and opens a second chance they never see; T13 then drops them.
  - With 40 or more, T13 drops them before the deadline.
  - The reference records `no_heartbeat`, or `timeout_excluded` for short decision times, depending on the heartbeat's age when each deadline is noticed (`base44/shared/roundLogic.ts:397-398`, `base44/shared/roundLogic.ts:400-449`). See Q1 and Q12.

### Transactions and locking

#### The one transactional function

`changeInteraction(db, interactionId, input)` in `server/interactions.ts` is the one transactional function for interaction changes after the match. The state route, the action route and the sweep all call it.

1. `BEGIN`, then `SELECT ... FROM interactions WHERE id = $1 FOR UPDATE`.
2. Lock both participant rows in id order (`FOR UPDATE`).
3. Read `now` once: `date_trunc('milliseconds', clock_timestamp())`.
4. Run the reducer with the row, the input (heartbeat, action or tick), `now` and a random source.
5. Write the row with its new `version` and `event_seq`. Insert its events with consecutive `sequence` numbers.
6. Update the participants: heartbeat, end effects, and the payment if it is due.
7. `COMMIT`, then build the caller's view.

Step 2 comes before step 3 because `CLAUDE.md` reads `now` after the locks are taken.

#### Matching

Matching lives in `server/handlers/participant-lobby.ts`, with the pool queries in `server/participants.ts`. Each lobby call first runs the experiment's lazy sweep (see "The sweep"), then:

1. A check without locks reads the experiment's `waiting` rows and asks `partnerCandidates` (`src/engine/matching.ts`) whether the caller has a live candidate. If the caller is not `waiting`, the experiment is closed or no candidate is live, the call only writes the caller's heartbeat: it locks the caller's row alone, applies rule 9 to it and answers with the live count. So a participant waiting alone, the common case, never takes the experiment's lock (stage 3).
2. Otherwise one transaction: `BEGIN`, then `pg_advisory_xact_lock` on a key derived from the experiment id.
3. In one statement ordered by id, lock the caller's row and the experiment's `waiting` rows `FOR UPDATE`.
4. Read `now` once.
5. A caller who is not `waiting` gets their status back. Waiting rows that fail rule 9, the caller's included, are dropped as `left_while_waiting`. Otherwise write the caller's heartbeat.
6. Build the match with `src/engine/matching.ts` (rule 8, Q3): a live candidate, roles drawn with the injected random source, each side's number and test flag; a closed experiment offers none (Q6). If there is no candidate, because the one seen in step 1 has left, commit.
7. Insert the interaction and its `start` event as the engine returned them.
8. Set both players to `playing`, with `last_partner_id` and `last_interaction_id`. The update requires both rows still `waiting`, and anything else fails the transaction.
9. `COMMIT`.

The reply carries the caller's progress and `pooled`: the live waiting participants, the caller included, as the reference counted them (`base44/shared/matchmaking.ts:57`). Both players move on at their next lobby reply, whichever of them triggered the match. Locking every waiting row keeps `now` after the locks, as `CLAUDE.md` requires. Its cost with a full class is unmeasured. The classroom load test (stage 6) measures it. If it is too slow, the fallback is to lock only the caller and the chosen partner, then check both again. `tests/participant-concurrency.test.ts` sends simultaneous lobby calls on Postgres 18 and checks that no participant is ever in two interactions.

#### Lock order

The lock order, from `CLAUDE.md`:
1. the experiment's advisory lock;
2. interaction rows, by id;
3. participant rows, by id.

`changeInteraction` never takes the advisory lock. Players it sends back to the pool are matched by their own next lobby call.

Other writers:
- `join` takes the advisory lock, then inserts, so the rule 16 count and the unique identifier hold under simultaneous joins (`tests/participant-concurrency.test.ts`).
- `submitQuiz`, `participantSession` and a lobby call that finds no live candidate lock only the caller's participant row.
- The sweep's waiting drop takes the advisory lock, then the experiment's `waiting` rows in id order.
- `releaseParticipant` (Q23) takes the advisory lock, then the participant's row.
- `updateExperiment` and `setExperimentStatus` take the advisory lock first (stage 3). A save then never removes a window while a join into it is under way, and no join or match that read the old status commits after a close (Q6).

#### Stale-action protection

- `change` and `keep` carry the `version` of the state the client acted on. After applying due transitions, the server compares it with the locked row. On a mismatch the reply is 409 with the current state, and the action writes nothing.
- The decision must already have been shown to the caller (`pN_seen_at` set). Otherwise the reply is 409, and that reply stamps `pN_seen_at`.
- An initial choice carries the `chance` the client acted on: 2 when its view showed `myDecision.secondChance`, otherwise 1. After applying due transitions, the server compares it with `pN_initial_chance`. On a mismatch the reply is 409 `stale_chance` with the current state, and the choice writes nothing. So a click made on the first chance never becomes the second chance's choice, even when the player's own poll opened and showed the second chance just before the click arrived. A version would refuse valid clicks here, because the other player's seen stamp and choice change it.

#### Races the port removes

The reference has no transactions:
- It guards each interaction write with `updateMany({id, state_version})` (`base44/shared/roundLogic.ts:148-157`).
- It writes events afterwards with separate `Event.create` calls (`base44/shared/roundLogic.ts:159-173`).
- It updates participants on a best-effort basis.

| Race | Reference | Port |
|---|---|---|
| A click is lost when its guarded write loses | `base44/shared/roundLogic.ts:153-157`; `base44/functions/gameAction/entry.ts:90-91`, `base44/functions/gameAction/entry.ts:111`, `base44/functions/gameAction/entry.ts:122`; the partner's initial stamp can cause it (`base44/functions/gameState/entry.ts:32-37`) | The row lock serialises callers; the action applies or gets 409 with the state |
| A state change commits without its events, or with duplicates | Events written one by one after the update (`base44/shared/roundLogic.ts:159-173`). A retried update that had landed reads as a lost race and skips its events; a retried event write can duplicate (`base44/shared/roundLogic.ts:81-101`, `base44/shared/roundLogic.ts:152-157`) | Events in the same transaction |
| An interaction ends but a participant is not updated | `.catch(() => null)` writes (`base44/shared/roundLogic.ts:251-252`, `base44/shared/roundLogic.ts:443-448`); a failed read skips a player (`base44/shared/roundLogic.ts:277-278`); uncaught updates after the commit (`base44/shared/roundLogic.ts:290-298`) | Participants updated in the same transaction |
| A seen stamp lands on a later turn | Plain update from a stale copy (`base44/shared/roundLogic.ts:188-204`, `base44/functions/gameAction/entry.ts:33`) | Stamped under the row lock |
| A matched participant returns to the pool and is matched twice | The heartbeat writes `waiting` without a status check (`base44/functions/lobbyJoin/entry.ts:107`, `base44/functions/lobbyJoin/entry.ts:121-126`) | Advisory lock and row lock; heartbeat only for a `waiting` caller |
| A claimed pair is stranded, or an interaction lacks its start event or links | A claim error counts as a lost race (`base44/shared/matchmaking.ts:25`); experiment read outside the try (`base44/shared/matchmaking.ts:77`); best-effort release that swallows errors (`base44/shared/matchmaking.ts:32`, `base44/shared/matchmaking.ts:117-121`); `allSettled` writes (`base44/shared/matchmaking.ts:129-146`); freed only after 30 s (`base44/functions/lobbyJoin/entry.ts:91-110`) | One transaction |
| The waiting drop overwrites a fresh match | Read, then update by id with no status check (`base44/functions/closeStaleInteractions/entry.ts:28`, `base44/functions/closeStaleInteractions/entry.ts:50-55`) | Guarded update under the advisory lock and row locks |
| Two joins create two participants | Check, then create (`base44/functions/joinExperiment/entry.ts:27-43`) | Unique constraint; insert under the advisory lock |
| A quiz is resubmitted from any status | No status check (`base44/functions/submitQuiz/entry.ts:24-31`) | Row lock; `entering` only; unique attempt numbers |
| An old click applies to a later turn | No version; `seen_at` falls back to now (`base44/functions/gameAction/entry.ts:100-123`) | Version and seen checks |
| The payment is drawn twice, from a partial list, or from nothing | Two writers, last write wins (`base44/shared/roundLogic.ts:280-296`, `base44/functions/lobbyJoin/entry.ts:112-119`); each reads at most 200 completed interactions of the experiment (`base44/shared/roundLogic.ts:285-288`, `base44/functions/lobbyJoin/entry.ts:38-41`); a failed read pays 0 with no interaction (`base44/shared/roundLogic.ts:287`, `base44/shared/gameLogic.ts:38`) | Drawn once, in the completing transaction, from the player's own interactions |

### The sweep

`server/sweep.ts` exports `sweepExperiment(db, experimentId)`.

#### When it runs

At the start of every lobby, state, monitor and export request, for that request's experiment. The claim runs as its own statement, before the request's own transaction. Stage 3 ran it from the lobby route, with step 2 only; stage 4 added step 1 and the state route; stage 5 adds the monitor and export routes, which do not exist yet.

#### The claim

One atomic statement claims the sweep. If it returns no row, another request swept within the last 15 s, and this request skips the sweep.

```sql
UPDATE experiments
   SET swept_at = date_trunc('milliseconds', clock_timestamp())
 WHERE id = $1
   AND (swept_at IS NULL
        OR swept_at <= date_trunc('milliseconds', clock_timestamp()) - make_interval(secs => $2::int))
RETURNING swept_at;
```

`$2` is `SWEEP_INTERVAL_SECONDS`, 15 (`server/sweep.ts`).

The claim does not move `experiments.updated_at`: `experiments_set_updated_at` skips updates that change `swept_at`, so the experiments list stays ordered by the last edit.

#### What it applies

- Step 1, due timeouts and dropouts (rules 5, 6, 7):
  - One query finds the experiment's in-progress interactions that have a passed deadline, a decision unseen for 45 s, or a seen decision or second chance whose heartbeat is 40 s old (`nextLimit` in `src/engine/interaction.ts` gives the moment).
  - Each one goes through `changeInteraction` in its own transaction and is checked again under its lock.
- Step 2, waiting drops (rule 9), in one transaction:
  1. take the advisory lock, then lock the experiment's `waiting` rows in id order;
  2. read `now`;
  3. one update sets `status = 'dropped'` and `drop_reason = 'left_while_waiting'` for `waiting` participants who match either condition:
     - their heartbeat is over 5 minutes old, or, while it is cleared, their last interaction ended over 5 minutes ago;
     - their own window's `session_ends_at` has passed (Q9).

  The reference fell back to the row's own dates (`base44/functions/closeStaleInteractions/entry.ts:35-40`). The port uses the end of the last interaction instead, because no game decision reads `updated_at` (see "## Data model").
- A failed item is logged and skipped. The request that triggered the sweep still runs.
- The caller's own interaction never waits for the throttle: state and action apply its due transitions in their own transaction.

#### The cron route

- `GET /api/sweep` (`api/sweep.ts`, `server/handlers/sweep.ts`) needs `Authorization: Bearer CRON_SECRET`; without it the route answers 401 `sweep_unauthorized`, and without the variable 500 `misconfigured`.
- It sweeps every experiment that has in-progress interactions or waiting participants, through the same claim, and returns counts (`SweepReply`): experiments found, experiments swept, interactions changed and waiting participants dropped.
- The `vercel.json` cron runs it daily at 03:00 UTC on Hobby (Hobby rejects more frequent crons); on Pro the schedule can become every minute.
- Correctness never depends on it: the simulation harness (below) also ends runs with it, but its bots' own calls and the lazy sweep end every interaction a run abandons.

#### Compared with the reference

- The reference's only background pass ran every 5 minutes (`base44/workflows/CloseStaleInteractions.jsonc:33`).
- That pass required a signed-in Base44 admin (`base44/functions/closeStaleInteractions/entry.ts:9-11`). The port's lazy sweep needs no caller identity, and the cron uses a shared secret.
- The pass handled at most 200 interactions across all experiments and 500 waiting participants, and it stopped at the first error (`base44/functions/closeStaleInteractions/entry.ts:15`, `base44/functions/closeStaleInteractions/entry.ts:28`, `base44/functions/closeStaleInteractions/entry.ts:58-60`).
- Inside requests, the reference advanced only the caller's own interaction, one transition per call (`base44/functions/gameState/entry.ts:39`, `base44/shared/roundLogic.ts:369-480`). An interaction that both players had left stayed open until the 5-minute pass.

### The simulation harness

`pnpm simulate` (`scripts/simulate.ts`, `tests/simulation/`), stage 4. Classes of bot participants play whole experiments through the HTTP API against the Postgres server at `$TEST_POSTGRES_URL`, each run on a database of its own, migrated by the runner and dropped afterwards (`--keep` keeps the database of a run that found a problem).

- **Server.** The API runs in-process behind a plain Node HTTP server on 127.0.0.1, through `server/http.ts` and `server/routes.ts` as in the `api/` files. Each request opens its own `Db`; they share one connection pool, so a run does not open a connection per request.
- **Researcher.** Signs in with a random password, builds a random game (2 to 4 actions a side, payoffs with decimals and below zero, 1 to 3 questions), approves it, and opens an experiment with a random mode, 1 to 3 learning interactions, a decision time of 5 to 10 s and one open window.
- **Bots** (`tests/simulation/bot.ts`). Each joins within the first 4 seconds, reads, and answers the check, sometimes wrongly once or twice (rule 10), or leaves before passing it (Q38). It polls the lobby every 1.5 s and plays as the game screen does: state every 1.5 s while the other player decides and every 5 s on its own decision. It chooses at random, takes 3% to 110% of the decision time, so some clicks arrive after the deadline (rule 3, Q11), and sometimes lets the time run out (rules 5 and 6). It sends stale clicks (an old version, the other chance, or an earlier interaction) and double clicks, refreshes the page (the session call, then the screen's own call), and closes the tab, for good or for up to 50 s. It stays on the result screen for up to 3 s.
- **End of a run.** Once nobody is left who could still be matched (no bot entering, playing or away for a while, and at most one in the lobby), the researcher ends the window, so rule 9 drops whoever waits, and `GET /api/sweep` is called every 2 s until no interaction is in progress and nobody waits or plays.
- **Checks** (`tests/simulation/invariants.ts`), read from the database:
  - every interaction is completed or incomplete, with `ended_at`, and `event_seq` equals its event count, numbered from 1;
  - every participant is done, excluded or dropped; entering only if they never passed the check and left (Q38);
  - each interaction is replayed through the engine (`tests/simulation/replay.ts`) from `startInteraction` at `started_at`, with every state and action call whose reply showed it, at the reply's `serverNow`, and a clock at each time a sweep wrote events. Every stored event must come out of the engine in order, field by field (times, `seen_at`, `decision_ms`, metadata and the recorded draw), the final row must be the engine's, and every reply must be the engine's view at that moment. Transactions that read the same millisecond are tried in every order. `tests/simulation-replay.test.ts` shows the replay explains a real game and reports a changed event field, a missing or extra event, a changed row, a missing call, a changed view and a changed draw;
  - completed interactions match `completed_interactions`, each interaction carries the participant's own number and test flag (rule 8), and nobody is in two interactions at once;
  - done exactly when every interaction was played, with exactly one payment: a completed interaction of their own, for points × conversion (rule 11, Q13, Q31), the amount every reply showed them;
  - reasons match the events: `missed_both_chances` with a `timeout_excluded`, `no_heartbeat` and `turn_not_seen` with a `disconnect` of that reason, `quiz_failed` with two failed attempts and no interaction, `left_while_waiting` with neither, and nobody plays on after an interaction dropped or excluded them;
  - no request got a 500.
- **Summary.** Each run prints a line, and the end a summary per class size: interactions, events, calls replayed, interactions a sweep changed, same-millisecond transactions, how often the bots did each thing, and the share of payments drawn from the test interaction (rule 11: 80%).
- **Runs.** Stage 4 ran it 50 times each with 2, 7 and 20 bots on a local `postgres:18-alpine`. CI runs one class each of 2, 7 and 20 bots in the Postgres 18 job.

### Timing constants

| Constant | Reference | Value | Port | Rule |
|---|---|---|---|---|
| `TURN_ACK_TIMEOUT_MS` | `base44/shared/roundLogic.ts:9` | 45 s from turn start, turns only | 45 s from `pN_opened_at`, any pending decision (Q12) | 7 |
| `OWNER_STALE_MS` | `base44/shared/roundLogic.ts:10` | 40 s, checked after the deadline | 40 s, checked while a seen decision is pending (Q2) | 7 |
| `INITIAL_STALE_MS` | `base44/shared/roundLogic.ts:11` | 45 s, initial phase, after the deadline | Dropped; 40 s applies | 7 |
| `HEARTBEAT_MS` (game) | `base44/shared/roundLogic.ts:12` | Written at most every 20 s | Every state and action call while the interaction is live; none after it ends (Q21) | 7 |
| Decision-time fallback | `base44/shared/roundLogic.ts:36`, `base44/shared/roundLogic.ts:193`, `base44/shared/roundLogic.ts:218`, `base44/shared/roundLogic.ts:358`, `base44/shared/matchmaking.ts:85` | `decision_seconds`, else 30 s | `decision_seconds` (5-3600, required) | 3 |
| Learning-interactions fallback | `base44/shared/roundLogic.ts:273`, `base44/shared/matchmaking.ts:80`, `base44/functions/lobbyJoin/entry.ts:114`, `src/components/lab/ParticipantLobby.jsx:45` | Else 3 | `learning_interactions` (1-5, required) | 8, 11 |
| Conversion fallback | `base44/shared/matchmaking.ts:102` | Else 0.1 | `experiments.conversion` (above 0, required) | 11 |
| Payment lookup | `base44/shared/roundLogic.ts:285-288`, `base44/functions/lobbyJoin/entry.ts:38-41` | 200 completed interactions of the experiment | No cap; the player's own interactions | 11 |
| `RETRY_ATTEMPTS`, `RETRY_DELAY_MS` | `base44/shared/roundLogic.ts:71-72` | 3 tries; waits 250 ms, then 500 ms | Dropped | none |
| `HEARTBEAT_MS` (lobby) | `base44/shared/matchmaking.ts:10` | Written at most every 15 s | Every lobby call from a waiting caller, except one within 1 s of the last | 8, 9 |
| `LIVE_WINDOW_MS` | `base44/shared/matchmaking.ts:11` | 30 s | 30 s | 8 |
| `STUCK_MS` | `base44/shared/matchmaking.ts:12`, used at `base44/functions/lobbyJoin/entry.ts:106` | 30 s | Dropped | none |
| `MAX_POOL` | `base44/shared/matchmaking.ts:13` | 50 rows | Dropped | 8 |
| `WAITING_SILENCE_MS` | `base44/functions/closeStaleInteractions/entry.ts:4` | 5 min | 5 min | 9 |
| Waiting cut-off | `base44/functions/closeStaleInteractions/entry.ts:47-48` | Experiment's last window close | Own window's `session_ends_at`, default join close + 60 min (Q9) | 9 |
| Sweep batch | `base44/functions/closeStaleInteractions/entry.ts:15`, `base44/functions/closeStaleInteractions/entry.ts:28` | 200 interactions, 500 waiting | No cap, per experiment | 5, 6, 7, 9 |
| Background pass | `base44/workflows/CloseStaleInteractions.jsonc:33` | Every 5 min | Lazy, at most every 15 s per experiment; cron daily (Hobby) or every minute (Pro) | 5, 6, 7, 9 |
| Sweep throttle | none | none | 15 s per experiment (`swept_at`) | 5, 6, 7, 9 |
| `WINDOW_MS` | `base44/functions/reportLoad/entry.ts:6` | 1 report per participant per minute | Dropped | none |
| Load window | `base44/functions/experimentOverview/entry.ts:32` | Last 10 min | Dropped | none |
| `POLL_MS` (game) | `src/components/lab/ParticipantGame.jsx:6` | 10 s | 1.5 s while waiting for the other player, else 5 s | live updates |
| `SIGNAL_WAITING_MS`, `SIGNAL_IDLE_MS` | `src/components/lab/ParticipantGame.jsx:12-13` | 2.5 s, 10 s | Dropped (no RoundSignal) | none |
| `BACKOFF_START_MS`, `BACKOFF_MAX_MS` | `src/components/lab/ParticipantGame.jsx:14-15` | 2.5 s, doubling to 20 s on a 429 | Dropped | none |
| Missing-signal retry | `src/components/lab/ParticipantGame.jsx:110` | 1 s | Dropped | none |
| Load-report throttle | `src/components/lab/ParticipantGame.jsx:36` | 60 s | Dropped | none |
| Countdown | `src/components/lab/ParticipantGame.jsx:152-154`, `src/components/lab/ParticipantGame.jsx:230` | 250 ms tick on the browser clock; urgent style at 5 s or less | Tick kept; remaining time from `serverNow` | 13 |
| `POLL_MS` (lobby) | `src/components/lab/ParticipantLobby.jsx:4` | 10 s | 1.5 s | 8 |
| Status page | `src/pages/ExperimentStatus.jsx:14`, `src/pages/ExperimentStatus.jsx:17` | 5 s, two calls | 5 s, the same two calls (`getExperiment`, `experimentMonitor`) | none |
| Concurrent cap | none | none | `participant_cap`, default 60 | 16 |

- The 1.5 s game cadence uses the same condition as the reference's `isWaitingForPartner` (`src/components/lab/ParticipantGame.jsx:24-29`).
- The reference throttled heartbeat writes: 15 s in the lobby, 20 s in the game. Rule 7 makes every state call a heartbeat, so the port writes it on every call while the interaction is live; a call that finds it ended writes none (Q21).
- Heartbeat writes never change `version`, so they never make a pending click stale.
- The timing constants in `base44/actors` are dead code and are not listed.

### Auth

#### Admin (rule 15)

- `POST /api/admin/login` compares the submitted password with `ADMIN_PASSWORD` in constant time. Both values are hashed with HMAC and compared with `timingSafeEqual`, so neither content nor length leaks.
- Success creates a row in `admin_sessions` (id, created_at, expires_at, revoked_at) and sets the session cookie:
  - Value: the session id and its expiry (12 hours, proposal), signed with HMAC-SHA256 under a key derived from `ADMIN_SESSION_SECRET` and `ADMIN_PASSWORD`.
  - Attributes: `HttpOnly`, `Secure`, `SameSite=Strict`, `Path=/api/admin`.
- `server/auth` checks the signature, the expiry and the session row (neither expired nor revoked) at the start of every admin route. A failure gets 401.
- `POST /api/admin/logout` revokes the session row and clears the cookie, so a copied cookie stops working too. `GET /api/admin/session` tells the admin screens whether the cookie is valid.
- `admin_sessions` and the failed-login table (Q22) come in one new migration in stage 2.
- Changing `ADMIN_SESSION_SECRET` or `ADMIN_PASSWORD` ends every admin session, because both go into the key (proposal). In the reference a new password locked out every open admin tab, because every call re-sent the old one (`src/lib/labAdmin.js:5-9`).
- Cross-site requests: `SameSite=Strict`, plus a required `application/json` content type on admin writes, keeps another site from acting with the cookie (proposal).
- Failed logins are limited (Q22). Under the proposal:
  - Failures are counted per client address: the first entry of `x-forwarded-for`, which Vercel sets to the address that connected. An IPv6 address is cut to its /64. The table stores only an HMAC of the address, and rows older than 15 minutes are deleted.
  - 10 failures within 15 minutes get 429, and the block lasts as long as wrong passwords keep coming from that address.
  - A browser that signed in before carries a signed device cookie (`HttpOnly`, `Secure`, `SameSite=Strict`, `Path=/api/admin/login`, one year). It has its own count, 5 failures per 15 minutes, so a class sharing one address cannot lock the researcher out.
  - A valid session cookie keeps working throughout.

#### Participant

- `join` returns a token: the participant id, the experiment id and an issue time, signed with HMAC-SHA256 under a key derived from `PARTICIPANT_TOKEN_SECRET` (`server/participant-auth.ts`), written as `v1.<participant id>.<experiment id>.<issue time in ms>.<signature>`. It expires 2 hours after the participant's window session ends (401 with code `token_expired`). Until then, the participant's status decides what the token can still do (proposal).
- The client sends it as `Authorization: Bearer <token>` to the session, quiz, lobby, state and action routes. Where the client stores it: Q7 and "## Frontend: routes, screens and packages".
- The server checks the signature, loads the participant, and checks that the participant belongs to the token's experiment. A failure gets 401 with code `token_invalid`. The check runs before the body is read, as on the admin routes.
- Every participant route needs `PARTICIPANT_TOKEN_SECRET`, the public join page and the join included, and answers 500 `misconfigured` without it.

#### Cron

- `/api/sweep` compares the bearer token with `CRON_SECRET` in constant time: both are hashed with SHA-256 and the digests compared with `timingSafeEqual`, so neither content nor length leaks. A failure gets 401.

#### Signatures

- The admin session cookie, the device cookie and the participant token carry an HMAC-SHA256 signature in base64url. `server/auth.ts` compares the signature as text, exactly as issued, in constant time. Until stage 4 it compared the decoded bytes, so a signature whose last character was spelled differently (base64url's unused low bits) still passed: no forgery, since the bytes had to match, but a second spelling of every token. A stage 3 test that changed the last character failed about one run in sixteen because of it.

#### Environment variables

`DATABASE_URL`, `ADMIN_PASSWORD`, `ADMIN_SESSION_SECRET`, `PARTICIPANT_TOKEN_SECRET`, `CRON_SECRET`, each scoped per Vercel environment (see the deployment notes in `CLAUDE.md`). `.env.example` lists the names only.

- `server/env.ts` reads them and fails closed. `ADMIN_PASSWORD` must be at least 16 characters, and each secret at least 32. A route that needs a missing or too short value answers 500 with code `misconfigured` and logs the variable's name, never its value. So does a `DATABASE_URL` that the Neon driver would read differently from how it is written, for example with an unencoded `/` in the password or a `host=` parameter. There are no defaults. `/api/health` needs only `DATABASE_URL`.
- `ADMIN_PASSWORD` is new and long, not the password the Base44 app uses.
- Never change `PARTICIPANT_TOKEN_SECRET` while an experiment has participants who have not finished: each of them would be locked out, because their identifier cannot join again (rule 12). Only an entering participant with no quiz attempt can be released and join again (Q23). Changing `ADMIN_PASSWORD` or `ADMIN_SESSION_SECRET` ends admin sessions only.

#### Reference

- Passwords are compared with plain `!==` (`base44/functions/adminLogin/entry.ts:7`, `base44/functions/experimentOverview/entry.ts:9`, `base44/functions/exportData/entry.ts:10`). `isAdmin` XORs the characters but returns early on a length mismatch (`base44/shared/adminAuth.ts:9-13`).
- The admin password sits in sessionStorage and travels in the body of every admin call (`src/pages/AdminLogin.jsx:16-17`, `src/lib/labAdmin.js:5-9`, `src/pages/ExperimentStatus.jsx:33-34`).
- The admin gate reads only a sessionStorage flag (`src/components/lab/AdminGate.jsx:3`). Logout only clears sessionStorage (`src/components/lab/LabLayout.jsx:14`).
- The participant's bare id, sent in the body, is the only participant credential (`base44/functions/lobbyJoin/entry.ts:58`, `base44/functions/gameState/entry.ts:10`, `base44/functions/gameAction/entry.ts:13`, `base44/functions/submitQuiz/entry.ts:7`). The browser keeps it in sessionStorage (`src/pages/JoinExperiment.jsx:33`, `src/pages/JoinExperiment.jsx:74`).
- Wrong credentials get 401 at login but 403 everywhere else (`base44/functions/adminLogin/entry.ts:8`, `base44/shared/adminAuth.ts:17-19`). The port uses 401 throughout.

### Dead code

`base44/actors` is dead code from a version that never worked and is not ported.

## Frontend: routes, screens and packages

This section maps the React app in `reference/base44/src` and the reference root config to the port. Reference paths are relative to `reference/base44`. A kept file keeps its path under the repo root. Other sections own the rest:

- server behaviour: "## Server: functions and shared logic"
- tables and columns: "## Data model"
- file formats: "## CSV export"
- rule-logic differences: "## Where the reference contradicts the rules"

Q-numbers refer to "## Open questions".

### Routes

Every route renders inside `AuthenticatedApp` (`src/App.jsx:21-64`), under the Base44 `AuthProvider` (`src/App.jsx:70`). Before any route renders, this platform gate:

- shows a spinner until the Base44 settings and user checks finish (`src/App.jsx:25-31`);
- renders `UserNotRegisteredError` for an unregistered user (`src/App.jsx:35-36`);
- sends the browser to the Base44 login when auth is required (`src/App.jsx:37-40`).

The port removes the gate, `AuthProvider`, `UserNotRegisteredError` and `<Toaster/>` (`src/App.jsx:76`). It keeps `QueryClientProvider`, `BrowserRouter`, `ScrollToTop`, the `lab.css` import and every path. The path shapes stay, but links handed out by the Base44 app carry Base44 record ids, while the new tables use uuid keys (`db/migrations/0002_experiments.sql:5`). Old links stop working unless the data is migrated with its ids.

| Path | Component (`src/App.jsx` line) | Guard today | Port |
|---|---|---|---|
| `/admin-login` | `AdminLogin` (47) | platform gate | kept, changed: posts to `POST /api/admin/login` |
| `/join/:experimentId` | `JoinExperiment` (48) | platform gate | kept, changed: public; token in localStorage, keyed by `?slot=` as today, and in sessionStorage once a final screen has been shown (Q7) |
| layout | `AdminGate` (49) | sessionStorage flag (`src/components/lab/AdminGate.jsx:3-4`) | kept, changed: asks `GET /api/admin/session` |
| layout | `LabLayout` (50) | inside `AdminGate` | kept, changed: logs out through `POST /api/admin/logout` |
| `/` | `Dashboard` (51) | `AdminGate` | kept |
| `/games` | `Games` (52) | `AdminGate` | kept |
| `/games/new` | `GameEditor` (53) | `AdminGate` | kept |
| `/games/:id` | `GameEditor` (54) | `AdminGate` | kept; approved games open read-only |
| `/experiments` | `Experiments` (55) | `AdminGate` | kept |
| `/experiments/new` | `ExperimentEditor` (56) | `AdminGate` | kept; still reads `?game=` (`src/components/lab/ExperimentForm.jsx:11`), set by `src/components/lab/GamesTable.jsx:8` |
| `/experiments/:id` | `ExperimentEditor` (57) | `AdminGate` | kept |
| `/experiments/:id/status` | `ExperimentStatus` (58) | `AdminGate` | kept |
| `*` | `PageNotFound` (61) | platform gate | kept, changed: Hebrew, no SDK call |

- **Removed pages.** The platform auth pages go: Login, Register, Mfa, OAuthConsent, ForgotPassword and ResetPassword, with their components and libraries (see Files). None of them has a route or an import in `src/App.jsx`. `src/lib/authMfa.js:33,44` sends the browser to `/auth/mfa`, which is not routed either, so how Base44 hosting reached these pages is unknown from the export. In the port their paths fall through to `*`.
- **`AdminLogin`** posts the password to `POST /api/admin/login` and relies on the signed httpOnly cookie that the response sets. It stores nothing in the browser.
- **`AdminGate`** asks `GET /api/admin/session` through React Query (key `['adminSession']`, no retry). It shows a loader while the request is pending, renders the admin routes on success and redirects to `/admin-login` on 401. It only chooses the screen: every admin route checks the cookie on the server (rule 15).
- **Deep links** such as `/join/:id` need an SPA fallback on Vercel (see Config files).

### Files

There are 60 files outside `src/components/ui`: 10 keep, 26 change, 24 remove.

| File | Port | Change |
|---|---|---|
| `src/main.jsx` | change | Renders `App` (`:6-8`); no Base44 code; its `@/` imports (`:3-4`) need the alias; imports Heebo's weights 300-800 from `@fontsource/heebo` (Q36) |
| `src/App.jsx` | change | Remove `AuthProvider` (`:6,70,78`), the gate (`:21-42`), `UserNotRegisteredError` (`:7`) and `Toaster` (`:1,76`) |
| `src/index.css` | change | Tailwind layers (`:3-5`) and the theme variables `ui/dialog` uses; the Google Fonts import of Heebo (`:1`) goes, because the app serves the same font (Q36); the chart, sidebar and `.dark` variables (`:28-32,38-45,48-81`) can go with the Tailwind colours |
| `src/api/base44Client.js` | remove | SDK client (`:6-12`); `src/lib/api.ts` replaces it |
| `src/components/AuthLayout.jsx` | remove | Used only by removed auth pages |
| `src/components/GoogleIcon.jsx` | remove | Used only by removed auth pages |
| `src/components/MfaFlow.jsx` | remove | Platform MFA |
| `src/components/MfaManage.jsx` | remove | Platform MFA |
| `src/components/MfaMethodSetup.jsx` | remove | Platform MFA |
| `src/components/MfaParts.jsx` | remove | Platform MFA |
| `src/components/ProtectedRoute.jsx` | remove | No file imports it |
| `src/components/ScrollToTop.jsx` | keep | No Base44 code |
| `src/components/UserNotRegisteredError.jsx` | remove | Used by the gate (`src/App.jsx:7,35-36`) and the unused `ProtectedRoute.jsx` (`src/components/ProtectedRoute.jsx:4,27`) |
| `src/components/lab/AdminGate.jsx` | change | Ask `GET /api/admin/session` instead of the flag (`:3`) |
| `src/components/lab/DashboardHero.jsx` | keep | Static |
| `src/components/lab/ExperimentForm.jsx` | change | New payload (`:22`): no `game_title`, `game_snapshot`, `status`; renamed fields; `session_ends_at`; `participant_cap`; separate create and update; lock gameplay fields once someone has joined, if Q6's proposal holds; windows carry their `id`, and the form stops sorting and renumbering them (`:18`) |
| `src/components/lab/ExperimentSettings.jsx` | change | Rename `learning_rounds` (`:5`); add a participant-cap field (default 60, at least 2) |
| `src/components/lab/GameBasics.jsx` | keep | The schema keeps these game fields |
| `src/components/lab/GamePreview.jsx` | keep | Uses `ui/dialog` (`:3`) |
| `src/components/lab/GamesTable.jsx` | change | Tabs for `submitted` and `returned`; `updated_at` and `created_at`; show 'ניתן לעריכה' on an example game only when it is not approved (all `:8`) |
| `src/components/lab/InstructionsEditor.jsx` | keep | `react-quill-new` (`:2-3`) |
| `src/components/lab/LabLayout.jsx` | change | Logout calls `POST /api/admin/logout`, then reloads `/admin-login` as today (`:14`) |
| `src/components/lab/ParticipantGame.jsx` | change | One state poll; actions with kind and version; server-time countdown; per-participant header; texts for rules 13, 7 and 6 |
| `src/components/lab/ParticipantLobby.jsx` | change | `POST /api/participant/lobby` every 1.5 s (`:4,17,41`), one request at a time, and at once when the tab becomes visible; `learning_interactions` (`:45`); `completedInteractions` and `totalInteractions` from the session and lobby responses (`:10`); the last update from `serverNow` in Israel time, labelled 'עדכון אחרון (שעון ישראל)', instead of 'הדגימה האחרונה' on the browser clock (`:46-47,57`); the partner notice above the waiting text (Q17, stage 4); stop and show the end screen on `dropped` as well as `excluded` (`:32`), because the lobby no longer folds dropped into excluded |
| `src/components/lab/PayoffEditor.jsx` | keep | No API calls |
| `src/components/lab/PayoffTable.jsx` | keep | No API calls |
| `src/components/lab/PreviewFlow.jsx` | keep | Admin preview, no API calls |
| `src/components/lab/QuestionsEditor.jsx` | change | `question` and `correct_index` instead of `text` and `correct` (`:5`) |
| `src/components/lab/QuizPreview.jsx` | change | Same rename (`:4`); grading in the browser stays, admin only |
| `src/components/lab/SafeInstructions.jsx` | keep | Allow-list sanitizer (`:2-8`); it removes every attribute (`:5`), including the classes Quill uses for the editor's align and direction formats (`src/components/lab/InstructionsEditor.jsx:4,6`) |
| `src/components/lab/StatsCards.jsx` | change | Count `submitted` and `returned` (`:4`) |
| `src/components/lab/WindowsEditor.jsx` | change | `join_opens_at`, `join_closes_at` and a session-end field, default join close + 60 min (`:4-7`, Q9) |
| `src/components/lab/gameHelpers.js` | change | Status map adds `submitted` and `returned`, for example 'הוחזר לתיקון' (`:1`); submission needs one question (`:6-14`, Q10); `cleanGame` stops sending `status`, `review_note`, `is_example` (`:15`) |
| `src/components/lab/lab.css` | change | Disabled style for participant buttons (`:1` covers only `.lab-shell` and `.game-preview-dialog`); drop the unused `.result-progress` (`:53`) and `.admin-login-participant-link` (`:63-64`) |
| `src/hooks/use-mobile.jsx` | remove | Imported only by `src/components/ui/sidebar.jsx:6` |
| `src/hooks/use-size.jsx` | remove | Imported only by `src/components/ui/use-responsive-image.jsx:2` |
| `src/lib/AuthContext.jsx` | remove | Platform auth (`:26,84,111-120`) |
| `src/lib/PageNotFound.jsx` | change | Hebrew RTL 404; drop the `auth.me()` query (`:10-20`), the admin note (`:43-57`) and the button to `/` (`:61-69`), which sends a participant to the admin login |
| `src/lib/app-params.js` | remove | Base44 app id, token and `VITE_BASE44_*` (`:1-21`) |
| `src/lib/authMfa.js` | remove | No importers |
| `src/lib/authMfaFlow.js` | remove | Platform MFA |
| `src/lib/authReturnTo.js` | remove | Platform auth only |
| `src/lib/labAdmin.js` | remove | `adminCall` and `adminPassword` (`:5-16`); `src/lib/api.ts` replaces them |
| `src/lib/query-client.js` | keep | `refetchOnWindowFocus: false`, `retry: 1` (`:4-11`); skipping retries on 4xx is optional |
| `src/lib/utils.js` | change | Keep `cn` (`:4-6`) for `ui/dialog`; drop the unused `isIframe` (`:9`) |
| `src/pages/AdminLogin.jsx` | change | `POST /api/admin/login`; no sessionStorage (`:16-17`) |
| `src/pages/Dashboard.jsx` | change | `api.admin.listGames()` (`:12`); drop the unused `ArrowLeft` (`:4`) |
| `src/pages/ExperimentEditor.jsx` | change | API calls (`:9-10`); keep the approved filter (`:13`); drop the snapshot swap (`:15`); show the real status instead of 'בתכנון' (`:16`) |
| `src/pages/ExperimentStatus.jsx` | change | Monitor route (`:17`); three CSV links and no client BOM (`:28-40`); the 429 count and panel (`:22,57-62`) give way to the cap count against `participant_cap`, the live count and `swept_at` (see "reportLoad"); the participant cards read the monitor's counts by status, with 'נפסלו/נשרו' showing excluded + dropped (`:54`), plus an 'entering' card and a list of entering participants, with a release button for those who have no quiz attempt (`POST /api/admin/experiments/:id/participants/release`, Q14, Q23); the export button is disabled when the sum of all status counts is 0 (`:64`); show the load error only when there is no data (`:45`); drop `Link2` and `AlertTriangle` (`:4`) |
| `src/pages/Experiments.jsx` | change | API calls with error handling (`:9,11`); joined game title and first window (`:10,13`); one shared badge map (`:12`); drop `Link2` (`:4`) |
| `src/pages/ForgotPassword.jsx` | remove | Platform auth page |
| `src/pages/GameEditor.jsx` | change | Save, submit, approve and return through their own routes (`:21,26`); the review panel's buttons first save the edited game, then approve or return it, as today's buttons save it together with the new status (`:26`); approved games read-only with a duplicate action, replacing the note that saving returns them to draft (`:26`); the review-note warning shows for `returned` (`:26`); a null `review_note` must not reach `.trim()` (`:26`); on a submitted game the footer hides 'הגשה לבדיקה', and 'שמירת טיוטה' saves with PUT and leaves the game submitted, so it no longer withdraws the submission as today |
| `src/pages/Games.jsx` | change | `api.admin.listGames()` (`:10`) |
| `src/pages/JoinExperiment.jsx` | change | Public info, join, session and quiz through `src/lib/api.ts`; token in localStorage, moved to sessionStorage once a final screen has been shown, with a 'זה לא אני / משתתף חדש' button (Q7); the instructions and quiz call the session every 60 s (Q14); window state from the server; full screen; re-checks; drop the unused `Clock` (`:4`); the game screen is a placeholder until stage 4 |
| `src/pages/Login.jsx` | remove | Platform auth page |
| `src/pages/Mfa.jsx` | remove | Platform auth page |
| `src/pages/OAuthConsent.jsx` | remove | Platform auth page; its comment points at `base44/mcp/config.json` (`:8`), which the export lacks |
| `src/pages/Register.jsx` | remove | Platform auth page |
| `src/pages/ResetPassword.jsx` | remove | Platform auth page |
| `src/utils/index.ts` | remove | `createPageUrl` (`:1-3`) has no importers |

- **Badge maps.** Two badge mappings disagree today. `src/pages/Experiments.jsx:12` styles closed as pending, while `src/pages/ExperimentStatus.jsx:50` styles closed as draft and planned as pending. The port uses one map for both.
- **Newest first.** The dashboard's compact table shows the first four games (`src/components/lab/GamesTable.jsx:8`). They are the latest only because the list comes sorted by update time (`base44/functions/adminGames/entry.ts:20`), so `GET /api/admin/games` keeps that order.

#### `src/components/ui`

| Group | Port |
|---|---|
| `src/components/ui/*`: 53 files (52 `.jsx` and `image-helpers.js`) | keep `dialog.jsx`; remove the other 52 |

- **What kept screens import.** Only two ui files: `dialog` (`src/components/lab/GamePreview.jsx:3`) and `toaster` (`src/App.jsx:1`). `toaster` pulls in `use-toast` and `toast` (`src/components/ui/toaster.jsx:1-9`).
- **The toaster goes.** Only `src/pages/Register.jsx:61` calls `toast()`, and that page is removed. The port therefore drops `<Toaster/>` (`src/App.jsx:76`) and the three toast files. They can be restored from the reference if a later screen needs toasts.
- **`dialog.jsx` stays.** `src/components/ui/dialog.jsx` needs `@radix-ui/react-dialog` (`:4`), `lucide-react` (`:5`), `cn` (`:7`), the `tailwindcss-animate` classes (`:21,34`) and the theme variables in `src/index.css` (`bg-background`, `bg-accent`, `ring-ring`; `src/components/ui/dialog.jsx:34,40`). It gets two RTL fixes:
  - the close button uses a logical inline-end position instead of `absolute right-4 top-4` (`src/components/ui/dialog.jsx:40`);
  - its screen-reader label is Hebrew instead of 'Close' (`src/components/ui/dialog.jsx:42`).
- **Unused ui files are removed, not kept:** accordion, alert-dialog, alert, aspect-ratio, avatar, badge, breadcrumb, button, calendar, card, carousel, chart, checkbox, collapsible, command, context-menu, drawer, dropdown-menu, form, hover-card, image-helpers, image, input-otp, input, label, menubar, navigation-menu, pagination, popover, progress, radio-group, resizable, responsive-image, scroll-area, select, separator, sheet, sidebar, skeleton, slider, sonner, switch, table, tabs, textarea, toast, toaster, toggle-group, toggle, tooltip, use-responsive-image, use-toast. Of these, `image.jsx` and `image-helpers.js` also hard-code Base44 media hosts (`src/components/ui/image.jsx:15`, `src/components/ui/image-helpers.js:2`).

#### Fields the kept screens rename

The schema renames several fields (see "## Data model"). The kept screens adopt the schema names, and `src/lib/api.ts` does no renaming (proposal).

| Reference field | Used at | Port |
|---|---|---|
| game status `pending` | `src/components/lab/gameHelpers.js:1`, `src/components/lab/GamesTable.jsx:8`, `src/components/lab/StatsCards.jsx:4`, `src/pages/GameEditor.jsx:26` | `submitted`, plus the new `returned` |
| `learning_rounds` | `src/components/lab/ExperimentForm.jsx:13,22,25`, `src/components/lab/ExperimentSettings.jsx:5`, `src/components/lab/ParticipantLobby.jsx:45` | `learning_interactions` |
| window `opens_at`, `closes_at` | `src/components/lab/WindowsEditor.jsx:4,6,7`, `src/components/lab/ExperimentForm.jsx:13,18-20,22`, `src/pages/Experiments.jsx:13`, `src/pages/JoinExperiment.jsx:59,106-107` | `join_opens_at`, `join_closes_at`, plus `session_ends_at` |
| `game_title` | `src/components/lab/ExperimentForm.jsx:22`, `src/pages/Experiments.jsx:10,13`, `src/pages/ExperimentStatus.jsx:50`, `src/pages/JoinExperiment.jsx:110,112` | the joined game's title |
| `game_snapshot` | `src/components/lab/ExperimentForm.jsx:22`, `src/pages/ExperimentEditor.jsx:15` | dropped |
| question `text`, `correct` | `src/components/lab/QuestionsEditor.jsx:5`, `src/components/lab/QuizPreview.jsx:4`, `src/components/lab/gameHelpers.js:11`, `src/pages/JoinExperiment.jsx:116` | `question`; `correct_index` only in admin responses (see `src/lib/api.ts`) |
| `created_date`, `updated_date` | `src/components/lab/GamesTable.jsx:8` | `created_at`, `updated_at` |
| `status: 'planned'` sent on every save | `src/components/lab/ExperimentForm.jsx:22` | not sent (Q6) |

#### `JoinExperiment` and `ParticipantGame` in the port

**`JoinExperiment` on mount**

- Read `slot` (`src/pages/JoinExperiment.jsx:11`) and the stored token.
- When a token is stored, call `GET /api/participant/session` and resume from the participant's status. The session carries the experiment's title and the game, so the public route is not called (stage 3). This replaces the client-side resume rules (`src/pages/JoinExperiment.jsx:39-56`) and the lobby call made only to fetch a reason (`:46`). As today, a stored participant resumes before the closed and window checks run (`src/pages/JoinExperiment.jsx:57-60`).
- Without a token, or after a 401, which deletes it, call `GET /api/participant/experiments/:id`; its join state picks the screen.
- An entering participant resumes at the step this tab last showed: the instructions, or the quiz with the answers chosen so far (see Storage).

**`JoinExperiment` screens**

- The screens are: loading, not found, closed, outside window, full (new), identifier, instructions, quiz, lobby, game, result, done and excluded. Stage 3 adds an error screen with a retry button for a server that does not answer, and shows the closed screen after the last window with its own sentence, 'חלונות ההשתתפות בניסוי זה הסתיימו.'. Stage 4 replaced stage 3's placeholder with the ported game screen and added the result screen: the final actions and both players' points (Q19) for 10 seconds, then the lobby (Q21), or after the last interaction the done screen, which shows the amount and the paid interaction by the participant's own number and test flag. After an interaction cut short, the lobby shows Q17's notice.
- The server decides the window state, so the browser-clock checks (`src/pages/JoinExperiment.jsx:58-60`, `:105-106`) go.

**`JoinExperiment` reason texts**

- Texts are keyed by code:
  - `quiz_failed`, `no_heartbeat` and `turn_not_seen` use the texts in `base44/functions/lobbyJoin/entry.ts:17-18,20`;
  - `left_while_waiting` uses Q37's text, because the reference's (`base44/functions/lobbyJoin/entry.ts:21`) speaks only of a lost connection;
  - `missed_both_chances` uses the text at `base44/shared/roundLogic.ts:444`.
- `test_cleanup` and `dropout` (`base44/functions/lobbyJoin/entry.ts:16,19`) have no port code, so their texts go.
- An unknown code falls back to 'לא ניתן להמשיך בניסוי.' (`src/pages/JoinExperiment.jsx:127`).

**`JoinExperiment` double submit.** Today the Enter key on the identifier field skips the busy guard and the trim check (`src/pages/JoinExperiment.jsx:110`). The port guards Enter like the button, so a double submit cannot produce a 409.

**`ParticipantGame` action kinds**

- Initial phase: `initial`.
- Own turn: `keep` for the keep button, or for a click on the current action. `base44/functions/gameAction/entry.ts:107` already treats such a click as a keep.
- Any other click: `change`.
- `change` and `keep` carry the state version they answer, and `initial` carries the chance it answers: 2 when the view showed `myDecision.secondChance`, otherwise 1 (see "Stale-action protection"). Every action also names its interaction (`interactionId`, see "gameAction").
- A refused click (409, or 400 for an action the game does not have) shows the state the reply carries, with no error text: the new state already says what happened, for example the second chance, the other player's turn or the result. A network error or a 500 shows its text and unlocks the buttons.

**`ParticipantGame` removals.** These go: `isRateLimited` and the backoff constants (`src/components/lab/ParticipantGame.jsx:14-20`), `reportRateLimit` (`:31-39`), the signal refs (`:43-46`) and the 'עומס זמני, מנסה שוב' notice (`:49,86,128,171,187`). The 'דגימה אחרונה:' status line stays (`src/components/lab/ParticipantGame.jsx:181-189`).

### SDK call sites

| Call site | Today | `src/lib/api.ts` | Route |
|---|---|---|---|
| `src/pages/JoinExperiment.jsx:34` | `functions.invoke('experimentPublic')`: experiment, game, own record | `participant.getExperiment(id)`; `participant.session(token)` when a token is stored | `GET /api/participant/experiments/:id`; `GET /api/participant/session` |
| `src/pages/JoinExperiment.jsx:46` | `functions.invoke('lobbyJoin')`, only to read an exclusion reason | `participant.session(token)` | `GET /api/participant/session` |
| `src/pages/JoinExperiment.jsx:69` | `functions.invoke('joinExperiment')` | `participant.join(experimentId, identifier)` | `POST /api/participant/join` |
| `src/pages/JoinExperiment.jsx:84` | `functions.invoke('submitQuiz')` | `participant.submitQuiz(token, answers)` | `POST /api/participant/quiz` |
| `src/components/lab/ParticipantLobby.jsx:17` | `functions.invoke('lobbyJoin')`: heartbeat and matching | `participant.lobby(token)` | `POST /api/participant/lobby` |
| `src/components/lab/ParticipantGame.jsx:76` | `functions.invoke('gameState')` | `participant.state(token)` (stage 4) | `POST /api/participant/state` |
| `src/components/lab/ParticipantGame.jsx:163` | `functions.invoke('gameAction')` with `{action}` or `{keep: true}` (`:237,241`) | `participant.action(token, body)` (stage 4), with the body for its kind: `{kind: 'initial', actionIndex, chance}`, `{kind: 'change', actionIndex, version}` or `{kind: 'keep', version}` | `POST /api/participant/action` |
| `src/components/lab/ParticipantGame.jsx:38` | `functions.invoke('reportLoad')` in the wrapper `reportRateLimit` (`:34-39`), at most once a minute (`:33-37`), after a 429 (`:87,129,172`) | removed | none |
| `src/components/lab/ParticipantGame.jsx:112` | `entities.RoundSignal.get(signalId)` | removed; the state poll replaces it | none |
| `src/components/lab/ParticipantGame.jsx:137-140,146` | `entities.RoundSignal.subscribe` (realtime) and its unsubscribe | removed | none |
| `src/pages/AdminLogin.jsx:14` | `functions.invoke('adminLogin', {password})` | `admin.login(password)` | `POST /api/admin/login` |
| `src/components/lab/AdminGate.jsx:3` | no call; reads a sessionStorage flag | `admin.session()` | `GET /api/admin/session` |
| `src/components/lab/LabLayout.jsx:14` | no call; clears sessionStorage | `admin.logout()` | `POST /api/admin/logout` |
| `src/lib/labAdmin.js:7-16` | wrapper `adminCall(fn, payload)`: `functions.invoke(fn, {...payload, admin_password})` (`:9`); throws on `data.error` (`:11`) | removed; one typed method per route below; the cookie replaces `admin_password` | see rows below |
| `src/pages/Dashboard.jsx:12`, `src/pages/Games.jsx:10`, `src/pages/ExperimentEditor.jsx:9` | `adminCall('adminGames', {action: 'list'})` | `admin.listGames()` | `GET /api/admin/games` |
| `src/pages/GameEditor.jsx:16` | `adminCall('adminGames', {action: 'get'})` | `admin.getGame(id)` | `GET /api/admin/games/:id` |
| `src/pages/GameEditor.jsx:21`, from 'שמירת טיוטה' (`:26`) | `adminCall('adminGames', {action: 'save'})`, status draft | `admin.createGame(game)` or `admin.updateGame(id, game)` | `POST /api/admin/games`; `PUT /api/admin/games/:id` |
| `src/pages/GameEditor.jsx:21`, from 'הגשה לבדיקה' (`:26`) | same, status pending | save, then `admin.submitGame(id)` | `POST /api/admin/games/:id/submit` |
| `src/pages/GameEditor.jsx:21`, from 'אישור המשחק' (`:26`) | same, status approved | save, then `admin.approveGame(id)` | `POST /api/admin/games/:id/approve` |
| `src/pages/GameEditor.jsx:21`, from 'החזרה לתיקון' (`:26`) | same, status draft with `review_note` | save, then `admin.returnGame(id, note)` | `POST /api/admin/games/:id/return` |
| new in the port | none | `admin.duplicateGame(id)`, `admin.deleteGame(id)` | `POST /api/admin/games/:id/duplicate`; `DELETE /api/admin/games/:id` |
| `src/pages/Experiments.jsx:9` | `adminCall('adminExperiments', {action: 'list'})` | `admin.listExperiments()` | `GET /api/admin/experiments` |
| `src/pages/ExperimentEditor.jsx:10`, `src/pages/ExperimentStatus.jsx:14` | `adminCall('adminExperiments', {action: 'get'})` | `admin.getExperiment(id)` | `GET /api/admin/experiments/:id` |
| `src/components/lab/ExperimentForm.jsx:22` | `adminCall('adminExperiments', {action: 'save'})` | `admin.createExperiment(e)` or `admin.updateExperiment(id, e)` | `POST /api/admin/experiments`; `PUT /api/admin/experiments/:id` |
| `src/pages/Experiments.jsx:11`, `src/pages/ExperimentStatus.jsx:24` | `adminCall('adminExperiments', {action: 'set_status'})` | `admin.setExperimentStatus(id, status)` | `PATCH /api/admin/experiments/:id/status` |
| `src/pages/ExperimentStatus.jsx:17` | `adminCall('experimentOverview')` | `admin.experimentMonitor(id)` | `GET /api/admin/experiments/:id/status` |
| `src/pages/ExperimentStatus.jsx:34` | `functions.invoke('exportData')` with the password from sessionStorage (`:33`); bypasses `adminCall` | `admin.exportUrl(id, file)`: plain links | `GET /api/admin/experiments/:id/export/participants.csv`, `interactions.csv`, `events.csv` |
| new in the port | none | `admin.releaseParticipant(id, identifier)` | `POST /api/admin/experiments/:id/participants/release` |
| `src/api/base44Client.js:6-12` | `createClient({appId, token, functionsVersion, serverUrl: '', appBaseUrl})` | removed; `src/lib/api.ts` replaces it | none |
| `src/lib/app-params.js:1,19` | `getAccessToken()` from `@base44/sdk` | removed | none |
| `src/lib/AuthContext.jsx:26` | `app.getPublicSettings()` | removed | none |
| `src/lib/AuthContext.jsx:84`; `src/lib/PageNotFound.jsx:14` | `auth.me()` | removed | none |
| `src/lib/AuthContext.jsx:111,114` | `auth.logout()` | removed | none |
| `src/lib/AuthContext.jsx:120` | `auth.redirectToLogin()` | removed | none |
| `src/pages/Login.jsx:26` | `auth.loginViaEmailPassword()` | removed | none |
| `src/pages/Login.jsx:36`; `src/pages/Register.jsx:71`; `src/lib/authMfa.js:43`; `src/lib/authMfaFlow.js:111` | `auth.loginWithProvider()` | removed | none |
| `src/pages/Register.jsx:32,45,60` | `auth.register()`, `auth.verifyOtp()`, `auth.resendOtp()` | removed | none |
| `src/pages/Register.jsx:47`; `src/lib/authMfa.js:23`; `src/lib/authMfaFlow.js:50,90` | `auth.setToken()` | removed | none |
| `src/pages/ForgotPassword.jsx:19`; `src/pages/ResetPassword.jsx:28` | `auth.resetPasswordRequest()`, `auth.resetPassword()` | removed | none |

- **Raw `fetch` calls** to Base44 auth endpoints are all removed: `src/lib/authMfa.js:10,40`, `src/lib/authMfaFlow.js:29,100` and `src/pages/OAuthConsent.jsx:39,90`. They all target same-origin `/api/apps/...` paths (`src/lib/authMfa.js:6`, `src/lib/authMfaFlow.js:25`), so nothing collides with the port's own `/api` routes.
- **MFA session helpers** in `src/lib/authMfaFlow.js` are removed with their callers: `src/pages/Mfa.jsx:30-77`, `src/components/MfaFlow.jsx:15-84`, `src/components/MfaManage.jsx:26-109`, `src/components/MfaMethodSetup.jsx:46-91` and `src/components/MfaParts.jsx:21`.
- **No app-log, analytics or integrations call** exists in `src`. `src/pages/OAuthConsent.jsx:48` names `base44.auth.isAuthenticated()`, but only in a comment.
- **Plugin tracking.** The plugin options `navigationNotifier` and `analyticsTracker` (`vite.config.js:13-14`) may add page tracking, but their code is not in the export. The port drops the plugin.

#### `src/lib/api.ts`

- **Transport.** It is the only way the browser talks to the server. It uses same-origin `fetch` on relative `/api/...` paths, with JSON bodies and `cache: 'no-store'`. There is no base-URL setting and no `VITE_` variable: production is same-origin, and `pnpm dev` proxies `/api` (see Config files).
- **Admin credentials.** Admin methods send no credentials of their own; the browser sends the httpOnly cookie. The password travels once, in the body of `POST /api/admin/login`.
- **Participant credentials.** Participant methods take the token as their first argument and send it as `Authorization: Bearer <token>`. The join page keeps it: `src/lib/participant-storage.ts` reads and writes it under the key for the experiment and `?slot=`, in localStorage, or in sessionStorage once a final screen has moved it there (see Storage). The client holds no storage of its own, because only the page knows the experiment and the slot (stage 3).
- **Errors.** A non-2xx response throws `ApiError {message, status, code, fields}`, where `message` is `body.error` or 'שגיאת שרת' (the fallback in `src/lib/labAdmin.js:14`). Screens show `e.message`. They stop reading `e.response?.data?.error`, as they do today in `src/pages/JoinExperiment.jsx:76`, `src/pages/AdminLogin.jsx:20`, `src/pages/ExperimentStatus.jsx:40`, `src/components/lab/ParticipantLobby.jsx:37`, `src/components/lab/ParticipantGame.jsx:89,174` and `src/lib/labAdmin.js:14`.
- **Admin 401.** On any admin call except `login`, clear `['adminSession']` and go to `/admin-login`. On `login`, a 401 means a wrong password and shows 'סיסמה שגויה' (`src/pages/AdminLogin.jsx:19`).
- **Participant 401.** Delete the stored token and reload the public info, which picks the screen.
- **409 on `action`.** The body carries the current state and the caller's own participant status (rule 4, a stale version or a stale chance). The game screen applies that state, unlocks the buttons and shows no error. Today the 409 bodies already carry the state (`base44/functions/gameAction/entry.ts:56-59,102`), but the screen only shows the error (`src/components/lab/ParticipantGame.jsx:168-175`).
- **Correct answers.** Admin game responses include `correct_index`, because the editor (`src/components/lab/QuestionsEditor.jsx:5`) and the preview grading (`src/components/lab/QuizPreview.jsx:4`) need it. Participant responses never include it (rule 10). Rule 10's "never leave the server" is read as a rule about participant responses, as the comment at `db/migrations/0001_games.sql:89-90` and the conventions in `CLAUDE.md` now say (see "Decided without asking" in "## Open questions").
- **Shared types.** Request and response types live in `src` beside the client. `server/` may import them; `src/` never imports `server/`.
- **Method names** are a proposal. The routes are fixed in "## Server: functions and shared logic".

### Storage

| Key (storage) | Written and read at | Holds | Port |
|---|---|---|---|
| `lab_participant_<experimentId>`, plus `_<slot>` when `?slot=` is set (sessionStorage) | key `src/pages/JoinExperiment.jsx:11-12`; read `:33`; write `:74`; never cleared | the bare participant id, the only credential | localStorage, same key shape, holding the signed participant token; moved to sessionStorage under the same key once a done, excluded or dropped screen has been shown (rule 14, Q7); `src/lib/participant-storage.ts` |
| `gamelab_ui_` followed by the same key (sessionStorage) | new | none | stage 3: an entering participant's step on this tab, the instructions or the quiz, and the answers chosen but not sent, so a refresh returns to them; cleared when the participant leaves `entering` and by the 'זה לא אני / משתתף חדש' button |
| `lab_admin_authed` (sessionStorage) | write `src/pages/AdminLogin.jsx:16`; read `src/components/lab/AdminGate.jsx:3`; remove `src/components/lab/LabLayout.jsx:14` | `'true'` | none; the cookie, checked through `GET /api/admin/session` |
| `lab_admin_password` (sessionStorage) | write `src/pages/AdminLogin.jsx:17`; read `src/lib/labAdmin.js:5`, `src/pages/ExperimentStatus.jsx:33`; remove `src/components/lab/LabLayout.jsx:14` | the plain admin password, sent with every admin call | none; the cookie |
| `app-mfa-pkce:<appId>` (sessionStorage) | `src/lib/authMfa.js:32`; `src/lib/authMfaFlow.js:7,84-85,122` | PKCE verifier | removed |
| `base44_access_token`, `token` (localStorage) | removed on `?clear_access_token` (`src/lib/app-params.js:5-6,9-10`) | Base44 token | removed |
| SDK token store (unknown) | `getAccessToken()` (`src/lib/app-params.js:1,19`) | Base44 token | removed; location unknown from the export |
| `sidebar_state` (cookie) | `src/components/ui/sidebar.jsx:20,66` | sidebar state | removed with the unused file |

- **Rule 14.** Without `?slot=`, the key is `lab_participant_<experimentId>`. With `?slot=ANY`, it ends in `_ANY`. Two windows of one browser then hold two tokens and act as two participants.
- **Change from the reference.** sessionStorage gave each new tab an empty store, so a closed tab could not resume: entering the identifier again gets a 409 (`base44/functions/joinExperiment/entry.ts:33`). localStorage lets a reopened tab resume. It also means two tabs without `?slot=` act as one participant.
- **Token lifetime.** The token is opaque to the browser. It stays in localStorage while the participant is entering, waiting or playing. Once a done, excluded or dropped screen has been shown, it moves to sessionStorage under the same key: a reload of that tab still shows the payment or the reason, but a new tab starts at the identifier screen. It is deleted on a 401, including `token_expired` 2 hours after the window's session ends, and by the 'זה לא אני / משתתף חדש' button.
- **Shared computers (Q7).** A resumed session shows the masked identifier from the session response next to a 'זה לא אני / משתתף חדש' button. The done, excluded and dropped screens show the same button. It deletes the stored token and reloads the public experiment info.
- **Admin.** Nothing is stored in the browser. JavaScript cannot read the httpOnly cookie, so `AdminGate` asks the server.

### Polling and timers

| Where | Today | Port |
|---|---|---|
| Lobby, `src/components/lab/ParticipantLobby.jsx:4,40-42` | `lobbyJoin` at once, then every 10 s; stops on match, done or excluded (`:26-32`) | `POST /api/participant/lobby` every 1.5 s, one request at a time, and at once when the tab becomes visible; same stop conditions, plus `dropped` |
| Game state, `src/components/lab/ParticipantGame.jsx:6,95-96` | `gameState` at once, then every 10 s | `POST /api/participant/state` every 1.5 s while waiting for the other player, every 5 s otherwise |
| RoundSignal loop, `src/components/lab/ParticipantGame.jsx:12-15,101-135` | `RoundSignal.get` first after 2.5 s (`:135`), then every 2.5 s while waiting, 10 s otherwise, 1 s until a signal id arrives; backs off from 2.5 to 20 s after a 429 | removed |
| Realtime subscription, `src/components/lab/ParticipantGame.jsx:137-140,146` | `RoundSignal.subscribe` refreshes on every change to this interaction's signal | removed |
| Load report, `src/components/lab/ParticipantGame.jsx:33-38` | `reportLoad` after a 429, at most once a minute | removed |
| Countdown, `src/components/lab/ParticipantGame.jsx:150-156` | 250 ms tick against the browser clock | 250 ms tick against server time |
| Outside window, `src/pages/JoinExperiment.jsx:104-108` | next window computed once on the browser clock; never re-checks | `GET /api/participant/experiments/:id` every 5 s; shows the identifier screen once the window opens |
| Closed and full screens | closed never re-checks (`src/pages/JoinExperiment.jsx:103`); no full screen exists | same 5 s re-check (proposal), also on the closed screen shown after the last window, because a window can still be added |
| Instructions and quiz, `src/pages/JoinExperiment.jsx` | no timer | `GET /api/participant/session` every 60 s, as a heartbeat (Q14) |
| Monitor, `src/pages/ExperimentStatus.jsx:14,17` | experiment and overview every 5 s (`refetchInterval`) | keep 5 s, on `GET /api/admin/experiments/:id/status` and on the experiment |
| Copy link, `src/pages/ExperimentStatus.jsx:26` | 2 s "copied" timer | keep |
| Export, `src/pages/ExperimentStatus.jsx:36-38` | three downloads at 0, 500 and 1000 ms | three links, no timers |
| Scroll, `src/components/ScrollToTop.jsx:23-26` | 50 ms timer for hash links | keep |
| Toast and MFA timers, `src/components/ui/use-toast.jsx:28-34`, `src/components/MfaParts.jsx:191,242` | toast removal, copy feedback and resend cooldowns | removed with their files |

- **Waiting test.** "Waiting for the other player" keeps the reference's test (`src/components/lab/ParticipantGame.jsx:24-29`): the initial phase after the player's own choice, or a turn that belongs to the other player. The first state request still runs as soon as the screen mounts (`src/components/lab/ParticipantGame.jsx:95`).
- **One request at a time.** The next poll is scheduled when the response arrives, not with `setInterval`. A lobby poll from a waiting participant and every state poll on a live interaction count as a heartbeat (rule 7); a state poll that finds the interaction ended does not (Q21).
- **Entry screens.** The instructions and quiz screens call `GET /api/participant/session` every 60 seconds. It writes the heartbeat for an entering participant, so one who is still reading keeps counting toward the cap (Q14).
- **Action responses.** Every action response returns the new state. The client applies it at once and restarts the poll timer at the cadence that state needs. The same holds for `join`, `quiz`, and a lobby response that reports a match.
- **Stale responses.** A response whose state version is lower than the one on screen is ignored, so a slow poll cannot undo a newer action response. Today `apply` has no such check (`src/components/lab/ParticipantGame.jsx:54-71`). The port uses the interaction's `version` column (`db/migrations/0004_interactions.sql:73-74`).
- **Server time.** Each participant response carries the server's current time. The client keeps `offset = serverNow - local receive time` and computes the countdown as `deadline - (Date.now() + offset)`. When the countdown reaches 0, the client polls at once so the timeout result shows (proposal).
- **Background tabs.** The client polls at once when a hidden tab becomes visible again (proposal). Browsers slow timers in hidden tabs, and matching needs a heartbeat in the last 30 seconds (rule 8).
- **Screens that do not poll.** The done and excluded screens do not poll, as today. The instructions and quiz screens send only the 60-second session call (see "Entry screens"). The result screen sends nothing today either, yet the participant is already waiting: the server sets `status: 'waiting'` and `last_seen_at: null` when the interaction ends (`base44/shared/roundLogic.ts:298`). The 5-minute check then falls back to the record's update time and drops a participant who stays on the result screen too long, with left_while_waiting (`base44/functions/closeStaleInteractions/entry.ts:4,35-41,53`). Under the Q21 proposal, the result screen moves to the lobby after 10 seconds, or at once on a click.

### UI texts and behaviour the rules require

This covers UI only. Rule-logic differences are in "## Where the reference contradicts the rules".

#### Rule 13: choice feedback, whose turn, countdown

Today:

- **Lock.** A click sets `pending` (`src/components/lab/ParticipantGame.jsx:158-160`). The buttons get `disabled` (`src/components/lab/ParticipantGame.jsx:236,241`), and 'הבחירה נשלחת…' shows with a spinner (`:243-245`).
- **The lock is invisible.** The disabled buttons look unchanged. `src/components/lab/lab.css:1` styles `:disabled` only under `.lab-shell` and `.game-preview-dialog`, but the participant screens use `.participant-shell` (`src/pages/JoinExperiment.jsx:101-127`).
- **Choice note.** 'בחרת: X · ממתינים לשחקן האחר' shows only in the initial phase (`src/components/lab/ParticipantGame.jsx:208,247-249`), and it says 'האחר'.
- **Banners.** There is one banner for the player's own initial choice (`src/components/lab/ParticipantGame.jsx:226`), one for their own turn (`:227`) and one for the other player's turn (`:228`). Gaps:
  - no banner shows after the player's own initial choice;
  - on the player's own turn the banner waits for `ownerSeen` (`src/components/lab/ParticipantGame.jsx:205,227`), while the buttons already show (`:207`).
- **Countdown.** 'נותרו {n} שניות' (`src/components/lab/ParticipantGame.jsx:230`) uses the browser clock (`:152`), and the state carries no server time (`base44/shared/roundLogic.ts:498-522`). In the initial phase the deadline stays the player's own after they choose (`base44/shared/roundLogic.ts:494-495`), so their clock runs down to 0 while they wait. In a turn, both players see the turn owner's deadline, but only once the owner has seen the turn (`base44/shared/roundLogic.ts:496`).

Port:

- **Lock.** After a click, lock every decision button with a visible disabled style and show 'הבחירה נשלחת…'.
- **Choice note.** Once the server accepts a decision and the other player decides next, show 'בחרת: X · ממתינים לשחקן השני' in every phase. This is the rule's wording (Q8). X is the action the player chose or kept.
- **Banners.** One banner shows in every live state: your initial choice, waiting for the other player's initial choice, your turn, and the other player's turn.
- **Countdown.** It uses server time. During the player's own decision it shows their own deadline. While they wait, it shows the other player's deadline when the state has one, and no number otherwise (Q16).
- **Header.** The header shows the participant's own interaction number and learning or test flag (rule 8). Today it shows the interaction's values (`src/components/lab/ParticipantGame.jsx:212`; `base44/shared/roundLogic.ts:505-506`), which matching computes from the lower of the two counts (`base44/shared/matchmaking.ts:78-79,92`).

#### Rules 1 and 2: both players' points

Today:

- **Reveal and turns.** Once both have chosen, the panel shows both actions and the player's own points only, as 'הנקודות שלך' (`src/components/lab/ParticipantGame.jsx:218-222`). The other player's points are only in the payoff table below it (`src/components/lab/ParticipantGame.jsx:224`).
- **Result.** The result screen shows both final actions and the player's own points only (`src/pages/JoinExperiment.jsx:123`).

Port (Q19, revised at stage 1):

- **Panel.** From the reveal on, the panel shows both players' current actions and both players' current points: at the reveal, on every turn screen, and on the result screen, in both modes.
- **Table.** The payoff table stays as it is.

#### Rule 7: partner dropped

Today:

- **The partner sees no message.** On `cancelled`, `apply` calls `onCancelled({ reason: 'cancelled' })` (`src/components/lab/ParticipantGame.jsx:67-70`). `onCancelled` ignores the argument and opens the lobby (`src/pages/JoinExperiment.jsx:95`).
- **Partner texts exist only in dead code.** Texts about the partner dropping exist only in `base44/actors`, which is dead code (`base44/actors/GameRoom/entry.ts:347,372`).
- **The dropped player takes the same path.** The lobby then returns excluded (`base44/functions/lobbyJoin/entry.ts:70-76`), and the page shows 'ההשתתפות הסתיימה' with a reason (`src/components/lab/ParticipantLobby.jsx:32`; `src/pages/JoinExperiment.jsx:96,127`). The reason comes from the disconnect event (`base44/functions/lobbyJoin/entry.ts:17-18,30-34`). It is one of:
  - 'החיבור שלכם לא היה פעיל כשהגיע תורכם להחליט'
  - 'ההחלטה לא נפתחה אצלכם בזמן'

Port:

- **Partner notice.** The partner's state response reports the interaction's `end_reason` (`no_heartbeat` or `turn_not_seen`). The lobby shows a notice above the waiting text. The proposed wording adapts the actor sentence at `base44/actors/GameRoom/entry.ts:372` and uses rule 13's 'השני': 'השחקן השני התנתק באמצע האינטראקציה, והיא לא תיספר. מחפשים לכם שחקן חדש.' (Q17)
- **Dropped player.** They see the excluded screen with the text for their `drop_reason` (`no_heartbeat` or `turn_not_seen`) from the session response. A reload shows the same screen. A new join with the same identifier gets 409 `already_joined`, the same answer as for any existing identifier (see "joinExperiment"), so it does not reveal that they were dropped. Today a dropped or excluded participant gets its own text instead ('השתתפותך בניסוי זה הסתיימה.', `base44/functions/joinExperiment/entry.ts:30-31`).

#### Rule 6: second chance

Today:

- **Warning.** 'הזמן נגמר לפני שבחרתם פעולה. זוהי הזדמנות נוספת ואחרונה.' (`src/components/lab/ParticipantGame.jsx:216`) shows while `secondChance` is set and the phase is initial. The flag is per player (`base44/shared/roundLogic.ts:513`). The warning stays after the player chooses.
- **Countdown.** It restarts because `deadline` changes (`src/components/lab/ParticipantGame.jsx:150-156`).
- **Excluded player.** They see 'לא נענו ההחלטות בזמן הנדרש'. That Hebrew sentence is stored in `excluded_reason` (`base44/shared/roundLogic.ts:444`) and passed through unchanged (`base44/functions/lobbyJoin/entry.ts:28`).
- **Partner who did choose.** They return to the lobby with no message (`base44/shared/roundLogic.ts:446-448`), on the `cancelled` path above. The dead actor had 'השחקן האחר הוצא מהניסוי' (`base44/actors/GameRoom/entry.ts:347`).

Port:

- **Warning.** Show it with the fresh countdown, only until the player chooses.
- **Excluded player.** They see the `missed_both_chances` text, which stays 'לא נענו ההחלטות בזמן הנדרש'.
- **Partner.** When `end_reason` is `missed_both_chances`, they get a lobby notice worded for a timeout rather than a disconnect (proposal): 'השחקן השני לא בחר פעולה בזמן, והאינטראקציה לא תיספר. מחפשים לכם שחקן חדש.' (Q17)

#### Rule 16: experiment full

Today there is no cap and no full message anywhere in `src` or `base44/functions`. The only 'מלא' is the unrelated 'מערכת מלאה' (`src/components/lab/LabLayout.jsx:14`).

Port:

- **Full screen.** `GET /api/participant/experiments/:id` says whether the experiment is full. If it is, the page shows 'הניסוי מלא כרגע, נסו שוב בעוד כמה דקות' instead of the identifier form.
- **Race.** `POST /api/participant/join` can also report full when places run out between the two calls. The page shows the same message.
- **Re-check.** The full screen re-checks every 5 s and brings the form back when a place frees up (proposal).
- **Resume.** A participant with a valid token resumes through `GET /api/participant/session` whether or not the experiment is full.
- **Admin field.** `src/components/lab/ExperimentSettings.jsx` gets a participant-cap field, default 60 (proposal).

#### Rule 10: comprehension check

Today:

- **Grading.** The quiz receives questions without `correct` (`base44/shared/gameLogic.ts:3-11`; `base44/functions/experimentPublic/entry.ts:49`), and the server grades it (`src/pages/JoinExperiment.jsx:84`).
- **First failure.** It clears the answers and returns to the instructions (`src/pages/JoinExperiment.jsx:88`). The header adds ' · ניסיון שני' (`src/pages/JoinExperiment.jsx:112`), but no text says why. The quiz shows 'ניסיון {n} מתוך 2' (`src/pages/JoinExperiment.jsx:116`).
- **Second failure.** It shows 'לא עברתם את בדיקת ההבנה בשני הניסיונות' (`src/pages/JoinExperiment.jsx:87`).
- **Admin preview.** Only the admin preview explains a first failure: 'לפחות תשובה אחת אינה נכונה. קראו שוב את ההוראות ונסו פעם נוספת.' (`src/components/lab/PreviewFlow.jsx:8`).

Port:

- **First failure.** The flow is the same, driven by the response from `POST /api/participant/quiz`. A first failure returns to the instructions with a warning note. The proposed text is the preview sentence above (Q18).
- **Second failure.** It shows the excluded screen with the `quiz_failed` text, before any matching.
- **No answers leak.** The response reports only passed, attempt and excluded, with the participant's session. No per-question result and no correct answer reaches the browser: the session's game carries each question's text and options only (`readSession` in `server/participants.ts`).
- **Reload.** `GET /api/participant/session` returns the attempt number, so a reload keeps ' · ניסיון שני'. Today this is derived from `quiz_attempts` (`src/pages/JoinExperiment.jsx:54`).

### Packages

Dependencies (`package.json:15-79`):

| Package | Imported by | Port |
|---|---|---|
| `@base44/sdk` | `src/api/base44Client.js:1`, `src/lib/app-params.js:1` | remove; `src/lib/api.ts` |
| `@base44/vite-plugin` | `vite.config.js:1` | remove; the alias and proxy move into `vite.config.ts` |
| `@radix-ui/react-dialog` | `src/components/ui/dialog.jsx:4` | keep |
| 26 other `@radix-ui/react-*`: accordion, alert-dialog, aspect-ratio, avatar, checkbox, collapsible, context-menu, dropdown-menu, hover-card, label, menubar, navigation-menu, popover, progress, radio-group, scroll-area, select, separator, slider, slot, switch, tabs, toast, toggle, toggle-group, tooltip | removed ui files only | remove |
| `@tanstack/react-query` | `src/App.jsx:2`, `src/lib/query-client.js:1`, admin pages, `src/components/lab/ExperimentForm.jsx:3` | keep (5) |
| `class-variance-authority` | removed ui files only | remove |
| `clsx`, `tailwind-merge` | `src/lib/utils.js:1-2` (`cn`, used by `ui/dialog`) | keep |
| `cmdk`, `embla-carousel-react`, `input-otp`, `next-themes`, `react-day-picker`, `react-hook-form`, `react-resizable-panels`, `recharts`, `sonner`, `vaul` | removed ui files only | remove |
| `lucide-react` | kept screens, `src/components/ui/dialog.jsx:5` | keep |
| `react`, `react-dom` | kept screens, `src/main.jsx:1-2` | keep (18) |
| `react-quill-new` | `src/components/lab/InstructionsEditor.jsx:2-3` | keep |
| `react-router-dom` | `src/App.jsx:4`, pages | keep (6) |
| `tailwindcss-animate` | `tailwind.config.js:95`; dialog animations (`src/components/ui/dialog.jsx:21,34`) | keep |
| `@hello-pangea/dnd`, `@hookform/resolvers`, `@stripe/react-stripe-js`, `@stripe/stripe-js`, `canvas-confetti`, `date-fns`, `framer-motion`, `html2canvas`, `jspdf`, `lodash`, `moment`, `react-hot-toast`, `react-leaflet`, `react-markdown`, `three` | nothing; no import anywhere in the reference outside `package.json` | remove |

`jspdf` and `html2canvas` are confirmed unused. `react-hot-toast` appears only in a comment (`src/components/ui/use-toast.jsx:1`). The Base44 functions import only `npm:@base44/sdk`, so no server code uses these packages either. `zod` is not imported anywhere either, but it moves to the server table below, because the handlers validate requests with it (proposal).

Dev dependencies (`package.json:82-99`):

| Package | Used by | Port |
|---|---|---|
| `@eslint/js`, `eslint-plugin-react`, `eslint-plugin-react-hooks`, `eslint-plugin-unused-imports`, `globals` | `eslint.config.js:1-5` | keep |
| `eslint` | `package.json:9-10` | keep |
| `eslint-plugin-react-refresh` | nothing | remove |
| `@types/node`, `@types/react`, `@types/react-dom` | type checking | keep |
| `@vitejs/plugin-react` | `vite.config.js:2` | keep |
| `vite` | `vite.config.js:3`; the lockfile pins 8.2.0, which needs Node 20.19+ or 22.12+ (`package-lock.json:9733-9750`) | keep |
| `autoprefixer`, `tailwindcss` (3.4) | `postcss.config.js:3-4`, `src/index.css:3-5` | keep |
| `postcss` | loaded by Vite | keep |
| `typescript` | `package.json:11` | keep |
| `baseline-browser-mapping` | no import; `browserslist` already depends on it (`package-lock.json:3289-3310`) | remove |
| `nitro` | nothing; only a comment in `.gitignore:19-22` | remove |

Stage 0 added the lint and type-check packages: `typescript` 6.0 (`typescript-eslint` 8 supports TypeScript below 6.1), `eslint` 10 with `@eslint/js`, `typescript-eslint`, `globals` and `@types/node`. The server, database and test packages come with the code that needs them:

| Package | Used for | Added in |
|---|---|---|
| `@neondatabase/serverless` | the `Pool` over WebSocket in `server/db/neon.ts`; Node 24 has a global `WebSocket`, so no `ws` | stage 0 |
| `@electric-sql/pglite` | an in-process Postgres for the migration and handler tests | stage 0 |
| `vitest` | engine, migration and handler tests; `vite` is its peer, and the frontend uses the same one | stage 0 |
| `tsx` | runs `scripts/migrate.ts`, `scripts/dev-api.ts` and the seed script | stage 0 |
| `@playwright/test` | end-to-end tests: the config and an API smoke test (`e2e/health.spec.ts`) in stage 0; the admin screens in Chromium and the admin API over HTTP from stage 2 | stage 0 |
| `ignore` | `tests/deploy.test.ts` checks `.gitignore` and `.vercelignore` with the matcher the Vercel CLI uses | stage 0 |
| `zod` | request validation in the handlers | stage 2 |
| `@fontsource/heebo` | the Heebo font served with the app, weights 300-800 imported in `src/main.jsx` (Q36) | stage 3 |

### Config files

| File | Today | Port |
|---|---|---|
| `vite.config.js` | Base44 plugin (`:1`, `:8-16`: `legacySDKImports`, `hmrNotifier`, `navigationNotifier`, `analyticsTracker`, `visualEditAgent`) plus `react()` (`:17`); no `resolve.alias` and no proxy | `vite.config.ts`: `react()` only; `resolve.alias` maps `'@'` to `./src`; `server.proxy` sends `/api` to the local server that `scripts/dev-api.ts` starts |
| `jsconfig.json` | `'@/*'` maps to `./src/*` (`:4-6`); `react-jsx` (`:7`); bundler resolution (`:9`); `checkJs` (`:12`); `types: []` (`:17`); narrow `include` (component `.js` files, page `.jsx` files and the missing `src/Layout.jsx`, `:19`); excludes the absent `src/vite-plugins` (`:20`) | `tsconfig.json` with the same alias, JSX and resolution; `vite/client` types; strict for new `.ts`/`.tsx`; `allowJs` without `checkJs` for the ported `.jsx` screens (proposal); covers `api/`, `server/`, `src/`, `scripts/`, `tests/` for `pnpm typecheck`, split into browser and Node configs if needed |
| `tailwind.config.js` | Tailwind 3; CommonJS (`module.exports` at `:2`, `require` at `:95`) in a `type: module` package (`package.json:5`); content globs already include `ts` and `tsx` (`:4`); chart and sidebar colours (`:47-63`); accordion animation (`:71-92`) | keep Tailwind 3, because kept screens use utilities such as `animate-spin` and `mb-5` that `lab.css` does not define; convert to ESM; drop the chart and sidebar colours and the accordion animation, which only removed ui files use |
| `postcss.config.js` | `tailwindcss` and `autoprefixer` (`:3-4`) | keep |
| `components.json` | shadcn CLI settings: `new-york` (`:3`), `tsx: false` (`:5`), aliases (`:13-19`) | remove; the kit shrinks to `dialog.jsx` |
| `eslint.config.js` | lints `src/components/**`, `src/pages/**` and a missing `src/Layout.jsx` (`:9-13`); ignores `src/lib` and ui (`:14`). The recommended configs spread at `:15-16` lose their `languageOptions`, `plugins` and `rules` to the keys at `:17`, `:32` and `:37`, so only the listed rules run (`:38-57`). The unknown-property ignores name `cmdk-input-wrapper` and `toast-close` from removed ui files (`:53-56`) | keep the plugins and rules; lint all of `src` (including `src/lib/api.ts`), `api/`, `server/`, `scripts/`, `tests/` and `e2e/`; add `typescript-eslint`; give the recommended configs their own array entries; drop `src/Layout.jsx` and the two ignores |
| `index.html` | `lang="en"` and no `dir` (`:2`); favicon from base44.com (`:5`); `<link rel="manifest" href="/manifest.json">` (`:7`), although the export has no `public/` folder; title 'Base44 APP' (`:8`); entry `/src/main.jsx` (`:12`) | `lang="he" dir="rtl"`; title 'GameLab'; a local favicon in `public/`; no manifest link; same entry |
| `package.json` | name `base44-app` (`:2`); npm scripts (`:6-13`); `typecheck` runs `tsc -p ./jsconfig.json` (`:11`) | new name; the pnpm scripts listed in CLAUDE.md; `packageManager` for corepack; `engines.node` `24.x` (set in stage 0; Vite 8 needs 20.19+ or 22.12+) |
| `package-lock.json` | npm lockfile v3 (`:4`) | not copied; pnpm writes `pnpm-lock.yaml` |
| `.npmrc` | 7-day release-age cooldown (`:6`) with `@base44/*` exempt (`:12`) | drop the exemption; keep a cooldown only through pnpm's own setting |
| `.gitignore` | env files with no `.env.example` exception (`:2-3,35`); Nitro output (`:19-22`); `.vite` (`:36`); `base44/.app.jsonc` (`:37`) | not copied; the repo-root `.gitignore` already covers `node_modules`, `dist`, env files (keeping `.env.example`), `.vercel`, logs and `docs/private/`. Stage 0 added `.vite/`, `.pglite/`, `coverage/`, `test-results/`, `playwright-report/`, `blob-report/`, `playwright/.cache/`, `playwright/.auth/`, `*.tsbuildinfo`, and exports and dumps in any folder (`*.csv`, `*.dump`, `*.sql` except `db/migrations`, `*.sql.*`), so participant data never reaches this public repo. `.vercelignore` keeps the same files, the docs, the tests and the reference out of deployments |
| `README.md`, `AGENTS.base44-original.md`, `CLAUDE.base44-original.md` | Base44 workflow (`README.md:21-33`, including that plain `npm run dev` fails every `/api` call, `:32`) | not copied |
| `base44/config.jsonc` | Base44 site build settings (`:3-8`); app name 'GameLab חוקרים משחקים' (`:2`) | not copied; the Vercel project settings replace it |
| `base44/entities`, `functions`, `shared`, `workflows` | server side | see "## Data model" and "## Server: functions and shared logic"; `base44/actors` is dead code |
| `vercel.json` (new) | none | stage 0 set `maxDuration` (30 s, above the database timeouts) for `api/*.ts`, with `"framework": null` and `"outputDirectory": "public"` until there was an `index.html`. Stage 2 switched to `"vite"` and `"dist"` and added the `/api/admin/:path*` rewrite and the SPA fallback `/((?!api/).*)` to `/index.html`, so deep links load; stage 3 added `/api/participant/:path*` |
| `public/` (new) | absent | `robots.txt` (stage 0, `Disallow: /`), which Vite copies into `dist`, and a favicon |

New frontend code is TypeScript (`src/lib/api.ts`). The ported screens stay `.jsx` until someone edits them.

## Where the reference contradicts the rules

Each rule below lists the places where the reference behaves differently from the rule, checked against the code. Citations are relative to `reference/base44`. `base44/actors` is dead code from a version that never worked: it is cited only for its texts and is not mapped. "Port:" says what the new app does instead. Where that depends on an open question, it describes the proposal.

### Rule 1: Reactive mode

- **A simultaneous initial choice can be lost.** Both requests write against the same `state_version`. The loser's guarded update matches no row, and `transition` returns null (`base44/shared/roundLogic.ts:148-157`). `gameAction` then answers 200 with the reloaded state, in which `myAction` is still null. It writes no event and shows no error (`base44/functions/gameAction/entry.ts:90-97`), and the buttons simply come back (`src/components/lab/ParticipantGame.jsx:206-207`). The partner's first `gameState` call can cause the same loss, because the initial stamp is also a guarded write (`base44/functions/gameState/entry.ts:32-37`). So a choice made in time is dropped, and a player who does not click again times out (rule 6). Port: every action runs in one transaction that locks the interaction row, so both choices apply.
- **Stale or repeated actions apply to the current turn.** An action does not say which decision it answers. `advance()` runs first in the same request (`base44/functions/gameAction/entry.ts:34`), and the action then applies to whatever turn is current (`base44/functions/gameAction/entry.ts:100-124`). A delayed request can decide a turn the player never saw, recorded with `seen_at` = now and `decision_ms` = 0 (`base44/functions/gameAction/entry.ts:104-105`). Rule 4 gives the concrete case. Port: turn actions carry the state version the client last saw, and a stale action gets 409 with the current state.
- **The reveal shows only the player's own points.** After both choices, the panel shows both actions but only 'הנקודות שלך' (`src/components/lab/ParticipantGame.jsx:218-222`). The other player's points appear only in the payoff table (`src/components/lab/ParticipantGame.jsx:224`). Spec sections 7 and 8 require both players' current points on screen, and the table alone does not meet that (Q19, revised at stage 1). Port: the reveal and every turn screen show both players' current actions and current points.

What matches: the other player's choice stays hidden until both have chosen (`base44/shared/roundLogic.ts:483-486`, `base44/shared/roundLogic.ts:515-517`), and the browser cannot read `Interaction` or `Event` rows (`base44/entities/Interaction.jsonc:167-172`, `base44/entities/Event.jsonc:55-60`). The turn order (one end rule in `keepTurn`, and a change always passes the turn) and the recorded draw also match (`base44/shared/roundLogic.ts:305-340`, `base44/shared/roundLogic.ts:344-365`).

### Rule 2: One-shot mode

- **The lost simultaneous choice from rule 1 happens here too.** One-shot mode is a single simultaneous choice, and the losing request gets 200 with no event (`base44/functions/gameAction/entry.ts:90-97`). A player who chose in time can end up with no choice on record. Port: the locked transaction applies both choices and writes the completion together with the second choice. The reference uses two separate writes (`base44/functions/gameAction/entry.ts:90`, `base44/functions/gameAction/entry.ts:93-96`).
- **The result screen shows only the player's own points** (`src/pages/JoinExperiment.jsx:123`), as in rule 1. Port: it shows both players' final actions and points (Q19, revised at stage 1).

What matches: one-shot mode opens no turn phase and records no first mover (`base44/functions/gameAction/entry.ts:73-75`, `base44/shared/roundLogic.ts:256-270`, `base44/shared/roundLogic.ts:379-382`).

### Rule 3: Decision deadlines from seen_at

- **An initial decision nobody saw still has a deadline.** If a player never opens the screen, their window counts from the interaction start (`base44/shared/roundLogic.ts:45-49`, used at `base44/shared/roundLogic.ts:391-394`). Their timeout events record `seen_at` = `started_at` (`base44/shared/roundLogic.ts:404-412`, `base44/shared/roundLogic.ts:431-439`). No response ever showed them the decision, so under the rule there is no `seen_at` and no deadline. Port: no `seen_at`, no deadline. The schema allows `pN_deadline` only after `pN_seen_at` (`db/migrations/0004_interactions.sql:103-107`). Q1 and Q12 decide what ends such a decision.
- **The second-chance clock starts when someone notices the expiry.** `initial_startN` is set to now at detection (`base44/shared/roundLogic.ts:406`), and the detecting call can be the partner's poll or the sweep. The player may see the second chance only on a later call, up to 10 s later (`src/components/lab/ParticipantGame.jsx:6`, `src/components/lab/ParticipantGame.jsx:13`). Port: the second chance opens a new decision, and the timed-out player's own next response stamps its `seen_at`.
- **The initial stamp can lose a race.** It is a guarded write (`base44/functions/gameState/entry.ts:32-37`). When it loses, the reply shows a deadline computed from `started_at`, and the real stamp lands on a later call. The stored `seen_at` then falls after the first response that showed the decision, and the deadline on screen differs from the stored one. Port: the stamp is a column write inside the locked transaction that builds the response.
- **The turn stamp is best-effort.** `markOwnerSeen` swallows a failed write (`base44/shared/roundLogic.ts:196-203`). The reply then shows the turn with no deadline, and the clock starts on a later call. A decision made in that state records `seen_at` = now and `decision_ms` = 0 (`base44/functions/gameAction/entry.ts:104-105`). Port: the stamp is written in the same locked transaction.
- **The turn stamp can land on the wrong turn.** `markOwnerSeen` checks a copy of the row that may be stale, and writes with no guard (`base44/shared/roundLogic.ts:190-197`). A slow request that read "my turn, unseen" can write `owner_seen_at` and `turn_deadline` after the player has already acted. That starts the partner's clock before the partner has seen the turn, and it skips the 45 s unseen check (`base44/shared/roundLogic.ts:455`). Port: the stamp is written under the row lock, and only for the caller's own pending decision.
- **A late initial click becomes an instant second-chance choice.** In the same request, `advance()` first applies the second chance (`base44/functions/gameAction/entry.ts:34`). The click is then accepted with `seen_at` = now and `decision_ms` = 0 (`base44/functions/gameAction/entry.ts:62`, `base44/functions/gameAction/entry.ts:83`). The click answered the first window, and nothing had shown the second chance yet. Port: the timeout is applied and the click is not. The reply shows the second chance and stamps its `seen_at` (Q11). The click carries `chance: 1`, so it is refused with 409 `stale_chance` even when the player's own poll has already shown the second chance (see "Stale-action protection").

What matches: the turn clock starts with the first response that shows the turn, including the reply to a player's own initial choice (`base44/shared/roundLogic.ts:188-204`, `base44/shared/roundLogic.ts:354-359`).

### Rule 4: Initial choice once

- **A concurrent duplicate gets 200, not 409.** Both requests read no stored choice. The loser's write fails, and it answers 200 with the reloaded state (`base44/functions/gameAction/entry.ts:90-97`). No event is written, but the status code is wrong. Port: the second request waits for the row lock, sees the stored choice and gets 409.
- **Validation runs before the 409 check.** A repeat sent with `keep` or a bad index gets 400 (`base44/functions/gameAction/entry.ts:43-49`). Port: any repeated initial choice gets 409.
- **After the turn phase opens, a repeated initial click becomes a turn decision.** The server handles the request as a turn action (`base44/functions/gameAction/entry.ts:100-124`). If the clicker holds the turn, the same index is recorded as `keep` and any other index as `change`. Only the client lock prevents this (`src/components/lab/ParticipantGame.jsx:158-160`). The second attempt then writes an event and decides a turn with a click that was not meant for it, which breaks rules 1 and 4. Port: each action names its kind (`POST /api/participant/action` with `{kind: 'initial', actionIndex, chance}`, `{kind: 'change', actionIndex, version}` or `{kind: 'keep', version}`), and a repeated `initial` gets 409 and writes nothing.
- **The first attempt itself can vanish** (rule 1). Port: see rule 1.

What matches: a second attempt after the choice is stored gets 409 and writes no event (`base44/functions/gameAction/entry.ts:53-60`).

### Rule 5: Turn timeout

- **An action made in time can lose to a timeout.** Each request reads its own clock (`base44/functions/gameAction/entry.ts:18`, `base44/functions/gameState/entry.ts:15`), and whichever guarded write lands first wins (`base44/shared/roundLogic.ts:152-157`). If the partner's poll applies the timeout first, the action's write fails, and it answers 200 with the timed-out state (`base44/functions/gameAction/entry.ts:111`, `base44/functions/gameAction/entry.ts:122`). A decision that passed its own deadline check is recorded as `timeout`. Port: actions and polls queue on the row lock, and the engine judges each one against database time read after the lock. A decision either lands before the deadline or becomes the timeout, never both (Q11).

What matches: the timeout itself. It writes a `timeout` event with `is_timeout`, keeps the current action, and then follows the keep path (`base44/shared/roundLogic.ts:463-476`).

### Rule 6: Initial-choice timeouts

- **A 45 s staleness check runs before the chances.** A due player whose game heartbeat is more than 45 s old is dropped as `no_heartbeat`, with no second chance (`base44/shared/roundLogic.ts:397-398`). A player who never opened the screen keeps the interaction start as their heartbeat (`base44/shared/matchmaking.ts:111-112`). So that player is excluded, as the rule says, only if the decision time is 22 s or less and both expiries are noticed within 45 s of the start. Otherwise they are dropped: at the first expiry if it is noticed more than 45 s after the start, and at the second expiry if not. Port: follows Q1, Q2, Q12 and Q27. Under these decisions, the outcome depends on what the player received and on their own heartbeat, not on the decision time.
- **One expiry can go unrecorded.** Sometimes one call finds two expiries at once: one player's second window and the other player's first. Then only the exclusion branch runs (`base44/shared/roundLogic.ts:400`, `base44/shared/roundLogic.ts:419-449`). The second player gets no `timeout_second_chance` event and goes back to the pool. Port: the transaction that ends the interaction also applies the other player's passed limits, so the second player's expiry gets its `timeout_second_chance` event (see "Time and version" in "Interaction state machine").
- **Exclusion writes are best-effort.** The participant updates swallow errors (`base44/shared/roundLogic.ts:443-448`). If the `excluded` write fails, the participant stays `playing`, and `lobbyJoin` returns them to the pool after 30 s (`base44/functions/lobbyJoin/entry.ts:94-110`). An excluded player can then play again. Port: the participant updates commit together with the interaction's end.
- **The end reason is not stored.** The interaction has no `end_reason`. The export rebuilds `missed_both_chances` from the last `timeout_excluded` event (`base44/shared/gameLogic.ts:82-89`), so a lost event leaves it blank. `excluded_reason` holds the Hebrew sentence 'לא נענו ההחלטות בזמן הנדרש' instead of a code (`base44/shared/roundLogic.ts:444`). Port: `interactions.end_reason` and `participants.excluded_reason` both hold `missed_both_chances` (see [Data model](#data-model)). The Hebrew sentence becomes the message shown for that code.
- **The fresh deadline starts at detection,** not when the player sees it. Port: see rule 3.

What matches: the second chance is for that player only, exclusion comes only after the player's own second window, and the other player goes back to the pool (`base44/shared/roundLogic.ts:400-448`).

### Rule 7: Dropout

- **Not every state call is a heartbeat.** `gameState` writes the game heartbeat only when the stored one is more than 20 s old (`base44/functions/gameState/entry.ts:44-46`). Turn actions never write it; only the initial choice does (`base44/functions/gameAction/entry.ts:66`). `lobbyJoin` writes it only after 15 s (`base44/functions/lobbyJoin/entry.ts:121-126`). With 10 s polls, a connected player's heartbeat can be about 30 s old. Port: every state call on a live interaction writes the heartbeat; once the interaction has ended, none is written until the next lobby or session call (Q21).
- **The 40 s check waits for the deadline.** Staleness is tested only after the turn deadline has passed (`base44/shared/roundLogic.ts:458-462`). A turn holder who vanished keeps the partner waiting until their deadline, and the editor allows decision times up to 3600 s (`src/components/lab/ExperimentSettings.jsx:5`). Port: the 40 s check applies whether or not the deadline has passed (Q2).
- **The initial phase uses different checks.** It has no `turn_not_seen`, and its 45 s staleness test runs only after the deadline (`base44/shared/roundLogic.ts:11`, `base44/shared/roundLogic.ts:391-398`). Port: Q1, Q2 and Q12.
- **When both players are stale in the initial phase, only role 1 is dropped.** `due.find` takes the first stale player in role order, and `dropOut` returns the other one to the pool even if they are silent too (`base44/shared/roundLogic.ts:397-398`, `base44/shared/roundLogic.ts:252`). Port: each player is judged on their own limits (Q12, Q20, Q27).
- **The partner sees no message.** Both players get the same `cancelled` status with no reason (`base44/shared/roundLogic.ts:487-491`), and the client goes straight back to the lobby (`src/components/lab/ParticipantGame.jsx:67-70`, `src/pages/JoinExperiment.jsx:95`). Partner texts exist only in the dead actors (`base44/actors/GameRoom/entry.ts:347`, `base44/actors/GameRoom/entry.ts:372`). Port: the state response tells the remaining player why the interaction ended, and the lobby shows a notice above the waiting text (text: Q17).
- **The reason lives only in the disconnect event.** The interaction stores no `end_reason` and the participant stores no reason. The export and the excluded screen read it back from the event (`base44/shared/gameLogic.ts:82-89`, `base44/shared/gameLogic.ts:156-162`, `base44/functions/lobbyJoin/entry.ts:24-35`), so a lost event loses the reason. Port: `interactions.end_reason` and `participants.drop_reason`, written with the `disconnect` event in one transaction.
- **A failed drop write lets the player back in.** `dropOut` swallows participant-update errors (`base44/shared/roundLogic.ts:251-252`). A player left in `playing` is returned to the pool after 30 s (`base44/functions/lobbyJoin/entry.ts:94-110`). Port: the drop commits together with the interaction's end.
- **The quiz route brings a dropped player back.** `submitQuiz` has no status check, so correct answers set a dropped participant to `waiting` (`base44/functions/submitQuiz/entry.ts:19-31`). Port: the quiz route accepts only `entering` participants (rule 10).
- **A case variant of the identifier rejoins as a new participant** (`base44/functions/joinExperiment/entry.ts:9`). Port: see rule 12.

What matches: `turn_not_seen` after 45 s unseen (`base44/shared/roundLogic.ts:453-457`). The dropped player is told the reason, and the normal screens refuse them (`base44/functions/lobbyJoin/entry.ts:24-35`, `base44/functions/lobbyJoin/entry.ts:70-76`, `base44/functions/joinExperiment/entry.ts:30-32`). The interaction does not count toward the partner's quota (`base44/shared/roundLogic.ts:235-254`).

### Rule 8: Matching

- **Pairing is not random.** `pickPartner` prefers a candidate at the same stage, then one whose last partner is not the caller, then the oldest heartbeat, then the smaller id (`base44/shared/matchmaking.ts:35-48`). Port: uniform random among live candidates (Q3).
- **The last-partner check is one-sided.** It tests only the candidate's `last_partner_id` (`base44/shared/matchmaking.ts:39`). After A-B and then B-C, A can get B again. Port: a pair is skipped when either side's last partner is the other, as long as someone else is waiting.
- **Last-partner avoidance works only inside the same-stage pool.** If the only same-stage candidate is the last partner, the two are paired again even though others are waiting (`base44/shared/matchmaking.ts:37-40`). Port: no stage pool (Q3).
- **Numbering is per interaction.** Both players get the number and test flag of the lower stage (`base44/shared/matchmaking.ts:78-80`, `base44/shared/matchmaking.ts:91-92`). The player who is further along gets the wrong number. They can finish without ever playing a test interaction, and are then paid from a learning interaction (`base44/shared/gameLogic.ts:27-37`). Port: each side keeps its own number and test flag (`db/migrations/0004_interactions.sql:19-24`).
- **A claim can be undone, so one participant can be matched twice.** `lobbyJoin`'s heartbeat write always sets status to `waiting` (`base44/functions/lobbyJoin/entry.ts:121-126`). Another participant may claim the caller after this request read the row (`base44/functions/lobbyJoin/entry.ts:65-68`). The write then undoes that claim, and the caller can be claimed into a second interaction. Port: the lobby call refreshes the heartbeat and matches in one transaction that holds the experiment's advisory lock.
- **Match creation is not atomic.** Failures after the interaction is created are ignored (`base44/shared/matchmaking.ts:129-146`). If the partner's `last_interaction_id` is not written, they never find the interaction and are returned to the pool after 30 s (`base44/functions/lobbyJoin/entry.ts:105-109`). The abandoned interaction later drops or excludes them, although they were present. Port: the claims, the interaction, its start event and both participant updates commit together.

What matches: only participants with a heartbeat in the last 30 s are matched, and roles are drawn at random (`base44/shared/matchmaking.ts:15-19`, `base44/shared/matchmaking.ts:81-82`).

### Rule 9: Waiting participants dropped

- **There is no session end.** The sweep uses the latest `closes_at` across all of the experiment's windows (`base44/functions/closeStaleInteractions/entry.ts:42-48`), and `closes_at` is when joining closes ('סגירת הצטרפות', `src/components/lab/WindowsEditor.jsx:7`). A waiting participant from the first window is not dropped until joining closes for the last window. Once that time passes, the next run drops everyone between interactions, in the middle of their sequence. Port: each window has its own `session_ends_at`, and the participant's own window applies (`db/migrations/0002_experiments.sql:52-66`, Q9).
- **Only the 5-minute sweep applies the rule.** The workflow runs every 5 minutes (`base44/workflows/CloseStaleInteractions.jsonc:33`), and `lobbyJoin` never applies the rule. A participant silent for over 5 minutes who polls again before the sweep gets a fresh heartbeat and can be matched (`base44/functions/lobbyJoin/entry.ts:121-128`). Port: the lazy sweep applies the rule at the start of lobby requests. The lobby handler also checks the caller's own heartbeat before refreshing it.
- **The sweep may never run.** It requires a Base44 platform admin user (`base44/functions/closeStaleInteractions/entry.ts:9-11`), and the scheduled call passes no arguments (`base44/workflows/CloseStaleInteractions.jsonc:11-17`). Whether that call passes the check is unknown from the export. If it does not, this rule never applies, and interactions that both players abandoned stay in progress. Port: the lazy sweep needs no credential, and `GET /api/sweep` checks `CRON_SECRET`.
- **The drop does not require status `waiting`.** The update filters by id only (`base44/functions/closeStaleInteractions/entry.ts:50-55`). A participant matched between the read and the write is marked dropped in the middle of an interaction. `completeRound` later sets them back to `waiting` or `done` (`base44/shared/roundLogic.ts:290-298`). Port: `UPDATE ... WHERE status = 'waiting'` inside the sweep transaction.

What matches: the 5-minute silence limit (`base44/functions/closeStaleInteractions/entry.ts:4`, `base44/functions/closeStaleInteractions/entry.ts:35-41`).

### Rule 10: Comprehension check

- **Matching does not require a passed check.** `lobbyJoin` turns an `entering` participant into `waiting` and matches them (`base44/functions/lobbyJoin/entry.ts:121-128`). Only the UI keeps them out of the lobby (`src/pages/JoinExperiment.jsx:53`). Port: `POST /api/participant/lobby` refuses a participant who has no passed attempt.
- **The quiz route checks neither status nor attempts.** An excluded participant who answers correctly on a third attempt becomes `waiting`, still marked `quiz_failed`. A waiting, playing or done participant who submits again has their status overwritten (`base44/functions/submitQuiz/entry.ts:11-31`). Port: `POST /api/participant/quiz` accepts only `entering` participants with fewer than two attempts. The database allows only attempts 1 and 2, once each (`db/migrations/0003_participants.sql:75`, `db/migrations/0003_participants.sql:83`).

What matches: correct answers never leave the server (`base44/shared/gameLogic.ts:1-11`, `base44/functions/experimentPublic/entry.ts:49`, `base44/functions/joinExperiment/entry.ts:54`, `base44/shared/roundLogic.ts:504`), and two failures exclude the participant with `quiz_failed` (`base44/functions/submitQuiz/entry.ts:22-30`). A game with no questions passes an empty quiz: see Q10.

### Rule 11: Payment draw

- **The draw reads at most 200 completed interactions of the whole experiment.** It reads them unsorted and filters them in memory (`base44/shared/roundLogic.ts:285-289`, `base44/functions/lobbyJoin/entry.ts:38-45`). Past 200 rows, the participant's test interaction can be missing, so the draw falls back to a learning interaction or pays 0 (`base44/shared/gameLogic.ts:31-38`). It is unknown from the export whether this read sees the interaction completed a moment earlier. Port: the completing transaction reads that participant's own completed interactions, with no limit.
- **Mixed-stage pairs can leave a participant with no test interaction** (rule 8), so their draw is always a learning interaction. Port: per-participant numbering (rule 8).
- **The draw is not atomic.** The interaction completes first, and the participant updates follow as plain writes (`base44/shared/roundLogic.ts:271-300`). If one fails, the participant stays `playing` without the new count, and replays that interaction number after the 30 s release. The `lobbyJoin` fallback draw has no guard against running twice (`base44/functions/lobbyJoin/entry.ts:112-118`). It also draws again for a done participant whose status the quiz route reset (rule 10). Port: the draw, the count and status `done` commit together with the interaction's end, and the database ties `done` to a payment (`db/migrations/0003_participants.sql:57-59`).

What matches: 80% the test interaction, 20% a random learning interaction, and amount = points × conversion (`base44/shared/gameLogic.ts:26-41`). The two conversion sources are listed under Other reference defects.

### Rule 12: Identifiers

- **No lowercasing.** The identifier is only trimmed (`base44/functions/joinExperiment/entry.ts:9`), so 'ABC' and 'abc' become two participants. Port: the server trims and lowercases before any query or insert, then applies the character rule in Q24. The database refuses any identifier that breaks either (`db/migrations/0003_participants.sql:42-47`).
- **Uniqueness is check-then-create.** Two concurrent joins with the same identifier both create a participant (`base44/functions/joinExperiment/entry.ts:27-43`). The Enter key in the join field ignores the busy flag, so a repeated Enter can trigger this from one browser (`src/pages/JoinExperiment.jsx:110`). Port: `UNIQUE (experiment_id, identifier)` (`db/migrations/0003_participants.sql:48`), with a violation mapped to 409.

What matches: one participant per identifier across all windows; the lookup has no window filter (`base44/functions/joinExperiment/entry.ts:27`).

### Rule 13: Participant game UI

- **The waiting text differs.** The reference shows 'בחרת: X · ממתינים לשחקן האחר' (`src/components/lab/ParticipantGame.jsx:247-249`), while the rule says 'ממתינים לשחקן השני'. Port: the rule's text (Q8).
- **No 'בחרת: X' note after a turn decision.** The note appears only in the initial phase (`src/components/lab/ParticipantGame.jsx:208`). After a keep or a change, the player sees only 'המערכת ממתינה להחלטת השחקן האחר' (`src/components/lab/ParticipantGame.jsx:228`). Port: the note follows every decision that leaves the player waiting.
- **Locked buttons look unlocked.** The buttons are disabled while a choice is sent (`src/components/lab/ParticipantGame.jsx:236`, `src/components/lab/ParticipantGame.jsx:241`). But the dimmed `:disabled` style applies only inside `.lab-shell` and the preview dialog (`src/components/lab/lab.css:1`), while the game renders inside `.participant-shell` (`src/pages/JoinExperiment.jsx:121`). The game buttons keep their colours and hover effect (`src/components/lab/lab.css:44-48`). Port: a visible locked style.
- **A turn holder can see buttons with no "your turn" banner.** The banner needs `ownerSeen` (`src/components/lab/ParticipantGame.jsx:205`, `src/components/lab/ParticipantGame.jsx:227`). When the seen stamp fails (rule 3), the reply shows the buttons but neither the banner nor a countdown (`base44/shared/roundLogic.ts:196-203`, `src/components/lab/ParticipantGame.jsx:207`). Port: the stamp cannot fail on its own (rule 3), and the screen always names whose turn it is.
- **The countdown uses the browser clock.** It subtracts `Date.now()` from the server deadline with no correction (`src/components/lab/ParticipantGame.jsx:150-156`). The waiting player also sees the partner's turn deadline only on their next 10 s poll (`src/components/lab/ParticipantGame.jsx:6`), because the seen stamp does not update the signal record the client watches (`base44/shared/roundLogic.ts:188-204`). Port: each state response carries the server time, and the client counts against it. Waiting players poll every 1.5 s.
- **After the initial choice, the countdown shows the player's own deadline.** `stateFor` returns it whether or not the player has chosen, so it runs down to 'נותרו 0 שניות' while they wait (`base44/shared/roundLogic.ts:492-496`, `src/components/lab/ParticipantGame.jsx:230`). Port: Q16.

What matches: the click lock and 'הבחירה נשלחת…' (`src/components/lab/ParticipantGame.jsx:158-160`, `src/components/lab/ParticipantGame.jsx:243-245`).

### Rule 14: Testing slot

No contradiction found. The join page reads `?slot=` and stores the participant id under `'lab_participant_' + experimentId + '_' + slot`. Without the parameter, it uses the plain key (`src/pages/JoinExperiment.jsx:11-12`, `src/pages/JoinExperiment.jsx:33`, `src/pages/JoinExperiment.jsx:74`). Nothing generates such links: the status page copies only `/join/:id` (`src/pages/ExperimentStatus.jsx:26`, `src/pages/ExperimentStatus.jsx:52`). The reference uses sessionStorage, which is already per tab. The port keeps the same key shape in localStorage (Q7), where `?slot=` is what keeps two windows apart.

### Rule 15: Admin password

- **No session cookie.** Login returns only `{ ok: true }` (`base44/functions/adminLogin/entry.ts:10`). The browser keeps the plaintext password and a flag in sessionStorage (`src/pages/AdminLogin.jsx:16-17`). It sends the password in the body of every admin call (`src/lib/labAdmin.js:5-9`, `src/pages/ExperimentStatus.jsx:33-34`) and shows admin pages based on the flag alone (`src/components/lab/AdminGate.jsx:3`). Any script on the page can read the password. Port: `POST /api/admin/login` sets a signed httpOnly session cookie, and `server/auth` verifies it at the start of every admin route (see "Auth"). `GET /api/admin/session` replaces the flag, and `POST /api/admin/logout` replaces the client-side logout (`src/components/lab/LabLayout.jsx:14`).
- **The sweep uses a second credential.** It requires a Base44 platform admin user instead of the shared password (`base44/functions/closeStaleInteractions/entry.ts:9-11`). Port: `GET /api/sweep` checks `Authorization: Bearer $CRON_SECRET`. It is not an admin route.

What matches: one shared password, stored as the secret `ADMIN_PASSWORD` (the name the port uses), is checked on the server by every admin function (`base44/functions/adminLogin/entry.ts:6`, `base44/shared/adminAuth.ts:5-15`, `base44/functions/adminGames/entry.ts:14`, `base44/functions/adminExperiments/entry.ts:14`, `base44/functions/experimentOverview/entry.ts:8-11`, `base44/functions/exportData/entry.ts:9-12`). Every admin screen reads data only through those functions (`src/lib/labAdmin.js:7-16`). The plain password compares and the mixed status codes break no rule, so they are listed under Other reference defects.

### Rule 16: Participant cap

- **There is no cap.** `joinExperiment` creates participants without counting them (`base44/functions/joinExperiment/entry.ts:36-43`). The Experiment entity has no cap field (`base44/entities/Experiment.jsonc:4-71`), and the join page has no "full" screen (`src/pages/JoinExperiment.jsx:101-127`). Port: `experiments.participant_cap`, default 60 (`db/migrations/0002_experiments.sql:19-20`). `POST /api/participant/join` refuses a new participant when the experiment is full, and `GET /api/participant/experiments/:id` reports it. The join page then shows 'הניסוי מלא כרגע, נסו שוב בעוד כמה דקות'. Q14 decides which participants count.

### Other reference defects the port fixes

These break no numbered rule.

- Matching reads at most 50 waiting rows, unsorted, so live candidates can hide behind stale rows (`base44/shared/matchmaking.ts:13`, `base44/shared/matchmaking.ts:51-56`). See [Server](#server-functions-and-shared-logic).
- The sweep reads at most 200 in-progress interactions and 500 waiting participants across all experiments (`base44/functions/closeStaleInteractions/entry.ts:15`, `base44/functions/closeStaleInteractions/entry.ts:28`). The 200-row payment read is under rule 11. See [Server](#server-functions-and-shared-logic).
- Admin lists and monitor counts stop at 500 rows without warning (`base44/functions/adminGames/entry.ts:20`, `base44/functions/adminExperiments/entry.ts:20`, `base44/functions/experimentOverview/entry.ts:16-24`). See [Server](#server-functions-and-shared-logic).
- Experiment status does little: only `closed` blocks joins, `lobbyJoin`, `gameState` and `gameAction` check neither status nor windows, and every save writes `planned` (`base44/functions/joinExperiment/entry.ts:14`, `base44/functions/lobbyJoin/entry.ts:54-150`, `src/components/lab/ExperimentForm.jsx:22`). See Q6, Q15 and [Server](#server-functions-and-shared-logic).
- Settings can change mid-run: each new interaction copies the live settings, and `lobbyJoin` reads the live `learning_rounds` while `completeRound` uses the interaction's copy (`base44/shared/matchmaking.ts:99-103`, `base44/functions/lobbyJoin/entry.ts:113-114`, `base44/shared/roundLogic.ts:273`). See Q6.
- Payment has two conversion sources: the match-time copy in `completeRound` and the live experiment value in the `lobbyJoin` fallback (`base44/shared/roundLogic.ts:289`, `base44/shared/matchmaking.ts:102`, `base44/functions/lobbyJoin/entry.ts:45`); the port uses `experiments.conversion` only. See [Server](#server-functions-and-shared-logic).
- The server validates almost nothing: games need only a title, experiments a title and `game_id`, any game status including `approved` can be saved, the game snapshot is whatever the browser sends, and quiz answers are not counted against the questions (`base44/functions/adminGames/entry.ts:5-8`, `base44/functions/adminGames/entry.ts:33`, `base44/functions/adminExperiments/entry.ts:5`, `base44/functions/adminExperiments/entry.ts:33`, `src/components/lab/ExperimentForm.jsx:22`, `base44/functions/submitQuiz/entry.ts:9-20`). See [Server](#server-functions-and-shared-logic).
- Three password checks use a plain `!==`, `isAdmin` returns early when the lengths differ, and login has no rate limit (`base44/functions/adminLogin/entry.ts:7`, `base44/functions/experimentOverview/entry.ts:9`, `base44/functions/exportData/entry.ts:10`, `base44/shared/adminAuth.ts:9`). See [Server](#server-functions-and-shared-logic).
- A wrong password gets 401 at login but 403 everywhere else, and a 403 never sends the admin back to the login page (`base44/functions/adminLogin/entry.ts:8`, `base44/shared/adminAuth.ts:17-19`, `base44/functions/experimentOverview/entry.ts:10`, `base44/functions/exportData/entry.ts:11`, `src/components/lab/AdminGate.jsx:3`). See [Server](#server-functions-and-shared-logic).
- The export calls `filter()` with no limit on SDK 0.8.44 and returns all three files in one JSON body; whether a default page size truncates it is unknown from the export (`base44/functions/exportData/entry.ts:1`, `base44/functions/exportData/entry.ts:16-31`). See [CSV export](#csv-export).
- CSV rows have no fixed order, and text cells are not guarded against spreadsheet formulas (`base44/functions/exportData/entry.ts:16-20`, `base44/shared/gameLogic.ts:59-66`). See [CSV export](#csv-export).
- Failures are swallowed: participant updates after a transition, match side effects, claims, releases and signal updates ignore errors, `lobbyJoin` turns every error into a 500, and failed status changes show nothing in the UI (`base44/shared/roundLogic.ts:251-252`, `base44/shared/matchmaking.ts:25`, `base44/shared/matchmaking.ts:32`, `base44/shared/matchmaking.ts:129-146`, `base44/shared/roundLogic.ts:139-143`, `base44/functions/lobbyJoin/entry.ts:147-149`, `src/pages/Experiments.jsx:11`, `src/pages/ExperimentStatus.jsx:24`). See [Server](#server-functions-and-shared-logic).
- Events are written after the state change, not with it: a retried guarded update that had landed looks like a lost race and loses its events, a retried event write can duplicate, and an event write that fails three times leaves the change without its event (`base44/shared/roundLogic.ts:81-101`, `base44/shared/roundLogic.ts:152-173`). See [Server](#server-functions-and-shared-logic).
- The result screen sends no requests and `completeRound` clears `last_seen_at`, so a participant who stays on that screen for 5 minutes is dropped as `left_while_waiting` (`base44/shared/roundLogic.ts:298`, `src/pages/JoinExperiment.jsx:123`, `base44/functions/closeStaleInteractions/entry.ts:35-41`). See [Frontend](#frontend-routes-screens-and-packages).
- The bare participant id is the participant's only credential (`src/pages/JoinExperiment.jsx:33-34`, `base44/functions/gameState/entry.ts:9-23`). See Q7 and [Server](#server-functions-and-shared-logic).
- Responses to participants carry admin-only game fields such as `status` and `review_note`, because the snapshot copies them and `publicGame` removes only the correct answers (`src/components/lab/gameHelpers.js:15`, `base44/shared/gameLogic.ts:3-11`). See [Server](#server-functions-and-shared-logic).

## Open questions

Q1-Q24 were settled at the end of stage 0, each as proposed. At the start of stage 1, Q19 was revised and Q4 extended. `docs/decisions.md` records each answer, why it was chosen, and the rule or export column it interprets, narrows or changes. The subsections below keep the reasoning and what the other answer would have meant. Q1-Q12 came from the port decisions; Q13-Q24 came up while checking the code. Q25-Q32 came up while porting the engine in stage 1 and were settled at the start of stage 2: Q27 with the 40 s silence limit kept for a second chance not yet shown, the others as proposed. Q33-Q36 came up in stage 2 and were settled as proposed at the start of stage 3. Q37-Q39 came up in stage 3 and were settled as proposed at the start of stage 4. Q40-Q41 came up in stage 4 and were settled as proposed at the start of stage 5. Q42 came up in stage 5. Each stays open here, with the code following its proposal, until it is settled and moves to `docs/decisions.md`.

| Q | Question | Rule | Decision |
|---|---|---|---|
| Q1 | No deadline for an initial decision never received? | 3, 7 | Yes |
| Q2 | Drop after 40 s without a heartbeat, in both phases, before the deadline? | 7 | Yes |
| Q3 | Uniform random matching with no stage preference? | 8 | Yes |
| Q4 | events.csv keeps the interaction-level number? | 8 | Yes; at stage 1, two columns added for the event participant's own number and flag |
| Q5 | left_while_waiting shown only in `reason`? | 9 | Yes |
| Q6 | Closed stops matching, save keeps status, settings freeze? | none | Yes |
| Q7 | Signed token in localStorage under the same key? | 12, 14 | Yes, with shared-computer safeguards |
| Q8 | 'ממתינים לשחקן השני'? | 13 | Yes |
| Q9 | Default session end? | 9 | Join close + 60 min |
| Q10 | At least one question before a game can be submitted? | 10 | Yes |
| Q11 | Strict deadlines, no grace? | 3, 5, 6 | Yes |
| Q12 | 45 s and 40 s checks on the initial decision? | 7 | Yes |
| Q13 | Floor payments at 0? | 11 | Yes |
| Q14 | Cap counts waiting, playing and recently active entering participants? | 16 | Yes, entering for 5 min after their last call |
| Q15 | Planned experiments accept joins? | none | Yes |
| Q16 | Waiting countdown shows the other player's time? | 13 | Yes |
| Q17 | Lobby notice for the remaining player? | 7 | Yes |
| Q18 | Preview's first-failure message in the join flow? | 10 | Yes |
| Q19 | Reveal keeps showing only the player's own points? | 1, 2 | Yes at stage 0; revised at stage 1 to no: both players' points from the reveal to the result |
| Q20 | Drop both players when both are silent? | 7 | Yes |
| Q21 | Result screen moves to the lobby by itself? | 7, 8, 9 | Yes, after 10 s |
| Q22 | Limit failed admin logins? | 15 | Yes, 10 per address per 15 min |
| Q23 | Researcher can release an identifier before the quiz? | 12 | Yes |
| Q24 | Character rule for identifiers? | 12 | Yes, as proposed |
| Q25 | Limits pass once exceeded, as in the reference? | 3, 5, 6, 7, 8 | Yes |
| Q26 | At the same moment, a dropout first, then role 1? | 5, 6, 7 | Yes |
| Q27 | Count the other player's limits passed by the time the ending is applied? | 6, 7 | Yes, with the 40 s silence limit kept for a second chance not yet shown |
| Q28 | Payoffs within ±100,000 with 2 decimals; conversion up to 100 with 6? | 11 | Yes |
| Q29 | Count negative payoffs as 0 in the maximum payouts? | 11 | Yes |
| Q30 | Pair the last partner again when nobody else is live? | 8 | Yes |
| Q31 | Round amounts exactly, half away from zero? | 11 | Yes |
| Q32 | The reference's two draws, learning interactions by own number? | 11 | Yes |
| Q33 | Windows may not overlap from join opening to session end, not only in their join periods? | 9 | Yes |
| Q34 | Participant cap from 2 to 1000? | 16 | Yes |
| Q35 | The seed inserts the example games approved? | none | Yes |
| Q36 | Serve the Heebo font from the app, not from Google Fonts? | none | Yes; done in stage 3 |
| Q37 | One text for `left_while_waiting` that covers both of rule 9's causes, silence and the session's end? | 9 | Yes |
| Q38 | A participant who never passes the quiz stays `entering`, and one who passes after the session end is dropped at their first lobby call? | 9, 10; participants.csv `status` | Yes |
| Q39 | The forget button tells the server nothing, so a forgotten waiting participant stays in the pool until their heartbeat is 30 s old? | 7, 8 | Yes |
| Q40 | The new participant texts of stage 4: the other player's countdown, the last result's button, the paid interaction, and the refusal texts? | 6, 11, 13 | Yes |
| Q41 | Give Preview deployments their own Neon branch now, as `CLAUDE.md` requires, instead of the hosted database? | none | Yes, before the load test; a dashboard change the researcher makes |
| Q42 | The exports carry no game column: the experiment's id stands for its one game, as the data dictionary says? | export columns | No: game_id and game_title end every file (redesign) |
| Q43 | The first-choice screen uses the orange "your turn" banner, not the mockup's green, so green stays for the primary button and progress? | 13 | Yes |
| Q44 | The participant screens keep the mockups' singular copy, gendered with slashes ("את/ה", "תקבל/י") and "הוא" for the other player? | 13 | Yes |
| Q45 | The result screen still moves on after 10 seconds (Q21), not the mockup's 8? | 13 | Yes |
| Q46 | The redesign replaces Q40's texts: the countdown is a m:ss pill, the last result's button is "לסיכום הניסוי ({n})", and the paid interaction reads "אינטראקציית המבחן"? | 13 | Yes |
| Q47 | The game screens' progress bar shows "N מתוך M" only; learning or test shows on the waiting and result screens? | 8, 13 | Yes |
| Q48 | Lower the participant cap's maximum from 1000 (Q34) to 60, the class size the stage-6 load test passed, until a larger test passes? | 16 | Proposed: yes |
| Q49 | A participant left without a partner at the end of a class keeps waiting until the session ends (rule 9); the researcher sees them on the status page and may end the window? | 8, 9 | Proposed: yes |
| Q50 | The join page shows an error on a failed join or lobby call and does not retry it by itself? | none | Proposed: yes |
| Q51 | The admin screens outside the preview keep their current greys for now, some below 4.5:1; a follow-up darkens them and adds the admin pages to the axe scan? | none | Proposed: yes |
| Q52 | Production keeps shipping source maps (the repository is public, and they hold only frontend code)? | none | Proposed: yes |

### Q1: Initial decision never received

Should a player who never received the initial decision have no deadline, instead of one counted from the interaction start?
- Reference: if the player never opened the screen, the window counts from `started_at` (`base44/shared/roundLogic.ts:45-49`). Their game heartbeat is also the interaction start (`base44/shared/matchmaking.ts:111-112`). So only decision times of 22 s or less can end in `timeout_excluded`, and longer ones end in a `no_heartbeat` drop (`base44/shared/roundLogic.ts:391-445`).
- Rules: 3 and 7.
- Proposal: yes. With no `seen_at` there is no deadline. A player who has not received the decision within 45 s of the interaction start is dropped as `turn_not_seen` (Q12).
- If no: the engine counts the deadline from `started_at`. The schema allows a deadline only after `pN_seen_at` (`db/migrations/0004_interactions.sql:103-107`), so the port would either store the start as `seen_at`, which breaks rule 3, or change that check in a new migration.

### Q2: Heartbeat dropout timing

Should a player with a pending decision be dropped after 40 s without a heartbeat, in both phases, even before their deadline?
- Reference: staleness is tested only after the deadline. The limit is 45 s in the initial phase and 40 s in turns (`base44/shared/roundLogic.ts:9-11`, `base44/shared/roundLogic.ts:397`, `base44/shared/roundLogic.ts:458-462`).
- Rule: 7.
- Proposal: yes. 40 s in both phases, whether or not the deadline has passed.
- If no: the engine tests staleness only at the deadline. With long decision times, a player who vanished holds up the partner until then. Also say whether the initial phase should keep 45 s.

### Q3: Matching order

Should matching pick uniformly at random among live candidates, with no preference for the same stage?
- Reference: `pickPartner` prefers the same stage, then a candidate whose last partner is not the caller, then the oldest heartbeat (`base44/shared/matchmaking.ts:35-48`).
- Rule: 8.
- Proposal: yes. Pick uniformly at random among participants with a heartbeat in the last 30 s, and never pair two participants who just played each other while anyone else is waiting. Numbering is per participant, so stage does not matter.
- If no: the engine draws from same-stage candidates first, and per-participant numbering stays. Note that uniform pairing makes mixed-stage pairs common, which matters for Q4.

### Q4: Interaction number in events.csv

Should `events.csv` `interaction_number` keep the reference's interaction-level number, the lower of the two participants' numbers?
- Reference: each event takes its interaction's number (`base44/shared/gameLogic.ts:143`), which is set from the lower stage at match time (`base44/shared/matchmaking.ts:78-79`).
- Rules: 8 and the export columns.
- Proposal: yes. It comes from the generated `interactions.interaction_number` (`db/migrations/0004_interactions.sql:25-29`), and `interactions.csv` carries each side's own number.
- If no: each event takes its participant's own number. `start`, `phase` and `end` events have no participant, so they keep the lower number. Under the current proposal, a mixed-stage pair can label a participant's test-interaction decisions as interaction 1.
- Extended at the start of stage 1: `interaction_number` keeps the interaction-level number, and two columns at the end of `events.csv` carry the event participant's own number and flag: `participant_interaction_number` and `participant_is_test` (`test` or `learning`), empty for `start`, `phase` and `end`. Without them, an analyst reading `events.csv` alone sees the lower of the two numbers on a participant's test interaction. Both come from the interaction row's side for that participant (`db/migrations/0004_interactions.sql:19-24`), so the schema needs no change.

### Q5: excluded_reason in participants.csv

Should `participants.csv` show `left_while_waiting` only in `reason`, and leave `excluded_reason` empty?
- Reference: the sweep writes `left_while_waiting` into `excluded_reason` (`base44/functions/closeStaleInteractions/entry.ts:53`), so the CSV shows it in both columns (`base44/shared/gameLogic.ts:175-176`).
- Rules: 9 and the export columns.
- Proposal: yes. `excluded_reason` holds only `quiz_failed` or `missed_both_chances`. `reason` shows `excluded_reason` if set, otherwise `drop_reason`.
- If no: the export also writes `left_while_waiting` from `drop_reason` into `excluded_reason`. The schema stays the same.

### Q6: Experiment status

Should `closed` also stop matching, should saving keep the current status, and should gameplay settings freeze once a participant has joined?
- Reference: only `closed` blocks new joins (`base44/functions/joinExperiment/entry.ts:14`), and `lobbyJoin` never checks status (`base44/functions/lobbyJoin/entry.ts:54-150`). Every save writes `planned` (`src/components/lab/ExperimentForm.jsx:22`, `base44/functions/adminExperiments/entry.ts:4-7`), so editing a closed experiment reopens it. Settings can change in the middle of a run (`base44/shared/matchmaking.ts:99-103`).
- Rule: none directly. It affects rules 8 and 11.
- Proposal: yes to all three. The frozen settings are the game, mode, decision time, number of learning interactions and conversion. Windows and the cap stay editable.
- If no, for each part: matching ignores status; the save handler writes `planned`; or settings stay editable, in which case interactions keep the mode and decision time copied at match time, and payment reads the live conversion.

### Q7: Participant storage

Should the browser keep a signed participant token in localStorage, under the same key shape, so that a reopened tab resumes?
- Reference: sessionStorage holds only the bare participant id under `'lab_participant_' + experimentId + '_' + slot` (`src/pages/JoinExperiment.jsx:11-12`, `src/pages/JoinExperiment.jsx:74`). A closed tab cannot resume, because entering the identifier again returns 409 (`base44/functions/joinExperiment/entry.ts:33`). The id is the only credential.
- Rules: 14 and 12.
- Proposal: yes. `?slot=` keeps the meaning rule 14 gives it. On a shared computer, the next person who opens the same link in the same browser would resume the previous participant, so the port adds safeguards:
  - a resumed session shows the identifier masked, next to a 'זה לא אני / משתתף חדש' button that deletes the stored token;
  - the done, excluded and dropped screens show the same button;
  - once one of those screens has been shown, the token moves to sessionStorage: a reload still shows the payment or the reason, but a new tab starts at the identifier screen;
  - the token expires 2 hours after the participant's window session ends.

  The cost: a participant who closes the tab after finishing cannot reopen their payment screen. The export still has the payment.
- If no: the token lives in sessionStorage, and a closed tab still cannot resume.

### Q8: Waiting text

Should the note read 'ממתינים לשחקן השני', as rule 13 says?
- Reference: 'בחרת: X · ממתינים לשחקן האחר' (`src/components/lab/ParticipantGame.jsx:247-249`).
- Rule: 13.
- Proposal: yes, the rule wins. Other texts that say 'השחקן האחר', such as the one at `src/components/lab/ParticipantGame.jsx:228`, stay as they are.
- If no: the reference text stays.

### Q9: Default session end

What should a window's default session end be?
- Reference: there is no session end. Waiting participants are dropped by the next 5-minute run after joining closes for the experiment's last window (`base44/functions/closeStaleInteractions/entry.ts:42-48`).
- Rule: 9.
- Proposal: join close + 60 minutes, editable per window and applied to the participant's own window (`participation_windows.session_ends_at`).
- If different: only the default that the stage 2 editor fills in changes.

### Q10: Games with no questions

Should a game need at least one comprehension question before it can be submitted for approval?
- Reference: with no questions, the participant sees an empty quiz and passes (`base44/functions/submitQuiz/entry.ts:17-20`, `src/pages/JoinExperiment.jsx:115`). The admin preview skips the step (`src/components/lab/PreviewFlow.jsx:9`), and game validation does not require questions (`src/components/lab/gameHelpers.js:11`).
- Rule: 10.
- Proposal: yes.
- If no: the join flow skips the check for such games, as the preview does. It records a passed attempt with `question_count` 0, which the schema allows.

### Q11: Late actions

Should deadlines stay strict, with no allowance for network latency?
- Reference: `advance()` runs before the action is read, so an action that arrives after the deadline becomes a timeout (`base44/functions/gameAction/entry.ts:34`).
- Rules: 3, 5 and 6.
- Proposal: yes. `seen_at` is the server's send time, so a player gets slightly less than `decision_seconds`.
- If no (give a value, such as 2 s): the engine accepts actions up to that long after the deadline. It also applies timeouts only after that extra time, so a poll cannot get in first. `decision_ms` can then exceed the decision time.

### Q12: Dropout during the initial decision

Should rule 7's 45 s and 40 s checks also apply to a player's initial decision?
- Reference: the initial phase has no `turn_not_seen`, and its 45 s staleness test runs only after the deadline (`base44/shared/roundLogic.ts:373-398`).
- Rules: 7, with 3 and 6.
- Proposal: yes. A player is dropped as `turn_not_seen` when a pending decision has not reached them within 45 s of when it opened (the interaction start for the first decision, the missed deadline for a second chance), and as `no_heartbeat` when they received it but sent no heartbeat for 40 s. With `decision_seconds` of 40 or more, a player who leaves right after seeing the decision is dropped before any second chance. With shorter decision times their deadline passes first, they get a second chance they never see, and they are dropped as `turn_not_seen` 45 s later (see the edge case in "Interaction state machine").
- If no: only rule 6 applies in the initial phase. Answer this together with Q1: with Q1 yes and Q12 no, nothing ends an initial decision that is never received.

### Q13: Negative payments

Should a payment be floored at 0 when the drawn interaction's points are negative?
- Reference: payoff cells accept any number (`src/components/lab/PayoffTable.jsx:6`, `src/components/lab/gameHelpers.js:10`), and `calculatePayment` does not clamp the result (`base44/shared/gameLogic.ts:40`). A negative amount is stored and shown.
- Rule: 11.
- Proposal: yes: pay max(0, points × conversion). The schema already requires `payment_amount >= 0` (`db/migrations/0003_participants.sql:28`). Without a floor, a negative draw would abort the transaction that completes the interaction.
- If no: either store the negative amount, which needs a new migration to relax the check, or reject negative payoff cells in game validation.

### Q14: What the cap counts

Which participants count toward the concurrent cap?
- Reference: there is no cap (rule 16).
- Rule: 16.
- Proposal: participants in `waiting` or `playing`, plus participants in `entering` whose last call (join, session or quiz) was under 5 minutes ago, judged by `coalesce(last_seen_at, created_at)`. Each counts only while their own window's session has not ended. The count is checked atomically at join, and a participant who has already joined is never turned away, even after they stop counting. The instructions and quiz screens call the session every 60 s, so a participant who is still reading keeps counting. The monitor lists entering participants. A script that joins with made-up identifiers can still hold places for 5 minutes at a time; the researcher sees those rows on the monitor and can release them (Q23).
- If different: only the count in the join handler and the monitor changes.

### Q15: Joining a planned experiment

Should an experiment in status `planned` accept joins inside its window?
- Reference: yes. Only `closed` is refused (`base44/functions/joinExperiment/entry.ts:14`, `src/pages/JoinExperiment.jsx:57`), although the editor says the experiment can be activated after saving (`src/components/lab/ExperimentForm.jsx:25`).
- Rule: none (experiment status, together with Q6).
- Proposal: yes, as in the reference. Windows already control joins, and a researcher who forgets to activate should not lock a class out.
- If no: the join route refuses `planned` experiments, and the join page shows the closed screen.

### Q16: Countdown while waiting after the initial choice

After a player makes the initial choice, should their countdown show the other player's remaining time?
- Reference: the player's own initial deadline keeps running down to 0 while they wait (`base44/shared/roundLogic.ts:492-496`, `src/components/lab/ParticipantGame.jsx:230`).
- Rule: 13.
- Proposal: yes, once the other player has received the decision, with no countdown before that. The countdown restarts if the other player gets a second chance, which reveals that they timed out.
- If no: the countdown is hidden while the player waits in the initial phase.

### Q17: Message to the remaining player

When an interaction is cut short, should the remaining player see a notice above the lobby's waiting text: 'השחקן השני התנתק באמצע האינטראקציה, והיא לא תיספר. מחפשים לכם שחקן חדש.' after a dropout (`no_heartbeat`, `turn_not_seen`), and 'השחקן השני לא בחר פעולה בזמן, והאינטראקציה לא תיספר. מחפשים לכם שחקן חדש.' after `missed_both_chances`? Both adapt the actor-era texts to rule 13's 'השני'.
- Reference: the working UI shows nothing (`src/pages/JoinExperiment.jsx:95`). The texts exist only in the dead actors (`base44/actors/GameRoom/entry.ts:372`, `base44/actors/GameRoom/entry.ts:347`).
- Rule: 7, which requires a message after a dropout. Rule 6 does not mention one after an exclusion.
- Proposal: yes, shown above the lobby's waiting text.
- If no: give the texts to use, or say whether the second case should stay silent.

### Q18: Message after a first wrong quiz attempt

Should the real join flow show the preview's message 'לפחות תשובה אחת אינה נכונה' after a first wrong attempt?
- Reference: the join flow returns to the instructions and shows only ' · ניסיון שני' in the step label (`src/pages/JoinExperiment.jsx:88`, `src/pages/JoinExperiment.jsx:112`). The admin preview shows the full message (`src/components/lab/PreviewFlow.jsx:8`).
- Rule: 10.
- Proposal: yes.
- If no: the join flow keeps only the label.

### Q19: Points shown at the reveal

Should the reveal keep showing only the player's own points, as the reference does?
- Reference: after both initial choices, the panel shows both actions and 'הנקודות שלך' only (`src/components/lab/ParticipantGame.jsx:218-222`), and the result screen does the same (`src/pages/JoinExperiment.jsx:123`). The other player's points can be read in the payoff table, which the game screen always shows (`src/components/lab/ParticipantGame.jsx:224`). The responses already carry `otherPayoff` and both final payoffs (`base44/shared/roundLogic.ts:516-521`).
- Rules: 1 ("both actions and payoffs are shown") and 2.
- Proposal at stage 0: yes. The table already shows both players' points.
- If no: the panel and the result screen add a row for the other player's points. The state response already holds the value.
- Revised at the start of stage 1: no. Spec sections 7 and 8 require both players' current points on screen at all times, and a reveal that shows both actions and both players' current payoffs; the payoff table alone does not meet that. The reveal, every turn screen and the result screen show both players' current actions and current points, in both modes, and the payoff table stays. The per-player view in `src/engine/view.ts` carries both from the reveal on (see "#### Rules 1 and 2: both players' points").

### Q20: Both players silent

If both players are silent when a dropout is detected, should both be dropped?
- Reference: in the initial phase, only the first stale player in role order is dropped, and the other returns to the pool even if also silent (`base44/shared/roundLogic.ts:397-398`, `base44/shared/roundLogic.ts:252`). In the turn phase, only the turn holder is checked (`base44/shared/roundLogic.ts:452-462`).
- Rule: 7, with Q12.
- Proposal: yes. Each silent player with a pending decision gets their own `disconnect` event and `drop_reason`. `interactions.end_reason` holds one value, so it takes the reason of the player whose limit passed first.
- If no: only one player is dropped, as in the reference. The other returns to the pool and, if still silent, is dropped after 5 minutes as `left_while_waiting` (rule 9).

### Q21: Result screen

After an interaction completes, should the result screen move the participant to the lobby by itself? An interaction cut short goes straight to the lobby, with the notice in Q17.
- Reference: the end of the interaction sets the participant to `waiting` and clears `last_seen_at` (`base44/shared/roundLogic.ts:298`), and the result screen sends no requests (`src/pages/JoinExperiment.jsx:123`). A participant who stays on it for 5 minutes is dropped as `left_while_waiting` (`base44/functions/closeStaleInteractions/entry.ts:35-41`).
- Rules: 7 (a state or action call after the interaction has ended is not a heartbeat), 8 and 9.
- Proposal: yes. The result screen shows the outcome and moves to the lobby after 10 seconds, or at once on a click. Until then the participant cannot be matched, because the end of the interaction clears `participants.last_seen_at`, as in the reference. Rule 9's 5 minutes of silence then count from the end of that interaction. The state and action routes write no heartbeat once the interaction has ended.
- If no: the result screen polls every 5 s like other screens. That keeps the participant live, so matching would need a separate "in the lobby" marker (a new column), or a match could start while the participant still reads the result.

### Q22: Failed admin logins

Should repeated wrong passwords at the admin login be limited?
- Reference: no limit. The login compares the password with `!==` and answers 401 (`base44/functions/adminLogin/entry.ts:7-8`).
- Rule: 15.
- Proposal: yes. Failures are counted per client address: the first entry of `x-forwarded-for`, which Vercel sets, with an IPv6 address cut to its /64. Only an HMAC of the address is stored. After 10 failures within 15 minutes, further logins from that address get 429 for as long as someone keeps sending wrong passwords, except from browsers that signed in before: they carry a signed device cookie and have their own limit of 5 failures per 15 minutes. A valid session cookie keeps working. A class often shares one address, so a participant guessing from the classroom network can block new logins from browsers that never signed in, but not a researcher who is signed in or has signed in from that browser before. Either way `ADMIN_PASSWORD` must be long and random (at least 16 characters; `server/env.ts` refuses a shorter one). The admin area adds the table in a new migration, together with `admin_sessions`.
- If no: there is no limit, and only the password's length protects the login.

### Q23: Releasing a participant

Should the researcher be able to free an identifier whose participant lost their token before answering the quiz?
- Reference: no such action. A participant who closed the tab could not come back, because the id lived in sessionStorage and the identifier then got 409 (`base44/functions/joinExperiment/entry.ts:33`).
- Rule: 12.
- Proposal: yes. An admin route deletes that participant, under the experiment's advisory lock, only while they are `entering` and have no quiz attempt; anyone else gets 409. The identifier can then join again. The monitor offers it for entering participants.
- If no: a participant who loses their token, for example by switching browsers, cannot take part again, and the join page answers `already_joined`.

### Q24: Which identifiers are accepted

The identifier's type is still open (spec sections 13 and 16). Is this character rule right until it is decided?
- Reference: the identifier is only trimmed, and any text is accepted (`base44/functions/joinExperiment/entry.ts:9`).
- Rule: 12.
- Proposal: yes. After trimming and lowercasing, an identifier has 1-64 characters, no control or invisible character, no space character other than U+0020, and no `;`. Letters in any script, digits, inner spaces, apostrophes, commas and most punctuation pass, so a name or an e-mail address works as well as a student number. The join route answers 400 `identifier_invalid`, and the database refuses the same values (`db/migrations/0003_participants.sql:42-47`).
- If different: once the type is decided (for example digits only), the join route adds that check and a new migration tightens the constraint. Also say whether full-width digits, which some keyboards type, should be turned into ASCII digits.

### Q25: Limit boundaries

When exactly does a time limit pass?
- Reference: a deadline passes once `now` is later than it, and so do the 45 s and 40 s checks (`base44/shared/roundLogic.ts:393`, `:455`, `:459-460`). A heartbeat exactly 30 s old still counts as live (`base44/shared/matchmaking.ts:18`).
- Rules: 3, 5, 6, 7 and 8, with Q11.
- Proposal: the reference's boundaries, to the millisecond of server time. A deadline, the 45 s unseen limit and the 40 s heartbeat limit pass only once `now` is later. An action that arrives exactly at its deadline counts; from 1 ms later, the timeout applies first and the action gets 409. Matching counts a heartbeat exactly 30 s old as live. Rule 9's 5 minutes also pass only once exceeded (stage 3).
- If no: name the other boundary. For deadlines, an action that arrives exactly at the deadline would get the timeout.

### Q26: Limits at the same moment

Which limit applies first when two fall on the same millisecond?
- Reference: a dropout before a timeout (`base44/shared/roundLogic.ts:367-368`), and players in role order (`base44/shared/roundLogic.ts:397`).
- Rules: 5, 6 and 7.
- Proposal: the same, as one order: the earlier limit first; at the same moment, a dropout (45 s unseen or 40 s silent) before a deadline; then role 1 before role 2. With `decision_seconds` of 40, a player who leaves right after seeing the initial decision reaches the deadline and the heartbeat limit together, and is dropped as `no_heartbeat`.
- If no: a deadline first, so that player would get a second chance (initial phase) or a `timeout` (turn) before being dropped.

### Q27: Limits that pass after the interaction ended

When one player's limit ends the interaction, which of the other player's passed limits count?
- Reference: one transition per call, so most of them are never recorded (`base44/shared/roundLogic.ts:369-480`, and rule 6 in "## Where the reference contradicts the rules").
- Rules: 6 and 7, with Q20.
- Proposal at stage 1: the other player's limits that have passed by `now`, the moment the ending is applied, apply as they would have in play, including ones that passed after the moment the interaction ended.
  - Their earliest passed limit comes first: a dropout limit drops them and a second deadline excludes them.
  - A first deadline is recorded as `timeout_second_chance` and opens nothing. The second chance it would have opened was never shown, so once 45 s had passed since that deadline they were dropped as `turn_not_seen` (Q12). Before that, they returned to the pool.
  - Such an event's `occurred_at` can be later than `interactions.ended_at`.

  So the outcome depends on when the ending is applied; a player who is still polling applies it within seconds, before their own limits pass.
- Under that proposal, a first deadline that came before the 40 s silence limit replaced that limit with the second chance's 45 s, in play as well as after an ending. With a 60 s decision time, a player who last polled at 30 s counted as silent from 105 s, not from 70 s.
- If no, either:
  - apply none of the other player's limits. Counting only those that passed by `ended_at` comes to the same thing: the ending is always the earliest limit, so none of theirs has passed by then. The other player then always returns to the pool, which reverses Q20; or
  - judge silence by the heartbeat alone: a player with no heartbeat for 40 s by `now` is dropped as `no_heartbeat`, even when their first deadline came first.
- Settled at the start of stage 2: yes, with the second alternative for the second chance. The 40 s silence limit keeps counting when a missed first deadline opens a second chance. While that second chance has not been shown, the player's limits are 45 s from the missed deadline and 40 s after their last heartbeat, whichever passes first, and the step after an ending applies the same limits. Before, a player who left during the initial choice held their partner for 45 s after their first deadline: 75 s with 30 s decisions, 84 s with 39 s, and 105 s with 60 s and a last call at 30 s. Now the partner is released 40 s after the leaver's last call: at 40 s with a last call at 0 s, whatever the decision time, and at 70 s with a last call at 30 s. Turns are unchanged: a player who left while waiting still gets 45 s from when their turn opens (rule 7, Q1). Q20's "silent" now means a player whose own limit has passed under these limits; the Q20 row in `docs/decisions.md` points here.

### Q28: Ranges for payoffs and conversion rates

What values can a payoff cell and a conversion rate take?
- Reference: a payoff is any finite number (`src/components/lab/gameHelpers.js:10`). Both entity schemas set a conversion minimum of 0.001 (`base44/entities/Game.jsonc:62-66`, `base44/entities/Experiment.jsonc:34-37`), and the experiment form refuses a lower value in the browser (`src/components/lab/ExperimentSettings.jsx:5`). The game editor's own check is only above 0 (`src/components/lab/gameHelpers.js:9`).
- Rule: 11, with Q13.
- Proposal: a payoff cell is a number from −100,000 to 100,000 points with at most 2 decimal places. A conversion rate is from 0.001, the reference's minimum, to 100 shekels per point, with at most 6 decimal places. The schema stores both as `numeric` and checks only that a conversion is above 0 (`db/migrations/0001_games.sql`, `db/migrations/0002_experiments.sql`). The bounds keep every product and sum exact and short in the export, and stop a slip of the keyboard, such as an extra zero, from reaching an approved game. Stage 2 applies the conversion bounds to `experiments.conversion` too.
- If no: give other bounds. With none, the engine still computes exactly, but long decimals reach the export as typed.

### Q29: Maximum payouts with negative payoffs

How should the editor's maximum payouts treat negative payoffs?
- Reference: the highest p1, the highest p2 and the highest p1 + p2 in one row, times the conversion rate, whatever their sign (`src/components/lab/PayoffTable.jsx:6`).
- Rule: 11, with Q13.
- Proposal: count a negative payoff as 0, since no payment is below 0 (Q13). A player's maximum is max(0, their highest points) times the conversion rate. The pair maximum is the highest max(0, p1) + max(0, p2) in one row, times the conversion rate. For a game without negative payoffs, this is exactly the reference's figure. Each figure is rounded once to agorot (Q31), so the pair maximum can differ by 0.01 from that row's two payments added together, which are rounded separately: 1.15 points each at 0.1 shekel per point shows 0.23, while the row pays 0.12 + 0.12. In the 3x4 test game, the reference's pair maximum is 18 points (20 and −2), while one row pays the pair 23 points (23 and −32, paid as 23 and 0).
- If no: the reference's figures, which can be negative, or lower than what one row actually pays by more than rounding.

### Q30: Matching when only the last partner is live

Rule 8 avoids pairing the same two again in a row when others are waiting. Who counts as others?
- Reference: candidates are first narrowed to the same stage, and the last partner is avoided only within that pool, by the candidate's record alone (`base44/shared/matchmaking.ts:37-40`).
- Rule: 8, with Q3.
- Proposal: others are live participants (a heartbeat in the last 30 s) who still have interactions to play. A pair is a repeat when either one's last partner is the other. When at least one live candidate is not a repeat, the pick is uniform among those. When every live candidate is a repeat, which normally means the last partner is the only one waiting, the two are paired again rather than kept waiting. A participant whose heartbeat is older than 30 s does not count as waiting.
- If no: keep the two apart until someone else is live, which can leave the last two participants of a session waiting for each other until the session ends.

### Q31: Rounding money

How are amounts rounded to agorot?
- Reference: `Math.round(points × conversion × 100) / 100` in floating point for payments (`base44/shared/gameLogic.ts:40`), and `Intl.NumberFormat` with at most 2 fraction digits for the editor's maximums (`src/components/lab/gameHelpers.js:4`). Floating point rounds some exact halves down: 1.005 points at 1 shekel per point pays 1.00.
- Rule: 11, with Q13.
- Proposal: multiply exactly in decimal and round once, half away from zero, to 2 decimal places, then floor at 0 (Q13). So 1.005 points at 1 shekel per point pays 1.01, and 0.5 points at 0.01 pays 0.01. Amounts are decimal text, as `participants.payment_amount` (`numeric`) stores them.
- If no: name the rounding, such as half to even, or down to the agora.

### Q32: How the 80/20 draw is taken

Rule 11 pays the test interaction 80% of the time and a random completed learning interaction otherwise. How is that drawn from the random source?
- Reference: `Math.random() < 0.8` picks the test interaction; otherwise a second `Math.random()` indexes the learning interactions in the order the read returned them (`base44/shared/gameLogic.ts:29-35`).
- Rule: 11, with rule 8.
- Proposal: the same two draws, from the injected random source, so a seeded source repeats the draw. A first value below 0.8 picks the test interaction. Otherwise a second value picks uniformly among the participant's completed learning interactions, ordered by their own interaction number. Only the participant's own side of each interaction counts (rule 8). The draw requires exactly one completed test interaction and at least one completed learning one; an experiment has 1 to 5 learning interactions.
- If no: name the order or the draw.

### Q33: Overlapping windows

Must participation windows stay apart from one window's join opening to its session end, or only in their join periods?
- Reference: the form checks only the join periods: a window may open as soon as the previous one closes for joining (`src/components/lab/ExperimentForm.jsx:20`). The server checks nothing.
- Rule: 9, whose session end drops participants still waiting in their window.
- Proposal: whole windows. A window may open only once the previous window's session has ended (`server/handlers/admin-experiments.ts`, `checkExperiment`), so participants of two windows never wait in one pool, and a window's session end never drops someone who has just joined the next one. The editor's defaults (15 minutes to join, session end 60 minutes later, a new window a day after the previous one) already keep windows this far apart.
- If no: windows may follow each other once joining closes. Participants from both windows can then be matched with each other, and rule 9 still drops each by their own window's session end.

### Q34: Upper bound of the participant cap

What is the largest concurrent-participant cap an experiment may set?
- Reference: no cap at all.
- Rule: 16 sets the default (60) and the message, not a range.
- Proposal: 2 to 1000. Below 2 nobody can be matched; the database already refuses it (`db/migrations/0002_experiments.sql`). An upper bound keeps a typo such as 6000 from switching the protection off; 1000 is well above a class of 20-60. The classroom load test (stage 6) may lower it.
- If different: name the bound; only the server check and its message change.

### Q35: Example games approved

Should `pnpm db:seed` insert the three example games approved, or as drafts?
- Reference: the export holds the code but not the rows, so how the examples were stored is unknown. The games list labels an example "ניתן לעריכה" (`src/components/lab/GamesTable.jsx:8`); in the reference every game stayed editable.
- Rule: none.
- Proposal: approved, and marked as examples. An experiment can open from one at once, and editing one means duplicating it, as for any approved game. The list shows "ניתן לעריכה" only on an example that is not approved. Their payoffs, instructions and questions were written for the port (`server/seed.ts`).
- If no: they go in as drafts, and each must be submitted and approved before an experiment can use it.

### Q36: The Heebo font

Should the app serve its font itself?
- Reference: `src/index.css:1` loads Heebo from `fonts.googleapis.com`, so every page view, participants' included, sends the visitor's address to Google. Stage 2 kept this line unchanged; stage 3 removed it.
- Rule: none.
- Proposal: yes, before participants use the app (stage 3): install the font as a package (for example `@fontsource/heebo`, the same font files), import it in `src/main.jsx`, and drop the import line. The look stays the same, nothing leaves the app's own domain, and the screens also work on a classroom network that blocks Google.
- If no: the line stays, and participants' browsers keep contacting Google Fonts.

### Q37: The text for left_while_waiting

What does a participant dropped while waiting read?
- Reference: 'לא הייתם מחוברים בזמן שהמתנתם לשידוך' (`base44/functions/lobbyJoin/entry.ts:21`), written for the silence alone.
- Rule: 9, whose `left_while_waiting` has two causes: 5 minutes without a heartbeat, and still waiting after the window's session end. A participant who waited, connected, until the session ended would read that they were not connected.
- Proposal: one code, as rule 9 names it, so the exports keep one value, with a text that covers both causes: 'ההמתנה לשידוך הסתיימה: לא הייתם מחוברים כמה דקות, או שזמן המפגש הסתיים.' The join page uses it since stage 3.
- If no: the reference's text stays; or the two causes get two codes, which adds a value to the reason columns of participants.csv.

### Q38: Participants who never pass the quiz

What becomes of a participant who stops on the instructions or the quiz?
- Reference: nothing. A wrong first answer leaves the record `entering` (`base44/functions/submitQuiz/entry.ts:28`), and the background pass looks only at waiting participants (`base44/functions/closeStaleInteractions/entry.ts:28`).
- Rule: 9 drops waiting participants only, and 10 excludes after a second failure.
- Proposal: as the reference. A participant who never passes stays `entering`, and participants.csv shows that status with `quiz_passed` false, which tells the researcher where they stopped. They stop counting toward the cap 5 minutes after their last call, or at their window's session end (Q14). One who passes after the session end becomes `waiting` and is dropped as `left_while_waiting` by their first lobby call (rule 9).
- If no: the sweep also closes `entering` rows at the session end, for example as `dropped` with a new reason, which adds a value to the exports.

### Q39: The forget button and the pool

Should the 'זה לא אני / משתתף חדש' button tell the server?
- Reference: there is no such button; Q7 added it.
- Rule: 8 matches only participants with a heartbeat in the last 30 seconds, and 7 drops a matched player who has not seen their turn within 45 seconds.
- Proposal: no. The button deletes the token in this browser only. A forgotten waiting participant stays in the pool until their last heartbeat is 30 seconds old, so a match in that time is possible; their partner then waits up to 45 seconds for rule 7, and that interaction does not count toward the partner's quota. It needs a session left waiting by someone else on a shared computer, which the resume bar is there to catch.
- If yes: a new participant route drops a waiting participant as `left_while_waiting` when the button is pressed. An entering participant keeps their row, so the researcher can still release them (Q23).

### Q40: New participant texts

Stage 4 needed texts that neither the reference nor the rules give. Are these right?
- Reference: the game screen counts down only the player's own time; the result screen always offers the next interaction; the final screen shows the amount alone; the server's refusals have Hebrew texts only for a repeated initial choice and for a click out of turn (`base44/functions/gameAction/entry.ts:55-60`, `:101-103`), which the port keeps.
- Rules: 13 (whose turn, the countdown), 6 (a click on a chance that has closed) and 11 (the payment).
- Proposal, as built:
  - while the player waits, the other player's countdown (Q16): 'לשחקן השני נותרו {n} שניות'; until the other player's decision has been shown to them, it has no deadline (rule 3), so no countdown shows;
  - the result screen's button after the last interaction: 'מעבר לסיכום הניסוי ({n})', counting down Q21's 10 seconds; otherwise the reference's 'מעבר לאינטראקציה הבאה';
  - under the amount on the final screen: 'לפי אינטראקציה {n} · אינטראקציית מבחן' or '· אינטראקציית למידה', by the participant's own number (rule 8);
  - the refusal texts in `server/errors.ts`: `ended` 'האינטראקציה כבר הסתיימה, והבחירה לא נקלטה.', `stale_version` 'המצב השתנה לפני שהבחירה נקלטה. בדקו את המצב העדכני ובחרו שוב.', `stale_chance` 'הזמן לבחירה נגמר לפני שהיא נקלטה.', `not_seen` 'ההחלטה עוד לא הוצגה לכם. בדקו את המצב העדכני ובחרו שוב.', `invalid_action` 'הפעולה שנבחרה אינה חלק מהמשחק.', `no_interaction` 'עדיין לא שובצתם לאינטראקציה.'. The game screen shows none of them: it shows the state the refusal carries (see "`ParticipantGame` action kinds"). They reach only other clients of the API.
- If no: give the wording; each text is in one place (`src/components/lab/ParticipantGame.jsx`, `src/pages/JoinExperiment.jsx`, `server/errors.ts`).

### Q41: Preview deployments and the hosted database

Should Preview get its own database now?
- Today: the Vercel project has one Neon database, and pull requests get preview links that use it, as production does. `CLAUDE.md` asks for Preview and Development to use their own secrets and Neon branch, never the production database.
- Rule: none; deployment notes in `CLAUDE.md`.
- Why it matters: a preview of a pull request runs that branch's code against the production data, so a game played on a preview link lands in the same experiments, and a branch that needs a new migration fails there until the migration reaches `main`. Migrations run only from `main`, by hand, so a preview never changes the schema itself.
- Proposal: yes, before real participants or the classroom load test (stage 6), whichever comes first: create a Neon branch for Preview (and one for Development), set Preview's `DATABASE_URL` and its own `ADMIN_PASSWORD`, `ADMIN_SESSION_SECRET`, `PARTICIPANT_TOKEN_SECRET` and `CRON_SECRET` in Vercel, and migrate that branch from the pull request's branch when it adds a migration. This is a change in the Vercel and Neon dashboards; nothing in the code changes.
- If no: keep using the hosted database for previews until production holds real data, and treat everything in it as test data.

### Q42: The game in the exports

Should the files name the game?
- Today: spec section 13 asks for the game and experiment identifiers in the data. The columns in `CLAUDE.md` carry `experiment_id` and `experiment_title` but no game column, and `game_id` is in "Never exported" (see "## CSV export"), as in the reference.
- Rule: the export columns in `CLAUDE.md`, which say to keep these names.
- Why it matters: a researcher who merges files from several experiments needs to know which game each row was played in.
- Proposal: no new column. An experiment runs exactly one game, the game is approved before the experiment opens, an approved game cannot change, and the game is frozen once a participant has joined (Q6). So `experiment_id` identifies the game. `docs/data-dictionary.md` says so, and the export test checks item 2 of section 13 against `experiment_id`.
- If no: add `game_id` and `game_title` at the end of each file (after the columns `CLAUDE.md` lists, as Q4 did), and update `CLAUDE.md`, the data dictionary and the tests.
- Answer: no. Spec section 13 asks for the game's identifier in the data, so `game_id` and `game_title` are now the last two columns of all three files, on every row.

### Q43: The first choice's colour

- Today: the Choose mockup draws its banner green. The redesign brief gives green to the primary button and progress, and orange to the participant's turn.
- Proposal: orange, with the orange tone of the screen: the first choice is the participant's decision, and one colour per state shows whose turn it is at a glance.
- If no: the green banner of the mockup on the neutral background.
- Answer: yes, orange (stage 6).

### Q44: Gendered copy

- Today: the mockups write to one participant in the singular, with slashes for gender ("את/ה", "תקבל/י", "הוגרלת לקבל ראשון/ה"), and call the other player "הוא". The stage 4 screens used the plural ("בחרו"), which needs no slashes. Fixed texts from the rules and settled questions (rule 13, Q17, Q18, rule 16) are unchanged and stay in the plural.
- Proposal: keep the mockups' copy, as the brief asks.
- If no: rewrite the new texts in the plural, and say "השחקן השני" for "הוא".
- Answer: yes, the mockups' copy (stage 6).

### Q45: The result screen's pause

- Today: the Result mockup says the next interaction starts after 8 seconds; Q21 settled 10.
- Proposal: keep 10 seconds (`RESULT_SECONDS` in `src/pages/JoinExperiment.jsx`). The screen shows the remaining seconds either way.
- If no: 8 seconds, and change Q21.
- Answer: yes, 10 seconds (stage 6).

### Q46: Q40's texts

- Today: Q40 kept the stage 4 texts. The redesign follows the mockups: the countdown is a pill in m:ss (its accessible name keeps "נותרו {n} שניות" and "לשחקן השני נותרו {n} שניות"), the result buttons are "לאינטראקציה הבאה ({n})" and "לסיכום הניסוי ({n})", and the final screen names "אינטראקציית המבחן" or "אינטראקציית למידה". The final screen also shows the paid interaction's two choices and "{points} × {rate} ₪ לנקודה", from the participant's own interaction.
- Proposal: yes, these replace Q40's texts.
- If no: restore Q40's wording inside the new layout.
- Answer: yes, these replace Q40's texts (stage 6).

### Q47: Learning or test during play

- Today: the stage 4 game screen said "אינטראקציה N מתוך M · למידה". The mockups' progress bar says only "N מתוך M".
- Proposal: follow the mockups. The waiting screen before each interaction says whether it is a learning interaction or the test, and the result screen says so again with how many are left.
- If no: add "· למידה" or "· מבחן" after the progress label.
- Answer: yes, as the mockups (stage 6).

### Q48: The cap's maximum

- Today: the experiment form and the server accept a cap from 2 to 1000 (Q34). The stage-6 load test passed with 60 participants playing at once from one IP; nothing larger was tested.
- Proposal: lower `MAX_PARTICIPANT_CAP` (`server/handlers/admin-experiments.ts`) and the form's maximum to 60, so a class cannot be opened beyond what was tested. Raise it after a larger load test passes.
- If no: keep 1000, and rely on `docs/deploy.md` and `docs/operator-guide.md`, which tell researchers to keep the cap at 60 or below.

### Q49: The last participant without a partner

- Today: in the stage-6 run one bot finished 3 of 4 interactions, because a partner's dropout cut one short (rule 7, not counted). By then every other participant had finished, so nobody was left to match it with. It keeps waiting while its page polls, and is dropped as `left_while_waiting` at the window's session end or 5 minutes after its page closes (rule 9).
- Proposal: keep rule 9 as it is. The status page shows the participant as waiting; the researcher can end the window, which drops them with `left_while_waiting`. `docs/operator-guide.md` says so.
- If no: a new rule, for example ending such a participant as done without payment, or paying from the interactions they completed.

### Q50: Retrying a failed call

- Today: a failed join or lobby call shows the error text; the participant clicks again or the page polls again. The rerun had no failed call; the first run's 21 failures came from the region mismatch.
- Proposal: no automatic retry. A join that failed on the server may have been committed, and the second attempt would then be refused as a duplicate identifier.
- If no: retry once after a short pause, and treat a duplicate on the retry as a success when the same browser holds the token.

### Q51: Contrast in the admin screens

- Today: the axe scan covers every participant screen and the participant preview, with no serious or critical issue. The admin screens around them (for example the sign-in page's grey #8b928a on white, 3.2:1) were not part of the request and still fail the contrast rule.
- Proposal: a follow-up darkens the admin palette and adds the sign-in, games, experiments and status pages to `e2e/a11y.spec.ts`.
- If no: do it in stage 7.

### Q52: Source maps in production

- Today: `vite.config.ts` builds source maps, so production serves them. They hold only the frontend's code, which the public repository already shows; `tests/bundle.test.ts` checks that they list no server code and that the bundle holds no secret.
- Proposal: keep them, for readable stack traces when a researcher reports a problem.
- If no: `build.sourcemap: false`.

### Decided without asking

These points were settled without a question. Say so if any should change.

- Reactive mode has no cap on the number of changes. Changes can alternate without limit until a player keeps in reply to a change, as in the reference (`base44/shared/roundLogic.ts:305-340`).
- A game's conversion is only the default for a new experiment (`src/components/lab/ExperimentForm.jsx:13`, `src/components/lab/ExperimentSettings.jsx:5`), and payment always uses the experiment's value (rule 11).
- Admin game routes return the correct answers, because the game editor and its preview need them. No participant route returns them, and no participant response reveals per-question results (rule 10).
- Handlers write the transaction's `now` into every time column they set, except for a change driven by the clock (a deadline, or a dropout limit). That change takes effect at the moment its condition was met, whichever request or sweep applies it: its events' `occurred_at`, `interactions.ended_at` and the next decision's `pN_opened_at` get that moment, and `events.recorded_at` keeps the detection time. The reference stamped `ended_at`, the `disconnect`, `phase` and `end` events and the next decision's start with the detection time (`base44/shared/roundLogic.ts:241`, `:247`, `:267`, `:270`, `:318`, `:321`, `:406`, `:427`); its timeout events already carried the deadline (`:411`, `:438`, `:468`).
- A participant returned to the pool has an empty heartbeat until their next lobby or session call, as in the reference, so rule 9's 5 minutes of silence count from the end of their last interaction. The reference fell back to the record's own dates (`base44/functions/closeStaleInteractions/entry.ts:35-40`).
- Heartbeats never change `interactions.version`, so a heartbeat never makes a pending click stale.
- Who writes the heartbeat: the session and quiz routes for an entering participant, the session also for a waiting or playing one, the lobby for a waiting caller, and the state and action routes while the interaction is live. Nothing writes one for a done, excluded or dropped participant (see "Heartbeats" in "## Server: functions and shared logic").
- Four function files, not five: `api/health.ts`, `api/sweep.ts`, `api/admin.ts` and `api/participant.ts`. Live play belongs to the participant file, so all participant traffic shares one warm function. `CLAUDE.md` now says so.
- Game review keeps the reference's flow: a submitted game stays editable, the review panel saves the edited game and then approves or returns it, and `approveGame` validates the game again in its own transaction.
- Windows are matched by id. After the first join, a window that has participants keeps its index and cannot be removed; its times stay editable (Q6).
- Append-only also means no DELETE or TRUNCATE on events and attempts. So an interaction that has events and a participant who has attempts cannot be deleted. An experiment that has participants cannot be deleted either, because `participants_experiment_id_fkey` has no cascade.
- The join route answers `already_joined` for every existing identifier, whatever that participant's status, so the answer reveals nothing about someone else's progress.
- Secrets are split: `ADMIN_SESSION_SECRET` signs admin sessions and `PARTICIPANT_TOKEN_SECRET` signs participant tokens, so rotating one never touches the other. Each secret needs at least 32 characters and `ADMIN_PASSWORD` at least 16. A missing or short value makes the route answer 500; nothing falls back to a default.
- Admin sessions are rows in `admin_sessions`, so logout ends the session on the server too.
- CSV details: CRLF after every row; `final_payoff1` and `final_payoff2` print empty for interactions that did not complete, and `payment_amount` prints empty until the draw (the reference printed 0 for both); `participant1_is_test` and `participant2_is_test` print `test` or `learning`, like `is_test`; file names stay `<experiment title>_<file>.csv`; a text cell that starts with `=`, `+`, `-`, `@`, a tab or a carriage return gets a leading apostrophe.
- Stage 1: the engine choices in [Differences from the reference](#differences-from-the-reference) whose Why cites no rule, question, section or the schema: the event metadata keys (`chance`, `current_turn` and `phase`), `decision_ms` never below 0, the role draw placing the caller, skipping a candidate who has played every interaction, the order of the payoff-table rows, field-level validation errors, and 409 instead of 400 for a keep in the initial phase and instead of 200 for an action on an ended interaction.
- Stage 2: when both limits of an unseen second chance fall on the same millisecond, the 40 s heartbeat limit applies first, so the reason is `no_heartbeat` (see "Time and version" in "Interaction state machine"). No route can produce that moment.
- Stage 2, admin API: the session is checked before the body is read, so a caller without a session gets 401 whatever it sends, and its body is never parsed. Request bodies are strict: an unknown field gets 400 with code `unknown_field` on that field. A duplicated game is a draft titled "<title> (עותק)" and is not marked as an example. `DELETE /api/admin/games/:id` removes a game that is not approved; the screens offer no delete button, as in the reference.
- Stage 2, experiment form: the first window opens tomorrow at 10:00 Israel time, and each added window a day after the previous one at the same time. Moving a window's join opening moves its join close to 15 minutes later and keeps the gap to its session end; moving the join close keeps that gap. A window with participants shows how many joined and cannot be deleted.
- Stage 2, screens: the status page shows the windows and the join link, and its monitor and export answer "not built yet" until stage 5. The Base44 load panel (429 errors) is gone: the port has no platform rate limit to count. The participant screens call `api.participant`, which answers "not built yet" until stages 3-4, and the join page shows that message. The game editor, which carries the rich-text editor, loads on demand, so the join page never downloads it. React Router runs with its two v7 future flags.
- Stage 2, tooling: `pnpm dev` runs the API and Vite together. `eslint-plugin-react` is not added, because its peer range stops at ESLint 9; `react-hooks/rules-of-hooks` and typescript-eslint's unused-variable rule cover the screens. The end-to-end suite inserts participants through `POST /__e2e/participant` on the local dev server, which exists only with `E2E_TEST_HOOKS=1` on an in-memory PGlite, outside `/api` and `server/routes.ts`.
- Stage 3, join: the route answers in this order: closed, outside the window, identifier already joined, full. A participant who has already joined learns that before the cap is checked. The join page and the join route also need `PARTICIPANT_TOKEN_SECRET`, so the whole participant group fails closed together.
- Stage 3, cap: a waiting participant whom rule 9 has already ended counts as dropped before the sweep writes it, so the count never depends on when the sweep last ran (Q14). A join drops nobody itself.
- Stage 3, lobby: a call that finds no live candidate writes the heartbeat under the caller's own row lock, without the experiment's lock; only a call that may match takes it (see "Matching").
- Stage 3, screens: the game screen is a phase of `/join/:experimentId`, as in the reference, with no URL of its own; a refresh returns to it through the session. A token the server refuses is deleted, and its message shows above the identifier form. The forget button shows on a resumed session and on the final screens, not right after a join. The masked identifier shows the first character and '…' for up to 5 characters, otherwise the first two, '…' and the last two.
- Stage 3, release: `POST /api/admin/experiments/:id/participants/release` names the participant by identifier, normalised as at join, and deletes the row. It answers 404 `participant_not_found` for an unknown identifier and 409 `release_refused` for anyone but an entering participant with no quiz attempt (Q23). The client method is `admin.releaseParticipant(id, identifier)`.
- Stage 4, play routes: every action names its interaction (`interactionId`), and a click from an earlier interaction gets 409 `ended` (see "gameAction"). A refused click shows the state its reply carries, with no error text. The random source is injected into every handler (`HandlerDeps.rng`), so the state route's sweep, the action's first-mover draw and the payment draw all take it; the routes use `node:crypto`.
- Stage 4, game screen: the payoff table always shows on the game screen, from the player's point of view with the current pair highlighted (spec section 8); `games.show_table` only adds the table to the instructions page (spec section 3), as the game editor's label for it says. Stage 1's engine had left the table out of the view when `show_table` was off. The waiting screen shows no countdown while the other player's decision has not been shown to them (Q40).
- Stage 4, the cron: daily at 03:00 UTC.
- Stage 5, monitor: "live" means entering, waiting or playing with a heartbeat in the last 30 s, rule 8's matching window. The cap's use is the join's own count (Q14), from the same query, which moved from the join handler into `server/participants.ts`. A participant can be released from the status page only while entering with no quiz attempt (Q23); the button asks for confirmation first. Counts come from `GROUP BY` queries, so the page needs no row limit.
- Stage 5, export: `experiment_title` is the experiment's current title, as is the file name; Q6 freezes the game and the settings after the first join, not the title. Numerics print through `Number`, so `0.40` prints `0.4`, as the reference's `String(n)` did. A file asked for an experiment with no participants holds only its header row. The status page links to the files and the browser downloads them as they stream; there are no timers between the three.
- Stage 5, dev server: `pnpm dev` pipes response bodies as they come, as Vercel does, so the local exports stream too.
