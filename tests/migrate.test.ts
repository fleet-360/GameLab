import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { pgliteDb } from '../server/db/pglite.js';
import {
  checkNoTransactionControl,
  checksum,
  loadMigrations,
  migrate,
  MigrationError,
  MIGRATIONS_DIR,
  validateMigrationNames,
  type Migration,
} from '../server/migrate.js';
import { createTestDb, type TestDb } from './helpers/db.js';

const TABLES = [
  'admin_login_failures',
  'admin_sessions',
  'comprehension_attempts',
  'comprehension_questions',
  'events',
  'experiments',
  'games',
  'interactions',
  'participants',
  'participation_windows',
  'schema_migrations',
];

const open: TestDb[] = [];
async function emptyDb(): Promise<TestDb> {
  const t = await createTestDb({ migrated: false });
  open.push(t);
  return t;
}
afterEach(async () => {
  await Promise.all(open.splice(0).map((t) => t.close()));
});

function fake(name: string, sql: string): Migration {
  return { name, sql, checksum: checksum(sql) };
}

/** The tables in the public schema, by name. */
async function tables(db: TestDb['db']): Promise<string[]> {
  const { rows } = await db.query<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`,
  );
  return rows.map((row) => row.table_name);
}

describe('migrate on an empty database', () => {
  it('applies every migration in order and creates the tables', async () => {
    const { db } = await emptyDb();
    const migrations = await loadMigrations();
    expect(migrations.map((m) => m.name)).toEqual([
      '0001_games',
      '0002_experiments',
      '0003_participants',
      '0004_interactions',
      '0005_admin_auth',
    ]);
    const result = await migrate(db, migrations);
    expect(result).toEqual({ applied: migrations.map((m) => m.name), alreadyApplied: 0 });
    const { rows } = await db.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`,
    );
    expect(rows.map((r) => r.table_name)).toEqual(TABLES);
    const recorded = await db.query<{ name: string; checksum: string }>(
      'SELECT name, checksum FROM schema_migrations ORDER BY name',
    );
    expect(recorded.rows).toEqual(migrations.map(({ name, checksum: sum }) => ({ name, checksum: sum })));
  });

  it('applies nothing the second time', async () => {
    const { db } = await emptyDb();
    const migrations = await loadMigrations();
    await migrate(db, migrations);
    expect(await migrate(db, migrations)).toEqual({ applied: [], alreadyApplied: migrations.length });
  });

  it('lets only one of two runs apply the files', async () => {
    const { pg } = await emptyDb();
    const migrations = await loadMigrations();
    const results = await Promise.all([migrate(pgliteDb(pg), migrations), migrate(pgliteDb(pg), migrations)]);
    expect(results.map((r) => r.applied.length).sort()).toEqual([0, migrations.length]);
  });

  it('applies only the new file when one is added', async () => {
    const { db } = await emptyDb();
    const migrations = await loadMigrations();
    await migrate(db, migrations);
    const next = fake('0005_note', 'CREATE TABLE note (id int PRIMARY KEY);');
    expect(await migrate(db, [...migrations, next])).toEqual({
      applied: ['0005_note'],
      alreadyApplied: migrations.length,
    });
  });
});

describe('migrate refuses', () => {
  it('a file that changed after it was applied', async () => {
    const { db } = await emptyDb();
    const migrations = await loadMigrations();
    await migrate(db, migrations);
    const edited = migrations.map((m, i) => (i === 1 ? fake(m.name, `${m.sql}\n-- edited`) : m));
    await expect(migrate(db, edited)).rejects.toThrow(/0002_experiments\.sql changed after it was applied/);
  });

  it('an applied migration whose file is gone', async () => {
    const { db } = await emptyDb();
    const migrations = await loadMigrations();
    await migrate(db, migrations);
    await expect(migrate(db, migrations.slice(0, 3))).rejects.toThrow(/0004_interactions is applied/);
  });

  it('a pending file older than an applied one', async () => {
    const { db } = await emptyDb();
    await migrate(db, [fake('0001_a', 'CREATE TABLE a (id int);'), fake('0003_c', 'CREATE TABLE c (id int);')]);
    await expect(
      migrate(db, [
        fake('0001_a', 'CREATE TABLE a (id int);'),
        fake('0002_b', 'CREATE TABLE b (id int);'),
        fake('0003_c', 'CREATE TABLE c (id int);'),
      ]),
    ).rejects.toThrow(/0002_b is pending, but the later 0003_c is already applied/);
  });

  it('to keep any part of a run that fails', async () => {
    const { db } = await emptyDb();
    const error = await migrate(db, [
      fake('0001_good', 'CREATE TABLE good (id int);'),
      fake('0002_bad', 'CREATE TABLE bad (id int REFERENCES nowhere (id));'),
    ]).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: '42P01' });
    expect(error).not.toBeInstanceOf(MigrationError);
    const { rows } = await db.query(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`,
    );
    expect(rows).toEqual([]);
  });

  // These files reach migrate() directly, as one that loadMigrations missed would.
  it('to record a file that committed the run itself, says so, and stops right after it', async () => {
    const { db } = await emptyDb();
    const error = await migrate(db, [
      fake('0001_good', 'CREATE TABLE good (id int);'),
      fake('0002_commits', 'CREATE TABLE a (id int); COMMIT; CREATE TABLE after_commit (id int);'),
      fake('0003_next', 'CREATE TABLE next (id int);'),
    ]).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MigrationError);
    expect(String(error)).toMatch(/0002_commits\.sql ended the run's transaction itself/);
    expect(String(error)).toMatch(/earlier files of this run were committed and recorded/);
    expect((await db.query('SELECT name FROM schema_migrations')).rows).toEqual([{ name: '0001_good' }]);
    expect(await tables(db)).toEqual(['a', 'after_commit', 'good', 'schema_migrations']);
  });

  it('to record a file that rolled the run back itself, and says that the earlier files are gone', async () => {
    const { db } = await emptyDb();
    const error = await migrate(db, [
      fake('0001_good', 'CREATE TABLE good (id int);'),
      fake('0002_rolls_back', 'CREATE TABLE a (id int); ROLLBACK; CREATE TABLE after_rollback (id int);'),
    ]).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MigrationError);
    expect(String(error)).toMatch(/Everything this run did before that statement was rolled back/);
    // On a new database the rollback took schema_migrations with it.
    expect(await tables(db)).toEqual(['after_rollback']);
  });

  it('to pass off a file that committed the run and then failed as an ordinary failure', async () => {
    const { db } = await emptyDb();
    const error = await migrate(db, [
      fake('0001_good', 'CREATE TABLE good (id int);'),
      fake('0002_bad', 'CREATE TABLE a (id int); COMMIT; CREATE TABLE c (id int REFERENCES nowhere (id));'),
    ]).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MigrationError);
    expect(String(error)).toMatch(/0002_bad\.sql ended the run's transaction itself.*committed and recorded/);
    expect((error as Error).cause).toMatchObject({ code: '42P01' });
    expect(await tables(db)).toEqual(['a', 'good', 'schema_migrations']);
  });

  it.each([
    ['COMMIT AND CHAIN', 'committed and recorded', ['a', 'good', 'schema_migrations']],
    ['COMMIT; BEGIN', 'committed and recorded', ['a', 'good', 'schema_migrations']],
    ['ROLLBACK AND CHAIN', 'Everything this run did before that statement was rolled back', []],
  ])('to pass off a file that ran %s and then failed, even with a savepoint named like the runner\'s', async (control, outcome, kept) => {
    const { db } = await emptyDb();
    const error = await migrate(db, [
      fake('0001_good', 'CREATE TABLE good (id int);'),
      fake(
        '0002_bad',
        `CREATE TABLE a (id int); ${control}; SAVEPOINT migration_file; CREATE TABLE c (id int REFERENCES nowhere (id));`,
      ),
    ]).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MigrationError);
    expect(String(error)).toContain(outcome);
    expect((error as Error).cause).toMatchObject({ code: '42P01' });
    expect(await tables(db)).toEqual(kept);
  });

  it('to keep anything when a file releases a savepoint of its own name that does not exist', async () => {
    const { db } = await emptyDb();
    const error = await migrate(db, [
      fake('0001_good', 'CREATE TABLE good (id int);'),
      fake('0002_release', 'CREATE TABLE a (id int); RELEASE SAVEPOINT migration_file;'),
    ]).catch((e: unknown) => e);
    // An ordinary failure of the file: the runner's savepoint has a name no file can know.
    expect(error).toMatchObject({ code: '3B001' });
    expect(error).not.toBeInstanceOf(MigrationError);
    expect(await tables(db)).toEqual([]);
  });
});

describe('migration files', () => {
  it('accepts numbered names from 0001 with no gaps', () => {
    expect(() => validateMigrationNames(['0001_games.sql', '0002_more_tables.sql'])).not.toThrow();
    expect(() => validateMigrationNames([])).not.toThrow();
  });

  it.each([
    [['0002_games.sql'], /should be numbered 0001/],
    [['0001_a.sql', '0003_c.sql'], /should be numbered 0002/],
    [['0001_a.sql', '0001_b.sql'], /should be numbered 0002/],
    [['0001_Games.sql'], /looks like 0001_name\.sql/],
    [['1_games.sql'], /looks like 0001_name\.sql/],
    [['0001_games-v2.sql'], /looks like 0001_name\.sql/],
  ])('refuses %j', (files, message) => {
    expect(() => validateMigrationNames(files)).toThrow(message);
  });

  it.each([
    'BEGIN;',
    'begin transaction;',
    'COMMIT;',
    '  commit work ;',
    'ROLLBACK;',
    'START TRANSACTION ISOLATION LEVEL SERIALIZABLE;',
    'END;',
    'end transaction;',
    'ABORT;',
    'COMMIT AND CHAIN;',
    'COMMIT',
    'COMMIT -- done\n;',
    "PREPARE TRANSACTION 'x';",
    "ROLLBACK PREPARED 'x';",
    'CREATE TABLE y (id int); COMMIT;',
    '/* note */ COMMIT;',
    'ROLLBACK TRANSACTION;',
    'ROLLBACK AND CHAIN;',
  ])('refuses a migration that contains %j', (statement) => {
    expect(() => checkNoTransactionControl('0009_x.sql', `CREATE TABLE x (id int);\n${statement}\n`)).toThrow(
      MigrationError,
    );
  });

  it('accepts function bodies and comments', () => {
    const sql = [
      'CREATE FUNCTION f() RETURNS trigger LANGUAGE plpgsql AS $$',
      'BEGIN',
      '  RETURN NEW;',
      'END;',
      '$$;',
      '-- COMMIT; inside a comment',
      'CREATE FUNCTION g() RETURNS int LANGUAGE sql BEGIN ATOMIC',
      '  SELECT 1;',
      'END;',
      'CREATE PROCEDURE p() LANGUAGE plpgsql AS $body$',
      'BEGIN',
      '  COMMIT;',
      'END',
      '$body$;',
      '/* outer /* nested BEGIN; */ still a comment: COMMIT; */',
      "INSERT INTO notes VALUES ('COMMIT; END;', E'it\\'s; ROLLBACK;');",
      'SELECT 1 AS "end";',
      'CREATE FUNCTION h(n int) RETURNS text LANGUAGE sql BEGIN ATOMIC',
      "  SELECT CASE WHEN n > 0 THEN 'pos' ELSE 'neg' END;",
      "  SELECT CASE n WHEN 1 THEN 'one' END;",
      'END;',
      'PREPARE q AS SELECT $1::int;',
      'SAVEPOINT s;',
    ].join('\n');
    expect(() => checkNoTransactionControl('0009_x.sql', sql)).not.toThrow();
  });

  it.each([
    ['a line comment ended by a lone carriage return', 'CREATE TABLE a (id int); -- note\rCOMMIT;\n'],
    [
      'a column called case in a BEGIN ATOMIC body',
      'CREATE FUNCTION f() RETURNS int LANGUAGE sql BEGIN ATOMIC SELECT 1 AS case; END;\nCREATE TABLE a (id int);\nROLLBACK;',
    ],
    ['a column called begin with the alias atomic', 'CREATE TABLE t (begin int); SELECT begin atomic FROM t; COMMIT;'],
    ['identifiers that end in $$', 'CREATE TABLE ש$$ (id int); COMMIT; CREATE TABLE ב$$ (id int);'],
    ['an identifier that ends in e before a quote', "CREATE DOMAIN שe AS text; SELECT שe'C:\\'; COMMIT; SELECT 'x' AS y;"],
    [
      "an E'' string continued on the next line, which keeps its escapes",
      "CREATE TABLE notes (body text);\nINSERT INTO notes (body) VALUES (E'first line\\n'\n  'it\\'s the second line');\nCOMMIT;\nCREATE TABLE after_commit (id int);\n",
    ],
    [
      'a subquery alias begin(atomic) in a routine',
      'CREATE FUNCTION one() RETURNS int LANGUAGE sql RETURN (SELECT atomic FROM (VALUES (1)) begin(atomic));\nCOMMIT;\nCREATE TABLE after_commit (id int);',
    ],
    ['a search_path of begin, atomic', 'CREATE FUNCTION f() RETURNS int LANGUAGE sql SET search_path = begin, atomic RETURN 1;\nCOMMIT;'],
    ['a function named begin.atomic', 'CREATE SCHEMA begin; CREATE FUNCTION begin.atomic() RETURNS int LANGUAGE sql RETURN 1; COMMIT;'],
    ['a parameter begin of type atomic', 'CREATE DOMAIN atomic AS int; CREATE FUNCTION f(begin atomic) RETURNS int LANGUAGE sql RETURN 1; COMMIT;'],
    [
      'a type whose name only looks like atomic in upper case',
      `CREATE DOMAIN atom${String.fromCharCode(0x131)}c AS int; CREATE FUNCTION f() RETURNS int LANGUAGE sql BEGIN atom${String.fromCharCode(0x131)}c; COMMIT;`,
    ],
    ["a PREPARE TRANSACTION with an E'' name", "PREPARE TRANSACTION E'x';"],
  ])('refuses a COMMIT or ROLLBACK hidden by %s', (_label, sql) => {
    expect(() => checkNoTransactionControl('0009_x.sql', sql)).toThrow(MigrationError);
  });

  it.each([
    [
      'a column called end in a BEGIN ATOMIC body',
      'CREATE TABLE w (id int, "end" timestamptz); CREATE FUNCTION last_end() RETURNS timestamptz LANGUAGE sql BEGIN ATOMIC SELECT max(w.end) FROM w; END;',
    ],
    ['a CASE ending in a body', "CREATE FUNCTION s(n int) RETURNS text LANGUAGE sql BEGIN ATOMIC SELECT 1 AS case; SELECT CASE WHEN n > 0 THEN 'p' END; END;"],
    ['a Hebrew dollar-quote tag', 'CREATE FUNCTION f() RETURNS void LANGUAGE plpgsql AS $גוף$ BEGIN PERFORM 1; END; $גוף$;'],
    ['a savepoint rolled back', 'SAVEPOINT s; CREATE TABLE scratch (id int); ROLLBACK TO SAVEPOINT s; ROLLBACK WORK TO s; RELEASE SAVEPOINT s;'],
    [
      "an E'' string continued on the next line, with an escaped quote",
      "CREATE TABLE notes (body text);\r\nINSERT INTO notes (body) VALUES (E'Rules:\\n'\r\n  'Don\\'t stop; begin again.');\r\n",
    ],
    ["an E'' string continued after a comment", "SELECT E'a\\n' -- note\n  'b\\'c; COMMIT;' AS v;"],
    ['a continued string that ends in what looks like code', "SELECT E'a'\n'\\'; COMMIT; --' AS v;"],
    [
      'a statement prepared under the name transaction',
      'PREPARE transaction AS SELECT 1; DEALLOCATE transaction; PREPARE transaction (int) AS SELECT $1;',
    ],
  ])('accepts %s', (_label, sql) => {
    expect(() => checkNoTransactionControl('0009_x.sql', sql)).not.toThrow();
  });

  it('applies the accepted statements on Postgres, so the check does not refuse valid files', async () => {
    const { db } = await emptyDb();
    const sql = [
      'CREATE TABLE w (id int, "end" timestamptz);',
      'CREATE FUNCTION last_end() RETURNS timestamptz LANGUAGE sql BEGIN ATOMIC SELECT max(w.end) FROM w; END;',
      "CREATE FUNCTION s(n int) RETURNS text LANGUAGE sql BEGIN ATOMIC SELECT CASE WHEN n > 0 THEN 'p' END; END;",
      'CREATE FUNCTION f() RETURNS void LANGUAGE plpgsql AS $גוף$ BEGIN PERFORM 1; END; $גוף$;',
      'SAVEPOINT s; CREATE TABLE scratch (id int); ROLLBACK TO SAVEPOINT s; RELEASE SAVEPOINT s;',
    ].join('\n');
    checkNoTransactionControl('0001_valid.sql', sql);
    expect((await migrate(db, [fake('0001_valid', sql)])).applied).toEqual(['0001_valid']);
    expect(await tables(db)).toEqual(['schema_migrations', 'w']);
  });

  it("reads continued strings as Postgres does, so the stored text is what the scanner skipped", async () => {
    const { db } = await emptyDb();
    const sql = [
      'CREATE TABLE notes (body text);',
      "INSERT INTO notes (body) VALUES (E'Rules:\\n'\r\n  'Don\\'t stop; begin again.');",
      "INSERT INTO notes (body) VALUES (E'a'\n'\\'; COMMIT; --');",
    ].join('\n');
    checkNoTransactionControl('0001_notes.sql', sql);
    expect((await migrate(db, [fake('0001_notes', sql)])).applied).toEqual(['0001_notes']);
    const { rows } = await db.query<{ body: string }>('SELECT body FROM notes ORDER BY body');
    expect(rows.map((row) => row.body)).toEqual(["Rules:\nDon't stop; begin again.", "a'; COMMIT; --"]);
  });

  it('applies a file saved with a byte-order mark, without the mark', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'gamelab-migrations-'));
    try {
      const body = 'CREATE TABLE bom_table (id int);\n';
      await writeFile(path.join(dir, '0001_bom.sql'), String.fromCharCode(0xfeff) + body, 'utf8');
      const [migration] = await loadMigrations(dir);
      expect(migration?.sql).toBe(body);
      expect(migration?.checksum).toBe(checksum(body));
      const { db } = await emptyDb();
      expect((await migrate(db, await loadMigrations(dir))).applied).toEqual(['0001_bom']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('keeps the same checksum whatever the line endings or a byte-order mark', () => {
    const lf = 'CREATE TABLE a (id int);\nCREATE TABLE b (id int);\n';
    const bom = String.fromCharCode(0xfeff);
    expect(checksum(lf.replaceAll('\n', '\r\n'))).toBe(checksum(lf));
    expect(checksum(bom + lf)).toBe(checksum(lf));
    expect(checksum(`${lf}-- changed`)).not.toBe(checksum(lf));
  });

  it('reads the real files, which pass every check', async () => {
    const migrations = await loadMigrations(MIGRATIONS_DIR);
    for (const m of migrations) {
      const sql = await readFile(path.join(MIGRATIONS_DIR, `${m.name}.sql`), 'utf8');
      expect(m.checksum).toBe(checksum(sql));
    }
  });
});
