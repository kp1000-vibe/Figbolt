import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { integrations, meetings, transcripts } from '@/db/schema';
import { createHarness, type Harness } from './harness';
import { detectPlatform, meetCode, zoomMeetingId } from '@/lib/meetings/platform';
import { parseVtt } from '@/server/meetings/platforms/vtt';
import {
  fetchMeetTranscript,
  fetchTeamsTranscript,
  fetchZoomTranscript,
} from '@/server/meetings/platforms/clients';
import { tokenRequest } from '@/server/integrations/oauth';

/**
 * Zoom, Google Meet and Teams.
 *
 * What matters: a link is recognised only by its real host, the transcript is
 * fetched for *that* call (by its own meeting id or code), speakers survive,
 * and a transcript lands on the meeting it belongs to exactly once.
 */

type Route = (url: string, init?: RequestInit) => Response | undefined;

function stubFetch(...routes: Route[]) {
  const calls: { url: string; init?: RequestInit }[] = [];
  vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    for (const r of routes) {
      const res = r(url, init);
      if (res) return res;
    }
    return new Response('not stubbed', { status: 500 });
  });
  return calls;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

afterEach(() => vi.unstubAllGlobals());

/* ── Links ────────────────────────────────────────────────────────────────── */

describe('recognising a meeting link', () => {
  it('knows each platform by its real host', () => {
    expect(detectPlatform('https://us02web.zoom.us/j/85012345678?pwd=abc')).toBe('zoom');
    expect(detectPlatform('https://meet.google.com/abc-mnop-xyz')).toBe('google_meet');
    expect(detectPlatform('https://teams.microsoft.com/l/meetup-join/19%3ameeting_x')).toBe('ms_teams');
    expect(detectPlatform('https://example.com/meeting')).toBeNull();
  });

  it('is not fooled by a platform name elsewhere in the URL', () => {
    expect(detectPlatform('https://evil.example/?u=zoom.us')).toBeNull();
    expect(detectPlatform('https://zoom.us.evil.example/j/85012345678')).toBeNull();
    expect(detectPlatform('https://notmeet.google.com.evil/abc-mnop-xyz')).toBeNull();
    expect(detectPlatform('javascript:alert(1)//zoom.us')).toBeNull();
  });

  it('reads the Zoom meeting number and the Meet code', () => {
    expect(zoomMeetingId('https://us02web.zoom.us/j/85012345678?pwd=abc')).toBe('85012345678');
    expect(zoomMeetingId('https://zoom.us/my/personalroom')).toBeNull();
    expect(meetCode('https://meet.google.com/ABC-mnop-xyz?authuser=0')).toBe('abc-mnop-xyz');
    expect(meetCode('https://meet.google.com/landing')).toBeNull();
  });
});

/* ── VTT ──────────────────────────────────────────────────────────────────── */

describe('reading VTT transcripts', () => {
  it('reads Zoom "Name: text" cues and merges a speaker\'s consecutive captions', () => {
    const vtt = `WEBVTT

1
00:00:02.110 --> 00:00:05.940
Dana Lee: Thanks for making time.

2
00:00:06.000 --> 00:00:08.000
Dana Lee: Shall we start with pricing?

3
00:01:10.500 --> 00:01:12.000
Alex Rivera: Sure.`;
    expect(parseVtt(vtt)).toEqual([
      { speaker: 'Dana Lee', text: 'Thanks for making time. Shall we start with pricing?', startSeconds: 2 },
      { speaker: 'Alex Rivera', text: 'Sure.', startSeconds: 71 },
    ]);
  });

  it('reads Teams <v Name> voice spans', () => {
    const vtt = `WEBVTT

0f1e/12-0
00:00:01.000 --> 00:00:03.000
<v Priya Shah>We need SSO &amp; audit logs.</v>`;
    expect(parseVtt(vtt)).toEqual([{ speaker: 'Priya Shah', text: 'We need SSO & audit logs.', startSeconds: 1 }]);
  });
});

/* ── Token requests ───────────────────────────────────────────────────────── */

describe('token endpoint authentication', () => {
  it('sends Zoom credentials as HTTP Basic, never in the body', () => {
    const req = tokenRequest({ clientAuth: 'basic' }, 'id', 'secret', { grant_type: 'refresh_token', refresh_token: 'r' });
    expect(req.headers.authorization).toBe(`Basic ${Buffer.from('id:secret').toString('base64')}`);
    expect(req.body).not.toContain('secret');
  });

  it('keeps Google and Microsoft credentials in the form body', () => {
    const req = tokenRequest({}, 'id', 'secret', { grant_type: 'authorization_code' });
    expect(req.headers.authorization).toBeUndefined();
    expect(new URLSearchParams(req.body).get('client_secret')).toBe('secret');
  });
});

/* ── Platform clients ─────────────────────────────────────────────────────── */

describe('fetching transcripts', () => {
  it('Zoom: finds the TRANSCRIPT file for that meeting and downloads it with the token', async () => {
    const calls = stubFetch(
      (url) =>
        url === 'https://api.zoom.us/v2/meetings/85012345678/recordings'
          ? json({
              uuid: 'u1==',
              topic: 'Atlas renewal',
              start_time: '2026-10-10T15:00:00Z',
              duration: 30,
              recording_files: [
                { file_type: 'MP4', download_url: 'https://zoom.us/rec/mp4' },
                { file_type: 'TRANSCRIPT', status: 'completed', download_url: 'https://zoom.us/rec/vtt' },
              ],
            })
          : undefined,
      (url) =>
        url === 'https://zoom.us/rec/vtt'
          ? new Response('WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.000\nDana Lee: Hello')
          : undefined,
    );
    const t = await fetchZoomTranscript('tok', '85012345678');
    expect(t).toMatchObject({ externalId: 'zoom:u1==', title: 'Atlas renewal', durationSeconds: 1800 });
    expect(t!.segments).toEqual([{ speaker: 'Dana Lee', text: 'Hello', startSeconds: 1 }]);
    expect(new Headers(calls[1]!.init?.headers).get('authorization')).toBe('Bearer tok');
  });

  it('Zoom: no transcript file yet means nothing to import', async () => {
    stubFetch(() => json({ recording_files: [{ file_type: 'MP4', download_url: 'x' }] }));
    expect(await fetchZoomTranscript('tok', '85012345678')).toBeNull();
    stubFetch(() => json({ code: 3301 }, 404));
    expect(await fetchZoomTranscript('tok', '85012345678')).toBeNull();
  });

  it('Meet: picks the session nearest the scheduled time and names the speakers', async () => {
    const calls = stubFetch(
      (url) =>
        url.startsWith('https://meet.googleapis.com/v2/conferenceRecords?')
          ? json({
              conferenceRecords: [
                { name: 'conferenceRecords/old', startTime: '2026-10-03T15:00:00Z', endTime: '2026-10-03T15:30:00Z' },
                { name: 'conferenceRecords/new', startTime: '2026-10-10T15:01:00Z', endTime: '2026-10-10T15:31:00Z' },
              ],
            })
          : undefined,
      (url) =>
        url === 'https://meet.googleapis.com/v2/conferenceRecords/new/transcripts'
          ? json({ transcripts: [{ name: 'conferenceRecords/new/transcripts/t1', state: 'FILE_GENERATED' }] })
          : undefined,
      (url) =>
        url.startsWith('https://meet.googleapis.com/v2/conferenceRecords/new/transcripts/t1/entries')
          ? json({
              transcriptEntries: [
                { participant: 'conferenceRecords/new/participants/p1', text: 'Hi all', startTime: '2026-10-10T15:01:05Z' },
                { participant: 'conferenceRecords/new/participants/p2', text: 'Hello', startTime: '2026-10-10T15:01:09Z' },
              ],
            })
          : undefined,
      (url) =>
        url.endsWith('/participants/p1') ? json({ signedinUser: { displayName: 'Dana Lee' } }) : undefined,
      (url) =>
        url.endsWith('/participants/p2') ? json({ anonymousUser: { displayName: 'Rosa' } }) : undefined,
    );
    const t = await fetchMeetTranscript('tok', 'abc-mnop-xyz', new Date('2026-10-10T15:00:00Z'));
    expect(t).toMatchObject({ externalId: 'meet:conferenceRecords/new', durationSeconds: 1800 });
    expect(t!.segments).toEqual([
      { speaker: 'Dana Lee', text: 'Hi all', startSeconds: 5 },
      { speaker: 'Rosa', text: 'Hello', startSeconds: 9 },
    ]);
    expect(decodeURIComponent(calls[0]!.url)).toContain('space.meeting_code = "abc-mnop-xyz"');
  });

  it('Teams: looks the meeting up by its join link and reads the VTT', async () => {
    const join = "https://teams.microsoft.com/l/meetup-join/19%3ameeting_x/0?context=it's";
    const calls = stubFetch(
      (url) =>
        url.startsWith('https://graph.microsoft.com/v1.0/me/onlineMeetings?')
          ? json({ value: [{ id: 'M1', subject: 'Security review', startDateTime: '2026-10-10T15:00:00Z', endDateTime: '2026-10-10T15:45:00Z' }] })
          : undefined,
      (url) =>
        url === 'https://graph.microsoft.com/v1.0/me/onlineMeetings/M1/transcripts'
          ? json({ value: [{ id: 'T1', createdDateTime: '2026-10-10T15:46:00Z' }] })
          : undefined,
      (url) =>
        url.startsWith('https://graph.microsoft.com/v1.0/me/onlineMeetings/M1/transcripts/T1/content')
          ? new Response('WEBVTT\n\n00:00:00.500 --> 00:00:02.000\n<v Priya Shah>Ready.</v>')
          : undefined,
    );
    const t = await fetchTeamsTranscript('tok', join);
    expect(t).toMatchObject({ externalId: 'teams:T1', title: 'Security review', durationSeconds: 2700 });
    expect(t!.segments[0]).toEqual({ speaker: 'Priya Shah', text: 'Ready.', startSeconds: 1 });
    // OData quote escaping: the apostrophe in the link is doubled, not left to break the filter.
    expect(decodeURIComponent(calls[0]!.url)).toContain("context=it''s'");
    expect(calls[2]!.url).toContain('$format=text/vtt');
  });

  it('says plainly when an admin has blocked transcript access', async () => {
    stubFetch(() => json({ error: { innerError: { code: 'GraphAccessToTranscriptsDisabled' } } }, 403));
    await expect(fetchTeamsTranscript('tok', 'https://teams.microsoft.com/l/x')).rejects.toThrow(/permission denied/);
  });
});

/* ── Onto the right meeting ───────────────────────────────────────────────── */

describe('importing onto the meeting', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => h.cleanup());

  async function meetingWith(url: string, endedMinutesAgo = 60) {
    const end = new Date(Date.now() - endedMinutesAgo * 60_000);
    const [m] = await h.db
      .insert(meetings)
      .values({
        workspaceId: h.workspaceId,
        title: 'Atlas renewal',
        startsAt: new Date(end.getTime() - 30 * 60_000),
        endsAt: end,
        meetingUrl: url,
        accountId: h.accountId,
      })
      .returning({ id: meetings.id });
    return m!.id;
  }

  async function connect(provider: 'zoom' | 'google_meet' | 'ms_teams', workspaceId = h.workspaceId) {
    const { encryptSecret } = await import('@/lib/security/crypto');
    await h.db.insert(integrations).values({
      workspaceId,
      provider,
      status: 'connected',
      mode: 'live',
      encryptedTokens: encryptSecret(JSON.stringify({ accessToken: `${provider}-token`, refreshToken: null })),
    });
  }

  const zoomRoutes = [
    (url: string) =>
      url.includes('/v2/meetings/85012345678/recordings')
        ? json({ uuid: 'zz', recording_files: [{ file_type: 'TRANSCRIPT', download_url: 'https://zoom.us/rec/vtt' }] })
        : undefined,
    (url: string) =>
      url === 'https://zoom.us/rec/vtt'
        ? new Response('WEBVTT\n\n1\n00:00:01.000 --> 00:00:04.000\nRosa Diaz: We want to renew, but security needs SSO first.')
        : undefined,
  ];

  it('asks to connect the platform before anything is fetched', async () => {
    const { importPlatformTranscript } = await import('@/server/meetings/platforms');
    const id = await meetingWith('https://us02web.zoom.us/j/85012345678');
    const calls = stubFetch();
    const r = await importPlatformTranscript(h.ctxFor('owner'), id);
    expect(r).toMatchObject({ status: 'not_connected' });
    expect(calls).toHaveLength(0);
  });

  it('attaches the transcript to that meeting, once', async () => {
    const { importPlatformTranscript } = await import('@/server/meetings/platforms');
    await connect('zoom');
    const id = await meetingWith('https://us02web.zoom.us/j/85012345678');
    stubFetch(...zoomRoutes);

    const first = await importPlatformTranscript(h.ctxFor('owner'), id);
    expect(first).toMatchObject({ status: 'imported', platform: 'zoom', segments: 1 });

    const rows = await h.db.select().from(transcripts).where(eq(transcripts.meetingId, id));
    expect(rows).toHaveLength(1);

    const again = await importPlatformTranscript(h.ctxFor('owner'), id);
    expect(again).toEqual({ status: 'already' });
    expect(await h.db.select().from(transcripts).where(eq(transcripts.meetingId, id))).toHaveLength(1);
  });

  it('does not look before the call has ended', async () => {
    const { importPlatformTranscript } = await import('@/server/meetings/platforms');
    const id = await meetingWith('https://us02web.zoom.us/j/85012345678', -30);
    const calls = stubFetch(...zoomRoutes);
    expect(await importPlatformTranscript(h.ctxFor('owner'), id)).toMatchObject({ status: 'not_ready' });
    expect(calls).toHaveLength(0);
  });

  it('ignores links that are not a supported platform', async () => {
    const { importPlatformTranscript } = await import('@/server/meetings/platforms');
    const id = await meetingWith('https://whereby.com/room');
    expect(await importPlatformTranscript(h.ctxFor('owner'), id)).toMatchObject({ status: 'unsupported' });
  });

  it("never uses another workspace's connection", async () => {
    const { importPlatformTranscript } = await import('@/server/meetings/platforms');
    await connect('google_meet', h.otherWorkspaceId);
    const id = await meetingWith('https://meet.google.com/abc-mnop-xyz');
    const calls = stubFetch();
    expect(await importPlatformTranscript(h.ctxFor('owner'), id)).toMatchObject({ status: 'not_connected' });
    expect(calls).toHaveLength(0);
  });

  it('sweeps recent calls that ended without a transcript', async () => {
    const { importRecentPlatformTranscripts } = await import('@/server/meetings/platforms');
    await meetingWith('https://us02web.zoom.us/j/85012345678', 120);
    stubFetch(...zoomRoutes);
    const r = await importRecentPlatformTranscripts(h.ctxFor('owner'));
    expect(r.imported).toBeGreaterThanOrEqual(1);
  });

  it('refuses a Zoom link when scheduling without a Zoom connection that works', async () => {
    const { scheduleMeeting } = await import('@/server/calendar/schedule');
    await expect(
      scheduleMeeting(h.ctxFor('owner'), {
        title: 'Kickoff',
        startsAt: new Date(Date.now() + 86_400_000),
        durationMinutes: 30,
        attendeeEmails: ['rosa@example.test'],
        video: 'zoom',
      }),
    ).rejects.toThrow(/Connect your own Zoom/);
  });
});

/* ── Whose login is used ──────────────────────────────────────────────────── */

describe('connections stay with the customer and their teammates', () => {
  let h: Harness;
  let mateId: string;
  let newcomerId: string;

  beforeAll(async () => {
    h = await createHarness();
    const { users, workspaceMembers } = await import('@/db/schema');
    const { encryptSecret } = await import('@/lib/security/crypto');
    const [mate, newcomer] = await h.db
      .insert(users)
      .values([
        { email: `mate-${Date.now()}@example.test`, name: 'Teammate' },
        { email: `new-${Date.now()}@example.test`, name: 'Newcomer' },
      ])
      .returning({ id: users.id });
    mateId = mate!.id;
    newcomerId = newcomer!.id;
    await h.db.insert(workspaceMembers).values([
      { workspaceId: h.workspaceId, userId: mateId, role: 'member', status: 'active' },
      { workspaceId: h.workspaceId, userId: newcomerId, role: 'member', status: 'active' },
    ]);
    const owner = h.ctxFor('owner').userId!;
    const seal = (t: string) => encryptSecret(JSON.stringify({ accessToken: t, refreshToken: null }));
    await h.db.insert(integrations).values([
      { workspaceId: h.workspaceId, provider: 'zoom', userId: owner, status: 'connected', mode: 'live', encryptedTokens: seal('owner-zoom') },
      { workspaceId: h.workspaceId, provider: 'zoom', userId: mateId, status: 'connected', mode: 'live', encryptedTokens: seal('mate-zoom') },
    ]);
  });
  afterAll(async () => h.cleanup());

  it("uses your own login first, and a named teammate's when asked", async () => {
    const { freshAccessToken } = await import('@/server/integrations/oauth');
    const ctx = h.ctxFor('owner');
    expect(await freshAccessToken(ctx, 'zoom')).toBe('owner-zoom');
    expect(await freshAccessToken(ctx, 'zoom', { userId: mateId })).toBe('mate-zoom');
  });

  it("never borrows a teammate's login where it would act as them", async () => {
    const { freshAccessToken } = await import('@/server/integrations/oauth');
    const ctx = h.ctxFor('owner');
    expect(await freshAccessToken(ctx, 'zoom', { userId: newcomerId, strict: true })).toBeNull();
    // Reading a transcript may fall back to a teammate in the same workspace.
    expect(await freshAccessToken(ctx, 'zoom', { userId: newcomerId })).not.toBeNull();
  });

  it('never reaches another customer', async () => {
    const { freshAccessToken } = await import('@/server/integrations/oauth');
    expect(await freshAccessToken(h.otherCtx, 'zoom')).toBeNull();
    expect(await freshAccessToken(h.otherCtx, 'zoom', { userId: mateId })).toBeNull();
  });
});
