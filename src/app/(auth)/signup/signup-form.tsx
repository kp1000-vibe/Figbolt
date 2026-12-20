'use client';

import { useActionState, useState } from 'react';
import { Button, Field, Input, Select } from '@/components/ui/primitives';
import { BUSINESS_TYPES } from '@/lib/business-types';
import { signup, type AuthState } from '../login/actions';

const GROUPS = [...new Set(BUSINESS_TYPES.map((b) => b.group))];

export function SignupForm() {
  const [state, action, pending] = useActionState<AuthState, FormData>(signup, {});
  // Kept in state: React clears a form's fields once its action returns, so a
  // rejected password would otherwise empty everything else too.
  const [values, setValues] = useState({ name: '', businessName: '', businessType: '', email: '' });
  const bind = (key: keyof typeof values) => ({
    name: key,
    value: values[key],
    onChange: (e: { target: { value: string } }) => setValues((v) => ({ ...v, [key]: e.target.value })),
  });
  const chosen = BUSINESS_TYPES.find((b) => b.key === values.businessType);

  return (
    <form action={action} className="mt-7 space-y-4">
      <Field label="Your name" error={state.fieldErrors?.['name']?.[0]}>
        <Input {...bind('name')} autoComplete="name" required autoFocus placeholder="Alex Rivera" />
      </Field>

      <Field label="Business name" error={state.fieldErrors?.['businessName']?.[0]}>
        <Input {...bind('businessName')} autoComplete="organization" required minLength={2} maxLength={120} placeholder="Rivera Heating & Air" />
      </Field>

      <Field
        label="Type of business"
        hint={
          chosen && chosen.group !== 'Other'
            ? `Set up for you: ${chosen.terms.accounts.toLowerCase()}, ${chosen.terms.deals.toLowerCase()} and ${chosen.terms.meetings.toLowerCase()}, with matching stages.`
            : 'Figbolt sets itself up to match. You can change it later.'
        }
        error={state.fieldErrors?.['businessType']?.[0]}
      >
        <Select {...bind('businessType')} required>
          <option value="" disabled>
            Choose one
          </option>
          {GROUPS.map((group) => (
            <optgroup key={group} label={group}>
              {BUSINESS_TYPES.filter((b) => b.group === group).map((b) => (
                <option key={b.key} value={b.key}>
                  {b.label}
                </option>
              ))}
            </optgroup>
          ))}
        </Select>
      </Field>

      <Field label="Work email" error={state.fieldErrors?.['email']?.[0]}>
        <Input
          {...bind('email')}
          type="email"
          autoComplete="username"
          required
          placeholder="you@company.com"
        />
      </Field>

      <Field
        label="Password"
        hint="At least 10 characters. Length matters more than symbols."
        error={state.fieldErrors?.['password']?.[0]}
      >
        <Input
          name="password"
          type="password"
          autoComplete="new-password"
          required
          minLength={10}
          placeholder="••••••••••"
        />
      </Field>

      {state.error && (
        <p
          role="alert"
          className="rounded-[var(--radius-md)] border border-danger/30 bg-danger-subtle px-3 py-2 text-xs text-danger-text"
        >
          {state.error}
        </p>
      )}

      <Button type="submit" variant="primary" size="lg" className="w-full" disabled={pending}>
        {pending ? 'Creating…' : 'Create my account'}
      </Button>
    </form>
  );
}
