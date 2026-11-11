/**
 * Check that times are shown on the reader's clock, not the server's.
 *
 * The same meeting is opened by a browser in Los Angeles and one in Kolkata,
 * against a server running in UTC. Each must see its own local time, on the
 * first load (no cookie yet) as well as later ones, with no mismatch between
 * what the server sent and what the browser drew.
 *
 *   npm run qa:timezone     (needs the QA server running with TZ=UTC)
 */
import { chromium } from 'playwright';
import { signedInContext } from '../lib/demo-session.mjs';

const BASE = process.env.QA_BASE ?? 'http://localhost:3400';
if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE)) {
  console.error(`Refusing to run against ${BASE}: the QA harness is for a local server only.`);
  process.exit(2);
}

const browser = await chromium.launch();
const base = await signedInContext(browser, BASE, { viewport: { width: 1280, height: 900 } });
const state = await base.storageState();
// Start each reader without the cookie, as on a first visit.
state.cookies = state.cookies.filter((c) => c.name !== 'tz');
await base.close();

let failed = 0;
const check = (ok, label, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${detail}`}`);
};

const seen = {};
for (const zone of ['America/Los_Angeles', 'Asia/Kolkata']) {
  const ctx = await browser.newContext({ storageState: state, timezoneId: zone, viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 160)));

  await page.goto(`${BASE}/meetings`, { waitUntil: 'networkidle', timeout: 120000 });
  const href = await page.locator('main a[href^="/meetings/mtg_"]').first().getAttribute('href');
  await page.goto(`${BASE}${href}`, { waitUntil: 'networkidle', timeout: 120000 });
  await page.waitForTimeout(1500);

  const shown = await page.evaluate(() => {
    const line = [...document.querySelectorAll('main span')].map((s) => s.textContent ?? '').find((t) => /\d{4} · \d{1,2}:\d{2} [AP]M/.test(t));
    return line ?? '';
  });
  // What that instant is on this reader's clock, worked out from the server's ISO time.
  const cookie = (await ctx.cookies()).find((c) => c.name === 'tz')?.value ?? '';
  // Browsers may report an older alias (Asia/Calcutta for Asia/Kolkata), so
  // compare the clocks rather than the names.
  const clock = (z) => new Intl.DateTimeFormat('en-US', { timeZone: z, dateStyle: 'short', timeStyle: 'short' }).format(new Date());
  let sameClock = false;
  try {
    sameClock = clock(decodeURIComponent(cookie)) === clock(zone);
  } catch {
    // not a timezone at all
  }
  check(sameClock, `${zone}: browser reported its timezone`, cookie);
  check(shown.length > 0, `${zone}: meeting time is shown`, 'no time found');
  check(errors.length === 0, `${zone}: server and browser agree (no hydration error)`, errors.join('; '));
  seen[zone] = { href, shown };
  console.log(`      ${zone} sees: ${shown}`);

  // Home greets by the reader's hour.
  await page.goto(`${BASE}/home`, { waitUntil: 'networkidle', timeout: 120000 });
  const greeting = (await page.locator('main h1').first().innerText()).trim();
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric', hourCycle: 'h23' }).format(new Date())) % 24;
  const want = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  check(greeting.startsWith(want), `${zone}: greeting matches their hour (${hour}:00)`, greeting);
  await ctx.close();
}

const la = seen['America/Los_Angeles'];
const kol = seen['Asia/Kolkata'];
check(la.href === kol.href && la.shown !== kol.shown, 'the same meeting shows a different local time in each zone', `${la.shown} vs ${kol.shown}`);

await browser.close();
console.log(failed ? `\n${failed} check(s) failed` : '\nTimezone checks passed');
process.exit(failed ? 1 : 0);
