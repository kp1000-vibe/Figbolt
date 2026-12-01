import { requireCtx } from '@/server/context';
import { PageShell } from '@/components/layout/app-shell';
import { PageHeader } from '@/components/ui/primitives';
import { VoiceMemoButton } from '@/components/crm/voice-memo';
import { accountChoices } from '@/server/meetings/customer';
import { transcriptionAvailable } from '@/server/meetings/transcribe';

export const metadata = { title: 'Add to Figbolt' };

/**
 * Where things shared into Figbolt land: text shared from another app on the
 * phone (Android "Share", or an installed web app's share target), and the
 * "Voice memo" home-screen shortcut.
 *
 * Nothing is saved on arrival. The shared text opens in the memo editor for
 * the person to read, trim and file under a customer; saving it goes down the
 * same path as a voice memo, so the account is updated and any changes wait
 * for approval. The shared text is untrusted content like any other.
 */
export default async function SharePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const params = await searchParams;
  const ctx = await requireCtx();
  const accounts = await accountChoices(ctx);

  const clip = (v: string | undefined, max: number) => (v ?? '').replace(/\r/g, '').trim().slice(0, max);
  const shared = [clip(params['title'], 300), clip(params['text'], 4000), clip(params['url'], 500)]
    .filter(Boolean)
    // A link shared with its own title often repeats it in the text.
    .filter((part, i, all) => all.indexOf(part) === i)
    .join('\n\n');

  return (
    <PageShell>
      <PageHeader
        title="Add to Figbolt"
        description={
          shared
            ? 'Check what was shared, pick the customer it is about, and save. Figbolt updates the account from it.'
            : 'Record a voice memo or type a note. Figbolt files it under the right customer and updates the account.'
        }
      />
      <div className="mt-6">
        <VoiceMemoButton
          variant="primary"
          label={shared ? 'Review and save' : 'Record a voice memo'}
          accounts={accounts}
          canTranscribeAudio={transcriptionAvailable()}
          initialText={shared || undefined}
          defaultOpen
        />
      </div>
    </PageShell>
  );
}
