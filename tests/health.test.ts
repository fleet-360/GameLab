import { describe, expect, it, vi } from 'vitest';
import type { Db } from '../server/db/index.js';
import { health } from '../server/handlers/health.js';
import type { RequestInput } from '../server/handlers/types.js';
import { cryptoRng } from '../server/random.js';
import { createTestDb } from './helpers/db.js';

const input: RequestInput = { params: {}, query: new URLSearchParams(), body: undefined, headers: new Headers() };

describe('health', () => {
  it('answers 200 when the database answers', async () => {
    const t = await createTestDb({ migrated: false });
    try {
      expect(await health(input, { db: t.db, env: {}, rng: cryptoRng })).toEqual({ status: 200, body: { ok: true } });
    } finally {
      await t.close();
    }
  });

  it('answers 503 when it does not, without the cause', async () => {
    const down: Db = {
      query: () => Promise.reject(new Error('connect ETIMEDOUT 10.0.0.1:5432')),
      transaction: () => Promise.reject(new Error('unused')),
    };
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const result = await health(input, { db: down, env: {}, rng: cryptoRng });
      expect(result.status).toBe(503);
      expect(result.body).toEqual({ ok: false, error: expect.any(String) as string, code: 'db_unavailable' });
      expect(JSON.stringify(result.body)).not.toContain('ETIMEDOUT');
      expect(log).toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });
});
