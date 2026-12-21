# Data dictionary: the CSV exports

The status page of an experiment offers three files: `participants.csv`, `interactions.csv` and `events.csv`. This page lists every column: what it means, where it comes from in the database, and the values it can take. The column names and their order are fixed (`CLAUDE.md`, "Export columns"). How each column maps to the Base44 reference is in [`docs/port-map.md`](port-map.md#csv-export); the decisions cited as Q-numbers are in [`docs/decisions.md`](decisions.md).

## Downloading

- **Where.** The "ייצוא נתונים" panel at the bottom of the experiment's status page has one button per file. The files can be downloaded at any time: before the first participant, during a session and after it.
- **Freshness.** Each download first applies due timeouts and dropouts (the lazy sweep), then reads the database as it stands. Interactions still running appear with status `in_progress` and empty end columns.
- **During a session.** A file is read in pages while it downloads. Every row that existed when the download began appears exactly once. Rows added during the download may or may not appear. The three files are separate downloads, so taken mid-session they can differ by a few seconds of play. Download again after the session for a complete, consistent set.
- **File names.** `<experiment title>_participants.csv`, `<experiment title>_interactions.csv` and `<experiment title>_events.csv`. Characters that file systems refuse (`\ / : * ? " < > |`) become `_`.

## Format

| Aspect | Value |
|---|---|
| Encoding | UTF-8 with a byte order mark (BOM), so Excel opens Hebrew correctly |
| Line ends | CRLF after every row, the last one included |
| Separator | comma |
| Quoting | RFC 4180: a cell is quoted only when it holds a comma, a double quote, CR or LF; a double quote inside is doubled (`"say ""hi"""`) |
| First row | the column names |
| Empty cell | no value (NULL in the database) |
| Times | ISO 8601 in UTC with milliseconds, for example `2026-03-01T09:30:00.120Z`. Times come from the database server's clock. Israel time is UTC+2 in winter and UTC+3 in summer |
| Numbers | `.` as the decimal point, no thousands separator, no trailing zeros (`0.4`, not `0.40`), `-` for negatives |
| Yes/no flags | `true` or `false`, lowercase |
| Learning or test flags | `test` or `learning` |
| Ids | uuids (36 characters) |

**Formula guard.** Text typed by people (experiment titles, identifiers, action labels) is written with a leading apostrophe when it starts with `=`, `+`, `-`, `@`, a tab or a carriage return, so a spreadsheet does not run it as a formula. The identifier `-12` therefore appears as `'-12`. Remove one leading apostrophe from such a cell to get the original text. Numbers, times, ids and codes never get the apostrophe, so a negative payoff stays `-1.25`.

**Row order.** `participants.csv` by join time, then id. `interactions.csv` by start time, then id. `events.csv` grouped by interaction, in the order of `interactions.csv`, and within each interaction by `sequence`.

## Codes used in several files

**Participant status** (`participants.status`):

| Value | Meaning |
|---|---|
| `entering` | Joined; reading the instructions or answering the comprehension check, or left before passing it (Q38). Never closed by the system |
| `waiting` | Passed the check and waits in the pool to be matched |
| `playing` | In an interaction now |
| `done` | Completed every interaction; paid |
| `excluded` | Removed by a rule: failed the check twice, or missed both initial chances (see `reason`) |
| `dropped` | Lost: left during a turn, never saw their turn, or left while waiting (see `reason`) |

**Reasons** (`participants.reason`, `participants.excluded_reason`, `interactions.end_reason`):

| Value | Status it goes with | Meaning |
|---|---|---|
| `quiz_failed` | excluded | Answered the comprehension check wrongly twice (rule 10) |
| `missed_both_chances` | excluded | Made no initial choice by their deadline, twice (rule 6) |
| `no_heartbeat` | dropped | Held the turn with no contact for 40 seconds (rule 7) |
| `turn_not_seen` | dropped | Never received their turn within 45 seconds (rule 7) |
| `left_while_waiting` | dropped | Waited with no contact for 5 minutes, or was still waiting when the window's session ended (rule 9) |

**Interaction status** (`interactions.status`): `in_progress` (being played), `completed` (ended by play: both kept, or a keep after a change, or the one-shot reveal) or `incomplete` (cut short by a dropout or by missed initial choices; not counted toward either player's quota).

**Mode** (`interactions.mode`): `reactive` (simultaneous initial choice, reveal, then alternating chances to change; rule 1) or `single` (one-shot: simultaneous choice, reveal, end; rule 2).

**Roles.** In every interaction one participant is player 1 and the other player 2, drawn at random when they are matched (rule 8). Player 1 chooses among the game's first action list and player 2 among the second. Columns ending in `1` or `2` refer to these roles.

**Action indexes.** An action index is the position in that player's own action list, starting at 0. The label columns repeat the action's text from the experiment's approved game.

## participants.csv

One row per participant who joined the experiment, whatever happened to them.

| Column | Meaning | Source | Values |
|---|---|---|---|
| participant_id | The participant's id | `participants.id` | uuid |
| experiment_id | The experiment | `participants.experiment_id` | uuid; the same in every row |
| experiment_title | The experiment's title | `experiments.title` (its current title) | text, formula-guarded |
| identifier | What the participant typed to join, trimmed and lowercased (rule 12). It is unique in the experiment across all windows | `participants.identifier` | 1-64 characters, formula-guarded |
| window_index | The participation window they joined in | `participation_windows.window_index` of their window | 0, 1 or 2 (the first window is 0) |
| quiz_attempts | How many times they submitted the comprehension check | number of `comprehension_attempts` rows | 0, 1 or 2 |
| quiz_passed | Whether they passed it. Passing ends the check, so when this is `true`, `quiz_attempts` is the attempt on which they passed | any attempt passed | `true`, `false` |
| status | Where the participant ended up, or is now | `participants.status` | see "Participant status" |
| completed_interactions | Completed interactions they played. Incomplete ones do not count | `participants.completed_interactions` | 0 up to learning interactions + 1 |
| payment_interaction_id | The interaction drawn for payment (rule 11, Q32) | `participants.payment_interaction_id` | uuid of one of their completed interactions; empty unless `status` is `done` |
| payment_amount | The payment in shekels: their points in the paid interaction times the experiment's conversion rate, rounded once to agorot, half away from zero, and never below 0 (Q13, Q31) | `participants.payment_amount` | number with at most 2 decimals, at least 0; empty unless `status` is `done` |
| excluded_reason | Why they were excluded | `participants.excluded_reason` | `quiz_failed`, `missed_both_chances`; empty otherwise (Q5) |
| reason | Why they were excluded or dropped | `excluded_reason`, else `drop_reason` | any reason code; empty for `entering`, `waiting`, `playing` and `done` |
| last_seen_at | Their last contact with the server that counted as a heartbeat (a join, a page load, the check, a lobby or game call). It is cleared when an interaction sends them back to the pool, so it is empty until their next call (Q21) | `participants.last_seen_at` | time, or empty |
| created_date | When they joined | `participants.created_at` | time |
| game_id | The game the experiment runs (spec section 13). An experiment runs one approved game, which cannot change once approved | `experiments.game_id` | uuid; the same in every row |
| game_title | The game's title | `games.title` | text, formula-guarded; the same in every row |

## interactions.csv

One row per interaction (one game between two participants), whatever its status.

| Column | Meaning | Source | Values |
|---|---|---|---|
| interaction_id | The interaction's id | `interactions.id` | uuid |
| experiment_id | The experiment | `interactions.experiment_id` | uuid |
| interaction_number | The pair-level number: the lower of the two players' own numbers. Each player's own number is in the last four columns (Q4) | generated from the two own numbers | 1 or more |
| is_test | `test` only when this is both players' test interaction | generated from the two own flags | `test`, `learning` |
| status | | `interactions.status` | `in_progress`, `completed`, `incomplete` |
| mode | | `interactions.mode`, copied from the experiment | `reactive`, `single` |
| window_index | Player 1's participation window | player 1's `participation_windows.window_index` | 0, 1 or 2 |
| participant1_id | Player 1 | `interactions.participant1_id` | uuid |
| participant1_identifier | Player 1's identifier | `participants.identifier` | text, formula-guarded |
| participant2_id | Player 2 | `interactions.participant2_id` | uuid |
| participant2_identifier | Player 2's identifier | `participants.identifier` | text, formula-guarded |
| pair_id | The same for the same two participants in every interaction they play together, whichever roles they had | generated: the two participant ids, lower first, joined by `_` | text of 73 characters |
| first_mover | The player drawn to get the first chance to change after the reveal (rule 1). The draw itself is recorded with the `phase` event that follows the second initial choice | `interactions.first_mover` | `1`, `2`; empty in one-shot mode and before the reveal |
| initial_action1_index | Player 1's initial choice | `interactions.initial_action1_index` | 0-3; empty if they never chose |
| initial_action1 | Its label | the game's first action list | text, formula-guarded; empty if they never chose |
| initial_action2_index | Player 2's initial choice | `interactions.initial_action2_index` | 0-3, or empty |
| initial_action2 | Its label | the game's second action list | text, or empty |
| final_action1_index | Player 1's action when the interaction ended | `interactions.final_action1_index` | 0-3; empty unless completed |
| final_action1 | Its label | | text, or empty |
| final_action2_index | Player 2's final action | `interactions.final_action2_index` | 0-3, or empty |
| final_action2 | Its label | | text, or empty |
| final_payoff1 | Player 1's points in the final cell of the payoff table | `interactions.final_payoff1` | number from −100,000 to 100,000 with at most 2 decimals; empty unless completed |
| final_payoff2 | Player 2's points | `interactions.final_payoff2` | as final_payoff1 |
| change_count | How many times an action was changed after the reveal | `interactions.change_count` | 0 or more; always 0 in one-shot mode |
| started_at | When the two were matched | `interactions.started_at` | time |
| ended_at | When the ending condition was met: the last keep or choice, the turn deadline that ended it, or the limit that cut it short. A limit applied later, by a sweep, still records the moment it passed | `interactions.ended_at` | time; empty while in progress |
| end_reason | Why an incomplete interaction was cut short. When both players were silent, the reason of the player whose limit passed first (Q20) | `interactions.end_reason` | `no_heartbeat`, `turn_not_seen`, `missed_both_chances`; empty unless incomplete |
| participant1_interaction_number | Player 1's own interaction number (rule 8): 1 + the interactions they had completed before this one | `interactions.participant1_interaction_number` | 1 or more |
| participant1_is_test | Whether this is player 1's test interaction (their last) or a learning one | `interactions.participant1_is_test` | `test`, `learning` |
| participant2_interaction_number | Player 2's own number | `interactions.participant2_interaction_number` | 1 or more |
| participant2_is_test | Player 2's own flag | `interactions.participant2_is_test` | `test`, `learning` |
| game_id | The game the experiment runs (spec section 13). An experiment runs one approved game, which cannot change once approved | `experiments.game_id` | uuid; the same in every row |
| game_title | The game's title | `games.title` | text, formula-guarded; the same in every row |

## events.csv

One row per event, every step of every interaction in order. Events are never changed or deleted once written, and each is written in the same transaction as the change it records.

| Column | Meaning | Source | Values |
|---|---|---|---|
| event_id | The event's id | `events.id` | uuid |
| interaction_id | Its interaction | `events.interaction_id` | uuid |
| interaction_number | The interaction's pair-level number, as in interactions.csv (Q4) | `interactions.interaction_number` | 1 or more |
| experiment_id | The experiment | `events.experiment_id` | uuid |
| participant_id | The participant who acted, timed out or dropped | `events.participant_id` | uuid; empty for `start`, `phase` and `end` |
| participant_identifier | Their identifier | `participants.identifier` | text, formula-guarded, or empty |
| event_type | What happened (table below) | `events.event_type` | one of the ten types below |
| action_index | The action chosen, kept or left in place, in the acting player's own list | `events.action_index` | 0-3, or empty |
| action_label | Its label | the acting player's action list | text, formula-guarded, or empty |
| is_timeout | Whether the event is a timeout rather than an active choice | `events.is_timeout` | `true` exactly for `timeout`, `timeout_second_chance` and `timeout_excluded`; `false` otherwise |
| seen_at | For a decision: when the player first received a response showing it, including the response to their own previous action (rule 3) | `events.seen_at` | time on every decision event; empty on the others |
| decision_ms | For a decision: `timestamp` minus `seen_at`, in milliseconds. For a timeout it equals the decision time | `events.decision_ms` | whole number on every decision event; empty on the others |
| sequence | The event's position in its interaction | `events.sequence` | 1, 2, 3 … with no gaps |
| timestamp | When it happened. For a timeout or a dropout, the moment the limit passed, even when the system applied it later | `events.occurred_at` | time |
| participant_interaction_number | The acting participant's own interaction number, which differs from interaction_number for the further-along player of a pair at different stages (Q4) | that participant's side of the interaction | 1 or more; empty for `start`, `phase` and `end` |
| participant_is_test | The acting participant's own flag | that participant's side | `test`, `learning`; empty for `start`, `phase` and `end` |
| game_id | The game the experiment runs (spec section 13). An experiment runs one approved game, which cannot change once approved | `experiments.game_id` | uuid; the same in every row |
| game_title | The game's title | `games.title` | text, formula-guarded; the same in every row |

Decision events are `initial_choice`, `change`, `keep`, `timeout`, `timeout_second_chance` and `timeout_excluded`.

| event_type | Participant | Meaning |
|---|---|---|
| `start` | none | The two were matched and the interaction began |
| `initial_choice` | the chooser | An initial action, chosen simultaneously; neither saw the other's before both had chosen (rules 1, 2, 4) |
| `phase` | none | Reactive mode: the reveal after both initial choices, with the first-mover draw, and every time the chance to change passes to the other player |
| `change` | the turn holder | They changed their action; the new one is in `action_index` (rule 1) |
| `keep` | the turn holder | They actively chose not to change (rule 1) |
| `timeout` | the turn holder | Their turn's deadline passed: the action stays and play continues as if they kept (rule 5) |
| `timeout_second_chance` | the chooser | They missed their first initial-choice deadline and got a fresh one (rule 6) |
| `timeout_excluded` | the chooser | They missed the second deadline too, and were excluded; the interaction ends incomplete (rule 6) |
| `disconnect` | the dropped player | They were dropped: `no_heartbeat` or `turn_not_seen` (rule 7); the interaction ends incomplete |
| `end` | none | The interaction completed |

## Reading the files together

- **A participant's games.** Rows of interactions.csv where participant1_id or participant2_id is their participant_id. Their own number and flag are in the `participantN_` columns of their side.
- **The paid interaction.** payment_interaction_id points to a row of interactions.csv. The amount is that row's final payoff for the participant's side times the experiment's conversion rate (not in the files; see the experiment's settings).
- **A game step by step.** The rows of events.csv with its interaction_id, in sequence order.
- **Choice versus timeout.** A `keep` with is_timeout `false` is an active decision not to change. A `timeout` with is_timeout `true` means the deadline passed without one.
- **Game and experiment.** Each experiment runs exactly one approved game, which cannot change once approved. Every row of every file ends with that game's game_id and game_title (Q42), so rows from several experiments can be grouped by game.
