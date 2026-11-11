/**
 * Draw the Android launcher icons and splash screens from the app's own icon
 * route, so the phone app and the website can never drift apart.
 *
 *   node scripts/android-icons.mjs [baseUrl]
 *
 * Needs the app running (any local server will do) and the `android/` project
 * created by `npx cap add android`. Safe to run again after changing the logo.
 */
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const BASE = process.argv[2] ?? 'http://localhost:3400';
const RES = 'android/app/src/main/res';
const NAVY = '#0b1030';

if (!existsSync(RES)) {
  console.error('No android/ project. Run `npx cap add android` first.');
  process.exit(1);
}

async function icon(file) {
  const res = await fetch(`${BASE}/icons/${file}`);
  if (!res.ok) throw new Error(`${file}: ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

const square = await icon('512.png');
const maskable = await icon('maskable-512.png');

// Launcher icons: legacy square and round, plus the adaptive foreground
// (which the launcher crops, so it uses the full-bleed maskable drawing).
const DENSITIES = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
for (const [name, scale] of Object.entries(DENSITIES)) {
  const dir = path.join(RES, `mipmap-${name}`);
  const legacy = Math.round(48 * scale);
  const adaptive = Math.round(108 * scale);
  await sharp(square).resize(legacy, legacy).png().toFile(path.join(dir, 'ic_launcher.png'));
  const circle = Buffer.from(`<svg width="${legacy}" height="${legacy}"><circle cx="${legacy / 2}" cy="${legacy / 2}" r="${legacy / 2}"/></svg>`);
  await sharp(maskable).resize(legacy, legacy).composite([{ input: circle, blend: 'dest-in' }]).png().toFile(path.join(dir, 'ic_launcher_round.png'));
  await sharp(maskable).resize(adaptive, adaptive).png().toFile(path.join(dir, 'ic_launcher_foreground.png'));
}

// Splash screens: the icon centred on the night-sky navy, at whatever size
// each existing splash file already is.
let splashes = 0;
for (const dir of readdirSync(RES).filter((d) => d.startsWith('drawable'))) {
  const file = path.join(RES, dir, 'splash.png');
  if (!existsSync(file)) continue;
  const { width, height } = await sharp(file).metadata();
  const logo = Math.round(Math.min(width, height) * 0.28);
  const mark = await sharp(square).resize(logo, logo).png().toBuffer();
  await sharp({ create: { width, height, channels: 4, background: NAVY } })
    .composite([{ input: mark, gravity: 'centre' }])
    .png()
    .toFile(file + '.tmp');
  const { renameSync } = await import('node:fs');
  renameSync(file + '.tmp', file);
  splashes++;
}

console.log(`Wrote launcher icons for ${Object.keys(DENSITIES).length} densities and ${splashes} splash screens.`);
