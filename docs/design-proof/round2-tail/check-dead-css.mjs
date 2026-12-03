// Round 2 tail: removing dead CSS must not change any pixel.
// Serves two checkouts (before and after), screenshots the same demo pages at 390px in each,
// and compares the PNG buffers byte for byte. Also fails on console errors or page errors.
// Usage: node docs/design-proof/round2-tail/check-dead-css.mjs <beforeDir> <afterDir>
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json', '.webmanifest': 'application/json' };
const serve = async (root) => {
  const server = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (p.endsWith('/')) p += 'index.html';
    const f = path.join(root, p);
    fs.readFile(f, (e, d) => { if (e) { res.writeHead(404); res.end(); return; } res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); res.end(d); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
};
const pages = [
  ['home-sitter', 'index.html?demo=1'],
  ['home-parent', 'parent.html?demo=1'],
  ['children', 'children.html?demo=1'],
  ['child-jack', 'children.html?demo=1&child=jack'],
  ['info-where', 'info.html?category=where&demo=1'],
  // Pages whose other dead rules were removed too (Profile, Schedule, Care Log, Gallery, Family info).
  ['profile-sitter', 'profile.html?demo=1'],
  ['profile-parent', 'profile.html?demo=1&as=parent'],
  ['schedule', 'schedule.html?demo=1'],
  ['care-log-jack', 'care-log.html?demo=1&child=jack'],
  ['gallery-parent', 'gallery.html?demo=1&as=parent'],
  ['manage-parent', 'manage.html?demo=1&as=parent'],
];
const saved = new Set(['home-sitter', 'home-parent', 'children', 'child-jack', 'info-where']);
const [beforeDir, afterDir] = process.argv.slice(2).map((d) => path.resolve(d));
const browser = await chromium.launch();
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const shoot = async (dir, only) => {
  const { server, base } = await serve(dir);
  const out = {};
  for (const [name, url] of pages.filter(([n]) => !only || only.includes(n))) {
    // Fresh context per page so demo sessionStorage starts clean and the clock is fixed.
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
    await ctx.addInitScript(() => { const fixed = new Date('2026-12-03T10:00:00').valueOf(); const D = Date; class F extends D { constructor(...a) { super(...(a.length ? a : [fixed])); } static now() { return fixed; } } window.Date = F; });
    const page = await ctx.newPage();
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error' && !/net::ERR_FAILED|Failed to load resource/.test(m.text())) errors.push(m.text()); });
    await page.goto(`${base}/${url}`, { waitUntil: 'networkidle' }); await page.waitForTimeout(900);
    await page.evaluate(async () => { await document.fonts.ready; await Promise.all([...document.images].map((im) => (im.complete ? null : new Promise((r) => { im.onload = im.onerror = r; })))); });
    await page.addStyleTag({ content: '*,*::before,*::after{transition:none!important;animation:none!important;caret-color:transparent!important}' });
    await page.waitForTimeout(100);
    out[name] = { png: await page.screenshot({ fullPage: true }), errors };
    await ctx.close();
  }
  server.close();
  return out;
};
const before = await shoot(beforeDir);
const after = await shoot(afterDir);
// Page load timing (late images, the demo's own timers) can make a single pair differ even for the
// same checkout, so a differing pair is shot again (up to 2 more times) before it counts as a failure.
for (let attempt = 1; attempt <= 2; attempt++) {
  const differ = pages.map(([n]) => n).filter((n) => Buffer.compare(before[n].png, after[n].png) !== 0);
  if (!differ.length) break;
  console.log(`retry ${attempt}: ${differ.join(', ')}`);
  Object.assign(before, await shoot(beforeDir, differ));
  Object.assign(after, await shoot(afterDir, differ));
}
const outDir = path.dirname(new URL(import.meta.url).pathname);
for (const [name] of pages) {
  ok(Buffer.compare(before[name].png, after[name].png) === 0, `${name}: before and after screenshots are byte-identical (${before[name].png.length} bytes)`);
  ok(after[name].errors.length === 0, `${name}: no console or page errors (${after[name].errors.join(' | ')})`);
  if (saved.has(name)) fs.writeFileSync(path.join(outDir, `dead-css-${name}__390.png`), after[name].png);
}
await browser.close();
console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
