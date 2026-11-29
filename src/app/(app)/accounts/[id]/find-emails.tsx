'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button, Field, Input } from '@/components/ui/primitives';
import { Modal, Spinner, useToast } from '@/components/ui/feedback';
import { Mail } from '@/components/layout/icons';
import { findAccountEmailsAction } from './actions';

/**
 * Search your own Gmail or Outlook for this customer's emails.
 *
 * The search only reads. Whatever it finds is listed on the account as
 * proposed changes, each with Approve, Edit and Discard.
 */
export function FindEmailsButton({
  accountId,
  accountName,
  mailbox,
}: {
  accountId: string;
  accountName: string;
  /** The signed-in person's connected mailbox, or null when there is none. */
  mailbox: { provider: 'gmail' | 'outlook_mail'; label: string | null; mode: 'live' | 'demo' } | null;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const [open, setOpen] = React.useState(false);
  const [keywords, setKeywords] = React.useState('');
  const [pending, setPending] = React.useState(false);

  const search = async () => {
    setPending(true);
    const result = await findAccountEmailsAction(accountId, keywords);
    setPending(false);
    toast({
      tone: result.ok ? 'success' : 'error',
      title: result.ok ? 'Mailbox searched' : 'Could not search',
      description: result.message,
    });
    if (result.ok) {
      setOpen(false);
      router.refresh();
    }
  };

  const name = mailbox ? (mailbox.provider === 'gmail' ? 'Gmail' : 'Outlook') : null;

  return (
    <>
      <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
        <Mail />
        Find emails
      </Button>

      {open && (
        <Modal
          open
          onClose={() => setOpen(false)}
          title={`Find emails with ${accountName}`}
          description={
            mailbox
              ? `Searches ${mailbox.label ?? `your ${name}`} for messages to and from this customer's people. Nothing is added to the account until you approve it.`
              : 'Connect your mailbox first. Figbolt only reads it, and only searches it when you ask.'
          }
          footer={
            mailbox ? (
              <>
                <Button variant="ghost" size="sm" onClick={() => setOpen(false)} disabled={pending}>
                  Cancel
                </Button>
                <Button variant="primary" size="sm" onClick={search} disabled={pending}>
                  {pending && <Spinner className="size-3" />}
                  {pending ? 'Searching…' : `Search ${name}`}
                </Button>
              </>
            ) : (
              <>
                <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
                  Close
                </Button>
                <Link
                  href="/integrations"
                  className="inline-flex h-8 items-center rounded-[var(--radius-sm)] bg-accent px-3 text-xs font-medium text-white hover:opacity-90"
                >
                  Connect Gmail or Outlook
                </Link>
              </>
            )
          }
        >
          {mailbox && (
            <div className="space-y-3">
              <Field label="Only about (optional)" hint="A few words to narrow it down, such as renewal or invoice.">
                <Input
                  value={keywords}
                  onChange={(e) => setKeywords(e.target.value)}
                  maxLength={120}
                  placeholder="renewal"
                  onKeyDown={(e) => e.key === 'Enter' && !pending && void search()}
                />
              </Field>
              {mailbox.mode === 'demo' && (
                <p className="rounded-[var(--radius-sm)] border border-border bg-bg-subtle px-3 py-2 text-2xs text-text-muted text-pretty">
                  This is a demo mailbox, so the search returns sample emails. Connect a real
                  mailbox in Integrations to search your own.
                </p>
              )}
            </div>
          )}
        </Modal>
      )}
    </>
  );
}
