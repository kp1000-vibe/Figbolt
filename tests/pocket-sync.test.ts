import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { meetings, transcripts } from '@/db/schema';
import { createHarness, type Harness } from './harness';
import { getPocketRecording, PocketApiError } from '@/server/meetings/devices/pocket-api';
import { syncPocketRecordings } from '@/server/meetings/devices/pocket-sync';
import { connectIntegration, webhookSecrets } from '@/server/integrations/manage';

/**
 * Pulling Pocket recordings with the customer's own Pocket API key: the main
 * way conversations get into Figbolt. Pinned here: the REST shape maps onto
 * the same intake as the webhook, nothing is imported twice, a recording still
 * being transcribed is retried rather than lost, and a large backlog drains
 * over several runs instead of being skipped.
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

const NOW = new Date('2026-10-20T12:00:00Z');

function detail(id: string, recordingAt: string, withTranscript = true) {
  return {
    success: true,
    data: {
      id,
      title: `Coffee with customer ${id}`,
      duration: 600,
      recording_at: recordingAt,
      created_at: recordingAt,
      state: withTranscript ? 'completed' : 'transcribing',
      speakers: { SPEAKER_00: { name: 'Alex Rivera', speakerId: 's0' }, SPEAKER_01: { name: 'Dana Lee', speakerId: 's1' } },
      transcript: withTranscript
        ? {
            segments: [
              { start: 0, end: 4, text: 'Thanks for meeting me.', speaker: 'SPEAKER_00', speakerName: 'Alex Rivera' },
              { start: 4, end: 9, text: 'Happy to. We need this live before March.', speaker: 'SPEAKER_01' },
            ],
          }
        : null,
    },
  };
}

/** Pocket with these recordings: the list endpoint and each detail. */
function pocket(recordings: { id: string; at: string; ready?: boolean }[]) {
  return stubFetch((url) => {
    const u = new URL(url);
    if (!u.href.startsWith('https://public.heypocketai.com/api/v1/public/recordings')) return undefined;
    const id = u.pathname.split('/').pop()!;
    if (id === 'recordings') {
      return json({
        success: true,
        data: recordings.map((r) => ({ id: r.id, title: r.id, recording_at: r.at, state: 'completed', recorded_by: { email: 'alex@northwindlabs.com' } })),
        pagination: { page: 1, has_more: false },
      });
    }
    const r = recordings.find((x) => x.id === id);
    return r ? json(detail(r.id, r.at, r.ready !== false)) : json({ success: false }, 404);
  });
}

describe('reading a recording from the Pocket API', () => {
  it('maps the REST shape onto the webhook shape, with speaker names', async () => {
    const calls = pocket([{ id: 'rec_1', at: '2026-10-19T09:00:00Z' }]);
    const event = await getPocketRecording('pk_test_key', 'rec_1');
    expect(event?.event).toBe('transcription.completed');
    expect(event?.recording?.recordingAt).toBe('2026-10-19T09:00:00Z');
    expect(event?.transcript).toHaveLength(2);
    expect(event?.speakers?.['SPEAKER_01']?.name).toBe('Dana Lee');
    // Sent as a bearer token, never in the URL.
    expect(calls[0]!.url).not.toContain('pk_test_key');
    expect(new Headers(calls[0]!.init?.headers).get('authorization')).toBe('Bearer pk_test_key');
  });

  it('returns null while Pocket is still transcribing', async () => {
    pocket([{ id: 'rec_2', at: '2026-10-19T09:00:00Z', ready: false }]);
    expect(await getPocketRecording('pk_test_key', 'rec_2')).toBeNull();
  });

  it('explains a rejected key in plain words', async () => {
    stubFetch(() => json({ error: 'unauthorized' }, 401));
    await expect(getPocketRecording('pk_bad', 'x')).rejects.toThrow(PocketApiError);
    await expect(getPocketRecording('pk_bad', 'x')).rejects.toThrow(/did not accept that API key/);
  });
});

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(async () => h.cleanup());

describe('syncing recordings', () => {
  const meetingFor = async (pocketId: string) => {
    const [m] = await h.db
      .select({ id: meetings.id, accountId: meetings.accountId })
      .from(meetings)
      .where(and(eq(meetings.workspaceId, h.workspaceId), eq(meetings.externalId, `pocket:${pocketId}`)));
    return m;
  };

  it('imports new recordings once, and retries one that is still transcribing', async () => {
    const ctx = h.ctxFor('owner');
    pocket([
      { id: 'a1', at: '2026-10-18T09:00:00Z' },
      { id: 'a2', at: '2026-10-20T08:00:00Z', ready: false },
    ]);

    const first = await syncPocketRecordings(ctx, 'pk_test_key', null, NOW);
    expect(first.created).toBe(1);
    expect(first.waiting).toBe(1);
    const imported = await meetingFor('a1');
    expect(imported).toBeDefined();
    const [t] = await h.db.select({ id: transcripts.id }).from(transcripts).where(eq(transcripts.meetingId, imported!.id));
    expect(t).toBeDefined();
    // The cursor stays before the unfinished recording so it is looked at again.
    expect(new Date(first.cursor).getTime()).toBeLessThan(new Date('2026-10-20T08:00:00Z').getTime());

    // Next run: a2 has finished. a1 is skipped without fetching it again.
    const calls = pocket([
      { id: 'a1', at: '2026-10-18T09:00:00Z' },
      { id: 'a2', at: '2026-10-20T08:00:00Z' },
    ]);
    const second = await syncPocketRecordings(ctx, 'pk_test_key', first.cursor, NOW);
    expect(second.created).toBe(1);
    expect(calls.some((c) => c.url.includes('/recordings/a1'))).toBe(false);
    expect(await meetingFor('a2')).toBeDefined();
  });

  it('drains a backlog over several runs instead of skipping it', async () => {
    const ctx = h.ctxFor('owner');
    const many = Array.from({ length: 12 }, (_, i) => ({
      id: `b${String(i).padStart(2, '0')}`,
      at: new Date(Date.UTC(2026, 9, 1 + i, 9)).toISOString(),
    }));
    pocket(many);

    const first = await syncPocketRecordings(ctx, 'pk_test_key', null, NOW);
    expect(first.created).toBe(10);
    expect(first.remaining).toBe(2);
    // Oldest first, and the cursor does not jump past the two left over.
    expect(await meetingFor('b00')).toBeDefined();
    expect(await meetingFor('b11')).toBeUndefined();
    expect(new Date(first.cursor).getTime()).toBeLessThan(new Date(many[10]!.at).getTime());

    pocket(many);
    const second = await syncPocketRecordings(ctx, 'pk_test_key', first.cursor, NOW);
    expect(second.created).toBe(2);
    expect(await meetingFor('b11')).toBeDefined();
  });

  it('never imports into another workspace', async () => {
    pocket([{ id: 'c1', at: '2026-10-19T09:00:00Z' }]);
    await syncPocketRecordings(h.otherCtx, 'pk_other', null, NOW);
    expect(await meetingFor('c1')).toBeUndefined();
  });
});

describe('webhook signing secrets', () => {
  it("keeps each workspace's secrets to itself", async () => {
    await connectIntegration(h.ctxFor('owner'), 'pocket', { accessToken: 'pk_one', webhookSecret: 'whsec_one' });
    await connectIntegration(h.otherCtx, 'pocket', { accessToken: 'pk_two', webhookSecret: 'whsec_two' });
    expect(await webhookSecrets(h.ctxFor('owner'), 'pocket')).toEqual(['whsec_one']);
    expect(await webhookSecrets(h.otherCtx, 'pocket')).toEqual(['whsec_two']);
  });
});

describe('very long recordings', () => {
  it('fit the intake limits instead of being rejected', async () => {
    const { pocketToNotetaker } = await import('@/server/meetings/devices/pocket');
    const { notetakerPayloadSchema } = await import('@/server/meetings/intake');
    // An all-day recording: 30,000 short captions, timestamps past 24 hours.
    const transcript = Array.from({ length: 30_000 }, (_, i) => ({
      speaker: `SPEAKER_0${Math.floor(i / 3) % 2}`,
      text: `Caption number ${i} of a very long day.`,
      start: i * 4,
    }));
    const mapped = pocketToNotetaker({
      event: 'transcription.completed',
      recording: { id: 'long', title: 'All day', duration: 30_000 * 4, recordingAt: '2026-10-19T09:00:00Z' },
      transcript,
    })!;

    expect(mapped.segments!.length).toBeLessThanOrEqual(5_000);
    expect(mapped.durationSeconds).toBe(86_400);
    expect(Math.max(...mapped.segments!.map((s) => s.startSeconds ?? 0))).toBeLessThanOrEqual(86_400);
    // A speaker's consecutive captions are one turn.
    expect(mapped.segments![0]!.text).toBe('Caption number 0 of a very long day. Caption number 1 of a very long day. Caption number 2 of a very long day.');
    expect(notetakerPayloadSchema.safeParse(mapped).success).toBe(true);
  });

  it('survives nonsense values from the device', async () => {
    const { pocketToNotetaker } = await import('@/server/meetings/devices/pocket');
    const { notetakerPayloadSchema } = await import('@/server/meetings/intake');
    const mapped = pocketToNotetaker({
      event: 'transcription.completed',
      recording: { id: 'odd', duration: -5 },
      transcript: [
        { speaker: 'A', text: 'Hello there.', start: Number.NaN },
        { speaker: 'B', text: '   ', start: 3 },
        { speaker: 'B', text: 'x'.repeat(50_000), start: -10 },
      ],
    })!;
    expect(mapped.segments).toHaveLength(2);
    expect(mapped.durationSeconds).toBeUndefined();
    expect(notetakerPayloadSchema.safeParse(mapped).success).toBe(true);
  });
});
