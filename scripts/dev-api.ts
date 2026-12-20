// pnpm dev: a local stand-in for Vercel that serves /api/* through the same server/http.ts and
// server/routes.ts as the api/ files. With DATABASE_URL (in the environment or .env) it uses that
// Neon branch; without it, a PGlite database in .pglite/ (PGLITE_DATA_DIR overrides it, and
// memory:// keeps it in memory), migrated at start. Listens on 127.0.0.1 only. When the React
// app is copied in, Vite proxies /api to this server.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { ClosableDb } from '../server/db/index.js';
import { openNeonDb } from '../server/db/neon.js';
import { createPglite, pgliteDb } from '../server/db/pglite.js';
import type { EnvSource } from '../server/env.js';
import { errorForLog } from '../server/errors.js';
import { handleApiRequest } from '../server/http.js';
import { loadMigrations, migrate } from '../server/migrate.js';
import { loadEnvFile } from './lib/env-file.js';

loadEnvFile();

const port = Number(process.env.PORT ?? '3001');
const host = '127.0.0.1';

async function chooseDb(): Promise<(env: EnvSource) => ClosableDb> {
  if (process.env.DATABASE_URL?.trim()) {
    console.log('Database: DATABASE_URL (run pnpm db:migrate to update its schema).');
    return openNeonDb;
  }
  const dataDir = process.env.PGLITE_DATA_DIR?.trim() || '.pglite';
  const pg = await createPglite(dataDir);
  const { applied } = await migrate(pgliteDb(pg), await loadMigrations());
  console.log(`Database: PGlite in ${dataDir}${applied.length > 0 ? `, applied ${applied.join(', ')}` : ''}.`);
  return () => pgliteDb(pg);
}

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
  res.end(Buffer.from(await response.arrayBuffer()));
}

const openDb = await chooseDb();

const server = createServer((req, res) => {
  void (async () => {
    try {
      const url = new URL(req.url ?? '/', `http://${host}:${port}`);
      if (!url.pathname.startsWith('/api/')) {
        res.statusCode = 404;
        res.end('Only /api/* is served here.');
        return;
      }
      const method = req.method ?? 'GET';
      const body = method === 'GET' || method === 'HEAD' ? undefined : await readAll(req);
      const request = new Request(url, { method, headers: toHeaders(req), body });
      await send(await handleApiRequest(request, { env: process.env, openDb }), res);
    } catch (error) {
      console.error(errorForLog(error));
      res.statusCode = 500;
      res.end();
    }
  })();
});

server.listen(port, host, () => {
  console.log(`API on http://${host}:${port}/api/health`);
});
