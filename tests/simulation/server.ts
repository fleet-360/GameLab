// The simulation's API server: the same request pipeline as the api/ files (server/http.ts and
// server/routes.ts) behind a plain Node HTTP server on 127.0.0.1, over a real Postgres. Each request
// opens its own Db, as a function does; they share one connection pool here, so a few hundred bots
// do not open a connection per request.
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Pool as NeonPool } from '@neondatabase/serverless';
import pg from 'pg';
import type { ClosableDb } from '../../server/db/index.js';
import { getTypeParser, neonDb } from '../../server/db/neon.js';
import type { EnvSource } from '../../server/env.js';
import { errorForLog } from '../../server/errors.js';
import { handleApiRequest } from '../../server/http.js';

export interface SimulationServer {
  readonly url: string;
  /** Requests the server answered with 500, and why: a run has none. */
  readonly failures: string[];
  close(): Promise<void>;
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

export async function startSimulationServer(databaseUrl: string, env: EnvSource, poolSize: number): Promise<SimulationServer> {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: poolSize, types: { getTypeParser } });
  pool.on('error', (error) => {
    console.error('simulation: an idle connection failed:', error.message);
  });
  // The Neon Db needs only connect() and end(); end() leaves the shared pool open.
  const shared = { connect: () => pool.connect(), end: async () => {} } as unknown as NeonPool;
  const openDb = (): ClosableDb => neonDb(shared);
  const failures: string[] = [];

  const server = createServer((req, res) => {
    void (async () => {
      try {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        const method = req.method ?? 'GET';
        const body = method === 'GET' || method === 'HEAD' ? undefined : await readAll(req);
        const request = new Request(url, { method, headers: toHeaders(req), body });
        const response = await handleApiRequest(request, { env, openDb });
        const payload = Buffer.from(await response.arrayBuffer());
        if (response.status >= 500) failures.push(`${method} ${url.pathname}: ${response.status} ${payload.toString('utf8').slice(0, 300)}`);
        res.statusCode = response.status;
        response.headers.forEach((value, name) => {
          if (name !== 'set-cookie') res.setHeader(name, value);
        });
        const cookies = response.headers.getSetCookie();
        if (cookies.length > 0) res.setHeader('set-cookie', cookies);
        res.end(payload);
      } catch (error) {
        failures.push(`${req.method ?? ''} ${req.url ?? ''}: ${errorForLog(error)}`);
        res.statusCode = 500;
        res.end();
      }
    })();
  });
  server.keepAliveTimeout = 30_000;
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    failures,
    async close(): Promise<void> {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await pool.end();
    },
  };
}
