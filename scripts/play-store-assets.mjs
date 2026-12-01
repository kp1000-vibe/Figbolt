/**
 * Draw the Google Play store graphics from the brand mark, so the listing and
 * the app can never drift apart.
 *
 *   node scripts/play-store-assets.mjs
 *
 * Writes docs/play-store/icon-512.png (the store icon, 512x512, no
 * transparency) and docs/play-store/feature-graphic.png (1024x500).
 */
import { mkdirSync, readFileSync } from 'node:fs';
import sharp from 'sharp';

const OUT = 'docs/play-store';
mkdirSync(OUT, { recursive: true });

// The paths, read from the one definition every logo uses.
const src = readFileSync('src/lib/brand-mark.tsx', 'utf8');
const grab = (name) => {
  const block = src.slice(src.indexOf(`export const ${name} =`), src.indexOf(';', src.indexOf(`export const ${name} =`)));
  return [...block.matchAll(/'([^']*)'/g)].map((m) => m[1]).join('');
};
const BODY = grab('MARK_BODY_PATH');
const LEAF = grab('MARK_LEAF_PATH');
if (!BODY || !LEAF) throw new Error('Could not read the brand mark paths.');

const gradient = (id) => `
  <linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="#4a63e0"/><stop offset="0.55" stop-color="#3b4fc8"/><stop offset="1" stop-color="#5b3fc4"/>
  </linearGradient>`;

const mark = (x, y, size) => `
  <g transform="translate(${x} ${y}) scale(${size / 32})">
    <path d="${BODY}" fill="#fff" fill-rule="evenodd"/><path d="${LEAF}" fill="#fff"/>
  </g>`;

// Store icon: full-bleed square; Play applies its own rounded mask.
const icon = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512">
  <defs>${gradient('g')}</defs>
  <rect width="512" height="512" fill="url(#g)"/>
  ${mark(96, 96, 320)}
</svg>`;

// Feature graphic: the night-sky navy of the app's top bar, the tile, and the promise.
const feature = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="500">
  <defs>
    ${gradient('g')}
    <radialGradient id="sky" cx="0.75" cy="0.1" r="1"><stop offset="0" stop-color="#2a2f7a"/><stop offset="1" stop-color="#0b1030"/></radialGradient>
  </defs>
  <rect width="1024" height="500" fill="url(#sky)"/>
  <g fill="#fff" opacity="0.5">
    <circle cx="820" cy="70" r="1.6"/><circle cx="900" cy="140" r="1.2"/><circle cx="960" cy="60" r="1"/><circle cx="700" cy="110" r="1.1"/>
    <circle cx="610" cy="60" r="0.9"/><circle cx="980" cy="210" r="1.3"/><circle cx="760" cy="190" r="0.8"/>
  </g>
  <rect x="96" y="150" width="200" height="200" rx="46" fill="url(#g)"/>
  ${mark(131, 185, 130)}
  <text x="340" y="232" font-family="Segoe UI, Arial, sans-serif" font-size="66" font-weight="700" fill="#fff">Figbolt</text>
  <text x="342" y="290" font-family="Segoe UI, Arial, sans-serif" font-size="32" fill="#c9cdf5">The CRM that keeps itself.</text>
  <text x="342" y="336" font-family="Segoe UI, Arial, sans-serif" font-size="22" fill="#9aa1d6">Calls, recordings, email and DMs, filed for you.</text>
</svg>`;

await sharp(Buffer.from(icon)).flatten({ background: '#3b4fc8' }).png().toFile(`${OUT}/icon-512.png`);
await sharp(Buffer.from(feature)).flatten({ background: '#0b1030' }).png().toFile(`${OUT}/feature-graphic.png`);
console.log(`Wrote ${OUT}/icon-512.png and ${OUT}/feature-graphic.png`);
