import * as React from 'react';

/**
 * Whose clock a time is shown on.
 *
 * The server runs in UTC, the person reading is somewhere else, and a meeting
 * "at 10:54 PM" that was really at 2:54 in the afternoon is simply wrong. The
 * browser reports its timezone in a `tz` cookie; every date the app prints is
 * formatted in that zone, on the server and in the browser alike, so the two
 * always agree.
 *
 * Three places need the zone and none can share a variable:
 *   - server components: a per-request store (React `cache`), filled when the
 *     request's session is resolved;
 *   - client components rendered on the server, and in the browser: a module
 *     value set by the app shell from the same cookie.
 * Without a cookie (the very first visit) everything falls back to UTC on the
 * server and the root layout's script reloads once the cookie is set.
 */

export const TZ_COOKIE = 'tz';

/** A real IANA zone name, or null. Never trust the cookie's text as-is. */
export function validTimeZone(value: string | null | undefined): string | null {
  if (!value || value.length > 64 || !/^[A-Za-z0-9_+\-/]+$/.test(value)) return null;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return value;
  } catch {
    return null;
  }
}

type Store = { tz: string | null };

// React.cache is request-scoped while server components render; elsewhere it
// is absent or a pass-through, and the module value below is used instead.
const cacheFn = (React as { cache?: <T>(fn: () => T) => () => T }).cache;
const requestStore: () => Store = cacheFn ? cacheFn(() => ({ tz: null })) : () => ({ tz: null });

let shellZone: string | null = null;

/** Called once per request, when the session (and so the cookie) is read. */
export function setRequestTimeZone(value: string | null | undefined): void {
  requestStore().tz = validTimeZone(value);
}

/** Called by the app shell while rendering, on the server and in the browser. */
export function setShellTimeZone(value: string | null | undefined): void {
  shellZone = validTimeZone(value);
}

/**
 * The zone to format in. `undefined` means "the runtime's own", which in a
 * browser is the reader's and on the server is UTC.
 */
export function currentTimeZone(): string | undefined {
  return requestStore().tz ?? shellZone ?? undefined;
}

/** The wall-clock parts of an instant in a zone. */
function partsIn(zone: string | undefined, at: Date): { y: number; m: number; d: number; h: number; min: number; s: number } {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  });
  const get = (type: string) => Number(fmt.formatToParts(at).find((p) => p.type === type)?.value ?? 0);
  return { y: get('year'), m: get('month'), d: get('day'), h: get('hour') % 24, min: get('minute'), s: get('second') };
}

/** The hour of day (0-23) on the reader's clock. */
export function hourIn(zone: string | undefined, at = new Date()): number {
  return partsIn(zone, at).h;
}

/** The instant the reader's current day began. */
export function startOfDayIn(zone: string | undefined, at = new Date()): Date {
  const p = partsIn(zone, at);
  // How far the zone's wall clock is ahead of UTC at this instant.
  const offsetMs = Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, p.s) - Math.floor(at.getTime() / 1000) * 1000;
  return new Date(Date.UTC(p.y, p.m - 1, p.d) - offsetMs);
}
