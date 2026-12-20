/**
 * Migration runner, shared by scripts/migrate.ts (pnpm db:migrate) and the tests.
 *
 * db/migrations holds NNNN_name.sql files, numbered from 0001 with no gaps. A run applies every
 * pending file in order, all in one transaction, under an advisory lock: either the whole run
 * lands or none of it does, and two runs cannot interleave. Each applied file is recorded in
 * schema_migrations with a checksum, and a file that changed after it was applied stops the run,
 * because migrations are never edited once merged: change the schema with a new file.
 *
 * A file must not begin or end a transaction itself. loadMigrations refuses one that does. If one
 * slips through, the run stops right after it without recording it, and the error says whether
 * what ran before that statement was committed or rolled back.
 */
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Db } from './db/index.js';

export interface Migration {
  /** File name without .sql, e.g. 0001_games. */
  readonly name: string;
  readonly sql: string;
  readonly checksum: string;
}

export interface MigrateResult {
  /** Names applied by this run, in order. */
  readonly applied: string[];
  /** How many migrations were already applied before this run. */
  readonly alreadyApplied: number;
}

export class MigrationError extends Error {
  override name = 'MigrationError';
}

export const MIGRATIONS_DIR = fileURLToPath(new URL('../db/migrations/', import.meta.url));

const FILE_NAME = /^(\d{4})_[a-z0-9]+(?:_[a-z0-9]+)*\.sql$/;

// Two-key advisory locks live in a key space of their own, apart from single-key locks.
const LOCK_CLASS = 0x47414d45; // "GAME"
const LOCK_MIGRATIONS = 1;

const BOM = String.fromCharCode(0xfeff);

/** Checksum of a migration file, the same whatever the checkout's line endings. */
export function checksum(sql: string): string {
  const text = sql.startsWith(BOM) ? sql.slice(1) : sql;
  return createHash('sha256').update(text.replace(/\r\n?/g, '\n')).digest('hex');
}

/** Checks the names of the .sql files in a migrations folder, sorted. */
export function validateMigrationNames(files: readonly string[]): void {
  files.forEach((file, index) => {
    const match = FILE_NAME.exec(file);
    if (!match) {
      throw new MigrationError(
        `${file}: a migration file name looks like 0001_name.sql (lowercase letters, digits, underscores).`,
      );
    }
    const expected = String(index + 1).padStart(4, '0');
    if (match[1] !== expected) {
      throw new MigrationError(
        `${file} should be numbered ${expected}: numbers start at 0001 with no gaps or repeats.`,
      );
    }
  });
}

const blank = (text: string): string => text.replace(/[^\n]/g, ' ');

// Postgres counts every non-ASCII character as an identifier character, in dollar-quote tags too.
const IDENTIFIER_CHAR = /[\w$\u0080-\uffff]/;
const DOLLAR_TAG = /^\$(?:[A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*)?\$/;
// A quoted literal continues after whitespace that holds a line break, in the same mode
// (Postgres's quotecontinue): E'a\n' followed by a new line and 'b' is one E'' string.
const QUOTE_CONTINUE = /(?:[ \t\f\v]|--[^\n\r]*)*[\n\r](?:[ \t\n\r\f\v]|--[^\n\r]*[\n\r])*'/y;
// Words, and every other character but white space as a token of its own.
const TOKEN = /[A-Za-z_\u0080-\uffff][\w$\u0080-\uffff]*|\S/g;

/** A token as a keyword: Postgres matches keywords in ASCII without case; anything else is left. */
const keyword = (token: string): string => (/^[A-Za-z]+$/.test(token) ? token.toUpperCase() : token);

/** Whether the statement whose tokens start at index i begins or ends a transaction. */
function isTransactionControl(tokens: readonly string[], i: number): boolean {
  const [word, next, after] = [tokens[i], tokens[i + 1], tokens[i + 2]];
  if (word === 'BEGIN' || word === 'COMMIT' || word === 'END' || word === 'ABORT') return true;
  if (word === 'START') return next === 'TRANSACTION';
  // ROLLBACK [WORK | TRANSACTION] TO [SAVEPOINT] s undoes part of the transaction and keeps it.
  if (word === 'ROLLBACK') return (next === 'WORK' || next === 'TRANSACTION' ? after : next) !== 'TO';
  // PREPARE transaction AS ... and PREPARE transaction (...) AS ... prepare a statement of that name.
  return word === 'PREPARE' && next === 'TRANSACTION' && after !== 'AS' && after !== '(';
}

/** Whether a statement, by its first tokens, creates a function or procedure. */
function isRoutine(statement: readonly string[]): boolean {
  const [first, second, third, fourth] = statement;
  const kind = second === 'OR' && third === 'REPLACE' ? fourth : second;
  return first === 'CREATE' && (kind === 'FUNCTION' || kind === 'PROCEDURE');
}

/**
 * The SQL with comments, quoted strings, quoted identifiers and dollar-quoted bodies blanked out
 * (line breaks kept), so words inside them are not read as statements.
 */
export function codeOnly(sql: string): string {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const rest = sql.slice(i);
    const before = sql[i - 1] ?? '';
    let end = 0;
    if (rest.startsWith('--')) {
      // Postgres ends a line comment at a line feed or a carriage return.
      const newline = rest.search(/[\r\n]/);
      end = newline === -1 ? rest.length : newline;
    } else if (rest.startsWith('/*')) {
      // Block comments nest in Postgres.
      let depth = 0;
      while (end < rest.length) {
        if (rest.startsWith('/*', end)) {
          depth += 1;
          end += 2;
        } else if (rest.startsWith('*/', end)) {
          depth -= 1;
          end += 2;
          if (depth === 0) break;
        } else {
          end += 1;
        }
      }
    } else if (rest[0] === "'" || rest[0] === '"') {
      const quote = rest[0];
      // E'...' strings also take backslash escapes.
      const backslashes = quote === "'" && /[eE]/.test(before) && !IDENTIFIER_CHAR.test(sql[i - 2] ?? '');
      end = 1;
      for (;;) {
        while (end < rest.length) {
          if (backslashes && rest[end] === '\\') end += 2;
          else if (rest[end] === quote && rest[end + 1] === quote) end += 2;
          else if (rest[end] === quote) break;
          else end += 1;
        }
        end = Math.min(end + 1, rest.length);
        if (quote !== "'") break;
        QUOTE_CONTINUE.lastIndex = i + end;
        const more = QUOTE_CONTINUE.exec(sql);
        if (!more) break;
        end += more[0].length;
      }
    } else if (rest[0] === '$' && !IDENTIFIER_CHAR.test(before)) {
      const tag = DOLLAR_TAG.exec(rest)?.[0];
      if (tag) {
        const close = rest.indexOf(tag, tag.length);
        end = close === -1 ? rest.length : close + tag.length;
      }
    }
    if (end > 0) {
      out += blank(rest.slice(0, end));
      i += end;
    } else {
      out += rest[0];
      i += 1;
    }
  }
  return out;
}

/**
 * Refuses a migration that would begin or end a transaction of its own (BEGIN, START TRANSACTION,
 * COMMIT, END, ROLLBACK, ABORT, PREPARE TRANSACTION), wherever the statement sits; ROLLBACK TO a
 * savepoint is fine. Function bodies are fine too: dollar-quoted bodies are skipped, and the
 * SQL-standard body of CREATE FUNCTION or PROCEDURE ... BEGIN ATOMIC (those two words next to each
 * other, outside parentheses) is followed to its END, the only END that can come right after a ';'
 * in it. This is a first line of defence: migrate() also notices a file that ended the run.
 */
export function checkNoTransactionControl(file: string, sql: string): void {
  const tokens = (codeOnly(sql).match(TOKEN) ?? []).map(keyword);
  let statement: string[] = []; // the tokens of the current top-level statement
  let depth = 0; // parentheses open in it
  let inBody = false; // inside a BEGIN ATOMIC body
  let bodyStatementStart = false;
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i] ?? '';
    if (inBody) {
      if (token === ';') {
        bodyStatementStart = true;
        continue;
      }
      if (bodyStatementStart && token === 'END') inBody = false;
      bodyStatementStart = false;
      continue;
    }
    if (token === ';') {
      statement = [];
      depth = 0;
      continue;
    }
    if (statement.length === 0 && isTransactionControl(tokens, i)) {
      throw new MigrationError(
        `${file} contains a ${token} statement: the runner wraps each run in one transaction, so a migration must not begin or end one.`,
      );
    }
    statement.push(token);
    if (token === '(') depth += 1;
    else if (token === ')') depth = Math.max(0, depth - 1);
    else if (token === 'BEGIN' && tokens[i + 1] === 'ATOMIC' && depth === 0 && isRoutine(statement)) {
      inBody = true;
      bodyStatementStart = true;
      i += 1;
    }
  }
}

/** Reads and checks every migration in a folder (db/migrations by default). */
export async function loadMigrations(dir: string = MIGRATIONS_DIR): Promise<Migration[]> {
  const files = (await readdir(dir)).filter((file) => file.endsWith('.sql')).sort();
  validateMigrationNames(files);
  return Promise.all(
    files.map(async (file) => {
      const text = await readFile(path.join(dir, file), 'utf8');
      // An editor may save a byte-order mark, which Postgres would read as part of the first word.
      const sql = text.startsWith(BOM) ? text.slice(1) : text;
      checkNoTransactionControl(file, sql);
      return { name: file.slice(0, -'.sql'.length), sql, checksum: checksum(sql) };
    }),
  );
}

/** The SQLSTATE of a database error, if it has one. */
function sqlState(error: unknown): string | undefined {
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  return typeof code === 'string' ? code : undefined;
}

/** Applies every pending migration, or none if any step fails. */
export async function migrate(db: Db, migrations: readonly Migration[]): Promise<MigrateResult> {
  return db.transaction(
    async (tx) => {
      await tx.query('SELECT pg_advisory_xact_lock($1, $2)', [LOCK_CLASS, LOCK_MIGRATIONS]);
      await tx.exec(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          name       text PRIMARY KEY,
          checksum   text NOT NULL,
          applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
        )`);
      const { rows: applied } = await tx.query<{ name: string; checksum: string }>(
        'SELECT name, checksum FROM schema_migrations ORDER BY name',
      );

      const onDisk = new Map(migrations.map((migration) => [migration.name, migration]));
      for (const row of applied) {
        const migration = onDisk.get(row.name);
        if (!migration) {
          throw new MigrationError(`${row.name} is applied, but db/migrations has no such file.`);
        }
        if (migration.checksum !== row.checksum) {
          throw new MigrationError(
            `${row.name}.sql changed after it was applied. Migrations are never edited: add a new one.`,
          );
        }
      }

      const appliedNames = new Set(applied.map((row) => row.name));
      const pending = migrations.filter((migration) => !appliedNames.has(migration.name));
      const latest = applied.at(-1)?.name;
      const early = latest === undefined ? undefined : pending.find((migration) => migration.name < latest);
      if (early && latest) {
        throw new MigrationError(`${early.name} is pending, but the later ${latest} is already applied.`);
      }

      // A file that ends the transaction itself (one loadMigrations missed) changes this id.
      const transactionId = async (): Promise<string> =>
        (await tx.query<{ id: string }>('SELECT pg_current_xact_id()::text AS id')).rows[0]?.id ?? '';
      const runTransaction = await transactionId();
      if (!/^\d+$/.test(runTransaction)) throw new Error('The database gave no transaction id.');
      // Named after the run's transaction, so no migration file can name it.
      const savepoint = `migration_file_${runTransaction}`;
      // Such a file was not recorded. What ran before its statement was committed or rolled back
      // with the run's transaction; what ran after it ran outside, where it may have committed.
      const endedTransaction = async (migration: Migration, cause?: unknown): Promise<MigrationError> => {
        // Leave the transaction the file may have left open (aborted, if it failed), so that the
        // status query can run. Outside a transaction ROLLBACK only warns.
        await tx.exec('ROLLBACK').catch(() => undefined);
        const status = await tx
          .query<{ status: string | null }>('SELECT pg_xact_status($1::xid8) AS status', [runTransaction])
          .then(
            (result) => result.rows[0]?.status,
            () => undefined,
          );
        const before =
          status === 'committed'
            ? 'The earlier files of this run were committed and recorded, and what this file ran before that statement was committed without being recorded.'
            : status === 'aborted'
              ? 'Everything this run did before that statement was rolled back, the earlier files of this run included.'
              : 'Whether what this run did before that statement was kept is unknown.';
        return new MigrationError(
          `${migration.name}.sql ended the run's transaction itself (COMMIT, END, ROLLBACK or ABORT). ${before} What it ran after that statement ran outside the run's transaction and may be committed. Remove the statement, and check the database by hand before migrating again.`,
          cause === undefined ? undefined : { cause },
        );
      };
      for (const migration of pending) {
        // Postgres reads the whole file before it runs any of it. Before version 19 an earlier file
        // could turn standard strings off; turn them on, so it reads the file as
        // checkNoTransactionControl does.
        await tx.exec(`SET LOCAL standard_conforming_strings = on; SAVEPOINT ${savepoint}`);
        try {
          await tx.exec(migration.sql);
        } catch (error) {
          // After an ordinary failure the run's transaction is still open, with its savepoint.
          const rolledBack = await tx.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`).then(
            () => undefined,
            (rollbackError: unknown) => rollbackError ?? new Error('ROLLBACK TO SAVEPOINT failed'),
          );
          if (rolledBack === undefined) {
            if ((await transactionId()) === runTransaction) throw error;
            throw await endedTransaction(migration, error);
          }
          // Outside a transaction (25P01), or in one without the savepoint (3B001): the file ended
          // the run's transaction. Anything else, such as a lost connection, is the failure itself.
          const code = sqlState(rolledBack);
          throw code === '25P01' || code === '3B001' ? await endedTransaction(migration, error) : error;
        }
        if ((await transactionId()) !== runTransaction) throw await endedTransaction(migration);
        await tx.exec(`RELEASE SAVEPOINT ${savepoint}`);
        await tx.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [
          migration.name,
          migration.checksum,
        ]);
      }
      return { applied: pending.map((migration) => migration.name), alreadyApplied: applied.length };
    },
    // A schema change can take a while on a large table, or wait for running requests.
    { statementTimeoutMs: 300_000, lockTimeoutMs: 60_000, idleTimeoutMs: 60_000 },
  );
}
