// pnpm dev:api (and pnpm dev, with Vite): a local stand-in for Vercel that serves /api/* through
// the same server/http.ts and server/routes.ts as the api/ files, on the database that
// scripts/lib/local-db.ts picks (DATABASE_URL, or else PGlite in .pglite/, migrated at start).
// Listens on 127.0.0.1 only; Vite proxies /api to it.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { errorForLog } from '../server/errors.js';
import { handleApiRequest } from '../server/http.js';
import { loadEnvFile } from './lib/env-file.js';
import { openLocalDb } from './lib/local-db.js';

loadEnvFile();

const port = Number(process.env.PORT ?? '3001');
const host = '127.0.0.1';

async function readAll(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

function toHeaders(request: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (Array.isArray(value)) for (const item of value) headers.append(name, item);
    else if (value !== undefined) headers.set(name, value);
  }
  return headers;
}

async function send(response: Response, res: ServerResponse): Promise<void> {
  res.statusCode = response.status;
  response.headers.forEach((value, name) => {
    if (name !== 'set-cookie') res.setHeader(name, value);
  });
  const cookies = response.headers.getSetCookie();
  if (cookies.length > 0) res.setHeader('set-cookie', cookies);
  if (!response.body) {
    res.end();
    return;
  }
  // Streamed as it comes, as on Vercel, so the CSV exports reach the browser page by page. A
  // failure mid-stream destroys the socket, and a closed tab cancels the stream.
  await pipeline(Readable.fromWeb(response.body as NodeReadableStream<Uint8Array>), res);
}

/**
 * End-to-end test hook (playwright.config.ts): with E2E_TEST_HOOKS=1, POST /__e2e/participant
 * inserts a participant directly, as stage 3's join will, so a test can check what a join freezes
 * (Q6). It lives outside /api and outside server/routes.ts, so no deployment has it, and the
 * server refuses to start with it on anything but an in-memory PGlite.
 */
const testHooks = process.env.E2E_TEST_HOOKS === '1';
if (testHooks && (process.env.DATABASE_URL?.trim() || !process.env.PGLITE_DATA_DIR?.startsWith('memory://'))) {
  throw new Error('E2E_TEST_HOOKS=1 needs PGLITE_DATA_DIR=memory:// and no DATABASE_URL.');
}

const local = await openLocalDb();
console.log(`Database: ${local.label}.`);
const openDb = local.open;

async function testHook(url: URL, method: string, body: Buffer | undefined, res: ServerResponse): Promise<void> {
  if (method !== 'POST' || url.pathname !== '/__e2e/participant' || body === undefined) {
    res.statusCode = 404;
    res.end();
    return;
  }
  const input = JSON.parse(body.toString('utf8')) as { experiment_id: string; identifier: string; window_index?: number };
  const db = openDb(process.env);
  try {
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO participants (experiment_id, window_id, identifier)
       SELECT w.experiment_id, w.id, $2 FROM participation_windows w
        WHERE w.experiment_id = $1 AND w.window_index = $3
       RETURNING id`,
      [input.experiment_id, input.identifier, input.window_index ?? 0],
    );
    res.statusCode = rows.length > 0 ? 201 : 404;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(rows[0] ?? { error: 'no such window' }));
  } finally {
    await db.end();
  }
}

const server = createServer((req, res) => {
  void (async () => {
    try {
      const url = new URL(req.url ?? '/', `http://${host}:${port}`);
      const method = req.method ?? 'GET';
      if (testHooks && url.pathname.startsWith('/__e2e/')) {
        await testHook(url, method, method === 'GET' ? undefined : await readAll(req), res);
        return;
      }
      if (!url.pathname.startsWith('/api/')) {
        res.statusCode = 404;
        res.end('Only /api/* is served here.');
        return;
      }
      const body = method === 'GET' || method === 'HEAD' ? undefined : await readAll(req);
      const request = new Request(url, { method, headers: toHeaders(req), body });
      await send(await handleApiRequest(request, { env: process.env, openDb }), res);
    } catch (error) {
      console.error(errorForLog(error));
      if (res.headersSent) {
        res.destroy();
      } else {
        res.statusCode = 500;
        res.end();
      }
    }
  })();
});

server.listen(port, host, () => {
  console.log(`API on http://${host}:${port}/api/health`);
});
