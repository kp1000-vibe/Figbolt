'use client';

import * as React from 'react';
import { Button, Field, Input } from '@/components/ui/primitives';
import { Spinner } from '@/components/ui/feedback';
import { deleteMyAccountAction } from './actions';

export function DeleteAccount({ email }: { email: string }) {
  const [typed, setTyped] = React.useState('');
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [done, setDone] = React.useState<string | null>(null);

  const matches = typed.trim().toLowerCase() === email.trim().toLowerCase();

  const submit = async () => {
    setPending(true);
    setError(null);
    const result = await deleteMyAccountAction({ confirmEmail: typed });
    setPending(false);
    if (result.ok) setDone(result.message);
    else setError(result.message);
  };

  if (done) {
    return (
      <div role="status" className="space-y-3">
        <p className="text-sm text-text">{done}</p>
        <a href="/" className="inline-flex h-9 items-center rounded-[var(--radius-md)] border border-border px-3 text-sm text-text hover:bg-bg-muted">
          Go to the Figbolt website
        </a>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <Field label={`Type ${email} to confirm`}>
        <Input
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          autoComplete="off"
          inputMode="email"
          aria-describedby={error ? 'delete-account-error' : undefined}
        />
      </Field>
      {error && (
        <p id="delete-account-error" role="alert" className="text-xs text-danger-text">
          {error}
        </p>
      )}
      <Button variant="outlineDanger" onClick={submit} disabled={!matches || pending}>
        {pending && <Spinner className="size-3.5" />}
        {pending ? 'Deleting…' : 'Delete my account'}
      </Button>
    </div>
  );
}
