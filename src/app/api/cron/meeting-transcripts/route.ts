import { and, inArray, isNotNull } from 'drizzle-orm';
import { getDb } from '@/db/client';
import { integrations } from '@/db/schema';
import { env } from '@/lib/env';
import { safeEqual } from '@/lib/security/crypto';
import { systemCtx } from '@/server/context';
import { runSync } from '@/server/integrations/manage';
import { workspaceLocked } from '@/server/billing';
import { importRecentPlatformTranscripts } from '@/server/meetings/platforms';

/**
 * Scheduled: pull new Pocket recordings for every connected Pocket, then fetch
 * Zoom, Google Meet and Teams transcripts for calls that ended without one.
 * Pocket's webhook imports recordings as they finish; this catches anything a
 * webhook missed, and is the only import for someone who never set one up.
 *
 * Vercel Cron calls this with `Authorization: Bearer $CRON_SECRET`. Without
 * the secret configured it refuses to run rather than run for anyone.
 */
export const maxDuration = 300;

export async function GET(request: Request) {
  const secret = env.CRON_SECRET;
  if (!secret) return Response.json({ ok: false, error: 'CRON_SECRET is not set.' }, { status: 503 });
  const given = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? '';
  if (!safeEqual(given, secret)) return Response.json({ ok: false }, { status: 401 });

  const db = await getDb();
  const rows = await db
    .selectDistinct({ workspaceId: integrations.workspaceId })
    .from(integrations)
    .where(
      and(
        inArray(integrations.provider, ['zoom', 'google_meet', 'ms_teams']),
        inArray(integrations.status, ['connected', 'syncing']),
        isNotNull(integrations.encryptedTokens),
      ),
    );

  // Pocket recordings and Instagram DMs: one sync per person's connection,
  // acting as that person so the conversations are attributed to them.
  const pockets = await db
    .select({ workspaceId: integrations.workspaceId, userId: integrations.userId, provider: integrations.provider })
    .from(integrations)
    .where(
      and(
        inArray(integrations.provider, ['pocket', 'instagram']),
        inArray(integrations.status, ['connected', 'error']),
        isNotNull(integrations.encryptedTokens),
      ),
    );
  let pocketCreated = 0;
  for (const p of pockets) {
    try {
      if (await workspaceLocked(db, p.workspaceId)) continue;
      const label = p.provider === 'instagram' ? 'Instagram sync' : 'Pocket sync';
      const ctx = { ...(await systemCtx(p.workspaceId, label)), userId: p.userId };
      const r = await runSync(ctx, p.provider);
      pocketCreated += r.created;
    } catch (err) {
      console.error(`[cron] ${p.provider} sync failed for ${p.workspaceId}:`, (err as Error).message);
    }
  }

  let checked = 0;
  let imported = 0;
  for (const { workspaceId } of rows) {
    try {
      if (await workspaceLocked(db, workspaceId)) continue;
      const ctx = await systemCtx(workspaceId, 'Meeting transcript import');
      const r = await importRecentPlatformTranscripts(ctx);
      checked += r.checked;
      imported += r.imported;
    } catch (err) {
      console.error(`[cron] transcripts failed for ${workspaceId}:`, (err as Error).message);
    }
  }
  return Response.json({ ok: true, pocketConnections: pockets.length, pocketImported: pocketCreated, workspaces: rows.length, checked, imported });
}
