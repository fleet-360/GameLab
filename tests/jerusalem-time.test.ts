import { describe, expect, it } from 'vitest';
import {
  addDays,
  addMinutes,
  formatJerusalem,
  formatJerusalemTime,
  fromJerusalemInput,
  minutesBetween,
  offsetMinutes,
  toJerusalemInput,
} from '../src/lib/jerusalem-time.js';

describe('Israel time for window inputs', () => {
  it('knows winter (UTC+2) and summer (UTC+3)', () => {
    expect(offsetMinutes(new Date('2027-01-10T08:00:00Z'))).toBe(120);
    expect(offsetMinutes(new Date('2027-07-10T08:00:00Z'))).toBe(180);
  });

  it('shows a UTC instant as Israel wall time, and reads it back', () => {
    expect(toJerusalemInput('2027-01-10T08:00:00.000Z')).toBe('2027-01-10T10:00');
    expect(toJerusalemInput('2027-07-10T08:00:00.000Z')).toBe('2027-07-10T11:00');
    expect(fromJerusalemInput('2027-01-10T10:00')).toBe('2027-01-10T08:00:00.000Z');
    expect(fromJerusalemInput('2027-07-10T11:00')).toBe('2027-07-10T08:00:00.000Z');
    expect(toJerusalemInput('2027-01-09T22:30:00.000Z')).toBe('2027-01-10T00:30');
  });

  it('round-trips every hour across the spring and autumn changes', () => {
    for (const start of ['2027-03-25T20:00:00Z', '2027-10-30T20:00:00Z']) {
      for (let h = 0; h < 12; h++) {
        const instant = new Date(Date.parse(start) + h * 3_600_000).toISOString();
        const back = fromJerusalemInput(toJerusalemInput(instant));
        // The repeated autumn hour reads back as one of its two instants.
        expect(Math.abs(Date.parse(back ?? '') - Date.parse(instant)) % 3_600_000).toBe(0);
      }
    }
  });

  it('refuses a value that is not a datetime-local value', () => {
    for (const value of ['', '2027-01-10', '2027-01-10T10:00:00', '2027-02-30T10:00', '2027-01-10T24:00', 'x']) {
      expect(fromJerusalemInput(value)).toBeNull();
    }
    expect(addMinutes('nope', 15)).toBe('');
    expect(addDays('nope', 1)).toBe('');
    expect(minutesBetween('nope', '2027-01-10T10:00')).toBeNull();
  });

  it('moves values by minutes and days in Israel time', () => {
    expect(addMinutes('2027-01-10T10:00', 15)).toBe('2027-01-10T10:15');
    expect(addMinutes('2027-01-10T23:50', 75)).toBe('2027-01-11T01:05');
    expect(minutesBetween('2027-01-10T10:15', '2027-01-10T11:15')).toBe(60);
    expect(addDays('2027-01-31T10:00', 1)).toBe('2027-02-01T10:00');
  });

  it('formats an instant for people, in Israel time', () => {
    expect(formatJerusalem('2027-01-10T08:00:00Z')).toContain('10:00');
  });

  it('formats the time of day with seconds, in Israel time, as the waiting screen shows it', () => {
    expect(formatJerusalemTime('2027-01-10T08:00:05Z')).toBe('10:00:05');
    // Summer time, past midnight in Israel.
    expect(formatJerusalemTime('2027-07-10T21:30:00Z')).toBe('00:30:00');
  });
});
