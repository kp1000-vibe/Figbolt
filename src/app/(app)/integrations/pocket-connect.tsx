'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Button, Field, Input } from '@/components/ui/primitives';
import { Modal, Spinner, useToast } from '@/components/ui/feedback';
import { connectPocketAction, createPocketWebhookLinkAction } from './actions';

/**
 * Connect Pocket with the person's own Pocket API key.
 *
 * The key is enough on its own: Figbolt pulls the last 30 days of recordings
 * now and new ones every day. The webhook below is the optional fast lane, so
 * a recording lands in Figbolt the moment Pocket finishes transcribing it.
 */
export function PocketConnectModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const { toast } = useToast();
  const [apiKey, setApiKey] = React.useState('');
  const [secret, setSecret] = React.useState('');
  const [webhookUrl, setWebhookUrl] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState<'connect' | 'link' | null>(null);
  const [copied, setCopied] = React.useState(false);

  const connect = async (e: React.FormEvent) => {
    e.preventDefault();
    setPending('connect');
    setError(null);
    const result = await connectPocketAction({ apiKey, ...(secret.trim() ? { webhookSecret: secret } : {}) });
    setPending(null);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    toast({ title: 'Pocket connected', description: result.message, tone: 'success' });
    setApiKey('');
    setSecret('');
    onClose();
    router.refresh();
  };

  const makeLink = async () => {
    setPending('link');
    const result = await createPocketWebhookLinkAction();
    setPending(null);
    if (!result.ok) {
      toast({ title: 'Could not create the webhook link', description: result.error, tone: 'error' });
      return;
    }
    setWebhookUrl(result.data?.url ?? null);
  };

  const copy = async () => {
    if (!webhookUrl) return;
    try {
      await navigator.clipboard.writeText(webhookUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked: the field stays selectable to copy by hand.
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Connect Pocket"
      description="Every conversation your Pocket records becomes a meeting in Figbolt, with the customer, notes, follow-ups and deal filled in for you."
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={pending !== null}>
            Cancel
          </Button>
          <Button type="submit" form="pocket-connect" disabled={pending !== null || apiKey.trim().length < 10}>
            {pending === 'connect' && <Spinner className="size-3" />}
            Connect Pocket
          </Button>
        </>
      }
    >
      <form id="pocket-connect" onSubmit={connect} className="space-y-5">
        <Field
          label="Pocket API key"
          hint="Create an API key in Pocket (it starts with pk_). Figbolt stores it encrypted and uses it only to read your recordings."
          error={error ?? undefined}
        >
          <Input
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder="pk_…"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            required
          />
        </Field>

        <div className="rounded-[var(--radius-md)] border border-border bg-bg-subtle p-3.5">
          <p className="text-xs font-medium text-text">Instant import (optional)</p>
          <p className="mt-1 text-2xs leading-relaxed text-text-muted text-pretty">
            Without this, Figbolt checks Pocket for new recordings once a day, and you can tap Sync any time. With it,
            each recording arrives as soon as Pocket has transcribed it.
          </p>
          <ol className="mt-2.5 list-decimal space-y-1.5 pl-4 text-2xs leading-relaxed text-text-muted">
            <li>
              Create your webhook link:{' '}
              {!webhookUrl && (
                <Button type="button" size="sm" variant="secondary" onClick={makeLink} disabled={pending !== null}>
                  {pending === 'link' && <Spinner className="size-3" />}
                  Create link
                </Button>
              )}
            </li>
            {webhookUrl && (
              <li className="list-none -ml-4">
                <div className="flex gap-2">
                  <Input readOnly value={webhookUrl} onFocus={(e) => e.currentTarget.select()} className="font-mono text-2xs" />
                  <Button type="button" size="sm" variant="secondary" onClick={copy}>
                    {copied ? 'Copied' : 'Copy'}
                  </Button>
                </div>
                <p className="mt-1 text-2xs text-warning-text">Shown once. It works like a password, so keep it private.</p>
              </li>
            )}
            <li>In Pocket, add a webhook with this link for the event transcription.completed.</li>
            <li>Pocket shows a signing secret once. Paste it here:</li>
          </ol>
          <Input
            className="mt-2"
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder="Signing secret (optional)"
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
          />
        </div>
      </form>
    </Modal>
  );
}
