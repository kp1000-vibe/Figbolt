/**
 * Knock on every API endpoint without credentials (and with bad ones), send
 * malformed bodies, and check the security headers. Everything must refuse
 * cleanly: no data, no crash.
 *
 *   npm run qa:api          (needs `npm run qa:serve` running)
 */
const BASE = process.env.QA_BASE ?? 'http://localhost:3400';

// Safety: this harness signs in and creates records. It only ever runs
// against a local server, never a deployed site.
if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE)) {
  console.error(`Refusing to run against ${BASE}: the QA harness is for a local server only.`);
  process.exit(2);
}

const out = [];
async function probe(label, path, init = {}, want) {
  let status = 0, body = '', headers = null;
  try {
    const r = await fetch(BASE + path, { redirect: 'manual', ...init });
    status = r.status; headers = r.headers; body = (await r.text()).slice(0, 160).replace(/\s+/g, ' ');
  } catch (e) { body = 'FETCH FAILED ' + e.message; }
  const ok = Array.isArray(want) ? want.includes(status) : want(status, body, headers);
  out.push({ ok, label, status, body });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${String(status).padEnd(4)} ${label}${ok ? '' : '  -> ' + body}`);
  return { status, body, headers };
}
const json = (b) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
const denied = [401, 403];
const deniedOrLogin = (s, _b, h) => s === 401 || s === 403 || ((s === 307 || s === 302 || s === 303) && /login/.test(h.get('location') ?? ''));

// No credentials at all
await probe('v1 accounts, no key', '/api/v1/accounts', {}, denied);
await probe('v1 accounts, bad key', '/api/v1/accounts', { headers: { authorization: 'Bearer fgb_not_a_real_key_000000000000' } }, denied);
await probe('v1 write, no key', '/api/v1/accounts', json({ name: 'x' }), denied);
await probe('notetaker, no key', '/api/v1/notetaker', json({ source: 'x', segments: [{ speaker: 'a', text: 'b' }] }), denied);
await probe('pocket webhook, no key', '/api/v1/devices/pocket', json({ event: 'transcription.completed' }), denied);
await probe('pocket webhook, bad key in URL', '/api/v1/devices/pocket?key=fgb_nope', json({ event: 'transcription.completed' }), denied);
await probe('omi webhook, no key', '/api/v1/devices/omi', json({}), denied);
// By design this acknowledges and does nothing: without the per-call token no call is looked up.
await probe('vapi webhook, no token: acknowledged, nothing done', '/api/v1/voice/vapi', json({ message: { type: 'end-of-call-report', call: { id: 'x' } } }), [200]);
await probe('mcp, no key', '/api/mcp', json({ jsonrpc: '2.0', id: 1, method: 'tools/list' }), denied);
// /api/keys trades an email and password for a key (for the CLI); it has no listing.
await probe('keys, no credentials', '/api/keys', json({ name: 'x', role: 'owner' }), [400]);
await probe('keys, wrong password', '/api/keys', json({ email: 'nobody@example.test', password: 'wrong' }), [401, 429]);
await probe('search, signed out', '/api/search?q=acme', {}, deniedOrLogin);
await probe('draft, signed out', '/api/draft', json({ accountId: 'acc_x' }), deniedOrLogin);
await probe('reprocess, signed out', '/api/meetings/reprocess', json({ meetingId: 'mtg_x' }), deniedOrLogin);
await probe('workspace switch, signed out', '/api/workspace/switch', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'workspaceId=ws_x' }, deniedOrLogin);
await probe('oauth authorize, signed out', '/api/integrations/zoom/authorize', {}, deniedOrLogin);
await probe('oauth callback, forged state', '/api/integrations/zoom/callback?code=abc&state=forged', {}, (s, _b, h) => s >= 300 && s < 500 && !/connected=/.test(h.get('location') ?? ''));
// Secrets not configured: must refuse, not run open
await probe('stripe webhook, unsigned', '/api/stripe/webhook', json({ id: 'evt_x', type: 'customer.subscription.updated', data: { object: {} } }), [400, 503]);
await probe('cron, no secret', '/api/cron/meeting-transcripts', {}, [401, 503]);
await probe('cron, wrong secret', '/api/cron/meeting-transcripts', { headers: { authorization: 'Bearer wrong' } }, [401, 503]);
// App pages signed out
for (const p of ['/home', '/accounts', '/settings/billing', '/settings/security', '/admin/site-analytics', '/onboarding']) {
  await probe(`page ${p}, signed out`, p, {}, (s, _b, h) => ((s === 307 || s === 302) && /login/.test(h.get('location') ?? '')) || s === 404);
}
// Oversized and malformed bodies must not crash
await probe('notetaker, malformed JSON', '/api/v1/notetaker', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{not json' }, [400, 401, 403]);
await probe('analytics beacon, garbage', '/api/p', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"path":' }, (s) => s < 500);
await probe('analytics beacon, huge path', '/api/p', json({ path: '/' + 'a'.repeat(20000) }), (s) => s < 500);
// Security headers on the public site and the app
const home = await probe('landing page loads', '/', {}, [200]);
const h = home.headers;
const need = { 'x-content-type-options': /nosniff/i, 'x-frame-options': /deny|sameorigin/i, 'referrer-policy': /./, 'content-security-policy': /./, 'strict-transport-security': /max-age/i };
for (const [name, re] of Object.entries(need)) {
  const v = h?.get(name) ?? ''; const ok = re.test(v) || (name === 'x-frame-options' && /frame-ancestors/.test(h?.get('content-security-policy') ?? ''));
  out.push({ ok, label: 'header ' + name }); console.log(`${ok ? 'PASS' : 'FAIL'}      header ${name}: ${v.slice(0, 90) || '(missing)'}`);
}
const failed = out.filter((o) => !o.ok);
console.log(`\n${out.length - failed.length}/${out.length} checks passed`);
process.exit(failed.length ? 1 : 0);
