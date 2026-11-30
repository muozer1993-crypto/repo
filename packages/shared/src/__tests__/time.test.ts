import { describe, expect, it, vi } from 'vitest';
import {
  addDays,
  compareDayKeys,
  dayKeyInTz,
  dayKeyToUtcDate,
  dayKeysBetween,
  diffDayKeys,
  formatDayKeyTr,
  hhmmToMinutes,
  isBeforeOrEqualHHmm,
  isValidDayKey,
  isValidHHmm,
  isValidTimeZone,
  localHour,
  localInstant,
  localTimeHHmm,
  startOfDayInTz,
  todayKey,
} from '../time';

const IST = 'Europe/Istanbul';
const NY = 'America/New_York';

describe('dayKeyInTz', () => {
  it('uses the target timezone, not UTC', () => {
    // 21:00Z is 00:00 next day in Istanbul (UTC+3, no DST)
    expect(dayKeyInTz(new Date('2024-06-30T20:59:59Z'), IST)).toBe('2024-06-30');
    expect(dayKeyInTz(new Date('2024-06-30T21:00:00Z'), IST)).toBe('2024-07-01');
    expect(dayKeyInTz(new Date('2024-06-30T21:00:00Z'), 'UTC')).toBe('2024-06-30');
  });

  it('handles New York DST offsets', () => {
    // Before DST (EST, UTC-5): 04:59Z is still the previous day
    expect(dayKeyInTz(new Date('2024-03-10T04:59:00Z'), NY)).toBe('2024-03-09');
    // After DST (EDT, UTC-4): 03:59Z is still the previous day, 04:00Z is the new day
    expect(dayKeyInTz(new Date('2024-03-11T03:59:00Z'), NY)).toBe('2024-03-10');
    expect(dayKeyInTz(new Date('2024-03-11T04:00:00Z'), NY)).toBe('2024-03-11');
  });

  it('throws on invalid dates', () => {
    expect(() => dayKeyInTz(new Date('garbage'), IST)).toThrow(RangeError);
  });
});

describe('localTimeHHmm / localHour', () => {
  it('formats around midnight in Istanbul', () => {
    expect(localTimeHHmm(new Date('2024-01-01T20:59:00Z'), IST)).toBe('23:59');
    expect(localTimeHHmm(new Date('2024-01-01T21:00:00Z'), IST)).toBe('00:00');
    expect(localTimeHHmm(new Date('2024-01-01T21:05:00Z'), IST)).toBe('00:05');
    expect(localHour(new Date('2024-01-01T21:00:00Z'), IST)).toBe(0);
    expect(localHour(new Date('2024-01-01T20:59:00Z'), IST)).toBe(23);
  });

  it('formats noon and single-digit hours with padding', () => {
    expect(localTimeHHmm(new Date('2024-01-01T09:00:00Z'), IST)).toBe('12:00');
    expect(localTimeHHmm(new Date('2024-01-01T04:07:00Z'), IST)).toBe('07:07');
    expect(localTimeHHmm(new Date('2024-07-01T04:07:00Z'), NY)).toBe('00:07');
  });

  it('todayKey accepts an injected clock', () => {
    expect(todayKey(IST, new Date('2024-01-01T21:00:00Z'))).toBe('2024-01-02');
  });
});

describe('dayKeysBetween', () => {
  it('is inclusive of both boundary days in Istanbul', () => {
    expect(dayKeysBetween('2024-06-30T20:00:00Z', '2024-07-02T05:00:00Z', IST)).toEqual([
      '2024-06-30',
      '2024-07-01',
      '2024-07-02',
    ]);
  });

  it('depends on the timezone', () => {
    const start = '2024-06-30T21:00:00Z';
    const end = '2024-07-01T10:00:00Z';
    expect(dayKeysBetween(start, end, IST)).toEqual(['2024-07-01']);
    expect(dayKeysBetween(start, end, 'UTC')).toEqual(['2024-06-30', '2024-07-01']);
  });

  it('crosses the New York DST start without skipping or duplicating a day', () => {
    // Mar 9 00:00 EST → Mar 10 23:59 EDT
    expect(dayKeysBetween('2024-03-09T05:00:00Z', '2024-03-11T03:59:00Z', NY)).toEqual(['2024-03-09', '2024-03-10']);
    expect(dayKeysBetween('2024-03-09T05:00:00Z', '2024-03-11T04:00:00Z', NY)).toEqual([
      '2024-03-09',
      '2024-03-10',
      '2024-03-11',
    ]);
  });

  it('crosses the New York DST end', () => {
    // Nov 3 2024: clocks go back. Nov 2 00:00 EDT (04:00Z) → Nov 4 00:00 EST (05:00Z)
    expect(dayKeysBetween('2024-11-02T04:00:00Z', '2024-11-04T05:00:00Z', NY)).toEqual([
      '2024-11-02',
      '2024-11-03',
      '2024-11-04',
    ]);
  });

  it('spans month and year boundaries', () => {
    expect(dayKeysBetween('2023-12-30T12:00:00Z', '2024-01-02T12:00:00Z', 'UTC')).toEqual([
      '2023-12-30',
      '2023-12-31',
      '2024-01-01',
      '2024-01-02',
    ]);
  });

  it('returns a single day when start and end fall on the same local day', () => {
    expect(dayKeysBetween('2024-05-01T08:00:00Z', '2024-05-01T09:00:00Z', IST)).toEqual(['2024-05-01']);
  });

  it('returns [] when end is before start and accepts Date objects', () => {
    expect(dayKeysBetween('2024-05-03T00:00:00Z', '2024-05-01T00:00:00Z', IST)).toEqual([]);
    expect(dayKeysBetween(new Date('2024-05-01T00:00:00Z'), new Date('2024-05-01T23:00:00Z'), 'UTC')).toEqual(['2024-05-01']);
  });

  it('a 60-day window yields 60 or 61 keys', () => {
    const start = '2024-01-01T10:00:00Z';
    const end = new Date(Date.parse(start) + 60 * 24 * 3600 * 1000).toISOString();
    expect(dayKeysBetween(start, end, IST)).toHaveLength(61);
  });
});

describe('day key arithmetic', () => {
  it('validates day keys strictly', () => {
    expect(isValidDayKey('2024-02-29')).toBe(true);
    expect(isValidDayKey('2023-02-29')).toBe(false);
    expect(isValidDayKey('2024-04-31')).toBe(false);
    expect(isValidDayKey('2024-13-01')).toBe(false);
    expect(isValidDayKey('2024-1-01')).toBe(false);
    expect(isValidDayKey('2024-01-01T00:00')).toBe(false);
    expect(isValidDayKey(20240101)).toBe(false);
  });

  it('addDays handles month/year rollover and negatives', () => {
    expect(addDays('2024-01-31', 1)).toBe('2024-02-01');
    expect(addDays('2024-02-28', 1)).toBe('2024-02-29');
    expect(addDays('2024-12-31', 1)).toBe('2025-01-01');
    expect(addDays('2024-03-01', -1)).toBe('2024-02-29');
    expect(addDays('2024-01-01', -2)).toBe('2023-12-30');
    expect(addDays('2024-01-01', 0)).toBe('2024-01-01');
    expect(() => addDays('nope', 1)).toThrow(RangeError);
  });

  it('day key arithmetic rejects impossible dates and non-finite offsets instead of rolling over', () => {
    expect(() => addDays('2024-02-30', 1)).toThrow(RangeError);
    expect(() => addDays('2024-04-31', 0)).toThrow(RangeError);
    expect(() => addDays('2024-05-01', Number.NaN)).toThrow(RangeError);
    expect(() => addDays('2024-05-01', Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => dayKeyToUtcDate('2024-04-31')).toThrow(RangeError);
    expect(() => diffDayKeys('2024-02-30', '2024-03-01')).toThrow(RangeError);
    expect(dayKeyToUtcDate('2024-02-29').toISOString()).toBe('2024-02-29T00:00:00.000Z');
    expect(addDays('2024-05-01', 1.9)).toBe('2024-05-02'); // fractional offsets truncate
  });

  it('compareDayKeys and diffDayKeys', () => {
    expect(compareDayKeys('2024-01-01', '2024-01-02')).toBe(-1);
    expect(compareDayKeys('2024-01-02', '2024-01-02')).toBe(0);
    expect(compareDayKeys('2024-02-01', '2024-01-31')).toBe(1);
    expect(diffDayKeys('2024-01-01', '2024-01-11')).toBe(10);
    expect(diffDayKeys('2024-01-11', '2024-01-01')).toBe(-10);
  });
});

describe('startOfDayInTz', () => {
  it('is local midnight, and one millisecond before the next is the end of the day', () => {
    expect(startOfDayInTz('2026-01-06', IST).toISOString()).toBe('2026-01-05T21:00:00.000Z');
    const end = new Date(startOfDayInTz('2026-01-07', IST).getTime() - 1);
    expect(end.toISOString()).toBe('2026-01-06T20:59:59.999Z');
    expect(dayKeyInTz(end, IST)).toBe('2026-01-06');
  });

  it('lands on the right side of a DST change', () => {
    // New York springs forward on 2026-03-08 and falls back on 2026-11-01
    expect(startOfDayInTz('2026-03-08', NY).toISOString()).toBe('2026-03-08T05:00:00.000Z');
    expect(startOfDayInTz('2026-03-09', NY).toISOString()).toBe('2026-03-09T04:00:00.000Z');
    expect(startOfDayInTz('2026-11-01', NY).toISOString()).toBe('2026-11-01T04:00:00.000Z');
    expect(startOfDayInTz('2026-11-02', NY).toISOString()).toBe('2026-11-02T05:00:00.000Z');
  });

  it('starts a day on that day when DST skips its midnight, west of UTC too', () => {
    // Santiago, Havana and the Azores spring forward at local midnight, so the day
    // starts at 01:00; New York (02:00) and Cairo (east of UTC) are controls
    const cases: [string, string, string][] = [
      ['America/Santiago', '2026-09-06', '2026-09-06T04:00:00.000Z'],
      ['America/Havana', '2026-03-08', '2026-03-08T05:00:00.000Z'],
      ['Atlantic/Azores', '2026-03-29', '2026-03-29T01:00:00.000Z'],
      [NY, '2026-03-08', '2026-03-08T05:00:00.000Z'],
      ['Africa/Cairo', '2026-04-24', '2026-04-23T22:00:00.000Z'],
    ];
    for (const [tz, day, iso] of cases) {
      const start = startOfDayInTz(day, tz);
      expect(start.toISOString()).toBe(iso);
      expect(dayKeyInTz(start, tz)).toBe(day);
      expect(dayKeyInTz(new Date(start.getTime() - 1), tz)).toBe(addDays(day, -1));
    }
  });

  it('throws on an impossible day like the other day-key helpers', () => {
    expect(() => startOfDayInTz('2026-02-30', IST)).toThrow(RangeError);
  });
});

describe('localInstant', () => {
  const BERLIN = 'Europe/Berlin';

  it('is the wall-clock time in the zone, not in UTC', () => {
    expect(localInstant('2027-01-01', 4, 0, IST).toISOString()).toBe('2027-01-01T01:00:00.000Z');
    expect(localInstant('2027-01-01', 9, 30, IST).toISOString()).toBe('2027-01-01T06:30:00.000Z');
  });

  it('lands on 04:00 local on both DST Sundays, where midnight + 4 h would not', () => {
    // Berlin falls back on 2026-10-25 (25 hours) and springs forward on 2026-03-29 (23 hours)
    const autumn = localInstant('2026-10-25', 4, 0, BERLIN);
    expect(autumn.toISOString()).toBe('2026-10-25T03:00:00.000Z');
    expect(localTimeHHmm(autumn, BERLIN)).toBe('04:00');
    expect(autumn.getTime() - startOfDayInTz('2026-10-25', BERLIN).getTime()).toBe(5 * 60 * 60 * 1000);

    const spring = localInstant('2026-03-29', 4, 0, BERLIN);
    expect(spring.toISOString()).toBe('2026-03-29T02:00:00.000Z');
    expect(localTimeHHmm(spring, BERLIN)).toBe('04:00');
    expect(spring.getTime() - startOfDayInTz('2026-03-29', BERLIN).getTime()).toBe(3 * 60 * 60 * 1000);
  });

  it('keeps a wall time DST skips late in the evening on its own day', () => {
    // Nuuk springs forward at 23:00 on 2026-03-28: 23:00 lands an hour early,
    // still on the 28th, not at the start of the 29th
    const skipped = localInstant('2026-03-28', 23, 0, 'America/Nuuk');
    expect(skipped.toISOString()).toBe('2026-03-29T00:00:00.000Z');
    expect(dayKeyInTz(skipped, 'America/Nuuk')).toBe('2026-03-28');
    expect(startOfDayInTz('2026-03-29', 'America/Nuuk').toISOString()).toBe('2026-03-29T01:00:00.000Z');
  });

  it('is startOfDayInTz at 00:00', () => {
    for (const key of ['2026-01-06', '2026-03-08', '2026-11-01']) {
      expect(localInstant(key, 0, 0, NY).getTime()).toBe(startOfDayInTz(key, NY).getTime());
    }
  });

  it('throws on an impossible day or time', () => {
    expect(() => localInstant('2026-02-30', 4, 0, IST)).toThrow(RangeError);
    expect(() => localInstant('2026-02-03', 24, 0, IST)).toThrow(RangeError);
    expect(() => localInstant('2026-02-03', 4, 60, IST)).toThrow(RangeError);
    expect(() => localInstant('2026-02-03', 4.5, 0, IST)).toThrow(RangeError);
  });
});

describe('HH:mm helpers', () => {
  it('validates HH:mm', () => {
    expect(isValidHHmm('00:00')).toBe(true);
    expect(isValidHHmm('23:59')).toBe(true);
    expect(isValidHHmm('24:00')).toBe(false);
    expect(isValidHHmm('7:30')).toBe(false);
    expect(isValidHHmm('07:60')).toBe(false);
  });

  it('isBeforeOrEqualHHmm compares by minutes', () => {
    expect(isBeforeOrEqualHHmm('07:29', '07:30')).toBe(true);
    expect(isBeforeOrEqualHHmm('07:30', '07:30')).toBe(true);
    expect(isBeforeOrEqualHHmm('07:31', '07:30')).toBe(false);
    expect(isBeforeOrEqualHHmm('00:00', '23:59')).toBe(true);
    expect(hhmmToMinutes('01:30')).toBe(90);
    expect(() => hhmmToMinutes('1:30')).toThrow(RangeError);
  });
});

describe('isValidTimeZone', () => {
  it('accepts IANA names and rejects junk', () => {
    expect(isValidTimeZone('Europe/Istanbul')).toBe(true);
    expect(isValidTimeZone('America/New_York')).toBe(true);
    expect(isValidTimeZone('UTC')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
    expect(isValidTimeZone('')).toBe(false);
    expect(isValidTimeZone(42)).toBe(false);
  });
});

describe('the formatter cache', () => {
  const at = new Date('2026-01-05T21:30:00Z'); // 16:30 in New York, 00:30 the next day in Istanbul

  /** How many formatters `fn` builds. */
  function built(fn: () => void): number {
    const spy = vi.spyOn(Intl, 'DateTimeFormat');
    try {
      fn();
      return spy.mock.calls.length;
    } finally {
      spy.mockRestore();
    }
  }

  /** The `n`th way of writing `zone`: bit k of `n` uppercases its k-th letter. */
  function spelling(zone: string, n: number): string {
    let k = 0;
    return zone.replace(/[a-z]/gi, (c) => ((n >> k++) & 1 ? c.toUpperCase() : c.toLowerCase()));
  }

  it('reads a zone the same in any letter case', () => {
    for (const tz of ['AMERICA/new_york', 'america/NEW_YORK']) {
      expect(dayKeyInTz(at, tz)).toBe(dayKeyInTz(at, NY));
      expect(localTimeHHmm(at, tz)).toBe(localTimeHHmm(at, NY));
    }
  });

  it('builds one formatter for every spelling of a zone', () => {
    expect(dayKeyInTz(at, NY)).toBe('2026-01-05');
    const spellings = Array.from({ length: 1000 }, (_, n) => spelling(NY, n));
    expect(new Set(spellings).size).toBe(1000);
    expect(built(() => spellings.forEach((tz) => expect(dayKeyInTz(at, tz)).toBe('2026-01-05')))).toBe(0);
  });

  it('still refuses a zone Intl refuses once a look-alike of it is kept', () => {
    // "America/New_York" with a Kelvin sign (U+212A) for its last letter:
    // toLowerCase() makes that a "k", so a lowercased key met New York's
    // formatter and read the zone as New York.
    const kelvin = 'America/New_YorK';
    expect(isValidTimeZone(kelvin)).toBe(false);
    expect(dayKeyInTz(at, NY)).toBe('2026-01-05');
    expect(() => dayKeyInTz(at, kelvin)).toThrow(RangeError);
  });

  it('keeps the 256 zones used last and builds an older one again', () => {
    const others = Intl.supportedValuesOf('timeZone').filter((tz) => tz !== IST).slice(0, 256);
    expect(others).toHaveLength(256);
    dayKeyInTz(at, IST);
    others.slice(0, 255).forEach((tz) => dayKeyInTz(at, tz));
    // 255 zones since: still one of the last 256, and the latest again
    expect(built(() => expect(dayKeyInTz(at, IST)).toBe('2026-01-06'))).toBe(0);
    others.forEach((tz) => dayKeyInTz(at, tz));
    // 256 since
    expect(built(() => expect(dayKeyInTz(at, IST)).toBe('2026-01-06'))).toBe(1);
  });
});

describe('formatDayKeyTr', () => {
  it('writes a day key the way a person says it', () => {
    expect(formatDayKeyTr('2026-09-08')).toBe('8 Eylül');
    expect(formatDayKeyTr('2026-09-08', { withWeekday: true })).toBe('8 Eylül Salı');
    expect(formatDayKeyTr('2026-01-01', { withWeekday: true })).toBe('1 Ocak Perşembe');
    expect(formatDayKeyTr('2026-02-01', { withWeekday: true })).toBe('1 Şubat Pazar');
  });

  it('hands back what is not a real day instead of "1 undefined"', () => {
    expect(formatDayKeyTr('bozuk')).toBe('bozuk');
    expect(formatDayKeyTr('2026-13-01')).toBe('2026-13-01');
    expect(formatDayKeyTr('2026-02-30', { withWeekday: true })).toBe('2026-02-30');
  });
});
