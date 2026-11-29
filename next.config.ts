import type { NextConfig } from 'next';

const dev = process.env.NODE_ENV !== 'production';

/**
 * Everything the app loads is its own: no third-party scripts, fonts, frames
 * or API calls from the browser. The policy says so, which means an injected
 * script could not send data anywhere else, the app cannot be framed, and a
 * form cannot be pointed at another site. Inline scripts stay allowed because
 * Next's own bootstrap and the theme script are inline.
 */
const CSP = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  `connect-src 'self'${dev ? ' ws: wss:' : ''}`,
  "media-src 'self' blob:",
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const config: NextConfig = {
  reactStrictMode: true,
  // PGlite ships a WASM Postgres build and `pg` uses native-ish sockets; neither
  // may be bundled by Turbopack/webpack — they must be required at runtime.
  serverExternalPackages: [
    '@electric-sql/pglite',
    '@electric-sql/pglite-pgvector',
    'pg',
  ],
  typedRoutes: false,
  experimental: {
    // Server Actions carry CRM mutations; keep the payload ceiling tight.
    serverActions: { bodySizeLimit: '4mb' },
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(self), geolocation=()' },
          { key: 'Content-Security-Policy', value: CSP },
          // Browsers ignore this over plain http, so it is harmless locally.
          { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
        ],
      },
      {
        // The service worker must never be served stale: a cached copy would
        // keep running the old caching rules after a fix ships. The CSP
        // limits it to same-origin scripts.
        source: '/sw.js',
        headers: [
          { key: 'Content-Type', value: 'application/javascript; charset=utf-8' },
          { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
          { key: 'Content-Security-Policy', value: "default-src 'self'; script-src 'self'" },
        ],
      },
    ];
  },
};

export default config;
