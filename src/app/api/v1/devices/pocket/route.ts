import { NextResponse } from 'next/server';
import { env } from '@/lib/env';
import { authenticateDevice } from '@/server/api/device-auth';
import { checkRateLimit } from '@/server/rate-limit';
import { webhookSecrets } from '@/server/integrations/manage';
import { ValidationError } from '@/server/context';
import { intakeTranscript, notetakerPayloadSchema } from '@/server/meetings/intake';
import { pocketToNotetaker, verifyPocketSignature, type PocketEvent } from '@/server/meetings/devices/pocket';

/**
 * Pocket recorder webhook. In Pocket, add a webhook for transcription.completed
 * pointing at
 *
 *   https://figbolt.com/api/v1/devices/pocket?key=<API key>
 *
 * When the webhook's signing secret was saved on connect (or the global
 * POCKET_WEBHOOK_SECRET is set), each delivery must also carry a valid
 * X-HeyPocket-Signature no more than five minutes old.
 */
export async function POST(request: Request) {
  const raw = await request.text();

  const auth = await authenticateDevice(request);
  if ('failure' in auth) {
    return NextResponse.json({ error: auth.failure.error }, { status: auth.failure.status });
  }
  const { ctx } = auth;

  // Each Pocket webhook has its own signing secret, saved when the person
  // connected Pocket. Once any is saved for this workspace (or the global
  // POCKET_WEBHOOK_SECRET is set), unsigned or stale deliveries are refused.
  const secrets = [...(await webhookSecrets(ctx, 'pocket')), ...(env.POCKET_WEBHOOK_SECRET ? [env.POCKET_WEBHOOK_SECRET] : [])];
  if (secrets.length > 0) {
    const timestamp = request.headers.get('x-heypocket-timestamp');
    const signature = request.headers.get('x-heypocket-signature');
    if (!secrets.some((secret) => verifyPocketSignature(secret, raw, timestamp, signature))) {
      return NextResponse.json({ error: 'Invalid or stale signature.' }, { status: 401 });
    }
  }

  const limit = await checkRateLimit(`pocket:${ctx.workspaceId}`, 300, 3600);
  if (!limit.allowed) return NextResponse.json({ error: 'Too many recordings this hour.' }, { status: 429 });

  let event: PocketEvent | null = null;
  try {
    event = JSON.parse(raw) as PocketEvent;
  } catch {
    return NextResponse.json({ error: 'Body must be JSON.' }, { status: 400 });
  }

  const mapped = pocketToNotetaker(event);
  if (!mapped) {
    // Other events (summary.completed, recording.created...) carry nothing to store.
    return NextResponse.json({ stored: false, detail: 'Event acknowledged; nothing to store.' });
  }

  const parsed = notetakerPayloadSchema.safeParse(mapped);
  if (!parsed.success) return NextResponse.json({ error: 'Could not read that recording.' }, { status: 422 });

  try {
    const result = await intakeTranscript(ctx, parsed.data);
    return NextResponse.json(
      { stored: !result.duplicate, meetingId: result.meetingId, matchedBy: result.matchedBy },
      { status: result.duplicate ? 200 : 201 },
    );
  } catch (err) {
    if (err instanceof ValidationError) return NextResponse.json({ error: err.message }, { status: 400 });
    console.error('[pocket] intake failed:', err);
    return NextResponse.json({ error: 'Could not store that recording.' }, { status: 500 });
  }
}
