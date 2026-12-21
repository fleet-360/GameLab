// A simulated class on Postgres (pnpm test:postgres; CI: postgres:18-alpine): bots play a whole
// experiment over HTTP (tests/simulation), while the researcher polls the monitor and downloads
// the three CSV files during the session; after it, the files are parsed with a CSV parser and
// checked against the database row for row, the CLAUDE.md columns and every item of spec section
// 13, with Hebrew identifiers, labels and title through the BOM. Without $TEST_POSTGRES_URL it is
// skipped: pnpm test covers the same checks on PGlite with a scripted class (tests/export.test.ts).
import { describe, expect, it } from 'vitest';
import { simulate } from './simulation/run.js';

const serverUrl = process.env.TEST_POSTGRES_URL;

describe.skipIf(!serverUrl)('a simulated class, exported (spec sections 13 and 14)', () => {
  it(
    'checks every exported row against the database and every spec 13 item against a column',
    async () => {
      // Seed 31003 gives a reactive class with three learning interactions and the test.
      const summary = await simulate({ serverUrl: serverUrl ?? '', bots: 7, seed: 31003, maxMinutes: 6 });
      expect(summary.problems).toEqual([]);
      expect(summary.mode).toBe('reactive');
      expect(summary.researcher.downloads).toBeGreaterThanOrEqual(6);
      expect(summary.researcher.monitors).toBeGreaterThan(0);
      const items = summary.researcher.spec13;
      expect(items.map((entry) => entry.item)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
      expect(items.flatMap((entry) => entry.problems)).toEqual([]);
      // What every class with a completed reactive interaction records, whatever the bots did.
      for (const n of [1, 2, 3, 4, 5, 6, 7, 10, 12, 13, 15]) {
        expect(items.find((entry) => entry.item === n)?.checked, `item ${n}`).toBeGreaterThan(0);
      }
    },
    8 * 60_000,
  );
});
