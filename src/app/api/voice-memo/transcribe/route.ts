import { NextResponse } from 'next/server';
import { requireCtx, ValidationError } from '@/server/context';
import { UnauthenticatedError } from '@/lib/auth/session';
import { can } from '@/lib/security/permissions';
import { checkRateLimit } from '@/server/rate-limit';
import { transcribeAudioClip, transcriptionAvailable } from '@/server/meetings/transcribe';

/**
 * Words from a voice memo recorded in the browser.
 *
 * Used where the browser cannot turn speech into text itself (the Android
 * app, Firefox). The clip goes straight to the workspace's transcription
 * provider and only the text comes back: the audio is not stored.
 *
 * Nothing is written here. The person reads and corrects the text first, and
 * saving it is a separate, permission-checked action.
 */

export const maxDuration = 300;

/** Under the platform's request-body ceiling; about 20 minutes of speech. */
const MAX_BYTES = 4_300_000;

export async function POST(request: Request) {
  let ctx: Awaited<ReturnType<typeof requireCtx>>;
  try {
    ctx = await requireCtx();
  } catch (err) {
    if (err instanceof UnauthenticatedError) {
      return NextResponse.json({ error: 'Not signed in.' }, { status: 401 });
    }
    throw err;
  }

  // A signed-in browser only ever posts here from our own pages.
  const origin = request.headers.get('origin');
  if (origin && new URL(origin).host !== new URL(request.url).host) {
    return NextResponse.json({ error: 'Cross-site request refused.' }, { status: 403 });
  }

  if (!can(ctx.role, 'record:create')) {
    return NextResponse.json({ error: 'You do not have permission to add recordings.' }, { status: 403 });
  }
  if (!transcriptionAvailable()) {
    return NextResponse.json(
      { error: 'Transcription is not set up on this workspace. Type the memo instead.' },
      { status: 503 },
    );
  }

  const limit = await checkRateLimit(`voice-memo:${ctx.workspaceId}:${ctx.userId}`, 30, 3600);
  if (!limit.allowed) {
    return NextResponse.json({ error: 'Too many recordings this hour. Try again later.' }, { status: 429 });
  }

  const type = (request.headers.get('content-type') ?? '').toLowerCase();
  if (!/^(audio\/|video\/(webm|mp4))/.test(type)) {
    return NextResponse.json({ error: 'That is not an audio recording.' }, { status: 415 });
  }
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BYTES) {
    return NextResponse.json({ error: 'That recording is too long. Keep a memo under 15 minutes.' }, { status: 413 });
  }

  const audio = await request.blob();
  if (audio.size === 0) return NextResponse.json({ error: 'The recording was empty.' }, { status: 400 });
  if (audio.size > MAX_BYTES) {
    return NextResponse.json({ error: 'That recording is too long. Keep a memo under 15 minutes.' }, { status: 413 });
  }

  try {
    const result = await transcribeAudioClip(new Blob([await audio.arrayBuffer()], { type: type.split(';')[0] }));
    if (!result.text) {
      return NextResponse.json({ error: 'No speech could be heard in that recording.' }, { status: 422 });
    }
    return NextResponse.json({ text: result.text, durationSeconds: result.durationSeconds });
  } catch (err) {
    if (err instanceof ValidationError) return NextResponse.json({ error: err.message }, { status: 503 });
    console.error('[voice-memo] transcription failed:', (err as Error).message);
    return NextResponse.json({ error: 'Could not transcribe that recording.' }, { status: 502 });
  }
}
