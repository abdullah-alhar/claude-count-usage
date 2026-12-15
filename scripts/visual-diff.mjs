// Usage: node scripts/visual-diff.mjs <reference.html> <your-build.html> <width> <height>
// Exits 1 if more than 0.5% of pixels differ. Writes diff.png.
import { chromium } from 'playwright';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';
import fs from 'fs'; import path from 'path';
const [ref, mine, w, h] = process.argv.slice(2);
const browser = await chromium.launch();
const shot = async f => { const p = await browser.newPage({ viewport: { width:+w, height:+h }, deviceScaleFactor: 1 });
  await p.goto('file://' + path.resolve(f)); await p.evaluate(() => document.fonts.ready);
  const b = await p.screenshot(); await p.close(); return PNG.sync.read(b); };
const a = await shot(ref), b = await shot(mine); await browser.close();
const diff = new PNG({ width:+w, height:+h });
const n = pixelmatch(a.data, b.data, diff.data, +w, +h, { threshold: 0.1 });
fs.writeFileSync('diff.png', PNG.sync.write(diff));
const pct = (100 * n / (w * h)).toFixed(2);
console.log(`${n} pixels differ (${pct}%) -> diff.png`);
process.exit(pct > 0.5 ? 1 : 0);
