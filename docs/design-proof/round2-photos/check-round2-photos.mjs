// Screenshots for round 2, PR 2 (child photos): each demo screen at 390px (deviceScaleFactor 2) on
// the BEFORE checkout (origin/main) and the AFTER checkout (this branch), then composites with the
// Figma frame. Usage:
//   node check-round2-photos.mjs <before checkout> <after checkout> <shots dir>
//   python3 compose.py <shots dir>   (builds the composite PNGs in this folder)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');

const [beforeRoot, afterRoot, outDir] = process.argv.slice(2);
fs.mkdirSync(outDir, { recursive: true });
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json' };

function serve(root) {
  const server = http.createServer((req, res) => {
    const f = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    fs.readFile(f, (e, d) => {
      if (e) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' });
      res.end(d);
    });
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server)));
}

// name, url, demo family, optional action after load
const shots = [
  ['children', 'children.html?demo=1', 'thomas'],
  ['home', 'index.html?demo=1', 'thomas'],
  ['schedule', 'schedule.html?demo=1', 'thomas'],
  ['parent-children', 'children.html?demo=1&as=parent', 'thomas'],
  ['parent-edit', 'children.html?demo=1&as=parent&child=jack', 'thomas', async (page) => {
    await page.click('[data-edit-child]');
    await page.waitForSelector('dialog[open] [data-photo-field]');
  }],
  ['rivera-children', 'children.html?demo=1', 'rivera'],
  ['rivera-home', 'index.html?demo=1', 'rivera'],
  ['parent-home', 'parent.html?demo=1', 'thomas'],
];

const browser = await chromium.launch();
for (const [label, root] of [['before', beforeRoot], ['after', afterRoot]]) {
  const server = await serve(root);
  const base = `http://127.0.0.1:${server.address().port}/`;
  for (const [name, url, family, action] of shots) {
    if (label === 'before' && name === 'parent-edit') continue;
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
    await context.addInitScript((fam) => sessionStorage.setItem('carenest:demo:family', fam), family);
    const page = await context.newPage();
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => (/fonts\.(googleapis|gstatic)/.test(r.request().url()) ? r.continue() : r.abort()));
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    // Console errors, minus the external scripts and fonts this harness blocks on purpose.
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
    page.on('requestfailed', (r) => { if (r.url().startsWith(base)) errors.push(`request failed: ${r.url()}`); });
    page.on('response', (r) => { if (r.url().startsWith(base) && r.status() >= 400) errors.push(`${r.status()}: ${r.url()}`); });
    await page.goto(base + url, { waitUntil: 'networkidle' });
    if (action) await action(page);
    await page.waitForTimeout(700);
    const photos = await page.$$eval('[data-photo]', (els) => els.map((el) => `${el.className}:${el.classList.contains('has-photo')}`));
    const named = await page.$$eval('[data-photo].has-photo', (els) => els.map((el) => `${el.className.split(' ')[0]}=${el.getAttribute('data-photo').replace(/^assets\/demo\//, '')}`));
    await page.screenshot({ path: path.join(outDir, `${label}-${name}.png`), fullPage: !action });
    console.log(label, name, 'errors:', errors.length ? errors : 'none', 'photo avatars:', photos.length, 'loaded:', photos.filter((p) => p.endsWith(':true')).length, named.join(' '));
    await context.close();
  }
  server.close();
}
await browser.close();
