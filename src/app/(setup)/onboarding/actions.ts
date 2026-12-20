'use server';

import { revalidatePath } from 'next/cache';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '@/db/client';
import { workspaceMembers, workspaces } from '@/db/schema';
import { requireUser, setActiveWorkspace } from '@/lib/auth/session';
import { ValidationError } from '@/server/context';
import type { ActionResult } from '@/app/actions';

/**
 * Onboarding actions.
 *
 * These run before a `Ctx` exists (there is no workspace yet), so they resolve
 * the user directly and construct a system context only once a workspace id is
 * available.
 */

async function guard<T>(fn: () => Promise<ActionResult<T>>): Promise<ActionResult<T>> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ValidationError) return { ok: false, error: err.message };
    console.error('[onboarding] unhandled error:', err);
    return { ok: false, error: 'Something went wrong. The error has been logged.' };
  }
}

export async function createWorkspaceAction(input: unknown): Promise<ActionResult<{ id: string }>> {
  return guard(async () => {
    const parsed = z
      .object({
        name: z.string().trim().min(2, 'Give your business a name.').max(120),
        businessType: z.string().max(40).optional(),
      })
      .safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid name.' };
    }

    const user = await requireUser();
    const db = await getDb();

    const { createWorkspace } = await import('@/server/workspace-setup');
    const workspaceId = await createWorkspace(db, user, parsed.data);
    await setActiveWorkspace(workspaceId);

    return { ok: true, data: { id: workspaceId } };
  });
}

const completeSchema = z.object({
  workspaceId: z.string().min(1),
  step: z.string().min(1),
  complete: z.boolean().optional(),
  businessType: z.string().max(40).optional(),
  companyContext: z
    .object({
      whatWeSell: z.string().trim().max(2000).optional(),
      idealCustomer: z.string().trim().max(2000).optional(),
      targetIndustries: z.array(z.string().trim().max(80)).max(20).optional(),
      qualificationCriteria: z.string().trim().max(2000).optional(),
      salesProcess: z.string().trim().max(2000).optional(),
      commonObjections: z.array(z.string().trim().max(200)).max(20).optional(),
      competitors: z.array(z.string().trim().max(80)).max(20).optional(),
      differentiators: z.string().trim().max(2000).optional(),
    })
    .optional(),
});

export async function completeOnboardingAction(input: unknown): Promise<ActionResult> {
  return guard(async () => {
    const parsed = completeSchema.safeParse(input);
    if (!parsed.success) return { ok: false, error: 'Invalid request.' };

    const user = await requireUser();
    const db = await getDb();

    // Re-verify membership: the workspace id came from the client.
    const [membership] = await db
      .select({ role: workspaceMembers.role })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, parsed.data.workspaceId),
          eq(workspaceMembers.userId, user.id),
          eq(workspaceMembers.status, 'active'),
        ),
      )
      .limit(1);

    if (!membership) return { ok: false, error: 'You do not have access to that workspace.' };

    await db
      .update(workspaces)
      .set({
        onboardingStep: parsed.data.step,
        ...(parsed.data.companyContext ? { companyContext: parsed.data.companyContext } : {}),
        ...(parsed.data.complete ? { onboardingCompletedAt: new Date() } : {}),
      })
      .where(eq(workspaces.id, parsed.data.workspaceId));

    // The kind of business: its words, its stages and what the AI listens
    // for. A new workspace has no deals yet, so its stages switch too.
    if (parsed.data.businessType) {
      const { applyBusinessType } = await import('@/server/business-setup');
      await applyBusinessType(db, parsed.data.workspaceId, parsed.data.businessType, { switchStages: true });
    }

    revalidatePath('/onboarding');
    if (parsed.data.complete) revalidatePath('/home');

    return { ok: true };
  });
}

/**
 * Join the seeded demo workspace.
 *
 * Only works when a demo workspace exists (i.e. `npm run db:seed` was run).
 * It adds the current user as a viewer rather than an owner — the demo is for
 * exploring, and a visitor should not be able to reconfigure it.
 */
export async function seedDemoAction(): Promise<ActionResult> {
  return guard(async () => {
    const user = await requireUser();
    const db = await getDb();

    const [demo] = await db
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(and(eq(workspaces.isDemo, true), isNull(workspaces.deletedAt)))
      .limit(1);

    if (!demo) {
      throw new ValidationError(
        'No demo workspace is present. Run `npm run db:seed` to create one, then reload.',
      );
    }

    const [existing] = await db
      .select({ id: workspaceMembers.id })
      .from(workspaceMembers)
      .where(
        and(eq(workspaceMembers.workspaceId, demo.id), eq(workspaceMembers.userId, user.id)),
      )
      .limit(1);

    if (!existing) {
      await db.insert(workspaceMembers).values({
        workspaceId: demo.id,
        userId: user.id,
        role: 'viewer',
        status: 'active',
      });
    }

    await setActiveWorkspace(demo.id);
    revalidatePath('/home');
    return { ok: true };
  });
}
