# GameLab

Web platform for two-player game experiments in behavioural-research classes. Hebrew UI, right to left. Researchers build a game, get it approved, and open an experiment with participation windows; participants join, pass a comprehension check, are matched live, play learning interactions and one test interaction, and are paid by an 80/20 draw. Every decision is logged and exported as CSV.

We are migrating off Base44, whose per-minute rate limits cannot hold a class of 20-60 participants playing at once, often all on one network (one IP). The Base44 app works end to end and is the reference for behaviour and screens until the new app passes the classroom load test. `docs/port-map.md` maps every Base44 entity, function and screen to its replacement, and lists where the reference contradicts the game rules below.

## Public repo: hard rules

- `docs/private/` is gitignored and local only. The client spec lives there as `docs/private/spec.md` (download it from the project's folder in the company shared drive). Never commit anything from it and never quote the spec in committed files: refer to it by section number only.
- Secrets live only in Vercel environment variables or a local `.env` (gitignored). `.env.example` lists names, never values.
- `reference/base44/` is a read-only reference. Never build, deploy or import from it. `reference/base44/base44/actors` is dead code from a version that never worked: ignore it.

## Stack (decided; do not change)

- **Frontend:** the React + Vite app from `reference/base44`, copied to the repo root with its screens kept. Every Base44 SDK call is replaced by the typed client in `src/lib/api.ts`, the only way the browser talks to the server. Base44's platform auth pages (Login, Register, Mfa, OAuthConsent, ForgotPassword, ResetPassword and their components) are removed. Hebrew, RTL.
- **Backend:** Vercel Functions in TypeScript under `/api`.
- **Database:** Neon Postgres, provisioned through the Vercel Marketplace; Vercel injects `DATABASE_URL`. Anything that needs a transaction uses the `@neondatabase/serverless` `Pool` over WebSocket, created inside the request and ended before returning. The browser never talks to the database.
- **Live updates:** polling, no realtime service. The client polls its own state every 1.5 seconds while waiting for the other player or for a match, and every 5 seconds otherwise. Every action response returns the new state at once.
- **Sweep:** due timeouts and dropouts are applied lazily at the start of every lobby, game-state, status and export request, at most once every 15 seconds per experiment (claimed atomically through `experiments.swept_at`). `/api/sweep`, protected by a secret, is also called by Vercel Cron: every minute on Vercel Pro, at most daily on Hobby (Hobby rejects deployments whose crons run more often). The lazy sweep alone must be enough for correct behaviour.
- **Migrations:** plain SQL files in `db/migrations`, applied in order by a small runner.
- **Tests:** Vitest for the engine and the API (handlers run against PGlite, no hosted database), Playwright for end-to-end, and a simulation harness (`pnpm simulate`) in which bot participants play whole experiments over HTTP on a real Postgres. CI also runs the schema tests and a short simulation on Postgres 18 (`postgres:18-alpine`), and fails if `src/engine` falls to 95% line coverage or below.
- **Package manager:** pnpm (`corepack enable` if it is missing).

## Commands

```bash
pnpm install          # dependencies
pnpm dev              # the API on 127.0.0.1:3001 and the frontend on 127.0.0.1:5173 (Vite proxies /api), on $DATABASE_URL or else PGlite in .pglite/
pnpm lint             # ESLint
pnpm typecheck        # tsc --noEmit over api/, server/, src/, scripts/, tests/, e2e/
pnpm test             # Vitest: engine, migrations, schema and handlers against PGlite
pnpm test:coverage    # pnpm test with coverage; fails if src/engine falls to 95% line coverage or below (CI)
pnpm test:postgres    # the schema and engine-schema tests on the Postgres server at $TEST_POSTGRES_URL (CI: postgres:18-alpine)
pnpm simulate         # bot classes play whole experiments over HTTP on $TEST_POSTGRES_URL, checked against the engine (--bots 2,7,20 --runs 50 --parallel 15)
pnpm test:e2e         # Playwright: the admin screens in Chromium and the API over HTTP, against the dev servers on an in-memory PGlite
pnpm load-test        # a bot class on a deployed site, participant routes only, from this computer (--base, --experiment, --bots 60); docs/deploy.md
pnpm db:migrate       # apply db/migrations to $DATABASE_URL (from the environment or .env)
pnpm db:seed          # add the three example games (left alone if there), to $DATABASE_URL or else the local PGlite; stop pnpm dev first on PGlite
pnpm build            # production build of the frontend into dist/
```

The admin routes need `ADMIN_PASSWORD` and `ADMIN_SESSION_SECRET` in `.env` (see `.env.example`). The end-to-end suite needs Chromium once: `pnpm exec playwright install chromium`. On Windows, a checkout in a very deep folder can exceed the path limit when `tsx` starts esbuild: clone into a short path.

## Folder layout

```text
api/                 Vercel Functions: thin wrappers only, one file per route group
server/              server-only code, imported by api/ and never by src/
  db/                the Db interface (query, transaction) with neon.ts and pglite.ts
  handlers/          one function per route taking (input, deps including Db); tests call these directly
  routes.ts          maps method + path to a handler; the api/ files dispatch through it
  http.ts            the request pipeline every api/ file calls: route, env check, body, Db, handler, JSON
  env.ts             reads and checks environment variables; fails closed
  errors.ts          error codes and their Hebrew texts
  migrate.ts         migration runner, shared by scripts/ and tests/
  seed.ts            the example games of pnpm db:seed
public/              static files Vite copies into dist/ (favicon, robots.txt)
src/                 React + Vite frontend (screens ported from the reference)
  engine/            game rules: pure TypeScript functions, no I/O
  lib/api.ts         typed API client
db/migrations/       NNNN_name.sql, applied in order, never edited once merged
scripts/             command-line entry points (dev, dev-api, migrate, seed)
tests/               Vitest; tests/simulation/ is the simulation harness that pnpm simulate runs, tests/load/ the bots of pnpm load-test
e2e/                 Playwright
docs/port-map.md     Base44 -> new app map, and reference contradictions
docs/decisions.md    answers to Q1-Q47, marked where they affect a game rule or export column
docs/data-dictionary.md  every exported column: meaning, source and values, for researchers
docs/spec-coverage.md    every spec bullet (sections 1-16) with its code and test
docs/deploy.md       Vercel, Neon, environment variables, migrations, cron, the tested class size
docs/operator-guide.md   the researchers' guide, in Hebrew
docs/private/        gitignored client material
reference/base44/    Base44 export, read-only
.github/workflows/   CI: lint, typecheck, test:coverage and test:e2e; the schema tests and a short simulation on Postgres 18
```

## Engineering rules

- Game rules live only in `src/engine` (pure functions, no I/O), ported from `reference/base44/base44/shared` (`roundLogic.ts`, `gameLogic.ts`, `matchmaking.ts`). Where the reference and the game rules below disagree, the rules win; record the difference in `docs/port-map.md`.
- Every interaction state change goes through one transactional function that locks the interaction row (`SELECT ... FOR UPDATE`).
- An event row is written only inside the same transaction as the state change it records.
- All times are server time (`timestamptz`, UTC).

Conventions that follow from these:

- Every state change runs in a transaction with row locks. Advisory locks are transaction-level only (`pg_advisory_xact_lock`), because connections are pooled. Matching takes the experiment's advisory lock.
- Lock order, to avoid deadlocks: the experiment's advisory lock, then interaction rows, then participant rows, each by id. A transaction that holds an interaction lock never takes the advisory lock.
- `now` is read once per transaction from the database, after the locks are taken (`date_trunc('milliseconds', clock_timestamp())`), and passed to the engine. Never use the function's clock for a game decision. Randomness is injected into the engine too.
- Each `/api` file only parses the request, builds the dependencies and calls a handler in `server/handlers`; the handler takes the `Db` interface so tests run it against PGlite without `vercel dev`.
- Keep the number of files in `api/` small: on Vercel Hobby every file there is a separate function and a deployment may hold at most 12. Related routes share one file (admin, participant, sweep, health) and dispatch through `server/routes.ts`. Live play belongs to the participant file, so all participant traffic shares one function. Shared code never goes in `api/`.
- Responses to a participant contain only what that participant may see. Correct comprehension answers never reach a participant; only admin routes return them, for the game editor.
- Admin routes check the signed httpOnly session cookie on the server, every time.
- Secrets fail closed: a route checks the variables it needs before it runs, and a missing or too short value makes it answer 500. Nothing is ever compared with a missing value, and the code has no default secrets.
- SQL is always parameterised. Migrations are forward-only: change the schema with a new file.
- The `Db` returns the same values on Neon and PGlite (`server/db/types.ts`): `int8` as a number (an error beyond ±`Number.MAX_SAFE_INTEGER`, 2^53 − 1), `numeric` as a string, `date`, `timestamp` and `interval` as text, `timestamptz` as a `Date`, `json` and `jsonb` parsed. Parameters are scalars: send jsonb as `JSON.stringify(value)` with a `::jsonb` cast.
- Every transaction runs in UTC with `statement_timeout` 10 s, `lock_timeout` 5 s and `idle_in_transaction_session_timeout` 15 s, and so does a plain `db.query`, which runs as a transaction of its own. Only the migration runner asks for longer limits. A `Db` refuses a query outside its open transaction.
- Identifiers are normalised (trim, lowercase) before any query or insert, then checked: 1 to 64 characters, no control or invisible characters, no space other than U+0020, and no `;`. A failing identifier gets 400. The exact character set is the one in `participants_identifier_normalized` (`db/migrations/0003_participants.sql`); the server check uses the same set.

## Game rules (verified by manual testing on Base44; keep exactly)

1. Reactive mode (spec section 7): both players choose an initial action simultaneously; neither sees the other's choice before both have chosen. Then both actions and payoffs are shown and one player is drawn as first mover (record the draw). Before any change: if the first mover keeps, the other player gets a chance; if both keep, the interaction ends. Once any change has happened: after a change the other player gets the turn; if they keep, the interaction ends immediately; if they change, the turn passes back.
2. One-shot mode: simultaneous choice, reveal, end. No turns, no first mover.
3. Every decision has its own deadline per player: deadline = seen_at + decision_seconds, where seen_at is the server time at which that player first received a response showing the decision, including the response to their own previous action. Store seen_at and decision_ms on every decision event.
4. The initial choice can be made once. A second attempt is rejected (409) and writes no event.
5. Timeout during a turn: the current action stays, the event is "timeout" with is_timeout=true (never "keep"), and the flow continues as if the player kept.
6. Timeout on the initial choice: the first one records "timeout_second_chance" and gives that player alone a fresh deadline; the second records "timeout_excluded" and excludes the player. A player is excluded only when their own deadline has passed. A partner who did choose returns to the pool. The interaction ends incomplete with end_reason missed_both_chances.
7. Dropout: every state call counts as a heartbeat. A player who holds the turn with no heartbeat for 40 seconds, or who never saw their turn within 45 seconds, is dropped: "disconnect" event, end_reason no_heartbeat or turn_not_seen, interaction incomplete and not counted toward the partner's quota, partner shown a message and returned to the pool. A dropped participant cannot rejoin.
8. Matching: only participants with a heartbeat in the last 30 seconds; random pairing; avoid pairing the same two again in a row when others are waiting; roles drawn at random; interaction number and learning/test flag are kept per participant.
9. A waiting participant with no heartbeat for 5 minutes, or still waiting after the window's session end, becomes dropped with reason left_while_waiting.
10. Comprehension check: correct answers never leave the server. A wrong answer sends the participant back to the instructions; a second failure excludes them with reason quiz_failed, before any matching.
11. Payment is drawn once, when the participant completes their last interaction: 80% the test interaction, 20% a random completed learning interaction. Amount = points x the experiment's conversion rate.
12. Identifiers are normalized (trim, lowercase). One participant per identifier per experiment across all windows, enforced by the unique constraint.
13. UI: after a click the buttons lock and show "הבחירה נשלחת…", then "בחרת: X · ממתינים לשחקן השני". The participant always sees whose turn it is, and a countdown computed against server time.
14. Testing aid: ?slot=ANY on the join link stores the participant under a separate browser key, so two windows of one browser are two participants. Without the parameter nothing changes.
15. Admin: one shared password (ADMIN_PASSWORD), checked on the server for every admin route, with a signed httpOnly session cookie.
16. Per-experiment cap on concurrent participants (default 60). When full, the join page shows "הניסוי מלא כרגע, נסו שוב בעוד כמה דקות".

Where these rules leave room, or where the port departs from them, the settled answers are in `docs/decisions.md` (Q1-Q47, each marked with the rule or export column it affects). A new question goes to `docs/port-map.md` until it is settled, then into `docs/decisions.md`.

## Export columns (UTF-8 with BOM; keep these names)

- `participants.csv`: participant_id, experiment_id, experiment_title, identifier, window_index, quiz_attempts, quiz_passed, status, completed_interactions, payment_interaction_id, payment_amount, excluded_reason, reason, last_seen_at, created_date, game_id, game_title
- `interactions.csv`: interaction_id, experiment_id, interaction_number, is_test, status, mode, window_index, participant1_id, participant1_identifier, participant2_id, participant2_identifier, pair_id, first_mover, initial_action1_index, initial_action1, initial_action2_index, initial_action2, final_action1_index, final_action1, final_action2_index, final_action2, final_payoff1, final_payoff2, change_count, started_at, ended_at, end_reason, participant1_interaction_number, participant1_is_test, participant2_interaction_number, participant2_is_test (these four because numbering is per participant), game_id, game_title
- `events.csv`: event_id, interaction_id, interaction_number, experiment_id, participant_id, participant_identifier, event_type, action_index, action_label, is_timeout, seen_at, decision_ms, sequence, timestamp, participant_interaction_number, participant_is_test (the event participant's own number and test or learning flag, empty for start, phase and end; interaction_number stays the interaction-level number), game_id, game_title
- `pair_id` is stable for the same two participants across all their interactions.
- `game_id` and `game_title` end every file: the experiment's game, on every row (spec section 13, Q42).

Where each column comes from in the schema is in `docs/port-map.md`; what each column means and the values it takes, for researchers, is in `docs/data-dictionary.md`.

## Database at a glance

Tables: `games`, `comprehension_questions`, `experiments`, `participation_windows`, `participants`, `comprehension_attempts`, `interactions`, `events` (see `db/migrations`). `schema_migrations` belongs to the runner: it records each applied file with its checksum, and the runner refuses an edited, missing or out-of-order file. Integrity the database enforces on its own:

- `participants (experiment_id, identifier)` is unique, and the identifier must already be normalised and pass the identifier check (see Conventions).
- Approved games and their questions are read-only, and only an approved game can open an experiment.
- Rows that belong to an experiment can only point at rows of the same experiment (composite foreign keys).
- `events` and `comprehension_attempts` are append-only: UPDATE, DELETE and TRUNCATE are refused, which also blocks deleting an interaction or a participant that has such rows. Every decision event has a participant, `seen_at` and `decision_ms`; `is_timeout` is true exactly for the three timeout event types.
- `interactions.pair_id`, `interaction_number` and `is_test` are generated columns.

## Deployment notes

- The Vercel project's Root Directory is the repo root, not `reference/base44` (which Vercel suggests on import).
- `vercel.json` builds the frontend with the Vite preset into `dist`, sends `/api/admin/*` to `api/admin.ts` and `/api/participant/*` to `api/participant.ts`, and sends every other non-API path to `index.html`, so deep links load. A function reached through a rewrite should still see the original path in `request.url`; check this on the first preview deployment. `tests/deploy.test.ts` checks the rewrites against `server/routes.ts`.
- `maxDuration` is 30 s, well above the database budget (5 s to connect, `statement_timeout` 10 s, `lock_timeout` 5 s), so a slow request ends in a database error and a JSON answer rather than Vercel's timeout. Keep that margin when changing either.
- `.vercelignore` keeps secrets, data, docs, tests and the reference out of every upload. Entries for root folders start with `/`, because an unanchored `db/` would also drop `server/db/`; `tests/deploy.test.ts` checks the file against the repo.
- The team is on Vercel Hobby: cron jobs may run at most once a day, so correctness must never depend on `/api/sweep`, and a deployment may hold at most 12 functions.
- Tests use PGlite; a separate Neon branch is used for load tests against preview deployments.
- Environment variables: `DATABASE_URL`, `ADMIN_PASSWORD`, `ADMIN_SESSION_SECRET`, `PARTICIPANT_TOKEN_SECRET`, `CRON_SECRET` (`ADMIN_PASSWORD` at least 16 characters, each secret at least 32; see `.env.example`). Every Vercel environment has its own values. Production uses the main Neon branch. Preview and Development use other secrets and their own Neon branch, never the production database. Migrations reach production only by hand, from `main`.
- Never change `PARTICIPANT_TOKEN_SECRET` while an experiment has participants who have not finished: each of them would be locked out, because their identifier cannot join again. To end admin sessions, change `ADMIN_PASSWORD` or `ADMIN_SESSION_SECRET`.
- Keep Vercel's Git Fork Protection on, and authorise a deployment from a fork only after reading its diff.
- Node 24.x (`engines` in `package.json`). pnpm comes from `packageManager` through corepack: set `ENABLE_EXPERIMENTAL_COREPACK=1` in the Vercel project, or Vercel installs with its own older pnpm.
- Run the functions in the Neon database's region (Vercel project settings, Functions), so queries do not cross regions.
- The tests run PGlite, which is PostgreSQL 19, but Neon creates new projects on Postgres 18. So CI also runs the schema tests on a `postgres:18-alpine` service container (`pnpm test:postgres`): each test file creates its own databases, applies `db/migrations` with the runner and drops them. Use `postgres:18-alpine` wherever a local Docker Postgres is needed. Check the Neon branches with `SELECT version()` and keep migrations to what both versions support.

## Roadmap

Stage 0 (this setup and the port plan), then: 1 game engine port with unit tests; 2 admin area; 3 participant entry and matching; 4 live play, polling and the sweep; 5 payment, monitor and CSV export; 6 classroom load test, security pass and deployment docs.
