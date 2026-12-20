'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Badge, Button, Card, CardBody, CardHeader, CardTitle, Field, Input, Select } from '@/components/ui/primitives';
import { Modal, Spinner, useToast } from '@/components/ui/feedback';
import { HANDLED, TRADE_FACTS, type TradeFactKey } from '@/lib/trade';
import { savePropertyAction } from './actions';

type Row = { value: string; quote: string | null; manual: boolean };

const ORDER = ['property_address', 'equipment', 'equipment_year', 'maintenance_plan', 'access_notes'] as const;
const PLACEHOLDER: Record<(typeof ORDER)[number], string> = {
  property_address: '18 Maple Street',
  equipment: 'Trane furnace, water heater',
  equipment_year: '2009',
  maintenance_plan: '',
  access_notes: 'Dog in the yard, park on the street',
};

/**
 * The property and its equipment: what a technician wants before knocking.
 * Filled in from conversations, with the sentence each detail came from, and
 * editable by hand.
 */
export function PropertyCard({ accountId, rows }: { accountId: string; rows: Partial<Record<TradeFactKey, Row>> }) {
  const router = useRouter();
  const { toast } = useToast();
  const [editing, setEditing] = React.useState(false);
  const [pending, setPending] = React.useState(false);
  const [values, setValues] = React.useState<Record<string, string>>({});

  const urgent = rows.urgent_issue && rows.urgent_issue.value !== HANDLED ? rows.urgent_issue : null;
  const year = Number(rows.equipment_year?.value);
  const age = Number.isFinite(year) && year > 1900 ? new Date().getFullYear() - year : null;

  const save = async (next: Record<string, string>) => {
    setPending(true);
    const result = await savePropertyAction(accountId, next);
    setPending(false);
    toast({ tone: result.ok ? 'success' : 'error', title: result.message });
    if (result.ok) {
      setEditing(false);
      router.refresh();
    }
  };

  const open = () => {
    setValues(Object.fromEntries(ORDER.map((k) => [k, rows[k]?.value ?? ''])));
    setEditing(true);
  };

  return (
    <Card className={urgent ? 'border-danger/40' : undefined}>
      <CardHeader>
        <CardTitle>Property and equipment</CardTitle>
        <Button variant="ghost" size="sm" onClick={open}>
          Edit
        </Button>
      </CardHeader>
      <CardBody className="space-y-4 pt-0">
        {urgent && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-md)] border border-danger/35 bg-danger-subtle px-3 py-2.5">
            <div className="min-w-0">
              <p className="text-sm font-medium text-danger-text">Urgent: {urgent.value}</p>
              {urgent.quote && <p className="mt-0.5 text-2xs text-danger-text/85 text-pretty">“{urgent.quote}”</p>}
            </div>
            <Button size="sm" onClick={() => save({ urgent_issue: HANDLED })} disabled={pending}>
              Mark handled
            </Button>
          </div>
        )}
        <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
          {ORDER.map((key) => {
            const row = rows[key];
            return (
              <div key={key} className="min-w-0">
                <dt className="text-2xs text-text-subtle">{TRADE_FACTS[key]}</dt>
                <dd className="mt-0.5 text-sm text-text text-pretty">
                  {row ? row.value : <span className="text-text-subtle">Not known yet</span>}
                  {key === 'equipment_year' && age !== null && (
                    <Badge className="ml-2" tone={age >= 10 ? 'warning' : 'neutral'}>
                      {age <= 0 ? 'New' : `${age} years old`}
                    </Badge>
                  )}
                </dd>
                {row && !row.manual && row.quote && key !== 'access_notes' && (
                  <dd className="mt-0.5 text-2xs text-text-subtle text-pretty">“{row.quote}”</dd>
                )}
              </div>
            );
          })}
        </dl>
      </CardBody>

      {editing && (
        <Modal
          open
          onClose={() => setEditing(false)}
          title="Property and equipment"
          description="Figbolt fills these in from calls, visits and voice memos. Anything you type here wins."
          footer={
            <>
              <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>
                Cancel
              </Button>
              <Button variant="primary" size="sm" onClick={() => save(values)} disabled={pending}>
                {pending && <Spinner className="size-3" />}
                Save
              </Button>
            </>
          }
        >
          <div className="space-y-3">
            {ORDER.map((key) => (
              <Field key={key} label={key === 'equipment_year' ? 'Year installed' : TRADE_FACTS[key]}>
                {key === 'maintenance_plan' ? (
                  <Select value={values[key] ?? ''} onChange={(e) => setValues((v) => ({ ...v, [key]: e.target.value }))}>
                    <option value="">Not known</option>
                    <option>On a plan</option>
                    <option>Wants one</option>
                    <option>Declined</option>
                  </Select>
                ) : (
                  <Input
                    value={values[key] ?? ''}
                    inputMode={key === 'equipment_year' ? 'numeric' : undefined}
                    placeholder={PLACEHOLDER[key]}
                    onChange={(e) => setValues((v) => ({ ...v, [key]: e.target.value }))}
                  />
                )}
              </Field>
            ))}
          </div>
        </Modal>
      )}
    </Card>
  );
}
