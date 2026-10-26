import type { PocketEvent, PocketSegment } from './pocket';

/**
 * Pocket's public REST API, used to pull recordings with the customer's own
 * Pocket API key (`pk_…`). The webhook pushes new recordings as they finish;
 * this is how a newly connected account gets its history, and how anything a
 * webhook missed is caught up.
 *
 *   GET /public/recordings?start_date=YYYY-MM-DD&page=&limit=   (max 100)
 *   GET /public/recordings/{id}?include_transcript=true
 *
 * Per https://docs.heypocketai.com/docs/api.
 */

export const POCKET_API = 'https://public.heypocketai.com/api/v1';

export class PocketApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'PocketApiError';
  }
}

export type PocketListItem = {
  id: string;
  title: string | null;
  recordingAt: string | null;
  state: string | null;
};

type RawRecording = {
  id?: string;
  title?: string | null;
  description?: string | null;
  duration?: number | null;
  recording_at?: string | null;
  created_at?: string | null;
  state?: string | null;
  recorded_by?: { display_name?: string | null; email?: string | null } | null;
  speakers?: Record<string, { name?: string | null; speakerId?: string | null }> | null;
  transcript?: { segments?: (PocketSegment & { originalText?: string })[] } | PocketSegment[] | null;
};

type Envelope<T> = {
  success?: boolean;
  data?: T;
  error?: string;
  pagination?: { page?: number; total_pages?: number; has_more?: boolean };
};

const TIMEOUT_MS = 20_000;

async function call<T>(apiKey: string, path: string): Promise<Envelope<T>> {
  let res: Response;
  try {
    res = await fetch(`${POCKET_API}${path}`, {
      headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: 'no-store',
    });
  } catch {
    throw new PocketApiError('Pocket could not be reached. Try again in a minute.');
  }

  if (res.status === 401 || res.status === 403) {
    throw new PocketApiError('Pocket did not accept that API key. Check it in the Pocket app and connect again.', res.status);
  }
  if (res.status === 429) throw new PocketApiError('Pocket is rate limiting requests. Try again shortly.', 429);
  if (res.status === 404) return { success: false };
  if (!res.ok) throw new PocketApiError(`Pocket returned an error (${res.status}).`, res.status);

  try {
    return (await res.json()) as Envelope<T>;
  } catch {
    throw new PocketApiError('Pocket sent a response Figbolt could not read.');
  }
}

/** One page of recordings, newest first as Pocket returns them. */
export async function listPocketRecordings(
  apiKey: string,
  options: { startDate?: Date; page?: number; limit?: number } = {},
): Promise<{ items: PocketListItem[]; hasMore: boolean; ownerEmail: string | null }> {
  const params = new URLSearchParams({
    page: String(options.page ?? 1),
    limit: String(Math.min(100, options.limit ?? 50)),
  });
  if (options.startDate) params.set('start_date', options.startDate.toISOString().slice(0, 10));

  const body = await call<RawRecording[]>(apiKey, `/public/recordings?${params}`);
  const rows = Array.isArray(body.data) ? body.data : [];
  return {
    items: rows
      .filter((r): r is RawRecording & { id: string } => typeof r.id === 'string' && r.id.length > 0)
      .map((r) => ({
        id: r.id,
        title: r.title ?? null,
        recordingAt: r.recording_at ?? r.created_at ?? null,
        state: r.state ?? null,
      })),
    hasMore: body.pagination?.has_more === true,
    ownerEmail: rows[0]?.recorded_by?.email ?? null,
  };
}

/**
 * A recording with its transcript, shaped like the `transcription.completed`
 * webhook so both paths share `pocketToNotetaker`. Null when Pocket has no
 * transcript for it yet.
 */
export async function getPocketRecording(apiKey: string, id: string): Promise<PocketEvent | null> {
  const body = await call<RawRecording>(
    apiKey,
    `/public/recordings/${encodeURIComponent(id)}?include_transcript=true&include_summarizations=false`,
  );
  const rec = body.data;
  if (!rec?.id) return null;

  const segments = Array.isArray(rec.transcript) ? rec.transcript : (rec.transcript?.segments ?? []);
  if (segments.length === 0) return null;

  const speakers: Record<string, { name?: string }> = {};
  for (const [label, s] of Object.entries(rec.speakers ?? {})) {
    if (s?.name) speakers[label] = { name: s.name };
  }

  return {
    event: 'transcription.completed',
    recording: {
      id: rec.id,
      title: rec.title ?? undefined,
      description: rec.description ?? undefined,
      duration: typeof rec.duration === 'number' ? rec.duration : undefined,
      recordingAt: rec.recording_at ?? undefined,
      createdAt: rec.created_at ?? undefined,
    },
    transcript: segments.map((seg) => ({
      speaker: seg.speaker,
      speakerName: seg.speakerName,
      text: seg.text,
      start: seg.start,
      end: seg.end,
    })),
    speakers,
  };
}
