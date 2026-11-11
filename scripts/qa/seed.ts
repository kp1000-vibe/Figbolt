/**
 * Give the browser flows something fresh to work on: one new recorded
 * conversation, as a pocket recorder would deliver it, with a company nobody
 * has heard of. Written to .qa/seed.json for the flows to pick up.
 *
 * Refuses to run unless the database is the local one.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { eq } from 'drizzle-orm';

async function main() {
  if (process.env['DATABASE_URL']) {
    console.error('Refusing to seed: DATABASE_URL is set. The QA harness only writes to the local database.');
    process.exit(2);
  }

  const { getDb } = await import('@/db/client');
  const { users, workspaceMembers, workspaces } = await import('@/db/schema');
  const { intakeTranscript } = await import('@/server/meetings/intake');

  const db = await getDb();
  const [workspace] = await db.select().from(workspaces).where(eq(workspaces.isDemo, true)).limit(1);
  if (!workspace) {
    console.error('No demo workspace. Run `npm run setup` first.');
    process.exit(1);
  }
  const [member] = await db
    .select({ id: users.id, name: users.name })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(eq(workspaceMembers.workspaceId, workspace.id))
    .limit(1);

  const stamp = Date.now().toString(36);
  const company = `Quillfeather ${stamp.slice(-4).toUpperCase()}`;
  const me = member!.name;
  const ctx = {
    db,
    workspaceId: workspace.id,
    userId: member!.id,
    role: 'owner' as const,
    actor: { type: 'user' as const, id: member!.id, label: me },
  };

  const result = await intakeTranscript(ctx, {
    externalId: `pocket:qa-${stamp}`,
    source: 'pocket',
    title: `QA recording ${stamp}`,
    startsAt: new Date(Date.now() - 2 * 3600_000).toISOString(),
    durationSeconds: 900,
    segments: [
      { speaker: me, text: 'Thanks for meeting me today.', startSeconds: 0 },
      { speaker: 'Nora Vance', text: `Happy to. I'm the finance director at ${company}, and month-end close takes us two weeks.`, startSeconds: 8 },
      { speaker: 'Nora Vance', text: 'Our budget is about $18k a year, and we would want it live before January.', startSeconds: 20 },
      { speaker: me, text: 'I will send you a proposal by Friday.', startSeconds: 32 },
      { speaker: 'Nora Vance', text: 'My concern is the migration from our old system. That has burned us before.', startSeconds: 40 },
    ],
  });

  mkdirSync('.qa', { recursive: true });
  writeFileSync('.qa/seed.json', JSON.stringify({ meetingId: result.meetingId, company, contact: 'Nora Vance' }, null, 2));
  console.log(`Seeded meeting ${result.meetingId} for ${company}`);
  // Close the local database cleanly so the server that starts next sees this.
  const { closeDb } = await import('@/db/client');
  await closeDb();
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
