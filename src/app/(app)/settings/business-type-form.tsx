'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/primitives';
import { Spinner, useToast } from '@/components/ui/feedback';
import { BusinessPicker } from '@/components/crm/business-picker';
import { businessType } from '@/lib/business-types';
import { saveBusinessTypeAction } from './actions';

export function BusinessTypeForm({ initial, canEdit }: { initial: string | null; canEdit: boolean }) {
  const router = useRouter();
  const { toast } = useToast();
  const [value, setValue] = React.useState<string | null>(initial);
  const [switchStages, setSwitchStages] = React.useState(false);
  const [pending, setPending] = React.useState(false);

  const preview = businessType(value);
  const changed = value !== initial;

  const save = async () => {
    if (!value) return;
    setPending(true);
    const result = await saveBusinessTypeAction({ businessType: value, switchStages });
    setPending(false);
    toast({ tone: result.ok ? 'success' : 'error', title: result.ok ? 'Saved' : 'Could not save', description: result.ok ? result.message : result.error });
    if (result.ok) router.refresh();
  };

  if (!canEdit) {
    return <p className="text-sm text-text-muted">{businessType(initial).label}. An admin can change this.</p>;
  }

  return (
    <div className="space-y-4">
      <BusinessPicker value={value} onChange={setValue} />
      <p className="text-2xs text-text-muted text-pretty">
        Figbolt will say {preview.terms.accounts.toLowerCase()}, {preview.terms.deals.toLowerCase()} and{' '}
        {preview.terms.meetings.toLowerCase()}
        {preview.aiFocus ? ', and the AI will listen for what matters in this kind of work' : ''}.
      </p>
      <label className="flex min-h-11 cursor-pointer items-start gap-2.5 text-sm text-text">
        <input type="checkbox" className="mt-1" checked={switchStages} onChange={(e) => setSwitchStages(e.target.checked)} />
        <span>
          Also switch the pipeline to these stages: {preview.stages.map((s) => s.name).join(' → ')}
          <span className="block text-2xs text-text-subtle">Only while the pipeline is empty, so no open work loses its place.</span>
        </span>
      </label>
      <Button variant="primary" size="sm" onClick={save} disabled={pending || !value || (!changed && !switchStages)}>
        {pending && <Spinner className="size-3.5" />}
        Save
      </Button>
    </div>
  );
}
