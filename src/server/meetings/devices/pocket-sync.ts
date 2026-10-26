import { and, inArray } from 'drizzle-orm';
import { meetings } from '@/db/schema';
import { scope, type Ctx } from '../../context';
import { intakeTranscript, notetakerPayloadSchema } from '../intake';
import { pocketToNotetaker } from './pocket';
import { getPocketRecording, listPocketRecordings, type PocketListItem } from './pocket-api';

/**
 * Pull Pocket recordings into Figbolt with the connected account's API key.
 *
 * A first sync looks back BACKFILL_DAYS; later ones look back from the cursor,
 * with a few days' overlap so a recording Pocket finished transcribing late is
 * still caught. Already-imported recordings are skipped by their Pocket id
 * before anything is fetched, so overlap costs one list call, not a re-import.
 *
 * Each import runs the full extraction, so one run is capped at MAX_PER_RUN,
 * oldest first. The cursor only moves past what was actually imported, so a
 * large backlog drains over a few runs instead of being skipped.
 */

export const BACKFILL_DAYS = 30;
const OVERLAP_DAYS = 3;
const MAX_PER_RUN = 10;
const MAX_LIST_PAGES = 5;

export type PocketSyncResult = {
  processed: number;
  created: number;
  remaining: number;
  waiting: number;
  /** Where the next run should start looking from, as an ISO date. */
  cursor: string;
  detail: string;
};

export async function syncPocketRecordings(
  ctx: Ctx,
  apiKey: string,
  cursor: string | null,
  now = new Date(),
): Promise<PocketSyncResult> {
  const parsed = cursor ? new Date(cursor) : null;
  const since =
    parsed && !Number.isNaN(parsed.getTime()) ? parsed : new Date(now.getTime() - BACKFILL_DAYS * 86_400_000);

  const listed: PocketListItem[] = [];
  for (let page = 1; page <= MAX_LIST_PAGES; page++) {
    const { items, hasMore } = await listPocketRecordings(apiKey, { startDate: since, page, limit: 100 });
    listed.push(...items);
    if (!hasMore) break;
  }

  const ids = listed.map((r) => `pocket:${r.id}`);
  const known = ids.length
    ? await ctx.db
        .select({ externalId: meetings.externalId })
        .from(meetings)
        .where(and(scope(ctx, meetings), inArray(meetings.externalId, ids)))
    : [];
  const imported = new Set(known.map((k) => k.externalId));

  const todo = listed
    .filter((r) => !imported.has(`pocket:${r.id}`))
    .sort((a, b) => (a.recordingAt ?? '').localeCompare(b.recordingAt ?? ''));

  let created = 0;
  let waiting = 0;
  let firstUnfinished: string | null = null;
  const batch = todo.slice(0, MAX_PER_RUN);

  for (const item of batch) {
    const event = await getPocketRecording(apiKey, item.id);
    const mapped = event ? pocketToNotetaker(event) : null;
    const payload = mapped ? notetakerPayloadSchema.safeParse(mapped) : null;
    if (!payload?.success) {
      // Still transcribing (or nothing said): leave it for the next run.
      // Only a recent one holds the cursor back; an old recording that never
      // got a transcript must not pin the window forever.
      waiting++;
      const at = item.recordingAt ? new Date(item.recordingAt).getTime() : 0;
      if (at > now.getTime() - 2 * 86_400_000) firstUnfinished ??= item.recordingAt;
      continue;
    }
    const result = await intakeTranscript(ctx, payload.data);
    if (!result.duplicate) created++;
  }

  const remaining = todo.length - batch.length;
  const nextFrom =
    firstUnfinished ??
    (remaining > 0 ? todo[batch.length]!.recordingAt : null) ??
    new Date(now.getTime() - OVERLAP_DAYS * 86_400_000).toISOString();
  // Never move the cursor forward past the overlap window: late transcripts
  // for recordings made in the last few days must still be found.
  const overlapStart = now.getTime() - OVERLAP_DAYS * 86_400_000;
  const nextCursor = new Date(Math.min(new Date(nextFrom).getTime() - 86_400_000, overlapStart)).toISOString();

  const parts = [`Found ${listed.length} Pocket recording(s) since ${since.toISOString().slice(0, 10)}; imported ${created}.`];
  if (waiting > 0) parts.push(`${waiting} still transcribing in Pocket.`);
  if (remaining > 0) parts.push(`${remaining} more waiting. Sync again to continue.`);

  return { processed: batch.length, created, remaining, waiting, cursor: nextCursor, detail: parts.join(' ') };
}

/** Check a key before storing it: one cheap list call. */
export async function verifyPocketKey(apiKey: string): Promise<{ ownerEmail: string | null }> {
  const { ownerEmail } = await listPocketRecordings(apiKey, { limit: 1 });
  return { ownerEmail };
}
