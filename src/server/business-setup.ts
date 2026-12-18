import { and, asc, count, eq } from 'drizzle-orm';
import { opportunities, pipelineStages, pipelines, workspaces } from '@/db/schema';
import type { Database } from '@/db/client';
import { BUSINESS_TYPE_KEYS, businessType } from '@/lib/business-types';
import { ValidationError } from './context';

/**
 * Setting what kind of business a workspace is.
 *
 * Saves the type into the company context (where the AI already reads it),
 * fills in the two company-description fields from the type when they are
 * still empty, and, when asked, switches the default pipeline to the type's
 * stages. Stages are only switched while the pipeline holds no deals: moving
 * live jobs between stage lists would lose where each one stands, so with
 * deals in it the stages are left alone and the caller is told why.
 */

export type ApplyResult = {
  businessType: string;
  stagesSwitched: boolean;
  /** Why the stages were left as they are, when they were. */
  stagesKept?: string;
};

export async function applyBusinessType(
  db: Database,
  workspaceId: string,
  key: string,
  options: { switchStages: boolean },
): Promise<ApplyResult> {
  if (!BUSINESS_TYPE_KEYS.includes(key)) throw new ValidationError('Pick a business type from the list.');
  const preset = businessType(key);

  const [ws] = await db
    .select({ companyContext: workspaces.companyContext })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  if (!ws) throw new ValidationError('That workspace no longer exists.');

  const context = ws.companyContext ?? {};
  await db
    .update(workspaces)
    .set({
      companyContext: {
        ...context,
        businessType: key,
        ...(!context.whatWeSell?.trim() && preset.prefill.whatWeSell ? { whatWeSell: preset.prefill.whatWeSell } : {}),
        ...(!context.idealCustomer?.trim() && preset.prefill.idealCustomer ? { idealCustomer: preset.prefill.idealCustomer } : {}),
      },
    })
    .where(eq(workspaces.id, workspaceId));

  if (!options.switchStages) return { businessType: key, stagesSwitched: false };

  const [pipeline] = await db
    .select({ id: pipelines.id })
    .from(pipelines)
    .where(and(eq(pipelines.workspaceId, workspaceId), eq(pipelines.isDefault, true)))
    .orderBy(asc(pipelines.createdAt))
    .limit(1);
  if (!pipeline) return { businessType: key, stagesSwitched: false, stagesKept: 'There is no default pipeline.' };

  const [held] = await db
    .select({ n: count() })
    .from(opportunities)
    .where(and(eq(opportunities.workspaceId, workspaceId), eq(opportunities.pipelineId, pipeline.id)));
  if (Number(held?.n ?? 0) > 0) {
    return {
      businessType: key,
      stagesSwitched: false,
      stagesKept: `Your ${preset.terms.pipeline.toLowerCase()} already has ${preset.terms.deals.toLowerCase()} in it, so its stages were kept. Rename them in the pipeline if you like.`,
    };
  }

  await db.delete(pipelineStages).where(eq(pipelineStages.pipelineId, pipeline.id));
  for (const [position, stage] of preset.stages.entries()) {
    await db.insert(pipelineStages).values({
      workspaceId,
      pipelineId: pipeline.id,
      name: stage.name,
      position,
      probability: stage.probability,
      type: stage.type,
      color: stage.color,
      entryCriteria: stage.entryCriteria,
    });
  }
  await db.update(pipelines).set({ name: preset.terms.pipeline }).where(eq(pipelines.id, pipeline.id));

  return { businessType: key, stagesSwitched: true };
}
