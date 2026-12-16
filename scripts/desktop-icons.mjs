// Renders the Windows app's tray and app icons from the Dawn SVGs. CHROME=/path/to/chrome node scripts/desktop-icons.mjs, then make icon.ico from the PNGs in /tmp.
import { chromium } from 'playwright';
import fs from 'node:fs';
const root = new URL('..', import.meta.url).pathname;
const logo = root + 'brand/logo';
const big = fs.readFileSync(`${logo}/morrow-icon.svg`, 'utf8');
const dot = big.replace('</svg>', '<circle cx="104" cy="24" r="22" fill="#ff9f0a" stroke="#fff" stroke-width="8"/></svg>');
const b = await chromium.launch({ executablePath: process.env.CHROME });
const p = await b.newPage();
async function shot(svg, size, file) {
  await p.setViewportSize({ width: size, height: size });
  await p.setContent(`<html><body style="margin:0;background:transparent">${svg.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body></html>`);
  await p.screenshot({ path: file, omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
}
const out = root + 'desktop/icons';
await shot(big, 16, `${out}/tray.png`); await shot(big, 32, `${out}/tray@2x.png`);
await shot(dot, 16, `${out}/tray-dot.png`); await shot(dot, 32, `${out}/tray-dot@2x.png`);
// Every size uses the same Dawn mark as the extension and the README, so the app looks the same everywhere.
for (const s of [16, 24, 32, 48]) await shot(big, s, `/tmp/ico-${s}.png`);
for (const s of [64, 128, 256]) await shot(big, s, s === 256 ? `${out}/icon256.png` : `/tmp/ico-${s}.png`);
await shot(big, 128, `${out}/icon128.png`);
await b.close();
