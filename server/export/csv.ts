/**
 * CSV writing for the three export files (port map, "## CSV export", "### Format"): RFC 4180
 * quoting, CRLF after every row, the BOM once at the start, and one formatting rule per kind of
 * cell, so the same value prints the same way in every file. Pure functions, no I/O.
 */

/** U+FEFF, written once before the header so spreadsheets read the file as UTF-8. */
export const BOM = String.fromCharCode(0xfeff);
export const CRLF = '\r\n';

/** How a column prints. */
export type CellKind =
  /** Free text typed by a person (titles, identifiers, action labels): formula-guarded. */
  | 'text'
  /** A uuid, a status, a mode, an event type or a reason code: printed as stored. */
  | 'code'
  /** An integer. */
  | 'int'
  /** A Postgres numeric, which the Db returns as text: printed as JavaScript prints the number. */
  | 'decimal'
  /** A timestamptz: ISO 8601 UTC with milliseconds. */
  | 'time'
  /** true or false. */
  | 'bool'
  /** test for true, learning for false, as the reference wrote is_test. */
  | 'test_flag';

export type Cell = string | number | boolean | Date | null | undefined;

export interface Column<R> {
  readonly name: string;
  readonly kind: CellKind;
  readonly get: (row: R) => Cell;
}

/** Characters that make a spreadsheet read a cell as a formula. */
const FORMULA_START = new Set(['=', '+', '-', '@', '\t', '\r']);

/** The formula guard: a text cell that starts with a trigger character gets a leading apostrophe. */
export function guardFormula(text: string): string {
  return text.length > 0 && FORMULA_START.has(text[0] as string) ? `'${text}` : text;
}

/** RFC 4180: quoted only when it holds a comma, a quote, CR or LF; inner quotes doubled. */
export function quoteField(text: string): string {
  return /[",\r\n]/.test(text) ? `"${text.split('"').join('""')}"` : text;
}

function kindError(kind: CellKind, value: Cell): Error {
  return new Error(`export: a ${kind} cell cannot hold ${typeof value} ${String(value)}`);
}

/** One cell as text, before quoting. NULL and undefined print empty. */
export function formatCell(kind: CellKind, value: Cell): string {
  if (value === null || value === undefined) return '';
  switch (kind) {
    case 'text':
      if (typeof value !== 'string') throw kindError(kind, value);
      return guardFormula(value);
    case 'code':
      if (typeof value !== 'string') throw kindError(kind, value);
      return value;
    case 'int':
      if (typeof value !== 'number' || !Number.isInteger(value)) throw kindError(kind, value);
      return String(value);
    case 'decimal': {
      const number = typeof value === 'string' ? Number(value) : value;
      if (typeof number !== 'number' || !Number.isFinite(number)) throw kindError(kind, value);
      // String(-0) is "0"; a numeric text such as 0.40 prints 0.4, as the reference printed it.
      return String(number);
    }
    case 'time':
      if (!(value instanceof Date)) throw kindError(kind, value);
      return value.toISOString();
    case 'bool':
      if (typeof value !== 'boolean') throw kindError(kind, value);
      return value ? 'true' : 'false';
    case 'test_flag':
      if (typeof value !== 'boolean') throw kindError(kind, value);
      return value ? 'test' : 'learning';
  }
}

/** The header line, with its CRLF. Column names never need quoting. */
export function headerLine<R>(columns: readonly Column<R>[]): string {
  return columns.map((column) => column.name).join(',') + CRLF;
}

/** One row, with its CRLF. */
export function rowLine<R>(columns: readonly Column<R>[], row: R): string {
  return columns.map((column) => quoteField(formatCell(column.kind, column.get(row)))).join(',') + CRLF;
}

/**
 * The file name in Content-Disposition: `<experiment title>_<file>`, as the reference saved it,
 * with an ASCII fallback for old clients and the UTF-8 name in RFC 5987 form for Hebrew titles.
 * Characters that file systems refuse, and control characters, become an underscore.
 */
export function contentDisposition(title: string, file: string): string {
  const safe = Array.from(title.trim())
    .map((ch) => (/[\\/:*?"<>|]/.test(ch) || (ch.codePointAt(0) ?? 0) < 0x20 || ch.codePointAt(0) === 0x7f ? '_' : ch))
    .join('')
    .slice(0, 100);
  const name = `${safe === '' ? 'experiment' : safe}_${file}`;
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (ch) => `%${(ch.codePointAt(0) ?? 0).toString(16).toUpperCase()}`);
  return `attachment; filename="${file}"; filename*=UTF-8''${encoded}`;
}
