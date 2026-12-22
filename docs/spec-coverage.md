# Spec coverage

Every bullet of the client spec, sections 1 to 16, with the code that implements it and the test that checks it. The spec is in `docs/private/` (not in the repository). Items are cited by section and bullet number only, as `N.b`: bullet b of section N, counted from the top of the section (section 7's items are numbered in the spec itself). The "Item" column is a short paraphrase for orientation, not the spec's text. Where the port settled a question about an item, the Q number points to `docs/decisions.md`.

Status: **done** (implemented and tested), **partly** (with what is missing), or **missing**.

## 1. Purpose

| Item | About | Implemented in | Tested by | Status |
|---|---|---|---|---|
| 1 | the whole flow: build a game, approve it, open windows, match, play, export | the whole app; `CLAUDE.md` | `e2e/play.spec.ts`, `pnpm simulate` (`tests/simulation/`), `pnpm load-test` | done |

## 2. Creating a game

| Item | About | Implemented in | Tested by | Status |
|---|---|---|---|---|
| 2.1 | two roles, player 1 and player 2 | `src/engine/game.ts`, `src/engine/validation.ts`; `games.actions1`/`actions2` (`db/migrations`) | `tests/engine/validation.test.ts`, `tests/admin-games.test.ts` | done |
| 2.2 | 2 to 4 actions per player | `src/engine/validation.ts`, `src/engine/constants.ts`; `src/components/lab/GameBasics.jsx` | `tests/engine/validation.test.ts`, `tests/schema.test.ts` | done |
| 2.3 | the two players' actions may be the same or different | `src/engine/validation.ts` (labels per side) | `tests/engine/validation.test.ts` | done |
| 2.4 | one row per action pair, generated | `src/components/lab/PayoffEditor.jsx`, `src/components/lab/gameHelpers.js` | `tests/engine/validation.test.ts` (every pair exactly once), `e2e/admin-ui.spec.ts` | done |
| 2.5 | points for both players per pair, in a plain table | `src/components/lab/PayoffEditor.jsx` | `e2e/admin-ui.spec.ts`, `tests/admin-games.test.ts` | done |
| 2.6 | payoffs in points | `games.payoffs` (`db/migrations`), `src/engine/game.ts` | `tests/engine/game.test.ts` | done |
| 2.7 | points-to-shekels rate; the maximum payment per player and per pair | `src/engine/game.ts` (`maxPayout`), `src/components/lab/PayoffTable.jsx` | `tests/engine/game.test.ts` (`maxPayout`), `e2e/admin-ui.spec.ts` | done |
| 2.8 | a preview of the table as participants see it, from each player's side, with the four headings | `src/engine/game.ts` (`payoffTable`), `src/components/participant/parts.jsx` (`PayoffGrid`), `src/components/lab/PreviewFlow.jsx` | `tests/engine/game.test.ts`, `e2e/preview.spec.ts` | done |

## 3. Instructions page

| Item | About | Implemented in | Tested by | Status |
|---|---|---|---|---|
| 3.1 | a full instructions page in a built-in editor | `src/components/lab/InstructionsEditor.jsx` | `e2e/admin-ui.spec.ts` | done |
| 3.2 | headings, plain text, bold, lists, paragraphs | `src/components/lab/InstructionsEditor.jsx` (toolbar: headings, bold, both lists), `src/components/lab/SafeInstructions.jsx` (allowed tags) | `e2e/admin-ui.spec.ts` (types instructions) | partly: no test uses each toolbar format, or checks which tags `SafeInstructions.jsx` keeps |
| 3.3 | embed the generated payoff table without retyping it | `games.show_table`; `src/components/participant/screens.jsx` (`InstructionsScreen`) | `e2e/participant.spec.ts` ("passes the quiz on the first attempt"), `e2e/preview.spec.ts` | done |
| 3.4 | before submitting, see the instructions and game screens exactly as a participant will | `src/components/lab/PreviewFlow.jsx`, `src/lib/preview-samples.ts` (the live participant components, both roles) | `e2e/preview.spec.ts`, `tests/preview-samples.test.ts`, `e2e/a11y.spec.ts` | done |

## 4. Comprehension questions

| Item | About | Implemented in | Tested by | Status |
|---|---|---|---|---|
| 4.1 | several multiple-choice questions | `src/components/lab/QuestionsEditor.jsx`; `comprehension_questions` | `tests/admin-games.test.ts`, `tests/engine/validation.test.ts` | done |
| 4.2 | question text, options and the correct answer | same; correct answers only on admin routes | `tests/admin-games.test.ts`; `tests/participant.test.ts`, `tests/play.test.ts` (never in a participant reply), `tests/bundle.test.ts` | done |
| 4.3 | all questions answered before entering the pool | `server/handlers/participant-entry.ts` (`submitQuiz`); `src/engine/participant.ts` | `tests/participant.test.ts` ("the comprehension check"), `tests/engine/participant.test.ts` | done |
| 4.4 | a wrong answer sends the participant back to the instructions | `src/pages/JoinExperiment.jsx`; Q18 | `e2e/participant.spec.ts` ("second attempt"), `tests/participant.test.ts` | done |
| 4.5 | after rereading, a second attempt | same | `e2e/participant.spec.ts`, `tests/participant.test.ts` | done |
| 4.6 | a second failure ends participation | `server/handlers/participant-entry.ts` (rule 10, `quiz_failed`) | `e2e/participant.spec.ts` ("a second failure excludes"), `tests/participant.test.ts` | done |
| 4.7 | that exclusion comes before any matching | same; the lobby refuses anyone not `waiting` | `tests/participant.test.ts` | done |

## 5. Submitting and approving a game

| Item | About | Implemented in | Tested by | Status |
|---|---|---|---|---|
| 5.1 | a game starts as a draft | `server/handlers/admin-games.ts`; `games.status` | `tests/admin-games.test.ts` ("create and save") | done |
| 5.2 | the creator submits it for review | `server/handlers/admin-games.ts` (`submit`); `src/pages/GameEditor.jsx` | `tests/admin-games.test.ts` ("workflow") | done |
| 5.3 | a reviewer opens the participant view, checks it, approves or returns it | `src/components/lab/PreviewFlow.jsx`; `approve` / `return` with a note | `tests/admin-games.test.ts`, `e2e/admin-ui.spec.ts`, `e2e/preview.spec.ts` | done |
| 5.4 | only an approved game can open | database trigger (`db/migrations`), `server/handlers/admin-experiments.ts` | `tests/schema.test.ts`, `tests/admin-experiments.test.ts` | done |

## 6. Experiment setup

| Item | About | Implemented in | Tested by | Status |
|---|---|---|---|---|
| 6.1 | 1 to 5 learning interactions | `src/engine/constants.ts`, `server/handlers/admin-experiments.ts` | `tests/admin-experiments.test.ts`, `tests/schema.test.ts` | done |
| 6.2 | always one test interaction after them | `src/engine/participant.ts`; `interactions.is_test` (generated) | `tests/engine/participant.test.ts`, `tests/play.test.ts` | done |
| 6.3 | every interaction stored; the last marked as the test | `interactions`, generated columns; the exports' `is_test` | `tests/export.test.ts`, `tests/schema.test.ts` | done |
| 6.4 | a time limit per decision | `experiments.decision_seconds`; `src/engine/interaction.ts` | `tests/engine/interaction.test.ts`, `tests/admin-experiments.test.ts` | done |
| 6.5 | reactive or one-shot mode | `experiments.mode`; `src/components/lab/ExperimentSettings.jsx` | `tests/admin-experiments.test.ts` | done |
| 6.6 | one-shot: simultaneous choice, reveal, end (rule 2) | `src/engine/interaction.ts` | `tests/engine/interaction.test.ts`, `e2e/play.spec.ts` (full one-shot game) | done |
| 6.7 | reactive: as section 7 | see section 7 | | done |

## 7. A reactive interaction

| Item | About | Implemented in | Tested by | Status |
|---|---|---|---|---|
| 7.1 | simultaneous initial choice, hidden until both chose (rule 1) | `src/engine/interaction.ts`, `src/engine/view.ts` | `tests/engine/reactive.test.ts`, `tests/play.test.ts`, the simulation's view check | done |
| 7.2 | then both actions and current payoffs shown to both | `src/engine/view.ts`; `src/components/participant/GameScreen.jsx` (Q19) | `tests/engine/view.test.ts`, `e2e/play.spec.ts` | done |
| 7.3 | a draw for the first mover, recorded | `src/engine/interaction.ts` (injected randomness); the `phase` event, `first_mover` | `tests/engine/reactive.test.ts`, `tests/export.test.ts` | done |
| 7.4 | first mover keeps: the other gets a chance | `src/engine/interaction.ts` (`keepPassesTurn`) | `tests/engine/reactive.test.ts`, `e2e/play.spec.ts` | done |
| 7.5 | both keep: the interaction ends | same | `tests/engine/reactive.test.ts` | done |
| 7.6 | a change updates state and payoffs at once; the other may respond | same | `tests/engine/reactive.test.ts`, `e2e/play.spec.ts` | done |
| 7.7 | the other keeps after a change: it ends | same | `tests/engine/reactive.test.ts` | done |
| 7.8 | the other changes: the turn passes back | same | `tests/engine/reactive.test.ts` | done |
| 7.9 | alternates until someone with the turn keeps | same | `tests/engine/reactive.test.ts`, `pnpm simulate` (replays every interaction through the engine) | done |

## 8. The participant's game screen

| Item | About | Implemented in | Tested by | Status |
|---|---|---|---|---|
| 8.1 | the full payoff table from the participant's side, and both players' current actions | `src/components/participant/GameScreen.jsx`, `parts.jsx` (`PayoffGrid` with the current outcome highlighted, `Players`) | `e2e/play.spec.ts`, `e2e/preview.spec.ts` | done |
| 8.2 | both players' current payoffs at every moment | `parts.jsx` (`Players`); Q19 | `e2e/play.spec.ts` (`panel`) | done |
| 8.3 | a clear sign when it is the participant's turn | the orange and blue banners (`participant.css`, Q43); the countdown names whose time it is | `e2e/play.spec.ts`, `tests/engine/view.test.ts` | done |
| 8.4 | on their turn: change or keep | `GameScreen.jsx` (`YourTurnBody`: "לשנות ל־X", "להשאיר: X") | `e2e/play.spec.ts` | done |
| 8.5 | otherwise: waiting for the other player | `GameScreen.jsx` (`TheirTurnBody`, the no-click bar); rule 13's texts | `e2e/play.spec.ts` | done |

## 9. Time limit and no response

| Item | About | Implemented in | Tested by | Status |
|---|---|---|---|---|
| 9.1 | the creator sets the limit | `experiments.decision_seconds` | `tests/admin-experiments.test.ts` | done |
| 9.2 | a timeout in a turn keeps the current action (rule 5) | `src/engine/interaction.ts` | `tests/engine/reactive.test.ts`, `tests/play.test.ts` ("timeouts") | done |
| 9.3 | recorded as a timeout, not as a keep | `timeout` event, `is_timeout` (database check) | `tests/play.test.ts`, `tests/schema.test.ts`, `tests/export.test.ts` | done |
| 9.4 | a timeout on the initial choice: a message and a second chance (rule 6) | `src/engine/interaction.ts` (`timeout_second_chance`); `GameScreen.jsx` (second-chance warning) | `tests/engine/interaction.test.ts`, `e2e/play.spec.ts` (second chance) | done |
| 9.5 | a second miss excludes the player | `timeout_excluded`, `missed_both_chances` | `tests/engine/interaction.test.ts`, `tests/play.test.ts` | done |
| 9.6 | if matched: the interaction is cancelled and the partner returns to the pool | `src/engine/interaction.ts`, `server/handlers/participant-play.ts` | `tests/play.test.ts`, `e2e/play.spec.ts` | done |

## 10. Windows and the matching pool

| Item | About | Implemented in | Tested by | Status |
|---|---|---|---|---|
| 10.1 | 1 to 3 windows per experiment | `participation_windows`; `src/components/lab/WindowsEditor.jsx` | `tests/admin-experiments.test.ts`, `tests/schema.test.ts` | done |
| 10.2 | date, opening and closing time for new joins | same (Israel time in the form) | `tests/admin-experiments.test.ts`, `tests/jerusalem-time.test.ts` | done |
| 10.3 | 15 minutes by default | `src/components/lab/WindowsEditor.jsx` (`JOIN_MINUTES`) | none | partly: implemented, no test checks the default |
| 10.4 | joined in the window and passed the check: into the pool | `server/handlers/participant-entry.ts` | `tests/participant.test.ts` | done |
| 10.5 | any two available participants are matched automatically (rule 8) | `server/handlers/participant-lobby.ts`, `src/engine/matching.ts` | `tests/engine/matching.test.ts`, `tests/participant-concurrency.test.ts`, `e2e/participant.spec.ts` (matched within 3 s) | done |
| 10.6 | back to the pool after each interaction | `server/handlers/participant-play.ts` | `tests/play.test.ts`, `e2e/play.spec.ts` | done |
| 10.7 | random rematching each time | `src/engine/matching.ts` (injected randomness) | `tests/engine/matching.test.ts` | done |
| 10.8 | avoid rematching the same pair at once when possible | `src/engine/matching.ts` | `tests/engine/matching.test.ts` | done |
| 10.9 | wait until matched or the window no longer allows it (rule 9) | `src/components/participant/screens.jsx` (`WaitingScreen`); the waiting sweep | `tests/participant.test.ts` ("the waiting sweep") | done |
| 10.10 | outside a window, the link shows when the next one opens | `src/pages/JoinExperiment.jsx`, `server/handlers/participant-entry.ts` (`publicExperiment`) | `e2e/participant.spec.ts` ("before the first window"), `tests/participant.test.ts` | done |

## 11. Dropout mid-interaction

| Item | About | Implemented in | Tested by | Status |
|---|---|---|---|---|
| 11.1 | data collected so far is kept | `events` (append-only, database rules) | `tests/schema.test.ts`, `tests/play.test.ts` | done |
| 11.2 | the interaction is marked incomplete | `interactions.status`, `end_reason` (rule 7) | `tests/play.test.ts`, `tests/engine/interaction.test.ts` | done |
| 11.3 | the partner is told and returns to the pool (Q17) | `server/handlers/participant-play.ts`; `screens.jsx` (the notice) | `e2e/play.spec.ts` (tab closed mid-game), `tests/play.test.ts` | done |
| 11.4 | the cut interaction does not count toward the partner's quota | `src/engine/participant.ts` | `tests/engine/participant.test.ts`, `tests/play.test.ts` | done |
| 11.5 | the dropped participant does not rejoin | `participants.status = 'dropped'` is final; the identifier is unique | `tests/participant.test.ts`, `tests/play.test.ts` | done |

## 12. Payment

| Item | About | Implemented in | Tested by | Status |
|---|---|---|---|---|
| 12.1 | personal payment from the paid interaction's outcome and the rate | `src/engine/payment.ts`, `src/engine/game.ts` (`paymentAmount`) | `tests/engine/payment.test.ts`, `tests/engine/game.test.ts` | done |
| 12.2 | the paid interaction and amount stored per participant | `participants.payment_interaction_id`, `payment_amount` | `tests/play.test.ts`, `tests/export.test.ts` | done |
| 12.3 | 80% the test, 20% a uniform learning interaction (rule 11, Q32) | `src/engine/payment.ts` | `tests/engine/payment.test.ts`; `pnpm simulate` reports the share | done |

## 13. Data to keep

| Item | About | Implemented in | Tested by | Status |
|---|---|---|---|---|
| 13.1 | a required identifier, used as the participant's id and to block repeats | `participants.identifier`, unique per experiment; rule 12 | `tests/participant.test.ts`, `tests/schema.test.ts`, `e2e/participant.spec.ts` (duplicate refused) | done |
| 13.2 | the game and experiment ids (Q42) | `game_id`, `game_title`, `experiment_id` in all three files | `tests/export.test.ts` ("ends every file with the experiment's game"), `tests/helpers/export-check.ts` | done |
| 13.3 | the window the participant joined in | `participants.window_id`; `window_index` | `tests/export.test.ts` | done |
| 13.4 | interaction number and learning or test | `interaction_number`, `is_test`, and each participant's own (rule 8) | `tests/export.test.ts` | done |
| 13.5 | a pair id per interaction | `interactions.pair_id` (generated, stable per pair) | `tests/schema.test.ts`, `tests/export.test.ts` | done |
| 13.6 | both initial actions | `initial_action1/2` | `tests/export.test.ts` | done |
| 13.7 | who was drawn first | `first_mover`, the `phase` event | `tests/export.test.ts` | done |
| 13.8 | every change, in order | `change` events with `sequence` | `tests/export.test.ts`, `pnpm simulate` | done |
| 13.9 | every keep | `keep` events | `tests/export.test.ts` | done |
| 13.10 | a timestamp per event and the decision time | `timestamp`, `seen_at`, `decision_ms` (rule 3) | `tests/play.test.ts`, `tests/export.test.ts`, `tests/schema.test.ts` | done |
| 13.11 | every timeout, told apart from a keep | the three timeout events, `is_timeout` | `tests/export.test.ts`, `tests/schema.test.ts` | done |
| 13.12 | final state and payoffs | `final_action1/2`, `final_payoff1/2` | `tests/export.test.ts` | done |
| 13.13 | number of changes | `change_count` | `tests/export.test.ts` | done |
| 13.14 | dropouts and incomplete interactions | `disconnect` events, `status`, `end_reason` | `tests/export.test.ts`, `tests/play.test.ts` | done |
| 13.15 | quiz results and the passing attempt | `quiz_attempts`, `quiz_passed`; `comprehension_attempts` | `tests/export.test.ts`, `tests/participant.test.ts` | done |
| 13.16 | paid interaction and amount | `payment_interaction_id`, `payment_amount` | `tests/export.test.ts` | done |

## 14. Data export

| Item | About | Implemented in | Tested by | Status |
|---|---|---|---|---|
| 14.1 | an interaction-level summary and a detailed event file | `server/export/files.ts` (`interactions.csv`, `events.csv`, and `participants.csv`) | `tests/export.test.ts`, `e2e/monitor.spec.ts` (the three downloads) | done |
| 14.2 | opens in statistics software and spreadsheets | UTF-8 with BOM, quoting and formula guards (`server/export/csv.ts`); `docs/data-dictionary.md` | `tests/export.test.ts` ("CSV cells") | done |
| 14.3 | CSV format | same | same | done |

## 15. Admin interface

| Item | About | Implemented in | Tested by | Status |
|---|---|---|---|---|
| 15.1 | password-protected, no personal accounts (rule 15) | `server/auth.ts`, the signed httpOnly cookie, `server/handlers/admin-auth.ts` | `tests/admin-auth.test.ts` (every admin route, no/forged/expired session), `e2e/admin-api.spec.ts` | done |
| 15.2 | create and edit a game | `src/pages/GameEditor.jsx`, `server/handlers/admin-games.ts` | `tests/admin-games.test.ts`, `e2e/admin-ui.spec.ts` | done |
| 15.3 | a full preview before running | `src/components/lab/PreviewFlow.jsx` | `e2e/preview.spec.ts`, `e2e/a11y.spec.ts` | done |
| 15.4 | submit for review and approve | as 5.2 and 5.3 | as 5.2 and 5.3 | done |
| 15.5 | open an experiment from an approved game | `src/pages/ExperimentEditor.jsx`, `server/handlers/admin-experiments.ts` | `tests/admin-experiments.test.ts` | done |
| 15.6 | set learning interactions, time limit, rate and mode | `src/components/lab/ExperimentSettings.jsx`; frozen once someone joins (Q6) | `tests/admin-experiments.test.ts` | done |
| 15.7 | set the windows | `src/components/lab/WindowsEditor.jsx` | `tests/admin-experiments.test.ts`, `e2e/admin-ui.spec.ts` | done |
| 15.8 | see how many are connected and the overall status | `src/pages/ExperimentStatus.jsx`, `server/handlers/admin-monitor.ts` | `tests/monitor.test.ts`, `e2e/monitor.spec.ts` | done |
| 15.9 | download the files during and after | the export route, streamed | `tests/export.test.ts`, `e2e/monitor.spec.ts` (downloads mid-game) | done |

## 16. Access and repeat participation

| Item | About | Implemented in | Tested by | Status |
|---|---|---|---|---|
| 16.1 | the admin interface needs the password | as 15.1 | as 15.1 | done |
| 16.2 | a required identifier field, its label set per experiment | `experiments.identifier_label`; `JoinScreen` | `tests/participant.test.ts`, `e2e/participant.spec.ts` | done |
| 16.3 | an identifier that took part cannot enter again, through any window (rule 12) | unique `(experiment_id, identifier)`, normalised | `tests/participant.test.ts`, `tests/participant-concurrency.test.ts`, `tests/schema.test.ts` | done |

## Beyond the spec

The classroom load (`pnpm load-test`, `docs/deploy.md`), the participant cap (rule 16), the accessibility scan (`e2e/a11y.spec.ts`) and the security tests (`tests/bundle.test.ts`, the isolation tests in `tests/play.test.ts`) come from the migration brief, not from the spec.
