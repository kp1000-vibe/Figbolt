import { parseVtt, type VttSegment } from './vtt';

/**
 * Thin clients for the three video platforms.
 *
 * Each does two things at most: create a meeting link (Zoom only — Meet and
 * Teams links are created by the calendar event itself, see
 * server/calendar/providers.ts) and fetch the transcript of a meeting that
 * has happened. Every call uses the organiser's own OAuth token, so Figbolt
 * can only see recordings that person could see.
 *
 * A transcript exists only if the meeting was transcribed on the platform:
 * Zoom cloud recording with audio transcript on, Meet transcription turned on
 * in the call, Teams transcription started in the meeting. Nothing here starts
 * a recording; that stays the host's decision, made in front of the people on
 * the call.
 *
 * `null` means "nothing to import yet" — not transcribed, still processing,
 * or not found. Errors are thrown for anything a person should see.
 */

export type PlatformTranscript = {
  /** Idempotency key for intake, e.g. `zoom:<uuid>`. */
  externalId: string;
  title?: string;
  startsAt?: string;
  durationSeconds?: number;
  segments: VttSegment[];
};

export class PlatformError extends Error {}

const TIMEOUT = 30_000;

async function call(url: string, token: string, init: RequestInit = {}): Promise<Response> {
  return fetch(url, {
    ...init,
    headers: { authorization: `Bearer ${token}`, ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(TIMEOUT),
  });
}

async function fail(res: Response, what: string): Promise<never> {
  const body = await res.text().catch(() => '');
  if (res.status === 401) throw new PlatformError(`${what}: the connection has expired. Reconnect it in Integrations.`);
  if (res.status === 403) {
    throw new PlatformError(
      `${what}: permission denied (403). The account may need an admin to allow transcript access. ${body}`.slice(0, 300),
    );
  }
  throw new PlatformError(`${what}: ${res.status} ${body}`.slice(0, 300));
}

/* ── Zoom ─────────────────────────────────────────────────────────────────── */

const ZOOM = 'https://api.zoom.us/v2';

export async function createZoomMeeting(
  token: string,
  input: { topic: string; startsAt: Date; durationMinutes: number; agenda?: string },
): Promise<{ id: string; joinUrl: string }> {
  const res = await call(`${ZOOM}/users/me/meetings`, token, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      topic: input.topic.slice(0, 200),
      type: 2, // scheduled
      start_time: input.startsAt.toISOString().replace(/\.\d{3}Z$/, 'Z'),
      duration: input.durationMinutes,
      timezone: 'UTC',
      ...(input.agenda ? { agenda: input.agenda.slice(0, 2000) } : {}),
      // Recording is left at the host's own Zoom defaults on purpose.
      settings: { waiting_room: true, join_before_host: false },
    }),
  });
  if (!res.ok) await fail(res, 'Zoom would not create the meeting');
  const json = (await res.json()) as { id?: number | string; join_url?: string };
  if (!json.join_url || json.id == null) throw new PlatformError('Zoom returned no join link.');
  return { id: String(json.id), joinUrl: json.join_url };
}

export async function fetchZoomTranscript(token: string, meetingId: string): Promise<PlatformTranscript | null> {
  const res = await call(`${ZOOM}/meetings/${encodeURIComponent(meetingId)}/recordings`, token);
  // 404 covers "no recording" and "not this user's meeting" alike.
  if (res.status === 404) return null;
  if (!res.ok) await fail(res, 'Zoom recordings');

  const json = (await res.json()) as {
    uuid?: string;
    topic?: string;
    start_time?: string;
    duration?: number;
    recording_files?: { file_type?: string; status?: string; download_url?: string; id?: string }[];
  };
  const file = json.recording_files?.find(
    (f) => f.file_type === 'TRANSCRIPT' && (!f.status || f.status === 'completed') && f.download_url,
  );
  if (!file?.download_url) return null;

  const dl = await call(file.download_url, token);
  if (!dl.ok) await fail(dl, 'Zoom transcript download');
  const segments = parseVtt(await dl.text());
  if (segments.length === 0) return null;

  return {
    externalId: `zoom:${json.uuid ?? file.id ?? meetingId}`,
    title: json.topic,
    startsAt: json.start_time,
    ...(typeof json.duration === 'number' ? { durationSeconds: json.duration * 60 } : {}),
    segments,
  };
}

/* ── Google Meet ──────────────────────────────────────────────────────────── */

const MEET = 'https://meet.googleapis.com/v2';

type MeetRecord = { name: string; startTime?: string; endTime?: string };

export async function fetchMeetTranscript(
  token: string,
  code: string,
  scheduledStart: Date,
): Promise<PlatformTranscript | null> {
  const filter = `space.meeting_code = "${code.replace(/[^a-z-]/gi, '')}"`;
  const list = await call(`${MEET}/conferenceRecords?pageSize=25&filter=${encodeURIComponent(filter)}`, token);
  if (list.status === 404) return null;
  if (!list.ok) await fail(list, 'Google Meet records');
  const records = ((await list.json()) as { conferenceRecords?: MeetRecord[] }).conferenceRecords ?? [];

  // A meeting code is reused by recurring meetings: take the session nearest
  // to the scheduled start.
  const target = scheduledStart.getTime();
  const record = records
    .filter((r) => r.startTime && r.endTime)
    .sort(
      (a, b) =>
        Math.abs(Date.parse(a.startTime!) - target) - Math.abs(Date.parse(b.startTime!) - target),
    )[0];
  if (!record) return null;
  if (Math.abs(Date.parse(record.startTime!) - target) > 12 * 3600_000) return null;

  const tr = await call(`${MEET}/${record.name}/transcripts`, token);
  if (!tr.ok) await fail(tr, 'Google Meet transcripts');
  const transcripts =
    ((await tr.json()) as { transcripts?: { name: string; state?: string }[] }).transcripts ?? [];
  // Entries can be read once the transcript has ended, before the Doc is written.
  const transcript = transcripts.find((t) => t.state === 'ENDED' || t.state === 'FILE_GENERATED');
  if (!transcript) return null;

  const entries: { participant?: string; text?: string; startTime?: string }[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < 50; page++) {
    const q = new URLSearchParams({ pageSize: '100', ...(pageToken ? { pageToken } : {}) });
    const res = await call(`${MEET}/${transcript.name}/entries?${q}`, token);
    if (!res.ok) await fail(res, 'Google Meet transcript entries');
    const json = (await res.json()) as {
      transcriptEntries?: typeof entries;
      nextPageToken?: string;
    };
    entries.push(...(json.transcriptEntries ?? []));
    pageToken = json.nextPageToken;
    if (!pageToken) break;
  }

  const names = new Map<string, string>();
  for (const p of [...new Set(entries.map((e) => e.participant).filter(Boolean) as string[])].slice(0, 50)) {
    const res = await call(`${MEET}/${p}`, token);
    if (!res.ok) continue;
    const json = (await res.json()) as {
      signedinUser?: { displayName?: string };
      anonymousUser?: { displayName?: string };
      phoneUser?: { displayName?: string };
    };
    const name =
      json.signedinUser?.displayName ?? json.anonymousUser?.displayName ?? json.phoneUser?.displayName;
    if (name) names.set(p, name);
  }

  const origin = Date.parse(record.startTime!);
  const segments: VttSegment[] = [];
  for (const e of entries) {
    const text = (e.text ?? '').trim();
    if (!text) continue;
    const speaker = (e.participant && names.get(e.participant)) || undefined;
    const startSeconds = e.startTime ? Math.max(0, Math.round((Date.parse(e.startTime) - origin) / 1000)) : 0;
    const last = segments[segments.length - 1];
    if (last && last.speaker === speaker) last.text = `${last.text} ${text}`.slice(0, 20_000);
    else segments.push({ ...(speaker ? { speaker } : {}), text: text.slice(0, 20_000), startSeconds });
  }
  if (segments.length === 0) return null;

  return {
    externalId: `meet:${record.name}`,
    startsAt: record.startTime,
    durationSeconds: Math.round((Date.parse(record.endTime!) - origin) / 1000),
    segments,
  };
}

/* ── Microsoft Teams ──────────────────────────────────────────────────────── */

const GRAPH = 'https://graph.microsoft.com/v1.0';

export async function fetchTeamsTranscript(token: string, joinUrl: string): Promise<PlatformTranscript | null> {
  // OData string literals escape a quote by doubling it.
  const filter = `JoinWebUrl eq '${joinUrl.replace(/'/g, "''")}'`;
  const found = await call(`${GRAPH}/me/onlineMeetings?$filter=${encodeURIComponent(filter)}`, token);
  if (found.status === 404) return null;
  if (!found.ok) await fail(found, 'Teams meeting lookup');
  const meeting = ((await found.json()) as {
    value?: { id: string; subject?: string; startDateTime?: string; endDateTime?: string }[];
  }).value?.[0];
  if (!meeting) return null;

  const base = `${GRAPH}/me/onlineMeetings/${encodeURIComponent(meeting.id)}/transcripts`;
  const list = await call(base, token);
  if (list.status === 404) return null;
  if (!list.ok) await fail(list, 'Teams transcripts');
  const transcripts = ((await list.json()) as { value?: { id: string; createdDateTime?: string }[] }).value ?? [];
  const latest = transcripts.sort((a, b) => (b.createdDateTime ?? '').localeCompare(a.createdDateTime ?? ''))[0];
  if (!latest) return null;

  const content = await call(`${base}/${encodeURIComponent(latest.id)}/content?$format=text/vtt`, token);
  if (!content.ok) await fail(content, 'Teams transcript content');
  const segments = parseVtt(await content.text());
  if (segments.length === 0) return null;

  const start = meeting.startDateTime ? Date.parse(meeting.startDateTime) : NaN;
  const end = meeting.endDateTime ? Date.parse(meeting.endDateTime) : NaN;
  return {
    externalId: `teams:${latest.id}`,
    title: meeting.subject,
    startsAt: meeting.startDateTime,
    ...(Number.isFinite(start) && Number.isFinite(end) && end > start
      ? { durationSeconds: Math.round((end - start) / 1000) }
      : {}),
    segments,
  };
}
