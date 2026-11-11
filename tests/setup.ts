import 'dotenv/config';

// Tests always exercise the offline path: deterministic, no network, no keys.
process.env['AI_PROVIDER'] = 'local';
process.env['EMBEDDING_PROVIDER'] = 'local';
// The developer's .env may switch the model router on and hold real provider
// keys. With those present, "local" was silently overridden and every test run
// called real models: slow, flaky, billed, and sending fixtures off the
// machine. Tests never get a key or a router.
process.env['JEV_ROUTER'] = 'off';
for (const key of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GOOGLE_API_KEY', 'TYPESAFE_API_KEY', 'VAPI_API_KEY', 'STRIPE_SECRET_KEY']) {
  delete process.env[key];
}
// NODE_ENV is set by Vitest itself and is read-only on the process env type.
process.env['AUTH_SECRET'] ||= 'test-secret-not-used-in-production-000000';
process.env['INTEGRATION_TOKEN_KEY'] ||= Buffer.alloc(32, 7).toString('base64url');
// Force PGlite in-memory rather than the developer's ./.pglite directory.
delete process.env['DATABASE_URL'];
