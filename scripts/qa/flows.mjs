/**
 * Drive the main things a person does, in a real browser: ask Bolt, search,
 * create a task, draft an email, schedule a meeting, propose and approve
 * actions, work the inbox, move a deal, run an agent, build an automation,
 * add knowledge, connect and disconnect an integration, save settings, sign
 * up and onboard, sign out. A failure saves a screenshot named FAIL-<flow>.
 *
 *   npm run qa:flows              all flows
 *   npm run qa:flows -- .qa ask   only flows whose name contains "ask"
 *
 * Needs `npm run qa:serve` running. It changes data, so it only ever runs
 * against the local demo database.
 */
import { chromium } from 'playwright';
import { signedInContext } from '../lib/demo-session.mjs';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
const BASE = process.env.QA_BASE ?? 'http://localhost:3410';
const OUT = process.argv[2] ?? '.qa';
const ONLY = process.argv[3];
mkdirSync(OUT, { recursive: true });

// Safety: this harness signs in and creates records. It only ever runs
// against a local server, never a deployed site.
if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE)) {
  console.error(`Refusing to run against ${BASE}: the QA harness is for a local server only.`);
  process.exit(2);
}

const browser = await chromium.launch();
const ctx = await signedInContext(browser, BASE, { viewport: { width: 1280, height: 900 } });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror ' + String(e).slice(0, 200)));
page.on('console', (m) => { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) errors.push('console ' + m.text().slice(0, 200)); });
page.on('response', (r) => { if (r.status() >= 500) errors.push(`http ${r.status()} ${r.url().replace(BASE, '')}`); });
const go = async (r) => { await page.goto(BASE + r, { waitUntil: 'domcontentloaded', timeout: 180000 }); await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {}); await page.waitForTimeout(600); };
const toast = async () => (await page.locator('[role="status"], [role="alert"]').allInnerTexts().catch(() => [])).join(' | ').replace(/\s+/g, ' ').slice(0, 200) || ((await page.locator('body').innerText()).match(/Company context saved.*/) || [''])[0];
const results = [];
async function flow(name, fn) {
  if (ONLY && !ONLY.split(',').some((o) => name.includes(o))) return;
  errors.length = 0;
  try { const note = await fn(); results.push({ name, ok: true, note: note ?? '', errors: [...errors] }); }
  catch (e) { await page.screenshot({ path: `${OUT}/FAIL-${name.replace(/\W+/g, '-')}.png` }).catch(() => {}); results.push({ name, ok: false, note: String(e).split('\n')[0].slice(0, 220), errors: [...errors] }); }
  const r = results.at(-1); console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${name}  ${r.note}${r.errors.length ? '\n      ! ' + [...new Set(r.errors)].join('\n      ! ') : ''}`);
}
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };

await flow('ask-bolt', async () => {
  await go('/ask');
  await page.locator('main input').first().fill('Which deals are at risk and why?');
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('main')?.innerText.length > 600, null, { timeout: 60000 });
  const t = await page.locator('main').innerText();
  expect(!/went wrong|error/i.test(t.slice(0, 400)), 'answer shows an error');
  return 'answer ' + t.length + ' chars';
});
await flow('home-ask-inline', async () => {
  await go('/home');
  await page.getByRole('button', { name: 'Which customers mentioned SOC 2?' }).click();
  await page.waitForURL(/\/ask/, { timeout: 30000 });
  await page.waitForFunction(() => document.querySelector('main')?.innerText.length > 500, null, { timeout: 60000 });
});
await flow('command-bar', async () => {
  await go('/accounts');
  await page.keyboard.press('Control+k');
  await page.locator('[role="dialog"]').waitFor({ timeout: 10000 });
  await page.keyboard.type('Halcyon');
  await page.waitForTimeout(1500);
  const t = await page.locator('[role="dialog"]').innerText();
  expect(/Halcyon/i.test(t), 'no search results for Halcyon');
  await page.keyboard.press('Escape');
});
await flow('accounts-search-filter', async () => {
  await go('/accounts');
  await page.locator('main input').first().fill('Continental');
  await page.waitForTimeout(1800);
  const t = await page.locator('main').innerText();
  expect(/Continental Freight/.test(t) && !/Halcyon Health/.test(t), 'search did not filter');
});
await flow('account-detail-create-task', async () => {
  await go('/accounts'); await page.locator('main a[href^="/accounts/acc_"]').first().click(); await page.waitForURL(/accounts\/acc_/);
  await page.getByRole('button', { name: /Create task/ }).first().click();
  const dlg = page.locator('[role="dialog"]'); await dlg.waitFor({ timeout: 10000 });
  await dlg.locator('input').first().fill('QA sweep: send recap');
  await dlg.getByRole('button', { name: /Create|Save|Add/ }).last().click();
  await page.waitForTimeout(2500); const t = await toast(); expect(!/could not|error|fail/i.test(t), 'toast: ' + t); return t;
});
await flow('account-detail-draft-email', async () => {
  await page.getByRole('button', { name: /Draft email/ }).first().click();
  await page.waitForTimeout(6000);
  const t = await page.locator('body').innerText();
  expect(/Subject|subject|Draft/i.test(t), 'no draft shown'); await page.keyboard.press('Escape');
});
await flow('tasks-mark-done', async () => {
  await go('/tasks');
  const before = await page.getByRole('button', { name: 'Mark as done' }).count();
  await page.getByRole('button', { name: 'Mark as done' }).first().click(); await page.waitForTimeout(2500);
  const after = await page.getByRole('button', { name: 'Mark as done' }).count();
  expect(after < before, `count ${before} -> ${after}`);
});
await flow('schedule-meeting', async () => {
  await go('/meetings'); await page.getByRole('button', { name: 'Schedule meeting' }).click();
  const dlg = page.locator('[role="dialog"]'); await dlg.waitFor();
  await dlg.locator('input[name="title"]').fill('QA sweep sync');
  const d = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
  await dlg.locator('input[name="date"]').fill(d); await dlg.locator('input[name="time"]').fill('10:30');
  await dlg.locator('[name="attendees"]').fill('priya@brightline.example');
  await dlg.locator('input[name="meetingUrl"]').fill('https://meet.google.com/abc-mnop-xyz').catch(() => {});
  await dlg.getByRole('button', { name: /^Schedule/ }).last().click();
  await page.waitForTimeout(5000); const t = await toast();
  await go('/meetings'); await page.getByRole('button', { name: /Upcoming/ }).click().catch(() => {}); await page.waitForTimeout(1500);
  expect(/QA sweep sync/.test(await page.locator('main').innerText()), 'meeting not in Upcoming. toast: ' + t); return t;
});
// The fresh recording seeded by scripts/qa/seed.ts, when the full run made one.
const seed = existsSync(`${OUT}/seed.json`) ? JSON.parse(readFileSync(`${OUT}/seed.json`, 'utf8')) : null;

await flow('recording-file-under-new-customer', async () => {
  if (!seed) return 'skipped: no seeded recording (run `npm run qa`)';
  await go('/home');
  expect(/Conversations to file/.test(await page.locator('main').innerText()), 'Home does not list the conversation to file');
  await go(`/meetings/${seed.meetingId}`);
  const main = page.locator('main');
  expect(/Who was this conversation with\?/.test(await main.innerText()), 'no "Who was this with?" panel');
  expect((await main.locator('input').first().inputValue()) === seed.company, 'company not pre-filled: ' + (await main.locator('input').first().inputValue()));
  expect(/Nora Vance/.test(await main.innerText()) && /Finance director/i.test(await main.innerText()), 'contact or title not suggested');
  await page.getByRole('button', { name: /^Create .* and file$/ }).click(); await page.waitForTimeout(6000);
  const after = await main.innerText();
  expect(!/Who was this conversation with\?/.test(after), 'panel still showing after filing');
  expect(after.includes(seed.company) && /18,000/.test(after), 'meeting not filed under the new account and deal');
  // The new account carries the contact, with title, and the deal.
  await page.locator(`main nav a:has-text("${seed.company}")`).first().click(); await page.waitForURL(/accounts\/acc_/); await page.waitForTimeout(1500);
  const account = await page.locator('main').innerText();
  expect(/\$18k/.test(account), 'deal value missing on the new account');
  expect(!/No customer memory yet/.test(account), 'new account has no customer memory');
  await page.locator('main').getByRole('tab', { name: /Contacts/ }).or(page.locator('main button', { hasText: /^Contacts/ })).first().click(); await page.waitForTimeout(1200);
  const people = await page.locator('main').innerText();
  expect(/Nora Vance/.test(people) && /Finance director/i.test(people), 'contact or title missing on the new account');
  return 'account, contact and $18,000 deal created';
});
await flow('meeting-propose-actions-and-approve', async () => {
  await go('/meetings');
  const listed = await page.locator('main a[href^="/meetings/mtg_"]').evaluateAll(a => a.map(x => x.getAttribute('href')));
  const hrefs = seed ? [`/meetings/${seed.meetingId}`, ...listed] : listed;
  let done = false;
  for (const h of hrefs.slice(0, 8)) {
    await go(h);
    const btn = page.getByRole('button', { name: 'Propose actions from this meeting' });
    if (await btn.count()) { await btn.click(); await page.waitForTimeout(8000); done = true; break; }
  }
  expect(done, 'no meeting offers Propose actions');
  const t = await page.locator('main').innerText(); expect(/awaiting|Pending|pending|proposed/i.test(t), 'no proposals shown: ' + (await toast()));
  await go('/inbox'); await page.getByRole('button', { name: /Agent approvals/ }).click(); await page.waitForTimeout(1500);
  const approve = page.getByRole('button', { name: /^Approve/ }).first(); expect(await approve.count(), 'no Approve button in inbox');
  await approve.click(); await page.waitForTimeout(4000); const tt = await toast(); expect(!/could not|fail|error/i.test(tt), 'approve toast: ' + tt); return tt;
});
await flow('inbox-done-and-snooze', async () => {
  await go('/inbox'); const n = async () => Number((await page.getByRole('button', { name: /^Everything/ }).innerText()).replace(/\D/g, ''));
  const before = await n(); await page.getByRole('button', { name: 'Done', exact: true }).first().click(); await page.waitForTimeout(2500);
  const mid = await n(); expect(mid < before, `Done: ${before} -> ${mid}`);
  await page.getByRole('button', { name: /Snooze/ }).first().click(); await page.waitForTimeout(2500); const after = await n(); expect(after < mid, `Snooze: ${mid} -> ${after}`);
});
await flow('opportunity-move-stage', async () => {
  await go('/opportunities'); await page.waitForTimeout(500);
  const sel = page.locator('main select').filter({ hasText: 'Move to' }).first(); expect(await sel.count(), 'no stage select');
  await sel.selectOption({ index: 2 }); await page.waitForTimeout(3000); const t = await toast(); expect(!/could not|fail|error/i.test(t), 'toast: ' + t); return t;
});
await flow('opportunity-detail', async () => {
  await go('/opportunities'); await page.locator('main a[href^="/opportunities/opp_"]').first().click(); await page.waitForURL(/opportunities\/opp_/); await page.waitForTimeout(1500);
  const b = await page.locator('main button').allInnerTexts(); return b.slice(0, 8).join(', ').replace(/\s+/g, ' ');
});
await flow('agent-run-now', async () => {
  await go('/agents'); await page.getByRole('button', { name: 'Run now' }).first().click();
  await page.waitForURL(/runs\//, { timeout: 90000 }).catch(() => {}); await page.waitForTimeout(3000);
  const t = await toast(); const u = page.url(); expect(/runs\//.test(u) || /started|complete|ran|run/i.test(t), 'no run. toast: ' + t); return u.replace(BASE, '') + ' ' + t;
});
await flow('automation-create', async () => {
  await go('/automations/new'); const ins = page.locator('main input');
  await ins.nth(0).fill('QA sweep automation'); await ins.nth(1).fill('When an open deal above $50k has no customer contact for 14 days, create a task for the owner');
  await page.locator('main').getByText('Create task', { exact: true }).first().click(); await page.waitForTimeout(800);
  for (const f of await page.locator('main input:visible, main textarea:visible').all()) { if (!(await f.inputValue())) await f.fill('Follow up on the quiet deal').catch(() => {}); }
  await page.getByRole('button', { name: 'Create automation' }).click(); await page.waitForTimeout(6000);
  const t = await toast(); const u = page.url().replace(BASE, '');
  await go('/automations'); expect(/QA sweep automation/.test(await page.locator('main').innerText()), `not listed. url ${u} toast: ${t}`);
});
await flow('knowledge-add-document', async () => {
  await go('/knowledge'); await page.getByRole('button', { name: 'Add document' }).click(); const dlg = page.locator('[role="dialog"]'); await dlg.waitFor();
  await dlg.locator('input').first().fill('QA sweep pricing notes'); await dlg.locator('textarea').last().fill('# Pricing\n\nSolo is $29 a month. Team is $49 per user per month.');
  await dlg.getByRole('button', { name: /Add|Save|Create/ }).last().click(); await page.waitForTimeout(5000);
  expect(/QA sweep pricing notes/.test(await page.locator('main').innerText()), 'doc not listed: ' + (await toast()));
});
await flow('integration-connect-sync-disconnect', async () => {
  await go('/integrations'); const card = page.locator('h3:text-is("Slack")').locator('xpath=ancestor::*[contains(@class,"overflow-hidden")][1]');
  expect(await card.count(), 'no Slack card');
  if (await card.getByRole('button', { name: 'Connect', exact: true }).count()) { await card.getByRole('button', { name: 'Connect', exact: true }).click(); await page.waitForTimeout(3500); }
  expect(await card.getByRole('button', { name: 'Sync', exact: true }).count(), 'not connected: ' + (await toast()));
  await card.getByRole('button', { name: 'Sync', exact: true }).click(); await page.waitForTimeout(4000); const t = await toast();
  await card.getByRole('button', { name: 'Disconnect' }).click(); await page.waitForTimeout(3500);
  expect(await card.getByRole('button', { name: 'Connect', exact: true }).count(), 'did not disconnect'); return t;
});
await flow('pocket-connect-rejects-bad-key', async () => {
  await go('/integrations'); const card = page.locator('h3:text-is("Pocket")').locator('xpath=ancestor::*[contains(@class,"overflow-hidden")][1]');
  await card.getByRole('button', { name: 'Connect', exact: true }).click(); const dlg = page.locator('[role="dialog"]'); await dlg.waitFor();
  await dlg.locator('input').first().fill('not-a-pocket-key-123'); await dlg.getByRole('button', { name: 'Connect Pocket' }).click(); await page.waitForTimeout(2500);
  const t = await dlg.innerText(); expect(/starts with pk_/.test(t), 'no validation message'); await page.keyboard.press('Escape');
});
await flow('follow-up-one-click-send', async () => {
  if (!seed?.followUpMeetingId) return 'skipped: no seeded call (run `npm run qa`)';
  await go(`/meetings/${seed.followUpMeetingId}`);
  const main = page.locator('main');
  const card = main.locator('div.overflow-hidden', { hasText: 'Send follow-up to Dana' }).first();
  expect(await card.count(), 'no follow-up email waiting on the meeting');
  const text = await card.innerText();
  expect(/To\s*dana@brightwater-/.test(text), 'follow-up not addressed to Dana: ' + text.slice(0, 200));
  expect(/Hi Dana/.test(text), 'follow-up body missing');
  expect(await main.getByRole('button', { name: 'Approve & run' }).count(), 'no one-click task approval on the meeting');
  // One click approves a task…
  await main.getByRole('button', { name: 'Approve & run' }).first().click(); await page.waitForTimeout(4000);
  let t = await toast(); expect(!/could not|fail|error/i.test(t), 'task approve toast: ' + t);
  // …and one click sends the email.
  await card.getByRole('button', { name: 'Approve & send' }).click(); await page.waitForTimeout(5000);
  t = await toast(); expect(!/could not|fail|error/i.test(t), 'send toast: ' + t);
  await go(`/meetings/${seed.followUpMeetingId}`);
  expect(!(await main.locator('div.overflow-hidden', { hasText: 'Send follow-up to Dana' }).count()), 'follow-up still waiting after sending');
  expect(/executed/.test(await main.innerText()), 'approved actions not shown as done');
  return t;
});
await flow('voice-memo-on-account', async () => {
  if (!seed?.freshAccountId) return 'skipped: no seeded account (run `npm run qa`)';
  await go(`/accounts/${seed.freshAccountId}`);
  await page.getByRole('button', { name: 'Voice memo' }).click();
  const dlg = page.locator('[role="dialog"]'); await dlg.waitFor({ timeout: 10000 });
  const save = dlg.getByRole('button', { name: 'Save and update' });
  expect(await save.isDisabled(), 'save is enabled with nothing said');
  await dlg.locator('textarea').fill('Quick update after the site visit. They want to expand the pilot to forty people next quarter. I will send a revised quote by Friday. Their concern is that the price is too expensive.');
  await save.click(); await dlg.waitFor({ state: 'detached', timeout: 90000 });
  await page.waitForTimeout(2500);
  const t = await page.locator('main').innerText();
  expect(/Waiting for your approval/i.test(t), 'no approvals shown on the account: ' + (await toast()));
  expect(/Voice memo: Quick update/.test(t), 'memo proposal not listed');
  expect(!/Voice memo will/.test(t), 'the promise is attributed to "Voice memo", not the person');
  return await toast();
});
await flow('meeting-record-in-figbolt', async () => {
  await go('/meetings');
  const hrefs = await page.locator('main a[href^="/meetings/mtg_"]').evaluateAll(a => a.map(x => x.getAttribute('href')));
  let found = false;
  for (const h of hrefs.slice(0, 40)) { await go(h); if (await page.getByRole('button', { name: 'Record this meeting' }).count()) { found = true; break; } }
  if (!found) return 'skipped: every listed meeting already has a transcript';
  await page.getByRole('button', { name: 'Record this meeting' }).click();
  const dlg = page.locator('[role="dialog"]'); await dlg.waitFor({ timeout: 10000 });
  await dlg.locator('textarea').fill('We walked through the rollout plan together. They agreed to start with the finance team in January. We will send the onboarding checklist tomorrow.');
  await dlg.getByRole('button', { name: 'Save and update' }).click(); await dlg.waitFor({ state: 'detached', timeout: 90000 });
  await page.waitForTimeout(2500);
  const t = await page.locator('main').innerText();
  expect(!(await page.getByRole('button', { name: 'Record this meeting' }).count()), 'still offers to record: ' + (await toast()));
  expect(/rollout plan/.test(t), 'transcript not shown on the meeting');
  return await toast();
});
await flow('find-emails-approve-with-edit', async () => {
  await go('/integrations'); const card = page.locator('h3:text-is("Gmail")').locator('xpath=ancestor::*[contains(@class,"overflow-hidden")][1]');
  expect(await card.count(), 'no Gmail card');
  if (await card.getByRole('button', { name: 'Connect', exact: true }).count()) { await card.getByRole('button', { name: 'Connect', exact: true }).click(); await page.waitForTimeout(3500); }
  if (!seed?.freshAccountId) return 'skipped: no seeded account (run `npm run qa`)';
  await go(`/accounts/${seed.freshAccountId}`);
  await page.getByRole('button', { name: 'Find emails' }).click();
  const dlg = page.locator('[role="dialog"]'); await dlg.waitFor({ timeout: 10000 });
  await dlg.getByRole('button', { name: /^Search/ }).click(); await dlg.waitFor({ state: 'detached', timeout: 60000 });
  await page.waitForTimeout(2500);
  const section = page.locator('section[aria-label="Waiting for your approval"]');
  const t = await section.innerText().catch(() => '');
  expect(/File \d+ emails? under/.test(t), 'no email filing proposed: ' + (await toast()));
  expect(/Add Priya Nair as a contact/.test(t), 'new contact not proposed');
  // Edit the contact, then approve the edited version.
  await section.getByRole('button', { name: 'Edit first' }).nth(1).click();
  const edit = page.locator('[role="dialog"]'); await edit.waitFor({ timeout: 10000 });
  expect(/Edit before approving/.test(await edit.innerText()), 'edit dialog did not open');
  await edit.locator('#edit-title').fill('Head of Finance');
  await edit.getByRole('button', { name: 'Approve edited' }).click(); await page.waitForTimeout(5000);
  const done = await toast(); expect(!/could not|fail|error/i.test(done), 'approve-edited toast: ' + done);
  // One click for the filing itself.
  await section.getByRole('button', { name: /^Approve/ }).first().click(); await page.waitForTimeout(9000);
  const filed = await toast(); expect(!/could not|fail|error/i.test(filed), 'approve toast: ' + filed);
  await page.reload(); await page.waitForTimeout(2500);
  expect(/Priya Nair/.test(await page.locator('main').innerText()), 'the approved contact is not on the account');
  return filed;
});
await flow('share-into-figbolt', async () => {
  await go('/share?title=From%20Dana&text=Could%20you%20send%20the%20revised%20proposal%20by%20Friday%3F%20We%20want%20to%20start%20in%20January.');
  const dlg = page.locator('[role="dialog"]'); await dlg.waitFor({ timeout: 10000 });
  const text = await dlg.locator('textarea').inputValue();
  expect(/From Dana/.test(text) && /revised proposal by Friday/.test(text), 'shared text not pre-filled: ' + text.slice(0, 120));
  expect(await dlg.locator('select').count(), 'no customer picker');
  await page.keyboard.press('Escape');
});
await flow('account-deletion-page', async () => {
  await go('/settings/account');
  const t = await page.locator('main').innerText();
  // The demo sign-in is shared, so it must refuse to delete itself.
  expect(/Delete your account/.test(t) && /demo account/.test(t), 'deletion section missing or demo not protected');
  expect(!(await page.getByRole('button', { name: 'Delete my account' }).count()), 'demo account offers deletion');
});
await flow('settings-save-context', async () => {
  await go('/settings'); const ta = page.locator('main textarea').first(); const v = await ta.inputValue(); await ta.fill(v.endsWith(' ') ? v.trimEnd() : v + ' '); await ta.fill(v + ' Updated.'); await page.getByRole('button', { name: 'Save context' }).click(); await page.waitForTimeout(3000); const t = await toast(); expect(/saved|updated/i.test(t), 'toast: ' + t); return t;
});
await flow('settings-ai-security-team', async () => {
  for (const r of ['/settings/ai', '/settings/security', '/settings/team']) { await go(r); expect((await page.locator('main').innerText()).length > 200, r + ' is empty'); }
});
await flow('contact-detail', async () => {
  await go('/contacts'); await page.locator('main a[href^="/contacts/"]').first().click(); await page.waitForURL(/contacts\/con/); await page.waitForTimeout(1500);
  const b = await page.locator('main button').allInnerTexts(); return b.slice(0, 8).join(', ').replace(/\s+/g, ' ');
});
await flow('prospecting', async () => {
  await go('/prospecting'); const t = await page.locator('main').innerText();
  for (const want of [/Contact now/, /In your customers.{1,3}words/, /Your ideal customer/, /Who decides/i, /These companies are samples/]) expect(want.test(t), 'missing ' + want);
  const row = page.locator('main a[href^="/inbox/email/"], main a[href^="/meetings/"]'); expect(await row.count(), 'no reason links to its source');
  await page.screenshot({ path: OUT + '/prospecting.png', fullPage: true });
  await page.getByRole('button', { name: 'Review outreach' }).first().click(); await page.waitForTimeout(500);
  const d = await page.getByRole('dialog').innerText(); expect(/I will not write again/.test(d), 'draft has no way out'); expect(!/audit trail|exceptions start/.test(d), 'draft is still the canned one');
  await page.screenshot({ path: OUT + '/prospecting-draft.png' });
  await page.getByRole('button', { name: 'Add to CRM and save draft' }).click(); await page.getByText(/saved a draft|no draft was created|Queued for approval/i).first().waitFor({ timeout: 20000 });
});
await flow('theme-toggle', async () => {
  await go('/home'); await page.getByRole('radio', { name: 'Dark' }).click(); await page.waitForTimeout(400);
  const dark = await page.evaluate(() => (document.documentElement.dataset.theme || '') + ' ' + document.documentElement.className);
  await page.getByRole('radio', { name: 'System' }).click(); expect(/dark/.test(dark), 'theme not dark: ' + dark);
});
await flow('signup-onboarding', async () => {
  const c2 = await browser.newContext({ viewport: { width: 1280, height: 900 } }); const p2 = await c2.newPage();
  const errs2 = []; p2.on('pageerror', (e) => errs2.push(String(e).slice(0, 150))); p2.on('response', (r) => { if (r.status() >= 500) errs2.push('http ' + r.status() + ' ' + r.url().replace(BASE, '')); });
  await p2.goto(BASE + '/signup', { waitUntil: 'domcontentloaded', timeout: 120000 }); await p2.waitForTimeout(1500);
  // The type of business is asked for right here, and is required.
  const kind = p2.locator('select[name="businessType"]'); expect(await kind.count(), 'sign-up does not ask for the type of business');
  expect(await kind.evaluate((el) => el.required && !el.value), 'the type of business is optional or pre-chosen');
  for (const t of ['hvac', 'plumbing', 'electrical', 'photography']) expect(await kind.locator(`option[value="${t}"]`).count(), `sign-up does not offer ${t}`);
  expect(await p2.locator('a[href^="mailto:figboltcrm@gmail.com"]').count(), 'sign-up has no way to ask for help');
  await kind.selectOption('hvac'); await p2.locator('input[name="businessName"]').fill('QA Heating & Air');
  await p2.locator('input[name="name"]').fill('Qa Tester'); await p2.locator('input[type="email"]').fill(`qa-${Date.now()}@example.test`); await p2.locator('input[type="password"]').fill('qa-sweep-Passw0rd!');
  await p2.locator('button[type="submit"]').click(); await p2.waitForURL(/onboarding/, { timeout: 60000 });
  await p2.waitForTimeout(2000); await p2.screenshot({ path: `${OUT}/onboarding-1.png` });
  const text = await p2.locator('body').innerText();
  expect(/Describe your business/.test(text), 'onboarding asks again for what sign-up already knows');
  const btns = (await p2.locator('button').allInnerTexts()).map((b) => b.replace(/\s+/g, ' ').trim()).filter(Boolean);
  // workspace name step
  const nameInput = p2.locator('input[placeholder="Northwind Labs"]'); if (await nameInput.count()) await nameInput.fill('QA Sweep Co');
  let steps = 0;
  while (/onboarding/.test(p2.url()) && steps < 10) {
    // The business step: an HVAC company.
    const hvac = p2.getByRole('radio', { name: /^HVAC/ });
    if (await hvac.count() && !(await hvac.isChecked())) { await hvac.check(); await p2.waitForTimeout(300); }
    const next = p2.getByRole('button', { name: /Continue|Next|Create my profile|Create workspace|Finish|Skip|Start|Go to/i }).last();
    if (!(await next.count())) break; await next.click().catch(() => {}); await p2.waitForTimeout(3500); steps++;
  }
  await p2.screenshot({ path: `${OUT}/onboarding-end.png` });
  const landed = new URL(p2.url()).pathname;
  expect(landed === '/home', `ended on ${landed} after ${steps} steps; buttons seen: ${btns.slice(0, 8).join(' / ')}`);
  // An HVAC company sees its own words, sections and stages.
  const nav = await p2.locator('[aria-label="Main navigation"]').innerText().catch(() => '');
  expect(/Customers/.test(nav) && /Jobs/.test(nav) && /Visits/.test(nav), 'navigation not in trade words: ' + nav.replace(/\s+/g, ' ').slice(0, 200));
  expect(!/Product signals/.test(nav), 'a trade still sees Product signals');
  await p2.goto(BASE + '/opportunities', { waitUntil: 'domcontentloaded', timeout: 120000 }); await p2.waitForTimeout(1500);
  const board = await p2.locator('main').innerText();
  expect(/Jobs/.test(board) && /Quote sent/.test(board) && /Visit booked/.test(board), 'jobs board missing trade stages');
  // The trade at work: dictate a visit, file the homeowner, see the job details.
  await p2.goto(BASE + '/share?memo=1', { waitUntil: 'domcontentloaded', timeout: 120000 });
  const memo = p2.locator('[role="dialog"]'); await memo.waitFor({ timeout: 20000 });
  await memo.locator('textarea').fill('Saw Maria Lopez at 18 Maple Street this morning. There is no heat in the house. It is a Trane furnace, about fifteen years old. She asked about a maintenance plan. I will send her the quote by Friday.');
  await memo.getByRole('button', { name: 'Save and update' }).click(); await p2.waitForURL(/meetings\/mtg_/, { timeout: 90000 });
  await p2.getByRole('button', { name: 'Create Maria Lopez and file' }).click({ timeout: 20000 });
  const customer = p2.locator('main a[href^="/accounts/acc_"]').first(); await customer.waitFor({ timeout: 30000 });
  await customer.click(); await p2.waitForURL(/accounts\/acc_/, { timeout: 30000 });
  await p2.getByText('Property and equipment').first().waitFor({ timeout: 20000 });
  const prop = await p2.locator('main').innerText();
  for (const want of ['Urgent: No heat', '18 Maple Street', 'Trane furnace', 'Wants one']) expect(prop.includes(want), `customer page is missing "${want}"`);
  expect(!/Committed ARR/.test(prop), 'an HVAC customer still shows ARR');
  await p2.screenshot({ path: `${OUT}/trade-customer.png` });
  await p2.goto(BASE + '/home', { waitUntil: 'domcontentloaded', timeout: 120000 }); await p2.waitForTimeout(1500);
  const day = await p2.locator('main').innerText();
  expect(/HVAC: what needs you/.test(day) && /Maria Lopez/.test(day) && /No heat/.test(day), 'the urgent call is not on the work board');
  await p2.screenshot({ path: `${OUT}/trade-home.png` });
  await p2.setViewportSize({ width: 390, height: 844 }); await p2.waitForTimeout(600);
  expect(await p2.evaluate(() => document.documentElement.scrollWidth - window.innerWidth) <= 2, 'the work board overflows on a phone');
  await p2.setViewportSize({ width: 1280, height: 900 });
  await p2.goto(customer.page().url().replace(/\/home.*/, '/accounts'), { waitUntil: 'domcontentloaded' });
  await p2.locator('main a[href^="/accounts/acc_"]').first().click(); await p2.waitForURL(/accounts\/acc_/);
  await p2.getByRole('button', { name: 'Mark handled' }).click(); await p2.getByText('Urgent: No heat').waitFor({ state: 'detached', timeout: 20000 });
  await c2.close();
  if (errs2.length) throw new Error('errors: ' + errs2.join('; '));
  return `${steps} steps, HVAC words, stages, property card and work board`;
});
await flow('sign-out', async () => {
  const c2 = await browser.newContext({ storageState: await ctx.storageState() }); const p2 = await c2.newPage();
  await p2.goto(BASE + '/home', { waitUntil: 'domcontentloaded' }); await p2.waitForTimeout(1500);
  await p2.getByRole('button', { name: 'Sign out' }).click(); await p2.waitForURL((u) => !u.pathname.startsWith('/home'), { timeout: 30000 });
  await p2.goto(BASE + '/home'); expect(/login/.test(p2.url()), 'still signed in after sign out'); await c2.close();
});
await browser.close();
const failed = results.filter(r => !r.ok); console.log(`\n${results.length - failed.length}/${results.length} flows passed`);
process.exit(failed.length ? 1 : 0);
