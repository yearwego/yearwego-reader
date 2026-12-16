import { afterEach, describe, expect, it } from 'vitest';
import { clockFor, zoneSentence } from '../src/core';

const MADE_IN_NEW_YORK = '2026-12-03T21:12:30.000-05:00';
const MORNING = Date.UTC(2026, 9, 27, 11, 30);
const zoneBefore = process.env.TZ;

afterEach(() => {
  if (zoneBefore === undefined) delete process.env.TZ;
  else process.env.TZ = zoneBefore;
});

describe('the clock days and times are read on', () => {
  it('keeps the computer’s zone when it matches the backup’s', () => {
    process.env.TZ = 'America/New_York';
    const clock = clockFor(MADE_IN_NEW_YORK);
    expect(clock.fromBackup).toBe(false);
    expect(clock.zone).toBe('America/New_York');
    expect(clock.timeOfDay(MORNING)).toBe('7:30 AM');
    expect(clock.day(MORNING)).toBe('2026-10-27');
  });

  it('uses the backup’s offset on a computer set elsewhere', () => {
    process.env.TZ = 'Pacific/Auckland';
    const clock = clockFor(MADE_IN_NEW_YORK);
    expect(clock.fromBackup).toBe(true);
    expect(clock.zone).toBe('UTC-05:00');
    expect(clock.day(MORNING)).toBe('2026-10-27');
    expect(clock.longDate(MORNING)).toBe('Tuesday, October 27, 2026');
    expect(clock.timeOfDay(MORNING)).toBe('6:30 AM');
    expect(clock.shortDate(MORNING, Date.UTC(2026, 11, 1))).toBe('Oct 27');
    expect(clock.shortDate(MORNING, Date.UTC(2027, 5, 1))).toBe('Oct 27, 2026');
    expect(clock.day(Date.UTC(2027, 0, 1, 3))).toBe('2026-12-31');
  });

  it('reads Z, a positive offset, and a half hour', () => {
    process.env.TZ = 'Pacific/Auckland';
    const utc = clockFor('2026-12-03T21:12:30.000Z');
    expect(utc.fromBackup).toBe(true);
    expect(utc.zone).toBe('UTC+00:00');
    expect(utc.timeOfDay(MORNING)).toBe('11:30 AM');

    const india = clockFor('2026-12-04T07:42:30.000+05:30');
    expect(india.fromBackup).toBe(true);
    expect(india.zone).toBe('UTC+05:30');
    expect(india.timeOfDay(MORNING)).toBe('5:00 PM');

    process.env.TZ = 'UTC';
    expect(clockFor('2026-12-03T21:12:30.000Z').fromBackup).toBe(false);
  });

  it('falls back to the computer’s zone', () => {
    process.env.TZ = 'Europe/Paris';
    for (const made of [null, 'not a date', '2026-12-03T21:12:30']) {
      const clock = clockFor(made);
      expect(clock.fromBackup).toBe(false);
      expect(clock.zone).toBe('Europe/Paris');
      expect(clock.timeOfDay(MORNING)).toBe('12:30 PM');
    }
  });

  it('says which zone it used', () => {
    process.env.TZ = 'Pacific/Auckland';
    expect(zoneSentence(clockFor(MADE_IN_NEW_YORK))).toBe(
      'Days and times are shown in the time zone this backup was made in (UTC-05:00).',
    );
    process.env.TZ = 'America/New_York';
    expect(zoneSentence(clockFor(MADE_IN_NEW_YORK))).toBe(
      'Days and times are shown in this computer’s time zone (America/New_York).',
    );
  });
});
