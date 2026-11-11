import { redirect } from 'next/navigation';
import { UnauthenticatedError } from '@/lib/auth/session';
import { switchWorkspace } from '@/app/(auth)/login/actions';

export async function POST(request: Request) {
  const form = await request.formData().catch(() => null);
  const workspaceId = form?.get('workspaceId');
  if (typeof workspaceId !== 'string') redirect('/home');

  try {
    // Membership is re-verified inside switchWorkspace, which redirects to
    // /home when the switch happens.
    await switchWorkspace(workspaceId);
  } catch (err) {
    if (err instanceof UnauthenticatedError) redirect('/login');
    throw err;
  }
  // Not a member of that workspace: nothing changed.
  redirect('/home');
}
