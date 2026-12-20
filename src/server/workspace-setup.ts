import { eq } from 'drizzle-orm';
import type { Database } from '@/db/client';
import { pipelineStages, pipelines, workspaceMembers, workspaces } from '@/db/schema';
import { record } from './audit';
import { applyBusinessType } from './business-setup';
import { systemCtx } from './context';

/**
 * Create a business's workspace: its name, its owner, a pipeline, and the
 * setup for its trade. Used by sign-up, where the business name and type are
 * asked for, and by onboarding for an account that has no workspace yet.
 */

/** The default pipeline every new workspace starts with. */
const DEFAULT_STAGES = [
  { name: 'Discovery', probability: 10, type: 'open' as const, color: '#8b9bb4', entryCriteria: 'A named owner has described a real, current problem.' },
  { name: 'Evaluation', probability: 30, type: 'open' as const, color: '#5b8def', entryCriteria: 'Technical fit confirmed; security or IT review under way.' },
  { name: 'Proposal', probability: 55, type: 'open' as const, color: '#7c6df2', entryCriteria: 'Pricing shared and scope agreed with the champion.' },
  { name: 'Negotiation', probability: 78, type: 'open' as const, color: '#e0954a', entryCriteria: 'Commercial terms under discussion; procurement or legal engaged.' },
  { name: 'Closed Won', probability: 100, type: 'won' as const, color: '#3fa66b', entryCriteria: 'Contract signed.' },
  { name: 'Closed Lost', probability: 0, type: 'lost' as const, color: '#c85a5a', entryCriteria: 'The customer chose not to proceed.' },
];

export async function createWorkspace(
  db: Database,
  user: { id: string; name: string },
  input: { name: string; businessType?: string },
): Promise<string> {
  // Slugs must be unique; append a short suffix rather than failing.
  const base = input.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48) || 'workspace';

  let slug = base;
  for (let attempt = 0; attempt < 6; attempt++) {
    const [taken] = await db
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.slug, slug))
      .limit(1);
    if (!taken) break;
    slug = `${base}-${Math.random().toString(36).slice(2, 6)}`;
  }

  const [workspace] = await db
    .insert(workspaces)
    .values({
      name: input.name,
      slug,
      onboardingStep: 'company',
      aiSettings: {
        // Ship conservative: read freely, hold everything that writes.
        autoApprove: { low: true, medium: false, high: false },
        autonomousEmailAgentIds: [],
        maxStepsPerRun: 12,
        redactPiiInPrompts: false,
      },
    })
    .returning({ id: workspaces.id });

  const workspaceId = workspace!.id;

  await db.insert(workspaceMembers).values({
    workspaceId,
    userId: user.id,
    role: 'owner',
    status: 'active',
  });

  // A workspace without a pipeline cannot hold an opportunity, so create one
  // now rather than making it another onboarding step that can be skipped.
  const [pipeline] = await db
    .insert(pipelines)
    .values({
      workspaceId,
      name: 'Sales Pipeline',
      description: 'Default pipeline.',
      isDefault: true,
    })
    .returning({ id: pipelines.id });

  for (const [index, stage] of DEFAULT_STAGES.entries()) {
    await db.insert(pipelineStages).values({
      workspaceId,
      pipelineId: pipeline!.id,
      name: stage.name,
      position: index,
      probability: stage.probability,
      type: stage.type,
      color: stage.color,
      entryCriteria: stage.entryCriteria,
    });
  }

  // Their trade, from the first step: words, stages and work board.
  if (input.businessType) {
    await applyBusinessType(db, workspaceId, input.businessType, { switchStages: true });
  }

  const ctx = await systemCtx(workspaceId, 'Onboarding');
  await record(
    { ...ctx, userId: user.id, actor: { type: 'user', id: user.id, label: user.name } },
    {
      action: 'workspace.created',
      resourceType: 'workspace',
      resourceId: workspaceId,
      riskLevel: 'medium',
      metadata: { name: input.name, slug },
    },
  );

  return workspaceId;
}
