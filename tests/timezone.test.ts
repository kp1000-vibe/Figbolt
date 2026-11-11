import { afterEach, describe, expect, it } from 'vitest';
import { currentTimeZone, hourIn, setShellTimeZone, startOfDayIn, validTimeZone } from '@/lib/timezone';
import { dayMonth, shortDate, timeOfDay } from '@/lib/utils';

/**
 * Times are shown on the reader's clock. The server runs in UTC; a meeting at
 * 21:54 UTC is 1:54 PM in Los Angeles in November, not "9:54 PM".
 */

afterEach(() => setShellTimeZone(null));

const AT = new Date('2026-11-10T21:54:00Z');

describe('the timezone cookie', () => {
  it('accepts real zone names only', () => {
    expect(validTimeZone('America/Los_Angeles')).toBe('America/Los_Angeles');
    expect(validTimeZone('Asia/Kolkata')).toBe('Asia/Kolkata');
    expect(validTimeZone('Not/A_Zone')).toBeNull();
    expect(validTimeZone('<script>alert(1)</script>')).toBeNull();
    expect(validTimeZone('America/Los_Angeles; Path=/; evil=1')).toBeNull();
    expect(validTimeZone('x'.repeat(200))).toBeNull();
    expect(validTimeZone('')).toBeNull();
    expect(validTimeZone(null)).toBeNull();
  });

  it('a bad value changes nothing', () => {
    setShellTimeZone('Asia/Kolkata');
    setShellTimeZone('nonsense');
    expect(currentTimeZone()).toBeUndefined();
  });
});

describe('formatting on the reader\'s clock', () => {
  it('prints the same instant differently in different zones', () => {
    setShellTimeZone('America/Los_Angeles');
    expect(timeOfDay(AT)).toBe('1:54 PM');
    expect(shortDate(AT)).toBe('Nov 10, 2026');

    setShellTimeZone('Asia/Kolkata');
    expect(timeOfDay(AT)).toBe('3:24 AM');
    // Already tomorrow there.
    expect(shortDate(AT)).toBe('Nov 11, 2026');
    expect(dayMonth(AT)).toBe('Nov 11');
  });
});

describe('"today" and the greeting', () => {
  it('uses the hour where the reader is', () => {
    expect(hourIn('America/Los_Angeles', AT)).toBe(13);
    expect(hourIn('Asia/Kolkata', AT)).toBe(3);
    expect(hourIn('UTC', AT)).toBe(21);
  });

  it('starts the day at the reader\'s midnight', () => {
    // Los Angeles is UTC-8 in November: its Nov 10 began at 08:00 UTC.
    expect(startOfDayIn('America/Los_Angeles', AT).toISOString()).toBe('2026-11-10T08:00:00.000Z');
    // Kolkata is UTC+5:30 and already on Nov 11, which began at 18:30 UTC on the 10th.
    expect(startOfDayIn('Asia/Kolkata', AT).toISOString()).toBe('2026-11-10T18:30:00.000Z');
    expect(startOfDayIn('UTC', AT).toISOString()).toBe('2026-11-10T00:00:00.000Z');
    // Summer time: Los Angeles is UTC-7 in July.
    expect(startOfDayIn('America/Los_Angeles', new Date('2026-07-04T03:00:00Z')).toISOString()).toBe('2026-07-03T07:00:00.000Z');
  });
});
