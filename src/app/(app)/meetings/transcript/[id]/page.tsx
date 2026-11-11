import { notFound, redirect } from 'next/navigation';
import { requireCtx } from '@/server/context';
import { findMeetingByTranscript } from '@/server/crm/meetings';

/**
 * Where a transcript citation lands: the meeting the transcript belongs to.
 * Scoped to the workspace, so an id from elsewhere is simply not found.
 */
export default async function TranscriptCitationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await requireCtx();
  const meetingId = await findMeetingByTranscript(ctx, id);
  if (!meetingId) notFound();
  redirect(`/meetings/${meetingId}`);
}
