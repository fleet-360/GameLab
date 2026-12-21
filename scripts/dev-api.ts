// pnpm dev:api (and pnpm dev, with Vite): a local stand-in for Vercel that serves /api/* through
// the same server/http.ts and server/routes.ts as the api/ files, on the database that
// scripts/lib/local-db.ts picks (DATABASE_URL, or else PGlite in .pglite/, migrated at start).
// Listens on 127.0.0.1 only; Vite proxies /api to it.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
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
  res.end(Buffer.from(await response.arrayBuffer()));
}

const local = await openLocalDb();
console.log(`Database: ${local.label}.`);
const openDb = local.open;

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
