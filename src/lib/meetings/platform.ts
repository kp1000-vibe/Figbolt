/**
 * Which video platform a meeting link belongs to.
 *
 * Shared by the scheduling form (to label a pasted link) and the server (to
 * know where to fetch the transcript from afterwards). Parsed with URL rather
 * than matched as a substring, so `https://evil.example/?zoom.us` is not Zoom.
 */

export type VideoPlatform = 'zoom' | 'google_meet' | 'ms_teams';

export const PLATFORM_LABEL: Record<VideoPlatform, string> = {
  zoom: 'Zoom',
  google_meet: 'Google Meet',
  ms_teams: 'Microsoft Teams',
};

function parse(url: string | null | undefined): URL | null {
  if (!url) return null;
  try {
    const u = new URL(url.trim());
    return u.protocol === 'https:' || u.protocol === 'http:' ? u : null;
  } catch {
    return null;
  }
}

function hostIs(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

export function detectPlatform(url: string | null | undefined): VideoPlatform | null {
  const u = parse(url);
  if (!u) return null;
  const host = u.hostname.toLowerCase();
  if (hostIs(host, 'zoom.us') || hostIs(host, 'zoomgov.com')) return 'zoom';
  if (host === 'meet.google.com') return 'google_meet';
  if (hostIs(host, 'teams.microsoft.com') || hostIs(host, 'teams.live.com')) return 'ms_teams';
  return null;
}

/** The numeric meeting id in a Zoom join link (`/j/85012345678`), or null. */
export function zoomMeetingId(url: string | null | undefined): string | null {
  const u = parse(url);
  if (!u || detectPlatform(url) !== 'zoom') return null;
  const m = u.pathname.match(/^\/(?:j|w|s|wc\/join|wc)\/(\d{9,12})(?:\/|$)/);
  return m ? m[1]! : null;
}

/** The meeting code in a Meet link (`abc-mnop-xyz`), or null. */
export function meetCode(url: string | null | undefined): string | null {
  const u = parse(url);
  if (!u || detectPlatform(url) !== 'google_meet') return null;
  const m = u.pathname.match(/^\/([a-z]{3}-[a-z]{4}-[a-z]{3})(?:\/|$)/i);
  return m ? m[1]!.toLowerCase() : null;
}
