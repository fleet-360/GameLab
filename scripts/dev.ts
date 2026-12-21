/**
 * pnpm dev: the local API (scripts/dev-api.ts, 127.0.0.1:3001) and the Vite app
 * (127.0.0.1:5173, passing /api to the API). Stops both when either stops.
 */
import { spawn, type ChildProcess } from 'node:child_process';

/**
 * Runs a package script with the pnpm that started this one. pnpm sets npm_execpath to itself:
 * a JavaScript file that Node runs, or a native executable (pnpm 11 and later through corepack),
 * which runs as it is. Without it, pnpm from PATH.
 */
function run(script: string): ChildProcess {
  const pnpm = process.env.npm_execpath;
  if (!pnpm) return spawn('pnpm', ['run', script], { stdio: 'inherit', shell: true });
  return /\.[cm]?js$/i.test(pnpm)
    ? spawn(process.execPath, [pnpm, 'run', script], { stdio: 'inherit' })
    : spawn(pnpm, ['run', script], { stdio: 'inherit' });
}

const children = [run('dev:api'), run('dev:web')];
let stopping = false;

function stop(code: number): void {
  if (stopping) return;
  stopping = true;
  for (const child of children) if (child.exitCode === null) child.kill();
  process.exitCode = code;
}

for (const child of children) child.on('exit', (code) => stop(code ?? 1));
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
