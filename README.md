# GameLab

Web platform for two-player game experiments in behavioral research classes (Hebrew UI, RTL). Researchers build a game, get it approved, open an experiment with participation windows; participants join, pass a comprehension check, get matched live, play learning interactions and a test interaction, and get paid by an 80/20 draw. All decisions are logged and exported as CSV.

## Status

Migrating off Base44. The Base44 version works end to end and is the reference for behaviour and screens, but its per-minute rate limits can't hold a whole class playing at once.

- `reference/base44/` — the Base44 code export (read-only reference, not built or deployed). Its original `CLAUDE.md` and `AGENTS.md` were renamed to `*.base44-original.md` so they don't steer agents working in this repo.
- `docs/private/` — gitignored, local only. Put the client spec there as `docs/private/spec.md` (team members: download it from the project's folder in the shared drive). This repo is public, so client material and secrets never get committed.

## Local development

```bash
corepack enable && pnpm install
cp .env.example .env        # then fill in ADMIN_PASSWORD (16+ characters) and the secrets (32+ each)
pnpm db:seed                # the three example games, in a local PGlite database (.pglite/)
pnpm dev                    # http://127.0.0.1:5173, sign in at /admin-login with ADMIN_PASSWORD
```

Without `DATABASE_URL`, `pnpm dev` and `pnpm db:seed` use the local PGlite database, which only one process can open at a time: stop `pnpm dev` before seeding. `CLAUDE.md` lists every command.

## Target stack

- Frontend: the exported React + Vite app, with Base44 SDK calls replaced by our own API client.
- Backend: Vercel Functions (TypeScript) under `/api`.
- Database: Neon Postgres via the Vercel Marketplace.
- Live updates: polling (no third-party realtime service).

The migration plan and the step-by-step Claude Code prompts live in the project's Notion page (Pro Algorithm project hub, "פלטפורמה לניסויי משחקים").
