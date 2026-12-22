# Deploying GameLab

How to set up and run GameLab on Vercel with a Neon Postgres database. `CLAUDE.md` ("Deployment notes") lists the same rules in short. Nothing here needs a value pasted into a file in the repository: secrets live only in Vercel's environment variables, or in a local `.env` that git ignores.

## Tested class size

The classroom load test of stage 6 played **60** participants at once on the production site, all from one computer, so on one IP like a class on one network (`pnpm load-test`). Keep each experiment's participant cap (the experiment form's "מספר משתתפים מרבי בו־זמנית", rule 16) at **60 or below** until a later test covers a larger class.

The run on 2026-12-22, with the functions in `fra1` next to the database: 60 bots joined within one minute and played a reactive experiment of 3 learning interactions and the test, with a 2-15 s think time per decision, 3 wrong first quiz answers, 4 refreshes and 3 closed tabs (one reopened). 5,479 calls, none answered 5xx, none over 5 s, none unanswered.

| Route | Calls | p50 | p95 | p99 | max (ms) |
|---|---|---|---|---|---|
| join | 60 | 154 | 271 | 407 | 407 |
| quiz | 63 | 156 | 197 | 331 | 331 |
| lobby | 1,290 | 168 | 219 | 279 | 866 |
| state | 3,504 | 164 | 210 | 301 | 832 |
| action | 555 | 166 | 224 | 326 | 493 |
| session | 7 | 141 | 162 | 162 | 162 |

- Refused: one action, 409 `stale_chance`, a click that arrived as the first chance ran out (rule 6); its reply carried the new state.
- End states: 57 done; 2 dropped, the two tabs closed for good (`turn_not_seen`, `left_while_waiting`); 1 waiting, left without a partner at the end (Q49).
- Cold start, after 6 minutes without traffic: 3.0 s for the first request, then 0.3 s.
- The first run, with the functions in `iad1` against the database in `eu-central-1`, answered 21 joins and lobby calls with 500 after waiting 5 s for the experiment's lock, and every call took about 2 s: see section 1, step 4.

## 1. The Vercel project

1. Import the GitHub repository in Vercel. Set **Root Directory** to the repository root, not `reference/base44`, which Vercel suggests.
2. Framework preset: Vite. `vercel.json` already sets the build output (`dist`), the rewrites (`/api/admin/*` to `api/admin.ts`, `/api/participant/*` to `api/participant.ts`, every other non-API path to `index.html`), `maxDuration` 30 s and the cron job.
3. Node.js 24.x (Project Settings, Build and Deployment). pnpm comes from `packageManager` in `package.json` through corepack: add the environment variable `ENABLE_EXPERIMENTAL_COREPACK=1` to every environment, or Vercel installs with its own older pnpm.
4. Functions region: the region of the Neon database, so that queries do not cross regions. `vercel.json` pins it with `"regions": ["fra1"]` (Frankfurt), next to the Neon database in `eu-central-1`. If the database moves, change both together. Check a deployment with any response's `x-vercel-id` header: it should read `fra1::fra1::…`. In stage 6 the functions first ran in Washington (`iad1`) against the Frankfurt database: every call took about 2 seconds, and a class joining at once timed out on the experiment's lock.
5. Keep **Git Fork Protection** on, and authorise a deployment from a fork only after reading its diff.
6. On the Hobby plan a deployment may hold at most 12 functions. GameLab has 4 (`api/admin.ts`, `api/participant.ts`, `api/sweep.ts`, `api/health.ts`); keep it that way.

## 2. Neon Postgres through the Vercel Marketplace

1. In the Vercel project: Storage, Create Database, **Neon** (Marketplace). Pick the region you set for the functions. Connect it to the project for Production, Preview and Development.
2. The integration injects `DATABASE_URL` (pooled) and `DATABASE_URL_UNPOOLED` (direct) into each connected environment. The app reads only `DATABASE_URL`. Use the unpooled address for migrations and the seed (below).
3. Neon creates new projects on Postgres 18. Check a branch with `SELECT version()`. CI runs the schema tests on `postgres:18-alpine` for this reason (`pnpm test:postgres`).
4. Neon suspends an idle compute after about 5 minutes. The first request after that waits for the database to wake: 3.0 s in the stage-6 test, against 0.3 s warm. Open the experiment's join link a few minutes before the class to wake it.

## 3. Environment variables

Set each one in Vercel (Project Settings, Environment Variables), with **different values for Production, Preview and Development**. `.env.example` lists the names with a comment each.

| Variable | What it is | Requirement |
|---|---|---|
| `DATABASE_URL` | Neon connection string, injected by the integration | the environment's own Neon branch |
| `ADMIN_PASSWORD` | the researchers' shared password (rule 15) | at least 16 characters |
| `ADMIN_SESSION_SECRET` | signs the admin session cookie | at least 32 random characters |
| `PARTICIPANT_TOKEN_SECRET` | signs participant tokens | at least 32 random characters |
| `CRON_SECRET` | the bearer token Vercel Cron sends to `/api/sweep` | at least 32 random characters |
| `ENABLE_EXPERIMENTAL_COREPACK` | lets Vercel use the pinned pnpm | `1` |

A route checks the variables it needs before it runs. A missing or too short value makes it answer 500 `misconfigured`, and nothing is ever compared with a missing value. To make a random secret: `node -e "console.log(require('crypto').randomBytes(36).toString('base64url'))"`.

- To end every admin session, change `ADMIN_PASSWORD` or `ADMIN_SESSION_SECRET`.
- **Never change `PARTICIPANT_TOKEN_SECRET`** while an experiment has participants who have not finished: each of them would be locked out, and their identifier cannot join again.

## 4. Migrations, only from `main`

Migrations are plain SQL files in `db/migrations`, applied in order by `pnpm db:migrate`, which records each file with its checksum and refuses an edited, missing or out-of-order file. They are forward-only.

- Migrations reach production **only by hand, from `main`**, after the pull request that adds them is merged. Never run a branch's migrations against a database that a deployment uses.
- To run them, check out `main`, pull, and put the database's **unpooled** address in `DATABASE_URL` for that command only. For example, in PowerShell:

```powershell
$env:DATABASE_URL = "<DATABASE_URL_UNPOOLED of the environment>"; corepack pnpm db:migrate; Remove-Item Env:DATABASE_URL
```

- `pnpm db:seed` adds the three example games, approved, and leaves alone any game already there with the same title. Run it the same way after the first migration.
- Deploy the code that needs a migration only after the migration has run.

## 5. Vercel Cron and the sweep

Due timeouts and dropouts are applied lazily, at the start of every lobby, game-state, status and export request, at most once every 15 seconds per experiment. **That alone is enough for correct behaviour.** `/api/sweep` does the same for every experiment and is a safety net.

- `vercel.json` schedules `/api/sweep` daily at 03:00 UTC (`0 3 * * *`), the most the Hobby plan allows; Hobby rejects a deployment whose crons run more often.
- On Vercel Pro, change the schedule to `* * * * *` (every minute) if you want the safety net closer.
- Vercel sends `CRON_SECRET` as `Authorization: Bearer …`. The route answers 401 without it or with a wrong one, and 500 when `CRON_SECRET` is not set.

## 6. Preview on its own Neon branch (Q41)

Pull requests get preview deployments. Until Preview has its own database, a preview runs a pull request's code on the production data. To split it:

1. In the Neon console (or Vercel Storage, the Neon resource): create a branch from `main`, for example `preview`.
2. In Vercel, Project Settings, Environment Variables: set `DATABASE_URL` (and `DATABASE_URL_UNPOOLED`) **for Preview only** to that branch's addresses, replacing the values the integration injected. Do the same for Development with a third branch if you use `vercel dev` or `vercel env pull`.
3. Set Preview's own `ADMIN_PASSWORD`, `ADMIN_SESSION_SECRET`, `PARTICIPANT_TOKEN_SECRET` and `CRON_SECRET`, different from Production's.
4. Run the migrations on the preview branch (section 4, with that branch's unpooled address). A pull request's new migration may run on the preview branch before merging, never on `main`'s database.
5. Redeploy a preview and check, on its status page, that it does not see production's experiments.

Load tests run against a preview deployment on its own branch, or against production when it holds only test data (stage 6 did the latter, then wiped it).

## 7. Before a class

- The experiment is active, its window covers the class, and its cap is 60 or below.
- Open the join link a few minutes early, to wake the database.
- Keep the experiment's status page open: it refreshes every 5 seconds (see `docs/operator-guide.md`).
- Do not deploy or change environment variables during a class.

## 8. Wiping a test database

To start again on a database that holds only test data: drop and recreate the `public` schema, then run `pnpm db:migrate` and `pnpm db:seed` with that database's unpooled address (section 4). Never do this on a database with real participants.
