'use client';

import * as React from 'react';
import { BUSINESS_TYPES } from '@/lib/business-types';
import { cn } from '@/lib/utils';

/**
 * "What kind of business is it?": one tap, grouped so a plumber finds
 * plumbing among the trades without reading the whole list. A radio group
 * underneath, so it works with a keyboard and a screen reader.
 */
export function BusinessPicker({
  value,
  onChange,
  name = 'businessType',
}: {
  value: string | null;
  onChange: (key: string) => void;
  name?: string;
}) {
  const groups = [...new Set(BUSINESS_TYPES.map((b) => b.group))];
  return (
    <div className="space-y-4">
      {groups.map((group) => (
        <fieldset key={group}>
          <legend className="mb-2 text-2xs font-medium text-text-subtle">{group}</legend>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {BUSINESS_TYPES.filter((b) => b.group === group).map((b) => {
              const checked = value === b.key;
              return (
                <label
                  key={b.key}
                  className={cn(
                    'flex min-h-11 cursor-pointer items-start gap-2.5 rounded-[var(--radius-md)] border px-3 py-2.5 transition-colors',
                    checked ? 'border-accent bg-accent-subtle' : 'border-border hover:bg-bg-muted',
                  )}
                >
                  <input
                    type="radio"
                    name={name}
                    value={b.key}
                    checked={checked}
                    onChange={() => onChange(b.key)}
                    className="mt-1"
                  />
                  <span className="min-w-0">
                    <span className="block text-sm font-medium text-text">{b.label}</span>
                    <span className="block text-2xs text-text-muted text-pretty">{b.blurb}</span>
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>
      ))}
    </div>
  );
}
