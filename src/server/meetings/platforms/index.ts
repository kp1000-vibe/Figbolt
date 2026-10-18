import { and, desc, eq, gte, isNotNull, notExists, sql } from 'drizzle-orm';
import { meetings, transcripts, type IntegrationProvider } from '@/db/schema';
import { detectPlatform, meetCode, PLATFORM_LABEL, zoomMeetingId, type VideoPlatform } from '@/lib/meetings/platform';
import { scope, NotFoundError, type Ctx } from '../../context';
import { record } from '../../audit';
import { intakeTranscript } from '../intake';
import {
  fetchMeetTranscript,
  fetchTeamsTranscript,
  fetchZoomTranscript,
  PlatformError,
  type PlatformTranscript,
} from './clients';

/**
 * Bring a Zoom, Google Meet or Teams transcript onto the meeting it belongs to.
 *
 * The meeting's own video link says which platform to ask, and the link
 * itself identifies the call, so there is no guessing by time or attendees:
 * the transcript is attached with `meetingId`, through the same intake every
 * notetaker uses. The transcript is customer speech and is treated as
 * untrusted evidence there, exactly like the rest.
 */

export const PLATFORM_PROVIDER: Record<VideoPlatform, IntegrationProvider> = {
  zoom: 'zoom',
  google_meet: 'google_meet',
  ms_teams: 'ms_teams',
};

export type PlatformImport =
  | { status: 'imported'; platform: VideoPlatform; segments: number }
  | { status: 'already' }
  | { status: 'not_ready' | 'not_connected' | 'unsupported' | 'failed'; message: string };

type Fetcher = (token: string, meeting: { meetingUrl: string; startsAt: Date }) => Promise<PlatformTranscript | null>;

const FETCH: Record<VideoPlatform, Fetcher> = {
  zoom: async (token, m) => {
    const id = zoomMeetingId(m.meetingUrl);
    if (!id) throw new PlatformError('That Zoom link has no meeting number to look up.');
    return fetchZoomTranscript(token, id);
  },
  google_meet: async (token, m) => {
    const code = meetCode(m.meetingUrl);
    if (!code) throw new PlatformError('That Google Meet link has no meeting code to look up.');
    return fetchMeetTranscript(token, code, m.startsAt);
  },
  ms_teams: (token, m) => fetchTeamsTranscript(token, m.meetingUrl),
};

export async function importPlatformTranscript(ctx: Ctx, meetingId: string): Promise<PlatformImport> {
  const [meeting] = await ctx.db
    .select({
      id: meetings.id,
      meetingUrl: meetings.meetingUrl,
      startsAt: meetings.startsAt,
      endsAt: meetings.endsAt,
      organizerId: meetings.organizerId,
    })
    .from(meetings)
    .where(and(scope(ctx, meetings), eq(meetings.id, meetingId)))
    .limit(1);
  if (!meeting) throw new NotFoundError('Meeting', meetingId);

  const [existing] = await ctx.db
    .select({ id: transcripts.id })
    .from(transcripts)
    .where(and(scope(ctx, transcripts), eq(transcripts.meetingId, meetingId)))
    .limit(1);
  if (existing) return { status: 'already' };

  const platform = detectPlatform(meeting.meetingUrl);
  if (!platform || !meeting.meetingUrl) {
    return { status: 'unsupported', message: 'This meeting has no Zoom, Google Meet or Teams link.' };
  }
  const label = PLATFORM_LABEL[platform];

  if ((meeting.endsAt ?? meeting.startsAt).getTime() > Date.now()) {
    return { status: 'not_ready', message: `The ${label} call has not finished yet.` };
  }

  const { freshAccessToken } = await import('../../integrations/oauth');
  // The host can always see the recording, so the organiser's own connection
  // is tried first; a teammate's (same workspace only) is the fallback.
  const token = await freshAccessToken(ctx, PLATFORM_PROVIDER[platform], { userId: meeting.organizerId });
  if (!token) {
    return { status: 'not_connected', message: `Connect ${label} in Integrations to fetch its transcripts.` };
  }

  let fetched: PlatformTranscript | null;
  try {
    fetched = await FETCH[platform](token, { meetingUrl: meeting.meetingUrl, startsAt: meeting.startsAt });
  } catch (err) {
    const message = err instanceof PlatformError ? err.message : `${label} could not be reached.`;
    if (!(err instanceof PlatformError)) console.error(`[platforms] ${platform} fetch failed:`, err);
    return { status: 'failed', message };
  }

  if (!fetched) {
    return {
      status: 'not_ready',
      message:
        `${label} has no transcript for this call yet. It appears once the call was transcribed ` +
        `on ${label} and processing has finished, which can take a while after the call ends.`,
    };
  }

  const result = await intakeTranscript(ctx, {
    meetingId,
    externalId: fetched.externalId,
    source: platform,
    ...(fetched.title ? { title: fetched.title.slice(0, 300) } : {}),
    ...(fetched.startsAt ? { startsAt: fetched.startsAt } : {}),
    ...(fetched.durationSeconds ? { durationSeconds: Math.min(86_400, fetched.durationSeconds) } : {}),
    meetingUrl: meeting.meetingUrl,
    segments: fetched.segments.slice(0, 5_000),
  });
  if (result.duplicate) return { status: 'already' };

  await record(ctx, {
    action: 'meeting.transcript_imported',
    resourceType: 'meeting',
    resourceId: meetingId,
    riskLevel: 'low',
    metadata: { platform, segments: result.segments },
  });

  return { status: 'imported', platform, segments: result.segments };
}

/**
 * Fetch transcripts for recent calls that ended without one.
 *
 * Looks back a week (Meet keeps transcript entries for 30 days, Teams and Zoom
 * longer) and skips calls that ended in the last ten minutes, since none of
 * the platforms has a transcript ready that quickly.
 */
export async function importRecentPlatformTranscripts(
  ctx: Ctx,
  options: { limit?: number; now?: Date } = {},
): Promise<{ checked: number; imported: number }> {
  const now = options.now ?? new Date();
  const candidates = await ctx.db
    .select({ id: meetings.id, meetingUrl: meetings.meetingUrl })
    .from(meetings)
    .where(
      and(
        scope(ctx, meetings),
        isNotNull(meetings.meetingUrl),
        gte(meetings.startsAt, new Date(now.getTime() - 7 * 86_400_000)),
        sql`coalesce(${meetings.endsAt}, ${meetings.startsAt}) <= ${new Date(now.getTime() - 10 * 60_000).toISOString()}::timestamptz`,
        notExists(
          ctx.db
            .select({ one: sql`1` })
            .from(transcripts)
            .where(eq(transcripts.meetingId, meetings.id)),
        ),
      ),
    )
    .orderBy(desc(meetings.startsAt))
    .limit(options.limit ?? 20);

  let checked = 0;
  let imported = 0;
  for (const c of candidates) {
    if (!detectPlatform(c.meetingUrl)) continue;
    checked++;
    const r = await importPlatformTranscript(ctx, c.id).catch((err) => {
      console.error(`[platforms] import failed for ${c.id}:`, (err as Error).message);
      return null;
    });
    if (r?.status === 'imported') imported++;
  }
  return { checked, imported };
}
