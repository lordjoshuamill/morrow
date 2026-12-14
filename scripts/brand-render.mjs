// Renders icons, the store icon and the brand sheet from brand/logo with Chromium.
// Usage: CHROME=/path/to/chrome node scripts/brand-render.mjs
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';

const logo = (f) => readFileSync(`brand/logo/${f}`, 'utf8');
const font = `@font-face{font-family:"Instrument Sans";src:url(data:font/woff2;base64,${readFileSync('static/fonts/InstrumentSans.woff2').toString('base64')}) format("woff2");font-weight:400 700}`;
const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ['--no-sandbox', '--allow-file-access-from-files'] });
const page = await browser.newPage();

async function shoot(html, w, h, path, transparent = true) {
  await page.setViewportSize({ width: w, height: h });
  await page.setContent(`<!doctype html><style>${font}html,body{margin:0;width:${w}px;height:${h}px;overflow:hidden;${transparent ? 'background:transparent' : ''}}svg{display:block}</style>${html}`);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path, omitBackground: transparent });
}

const icon = logo('morrow-icon.svg').replace(/width="24" height="24"/, 'width="100%" height="100%"');
for (const s of [16, 32, 48, 128]) await shoot(icon, s, s, `static/icons/icon${s}.png`);
// Store icon: 96 px artwork inside 128 px with transparent padding, as the store asks.
await shoot(`<div style="padding:16px">${icon.replace('width="100%" height="100%"', 'width="96" height="96"')}</div>`, 128, 128, 'store/store-icon-128.png');
for (const f of ['morrow-icon', 'morrow-lockup-ink', 'morrow-lockup-paper']) {
  const svg = logo(`${f}.svg`);
  const [, w, h] = svg.match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/);
  const k = f === 'morrow-icon' ? 512 / Number(w) : 2;
  await shoot(svg.replace(/width="[\d.]+" height="[\d.]+"/, `width="${Number(w) * k}" height="${Number(h) * k}"`), Math.round(w * k), Math.round(h * k), `brand/logo/${f}.png`);
}

const sw = (name, hex, ink = '#17201B') => `<div class="sw"><i style="background:${hex};color:${ink}">Aa</i><b>${name}</b><span>${hex}</span></div>`;
await shoot(`<style>
body{background:#F3F5F1;color:#17201B;font-family:"Instrument Sans";padding:88px 96px;box-sizing:border-box}
.top{display:flex;justify-content:space-between;align-items:flex-end;border-bottom:1px solid #DCE1DA;padding-bottom:56px}
.top p{max-width:34ch;color:#5B675F;font-size:19px;line-height:1.5;margin:0}
.grid{display:grid;grid-template-columns:1.1fr 1fr 1fr;gap:64px;margin-top:56px}
h2{font-size:14px;font-weight:600;color:#5B675F;margin:0 0 20px}
.sw{display:grid;grid-template-columns:56px 1fr auto;align-items:center;gap:14px;padding:8px 0;border-bottom:1px solid #DCE1DA;font-size:15px}
.sw i{width:56px;height:40px;border-radius:8px;display:grid;place-items:center;font-style:normal;font-weight:600;border:1px solid rgba(0,0,0,.06)}
.sw span{color:#5B675F;font-variant-numeric:tabular-nums}
.type .big{font-size:64px;font-weight:600;letter-spacing:-.03em;line-height:1}
.type .body{font-size:17px;line-height:1.5;color:#5B675F;margin-top:16px;max-width:30ch}
.marks{display:flex;gap:20px;align-items:center}
.marks .dark{background:#111613;border-radius:14px;padding:22px 26px}
.rule{font-size:15px;line-height:1.55;color:#17201B;margin:18px 0 0;padding:0;list-style:none}
.rule li{padding:6px 0;border-bottom:1px solid #DCE1DA}
</style>
<div class="top">${logo('morrow-lockup-ink.svg')}<p>Morrow sorts your Gmail and leaves reply drafts by morning. The brand is quiet: one mark, one typeface, one blue.</p></div>
<div class="grid">
 <div><h2>Colour</h2>${sw('Morning', '#2445C8', '#FFFFFF')}${sw('Ink', '#17201B', '#F3F5F1')}${sw('Paper', '#F3F5F1')}${sw('Mist', '#DCE1DA')}${sw('Dusk', '#111613', '#8EA4FF')}</div>
 <div class="type"><h2>Type</h2><div class="big">Instrument Sans</div><div class="body">Semibold for names and headings, regular for everything else. Sentence case, tight tracking on large sizes.</div></div>
 <div><h2>Mark</h2><div class="marks">${logo('morrow-icon.svg').replace('width="24" height="24"', 'width="88" height="88"')}<div class="dark">${logo('morrow-lockup-paper.svg').replace(/width="[\d.]+" height="68"/, 'width="190" height="34"')}</div></div>
 <ul class="rule"><li>The sun's upper half, lifted just off the horizon.</li><li>Morning blue on paper, or white on Morning.</li><li>The name is always lowercase: morrow.</li></ul></div>
</div>`, 1600, 820, 'brand/morrow-brand.png', false);
await browser.close();
console.log('Rendered icons and brand sheet');
