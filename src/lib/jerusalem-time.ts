/**
 * Window times are stored in UTC and shown and edited in Israel time, whatever the browser's own
 * zone. A datetime-local value (YYYY-MM-DDTHH:mm) is read as Asia/Jerusalem wall time. Uses only
 * Intl, so the same code runs in the browser and in the tests.
 */
export const ZONE = 'Asia/Jerusalem';

const parts = new Intl.DateTimeFormat('en-US', {
  timeZone: ZONE,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

/** Israel's offset from UTC at an instant, in minutes (120 in winter, 180 in summer). */
export function offsetMinutes(at: Date): number {
  const field = (type: string): number => Number(parts.formatToParts(at).find((p) => p.type === type)?.value);
  const wall = Date.UTC(field('year'), field('month') - 1, field('day'), field('hour'), field('minute'), field('second'));
  return Math.round((wall - Math.floor(at.getTime() / 1000) * 1000) / 60_000);
}

/** An instant as a datetime-local value in Israel time. */
export function toJerusalemInput(iso: string | Date): string {
  const at = new Date(iso);
  return new Date(at.getTime() + offsetMinutes(at) * 60_000).toISOString().slice(0, 16);
}

const LOCAL_VALUE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/**
 * A datetime-local value in Israel time as an ISO instant in UTC, or null when it is not one. A
 * wall time the spring change skips moves an hour on; one the autumn change repeats is read once.
 */
export function fromJerusalemInput(value: string): string | null {
  const match = LOCAL_VALUE.exec(value);
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1).map(Number) as [number, number, number, number, number];
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  const check = new Date(wall);
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || hour > 23 || minute > 59) return null;
  // The offset at the wall time read as UTC is a first guess; the offset at that guess settles it.
  const guess = wall - offsetMinutes(new Date(wall)) * 60_000;
  return new Date(wall - offsetMinutes(new Date(guess)) * 60_000).toISOString();
}

/** A datetime-local value moved by some minutes, in Israel time; '' when the value is not one. */
export function addMinutes(value: string, minutes: number): string {
  const iso = fromJerusalemInput(value);
  return iso === null ? '' : toJerusalemInput(new Date(Date.parse(iso) + minutes * 60_000));
}

/** Minutes from one datetime-local value to another, or null when either is not one. */
export function minutesBetween(from: string, to: string): number | null {
  const a = fromJerusalemInput(from);
  const b = fromJerusalemInput(to);
  return a === null || b === null ? null : Math.round((Date.parse(b) - Date.parse(a)) / 60_000);
}

/** The same wall time some days later, in Israel time. */
export function addDays(value: string, days: number): string {
  const match = LOCAL_VALUE.exec(value);
  if (!match) return '';
  const [year, month, day] = match.slice(1, 4).map(Number) as [number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
  return `${date}T${value.slice(11)}`;
}

/** An instant for people to read, in Israel time. */
export function formatJerusalem(iso: string | Date): string {
  return new Date(iso).toLocaleString('he-IL', { timeZone: ZONE, dateStyle: 'medium', timeStyle: 'short' });
}

/** The time of day in Israel time, with seconds, as the waiting screen shows its last update. */
export function formatJerusalemTime(iso: string | Date): string {
  return new Date(iso).toLocaleTimeString('he-IL', {
    timeZone: ZONE,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
}
