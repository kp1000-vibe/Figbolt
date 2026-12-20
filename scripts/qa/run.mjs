/**
 * The whole quality check, in one command:
 *
 *   npm run qa            everything below, in order
 *   npm run qa -- quick   skip the browser steps (types, tests, evals only)
 *
 *   1. types      tsc
 *   2. tests      the unit and integration suite (offline, in-memory database)
 *   3. evals      extraction, customer identification, injection resistance
 *   4. build      a production build, as deployed
 *   5. pages      every page on desktop and phone: errors, dead links, overflow
 *   6. flows      the main user journeys in a real browser, including filing a
 *                 freshly seeded recording under a brand-new customer
 *   7. api        every endpoint without credentials, plus security headers
 *   8. timezone   times shown on the reader's clock, with the server in UTC
 *
 * Everything runs against its own freshly seeded demo database (.qa/pglite,
 * on its own port, so an app open on the usual one is neither tested by
 * mistake nor disturbed) with the
 * offline AI engine, whatever .env says: DATABASE_URL, the model router and
 * every provider key are blanked for the child processes, so this can never
 * touch production data, call a paid model, or send anything off the machine.
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';

const PORT = process.env.QA_PORT ?? '3410';
const BASE = `http://localhost:${PORT}`;
const OUT = '.qa';
const quick = process.argv.includes('quick');

/** Local and offline, regardless of the developer's .env. */
const SAFE_ENV = {
  ...process.env,
  DATABASE_URL: '',
  PGLITE_DIR: `${OUT}/pglite`,
  JEV_ROUTER: 'off',
  AI_PROVIDER: 'local',
  EMBEDDING_PROVIDER: 'local',
  ANTHROPIC_API_KEY: '',
  OPENAI_API_KEY: '',
  GOOGLE_API_KEY: '',
  TYPESAFE_API_KEY: '',
  STRIPE_SECRET_KEY: '',
  INTEGRATION_MODE: 'demo',
  EMAIL_PROVIDER: 'console',
  QA_BASE: BASE,
  // Like the deployed server, so the timezone check means something.
  TZ: 'UTC',
};

function run(label, command, args, { background = false } = {}) {
  const child = spawn(command, args, { env: SAFE_ENV, shell: true, stdio: background ? 'ignore' : 'inherit' });
  if (background) return child;
  return new Promise((resolve) => child.on('exit', (code) => resolve({ label, ok: code === 0 })));
}

async function waitForServer() {
  for (let i = 0; i < 90; i++) {
    try {
      const res = await fetch(`${BASE}/login`, { redirect: 'manual' });
      if (res.status < 500) return true;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

/** Stop the server and everything it started, and wait until it is gone. */
function stop(child) {
  if (!child?.pid) return;
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  else child.kill('SIGTERM');
}

async function portInUse() {
  try {
    await fetch(`${BASE}/`, { redirect: 'manual', signal: AbortSignal.timeout(2000) });
    return true;
  } catch {
    return false;
  }
}

// The local database allows one process at a time. A server left running
// would hold it open while the seed step writes, and the browser steps would
// then test that stale server instead of this build.
if (!quick && (await portInUse())) {
  console.error(`Something is already running on ${BASE}. Stop it (or set QA_PORT) and run again.`);
  process.exit(2);
}

mkdirSync(OUT, { recursive: true });
rmSync(SAFE_ENV.PGLITE_DIR, { recursive: true, force: true });
const results = [];
const step = async (label, command, args) => {
  console.log(`\n━━ ${label} ━━`);
  const r = await run(label, command, args);
  results.push(r);
  return r.ok;
};

await step('types', 'npx', ['tsc', '--noEmit']);
await step('tests', 'npx', ['vitest', 'run']);
await step('create the demo database', 'npx', ['tsx', 'src/db/migrate.ts']);
await step('seed the demo workspace', 'npx', ['tsx', 'src/db/seed/index.ts']);
await step('evals', 'npx', ['tsx', 'src/db/evaluate-cli.ts', '--no-propose']);

if (!quick) {
  const built = await step('build', 'npx', ['next', 'build']);
  // Before the server starts: the local database allows one process at a time.
  await step('seed a fresh recording', 'npx', ['tsx', 'scripts/qa/seed.ts']);
  // Something may have taken the port while the build ran; testing that
  // instead of this build is worse than not testing at all.
  if (built && (await portInUse())) {
    results.push({ label: `port ${PORT} was taken during the build`, ok: false });
  } else if (built) {
    const server = run('server', 'npx', ['next', 'start', '-p', PORT], { background: true });
    try {
      if (await waitForServer()) {
        await step('pages', 'node', ['scripts/qa/pages.mjs', OUT]);
        await step('flows', 'node', ['scripts/qa/flows.mjs', OUT]);
        await step('api', 'node', ['scripts/qa/api.mjs']);
        await step('timezone', 'node', ['scripts/qa/timezone.mjs']);
      } else {
        results.push({ label: 'server did not start', ok: false });
      }
    } finally {
      stop(server);
    }
  }
}

console.log('\n━━ Summary ━━');
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.label}`);
const failed = results.filter((r) => !r.ok);
console.log(failed.length ? `\n${failed.length} step(s) failed. Screenshots of failed flows are in ${OUT}/.` : '\nAll checks passed.');
process.exit(failed.length ? 1 : 0);
