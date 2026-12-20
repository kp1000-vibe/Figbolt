'use client';

import { shellBusiness } from '@/lib/business-shell';
import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { CustomerSuggestion } from '@/db/schema';
import { Badge, Button, Card, CardBody, Input, Select } from '@/components/ui/primitives';
import { Spinner, useToast } from '@/components/ui/feedback';
import {
  createMeetingCustomerAction,
  dismissMeetingCustomerAction,
  linkMeetingCustomerAction,
  type ActionState,
} from '../actions';

/**
 * "Who was this with?" for a recording that arrived without a guest list.
 *
 * Figbolt's reading of the conversation is a suggestion: the person confirms
 * it, edits it, or picks an existing customer. Creating records happens only
 * on that tap.
 */
export function CustomerPanel({
  meetingId,
  suggestion,
  account,
  choices,
}: {
  meetingId: string;
  suggestion: CustomerSuggestion | null;
  account: { id: string; name: string } | null;
  choices: { id: string; name: string }[];
}) {
  const [changing, setChanging] = React.useState(false);

  if (account) {
    if (suggestion?.status !== 'linked_auto' && !changing) return null;
    return (
      <Card className="mt-5">
        <CardBody className="pt-4">
          {!changing ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-text-muted">
              <Badge tone="accent">Filed automatically</Badge>
              <span className="min-w-0 flex-1 text-pretty">
                Filed under{' '}
                <Link href={`/accounts/${account.id}`} className="font-medium text-text hover:text-accent-text">
                  {account.name}
                </Link>{' '}
                {reason(suggestion)}
              </span>
              <Button size="sm" variant="ghost" onClick={() => setChanging(true)}>
                Change
              </Button>
            </div>
          ) : (
            <PickExisting meetingId={meetingId} choices={choices.filter((c) => c.id !== account.id)} onCancel={() => setChanging(false)} />
          )}
        </CardBody>
      </Card>
    );
  }

  if (suggestion?.status === 'dismissed') return null;
  return <WhoWasThis meetingId={meetingId} suggestion={suggestion} choices={choices} />;
}

function reason(s: CustomerSuggestion | null): string {
  if (!s) return '';
  if (s.matchedBy === 'email') return 'because an email address said in the conversation belongs to one of its contacts.';
  if (s.matchedBy === 'domain') return `because the conversation mentioned ${s.companyDomain}.`;
  if (s.matchedBy === 'name') return `because they said they were from ${s.companyName}.`;
  return '';
}

function useRun() {
  const router = useRouter();
  const { toast } = useToast();
  const [pending, setPending] = React.useState<string | null>(null);
  const run = async (key: string, action: () => Promise<ActionState>) => {
    setPending(key);
    const result = await action();
    setPending(null);
    toast(
      result.ok
        ? { title: 'Done', description: result.message, tone: 'success' }
        : { title: 'Could not do that', description: result.message, tone: 'error' },
    );
    if (result.ok) router.refresh();
    return result.ok;
  };
  return { pending, run };
}

function WhoWasThis({
  meetingId,
  suggestion,
  choices,
}: {
  meetingId: string;
  suggestion: CustomerSuggestion | null;
  choices: { id: string; name: string }[];
}) {
  const { pending, run } = useRun();
  const [company, setCompany] = React.useState(suggestion?.companyName ?? '');
  const [people, setPeople] = React.useState(
    (suggestion?.people ?? []).map((p) => ({ ...p, keep: true })),
  );
  const [dealOn, setDealOn] = React.useState(Boolean(suggestion?.dealValue));
  const [dealName, setDealName] = React.useState(suggestion?.dealName ?? (suggestion?.companyName ? `${suggestion.companyName} ${shellBusiness().terms.deal.toLowerCase()}` : ''));
  const [dealValue, setDealValue] = React.useState(suggestion?.dealValue ? String(suggestion.dealValue) : '');

  const hinted = suggestion?.matchedAccountId && suggestion.matchedBy === 'contact_name';

  const create = (e: React.FormEvent) => {
    e.preventDefault();
    void run('create', () =>
      createMeetingCustomerAction({
        meetingId,
        companyName: company,
        ...(suggestion?.companyDomain ? { companyDomain: suggestion.companyDomain } : {}),
        people: people
          .filter((p) => p.keep && p.name.trim())
          .map((p) => ({ name: p.name, ...(p.title ? { title: p.title } : {}), ...(p.email ? { email: p.email } : {}) })),
        deal: dealOn && dealName.trim().length >= 2 ? { name: dealName, value: Number(dealValue.replace(/[^0-9.]/g, '')) || 0 } : null,
      }),
    );
  };

  return (
    <Card className="mt-5 border-accent-border">
      <CardBody className="pt-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-text">Who was this conversation with?</p>
            <p className="mt-0.5 text-2xs text-text-muted text-pretty">
              {suggestion?.companyName || suggestion?.people.length
                ? `Figbolt read this from the conversation. Check it, then file it so the notes, follow-ups and ${shellBusiness().terms.deal.toLowerCase()} land on the right customer.`
                : 'Figbolt could not tell from the conversation. Pick the customer, or add a new one.'}
            </p>
          </div>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void run('dismiss', () => dismissMeetingCustomerAction(meetingId))}
            disabled={pending !== null}
          >
            Not a customer
          </Button>
        </div>

        {hinted && (
          <div className="mt-3 flex flex-wrap items-center gap-2 rounded-[var(--radius-md)] bg-accent-subtle px-3 py-2 text-xs text-text">
            <span className="min-w-0 flex-1">
              Looks like <strong>{suggestion!.matchedAccountName}</strong>: someone in the conversation is already a contact there.
            </span>
            <Button
              size="sm"
              onClick={() => void run('hint', () => linkMeetingCustomerAction(meetingId, suggestion!.matchedAccountId!))}
              disabled={pending !== null}
            >
              {pending === 'hint' && <Spinner className="size-3" />}
              Yes, file it there
            </Button>
          </div>
        )}

        <form onSubmit={create} className="mt-4 space-y-3">
          <div>
            <label className="text-2xs font-medium text-text-muted" htmlFor={`company-${meetingId}`}>
              New customer
            </label>
            <Input
              id={`company-${meetingId}`}
              value={company}
              onChange={(e) => setCompany(e.target.value)}
              placeholder={shellBusiness().terms.account === 'Customer' ? 'Customer name' : 'Company name'}
              className="mt-1"
            />
          </div>

          {people.length > 0 && (
            <fieldset>
              <legend className="text-2xs font-medium text-text-muted">People to add as contacts</legend>
              <ul className="mt-1 space-y-1">
                {people.map((p, i) => (
                  <li key={`${p.name}-${i}`} className="flex items-center gap-2 text-xs text-text">
                    <input
                      type="checkbox"
                      checked={p.keep}
                      onChange={(e) => setPeople((all) => all.map((x, j) => (j === i ? { ...x, keep: e.target.checked } : x)))}
                      className="size-4 accent-[var(--accent)]"
                      aria-label={`Add ${p.name}`}
                    />
                    <span className="font-medium">{p.name}</span>
                    {p.title && <span className="text-text-muted">{p.title}</span>}
                    {p.email && <span className="text-text-subtle">{p.email}</span>}
                  </li>
                ))}
              </ul>
            </fieldset>
          )}

          <div className="space-y-2">
            <label className="flex items-center gap-2 text-xs text-text">
              <input
                type="checkbox"
                checked={dealOn}
                onChange={(e) => setDealOn(e.target.checked)}
                className="size-4 accent-[var(--accent)]"
              />
              Also create a deal
            </label>
            {dealOn && (
              <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_9rem]">
                <Input value={dealName} onChange={(e) => setDealName(e.target.value)} placeholder={`${shellBusiness().terms.deal} name`} aria-label={`${shellBusiness().terms.deal} name`} />
                <Input
                  value={dealValue}
                  onChange={(e) => setDealValue(e.target.value)}
                  inputMode="decimal"
                  placeholder="Value ($)"
                  aria-label={`${shellBusiness().terms.deal} value in dollars`}
                />
              </div>
            )}
          </div>

          <Button type="submit" disabled={pending !== null || company.trim().length < 2}>
            {pending === 'create' && <Spinner className="size-3" />}
            {company.trim() ? `Create ${company.trim()} and file` : 'Create and file'}
          </Button>
        </form>

        {choices.length > 0 && (
          <div className="mt-5 border-t border-border pt-4">
            <PickExisting meetingId={meetingId} choices={choices} />
          </div>
        )}
      </CardBody>
    </Card>
  );
}

function PickExisting({
  meetingId,
  choices,
  onCancel,
}: {
  meetingId: string;
  choices: { id: string; name: string }[];
  onCancel?: () => void;
}) {
  const { pending, run } = useRun();
  const [accountId, setAccountId] = React.useState('');
  return (
    <div>
      <label className="text-2xs font-medium text-text-muted" htmlFor={`existing-${meetingId}`}>
        Or file it under an existing customer
      </label>
      <div className="mt-1 flex flex-wrap gap-2">
        <Select
          id={`existing-${meetingId}`}
          value={accountId}
          onChange={(e) => setAccountId(e.target.value)}
          className="min-w-0 flex-1"
        >
          <option value="">Choose a customer…</option>
          {choices.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
        <Button
          variant="secondary"
          onClick={() => void run('link', () => linkMeetingCustomerAction(meetingId, accountId))}
          disabled={!accountId || pending !== null}
        >
          {pending === 'link' && <Spinner className="size-3" />}
          File it
        </Button>
        {onCancel && (
          <Button variant="ghost" onClick={onCancel} disabled={pending !== null}>
            Cancel
          </Button>
        )}
      </div>
    </div>
  );
}
