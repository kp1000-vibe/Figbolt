import { cache } from 'react';
import { businessType, type BusinessType } from '@/lib/business-types';
import { requireCtx } from './context';

/**
 * The signed-in workspace's business type, for server pages: once per
 * request. Pages call it after their own requireCtx, so it costs no extra
 * session work.
 */
export const currentBusiness = cache(async (): Promise<BusinessType> => {
  try {
    const ctx = await requireCtx();
    return businessType(ctx.session.workspace.businessType);
  } catch {
    return businessType(null);
  }
});

/** A page title in the business's words, for generateMetadata. */
export async function titleFor(key: 'accounts' | 'deals' | 'meetings'): Promise<{ title: string }> {
  const b = await currentBusiness();
  return { title: b.terms[key] };
}
