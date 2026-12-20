/**
 * Run the newest Figbolt on this computer, against the local demo database.
 *
 *   npm run dev:local        http://localhost:3400
 *
 * `npm run dev` uses whatever .env says, which here is the live database.
 * This one blanks the database address, the model router and every key that
 * could reach a paid or outside service, so nothing done here can touch
 * customers, cost money or send anything. Real environment variables win over
 * .env files in Next.js, including empty ones.
 *
 * `npm run qa` can run beside this: it has its own port and database.
 */
import { spawn, spawnSync } from 'node:child_process';

const PORT = process.env.PORT ?? '3400';

const env = {
  ...process.env,
  DATABASE_URL: '',
  JEV_ROUTER: 'off',
  AI_PROVIDER: 'local',
  EMBEDDING_PROVIDER: 'local',
  ANTHROPIC_API_KEY: '',
  OPENAI_API_KEY: '',
  GOOGLE_API_KEY: '',
  TYPESAFE_API_KEY: '',
  STRIPE_SECRET_KEY: '',
  RESEND_API_KEY: '',
  INTEGRATION_MODE: 'demo',
  EMAIL_PROVIDER: 'console',
  CALENDAR_PROVIDER: 'console',
  APP_URL: `http://localhost:${PORT}`,
};

const migrated = spawnSync('npx', ['tsx', 'src/db/migrate.ts'], { env, shell: true, stdio: 'inherit' });
if (migrated.status !== 0) process.exit(migrated.status ?? 1);

const server = spawn('npx', ['next', 'dev', '-p', PORT], { env, shell: true, stdio: 'inherit' });
server.on('exit', (code) => process.exit(code ?? 0));
