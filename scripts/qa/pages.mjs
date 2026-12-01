/**
 * Open every page, on desktop and at phone size, and report anything broken:
 * a failed load, a JavaScript error, a request that 4xx/5xxs (which is how a
 * dead link shows up, since links are prefetched), an error screen, an
 * unexpected redirect, or a page wider than a phone.
 *
 *   npm run qa:pages        (needs `npm run qa:serve` running)
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium, devices } from 'playwright';
import { signedInContext } from '../lib/demo-session.mjs';
const BASE = process.env.QA_BASE ?? 'http://localhost:3400';
const OUT = process.argv[2] ?? '.qa';
mkdirSync(OUT, { recursive: true });

// Safety: this harness signs in and creates records. It only ever runs
// against a local server, never a deployed site.
if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE)) {
  console.error(`Refusing to run against ${BASE}: the QA harness is for a local server only.`);
  process.exit(2);
}

const LISTS = ['/accounts','/contacts','/opportunities','/meetings','/agents','/knowledge','/product-signals'];
const STATIC = ['/home','/ask','/inbox','/tasks','/automations','/automations/new','/agents/new','/prospecting','/analytics','/learning','/integrations','/settings','/settings/team','/settings/billing','/settings/ai','/settings/security','/settings/account','/share','/share?text=Could%20you%20send%20the%20pricing%3F','/admin/site-analytics'];
const PUBLIC = ['/','/why','/ai-crm','/crm-for-small-business','/crm-for-solopreneurs','/privacy','/terms','/delete-account','/login','/signup'];
/** Not found on purpose: the site-analytics page exists only for site admins. */
const EXPECT_404 = new Set(['/admin/site-analytics']);
const browser = await chromium.launch();
const findings = [];
async function visit(page, route, label) {
  const errs = [];
  const onConsole = (m) => { if (m.type() === 'error') errs.push('console: ' + m.text().slice(0, 300)); };
  const onPageErr = (e) => errs.push('pageerror: ' + String(e).slice(0, 300));
  const onResp = (r) => { if (r.status() >= 400 && !r.url().includes('/_next/static')) errs.push(`http ${r.status()} ${r.request().method()} ${r.url().replace(BASE,'')}`.slice(0, 200)); };
  page.on('console', onConsole); page.on('pageerror', onPageErr); page.on('response', onResp);
  let status = 0;
  try {
    const res = await page.goto(BASE + route, { waitUntil: 'domcontentloaded', timeout: 180000 });
    status = res?.status() ?? 0;
    await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});
    await page.waitForTimeout(700);
    const text = await page.locator('body').innerText().catch(() => '');
    if (/Application error|Something went wrong|This page could not be found|Unhandled Runtime Error/i.test(text)) errs.push('error text on page: ' + (text.match(/Application error[^\n]*|Something went wrong[^\n]*|This page could not be found|Unhandled Runtime Error[^\n]*/i)?.[0] ?? ''));
    const landed = new URL(page.url()).pathname;
    if (landed !== new URL(BASE + route).pathname) errs.push('redirected to ' + landed);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (overflow > 2) errs.push(`horizontal overflow ${overflow}px`);
    const issues = await page.locator('[data-nextjs-toast] , nextjs-portal').count().catch(() => 0);
  } catch (e) { errs.push('nav failed: ' + String(e).slice(0, 200)); }
  page.off('console', onConsole); page.off('pageerror', onPageErr); page.off('response', onResp);
  if (EXPECT_404.has(route) && status === 404) { process.stdout.write('.'); return; }
  if (errs.length || status >= 400) findings.push({ label, route, status, errs: [...new Set(errs)] });
  process.stdout.write(errs.length ? 'x' : '.');
}
for (const [label, opts] of [['desktop', { viewport: { width: 1280, height: 900 } }], ['mobile', { ...devices['iPhone 13'] }]]) {
  const ctx = await signedInContext(browser, BASE, opts);
  const page = await ctx.newPage();
  const details = [];
  for (const r of STATIC) await visit(page, r, label);
  for (const r of LISTS) {
    await visit(page, r, label);
    const href = await page.locator(`main a[href^="${r}/"]`).evaluateAll((as, base) => as.map(a => a.getAttribute('href')).find(h => h && !h.endsWith('/new') && h.split('/').length === base.split('/').length + 1), r).catch(() => null);
    if (href) details.push(href); else findings.push({ label, route: r, status: 0, errs: ['no detail link found'] });
  }
  for (const r of details) await visit(page, r, label);
  // agent sub pages
  const agent = details.find(d => d.startsWith('/agents/'));
  if (agent) { await visit(page, agent + '/edit', label); await page.goto(BASE + agent); const run = await page.locator('a[href*="/runs/"]').first().getAttribute('href').catch(() => null); if (run) await visit(page, run, label); }
  await ctx.close();
  const anon = await browser.newContext(opts); const ap = await anon.newPage();
  for (const r of PUBLIC) await visit(ap, r, label + '-anon');
  // an app page while signed out must go to login
  await ap.goto(BASE + '/home'); if (!new URL(ap.url()).pathname.startsWith('/login')) findings.push({ label, route: '/home (anon)', status: 0, errs: ['not redirected to login: ' + ap.url()] });
  await anon.close();
}
await browser.close();
writeFileSync(OUT + '/findings.json', JSON.stringify(findings, null, 1));
console.log('\n' + findings.length + ' routes with findings');
for (const f of findings) console.log(`[${f.label}] ${f.route} (${f.status})\n   ` + f.errs.join('\n   '));
process.exit(findings.length ? 1 : 0);
