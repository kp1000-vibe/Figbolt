/**
 * WebVTT transcripts, as Zoom and Teams produce them.
 *
 * Both are VTT, but they name the speaker differently:
 *
 *   Zoom   00:00:02.110 --> 00:00:05.940
 *          Dana Lee: Thanks for making time.
 *
 *   Teams  00:00:02.110 --> 00:00:05.940
 *          <v Dana Lee>Thanks for making time.</v>
 *
 * Consecutive cues from the same speaker are merged, because both split a
 * single turn into many short captions and the transcript reads (and
 * extracts) better as turns.
 */

export type VttSegment = { speaker?: string; text: string; startSeconds: number };

const TIME = /^(?:(\d+):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?$/;

function seconds(stamp: string): number {
  const m = stamp.trim().match(TIME);
  if (!m) return 0;
  const [, h, min, s, frac] = m;
  return Number(h ?? 0) * 3600 + Number(min) * 60 + Number(s) + (frac ? Number(`0.${frac}`) : 0);
}

/** Strip tags other than the voice span, and decode the few entities VTT allows. */
function clean(text: string): string {
  return text
    .replace(/<\/?(?:c|i|b|u|lang|ruby|rt)(?:\.[^>\s]*)?(?:\s[^>]*)?>/g, '')
    .replace(/<\d{1,2}:\d{2}[^>]*>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function speakerAndText(lines: string[]): { speaker?: string; text: string } {
  const joined = lines.join(' ');
  const voice = joined.match(/^<v(?:\.[^\s>]+)?\s+([^>]+)>([\s\S]*?)(?:<\/v>)?$/);
  if (voice) return { speaker: voice[1]!.trim(), text: clean(voice[2]!) };

  const text = clean(joined);
  const named = text.match(/^([^:]{1,80}):\s+(.+)$/);
  // "Note: ..." style text would also match; a name is short and has no digits-only form.
  if (named && !/^\d+$/.test(named[1]!.trim())) {
    return { speaker: named[1]!.trim(), text: named[2]!.trim() };
  }
  return { text };
}

export function parseVtt(vtt: string): VttSegment[] {
  const blocks = vtt.replace(/\r\n?/g, '\n').split(/\n{2,}/);
  const out: VttSegment[] = [];

  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    const at = lines.findIndex((l) => l.includes('-->'));
    if (at < 0) continue;
    const start = seconds(lines[at]!.split('-->')[0]!);
    const body = lines.slice(at + 1);
    if (body.length === 0) continue;

    const { speaker, text } = speakerAndText(body);
    if (!text) continue;

    const last = out[out.length - 1];
    if (last && last.speaker === speaker) {
      last.text = `${last.text} ${text}`.slice(0, 20_000);
    } else {
      out.push({ ...(speaker ? { speaker: speaker.slice(0, 120) } : {}), text: text.slice(0, 20_000), startSeconds: Math.round(start) });
    }
  }
  return out;
}
