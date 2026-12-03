// Round 2, PR 1: Home matches the Figma 153:5 card set, extras folded (sitter and parent).
// Usage: node docs/design-proof/round2-home/check-round2-home.mjs <beforeRepoDir> <afterRepoDir>
// Takes 390px demo screenshots of both checkouts, checks the after checkout (cards, folds closed,
// emergency fold opens, no page errors at 390px and 1280px), and builds the composites.
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const [beforeDir, afterDir] = process.argv.slice(2).map((p) => path.resolve(p));
const out = path.join(afterDir, 'docs/design-proof/round2-home');
const tmp = path.join(out, '.tmp'); fs.mkdirSync(tmp, { recursive: true });
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json', '.webmanifest': 'application/json' };
function serve(root) {
  const server = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (p.endsWith('/')) p += 'index.html';
    const f = path.join(root, p);
    fs.readFile(f, (e, d) => { if (e) { res.writeHead(404); res.end(); return; } res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); res.end(d); });
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, base: `http://127.0.0.1:${server.address().port}` })));
}
const browser = await chromium.launch();
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
async function open(base, url, width) {
  const ctx = await browser.newContext({ viewport: { width, height: 844 }, deviceScaleFactor: width > 500 ? 1 : 2 });
  const page = await ctx.newPage();
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => (/fonts\.(googleapis|gstatic)/.test(r.request().url()) ? r.continue() : r.abort()));
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await page.goto(base + url); await page.waitForTimeout(1200);
  return { ctx, page, errors };
}
const pages = { sitter: '/index.html?demo=1', parent: '/parent.html?demo=1' };
const before = await serve(beforeDir); const after = await serve(afterDir);
for (const [who, url] of Object.entries(pages)) {
  for (const [label, srv] of [['before', before], ['after', after]]) {
    const { ctx, page } = await open(srv.base, url, 390);
    await page.screenshot({ path: path.join(tmp, `${who}-${label}.png`), fullPage: true });
    await ctx.close();
  }
}
// ---- checks on the after checkout ----
for (const width of [390, 1280]) {
  for (const [who, url] of Object.entries(pages)) {
    const { ctx, page, errors } = await open(after.base, url, width);
    const tag = `${who} @${width}`;
    ok(await page.isVisible('#contacts .contact-card, #contacts .contacts-empty'), `${tag}: Emergency Contacts card`);
    ok(await page.$$eval('details[open]', (d) => d.length) === 0, `${tag}: every fold starts closed`);
    ok(await page.isVisible('[data-emergency-fold] > summary'), `${tag}: emergency fold summary inside Emergency Contacts`);
    ok(!(await page.isVisible('[data-emergency-fold] .emergency-callout')), `${tag}: emergency callout hidden until opened`);
    ok(await page.$$eval('#allergies, #whats-next, .side-column, #know-grid, #emergency-entry', (n) => n.length) === 0, `${tag}: Allergies, What's next, Good to Know and the side emergency card are gone`);
    const order = await page.$$eval('main section.panel[id]', (s) => s.filter((x) => !x.hidden).map((x) => x.id));
    console.log(`     ${tag} card order: ${order.join(', ')}`);
    if (who === 'sitter') {
      ok(JSON.stringify(order) === JSON.stringify(['contacts', 'important-today', 'checklist', 'todo-panel']), `${tag}: Figma order after the shift card`);
      ok(await page.$$eval('#schedule-list [aria-expanded="true"]', (n) => n.length) === 0, `${tag}: schedule rows start collapsed`);
      ok(await page.$$eval('#schedule-list .schedule-check, #schedule-list [data-complete], #schedule-list button', (n) => n.length) > 0, `${tag}: schedule rows and check circles still there`);
    } else {
      ok(JSON.stringify(order.slice(0, 5)) === JSON.stringify(['day-status', 'contacts', 'important-today', 'parent-schedule', 'todo-panel']), `${tag}: Figma order, then extras`);
      ok(await page.isVisible('#care-log-fold > summary') && await page.isVisible('#photos-fold > summary'), `${tag}: Care log and Photos are folds`);
      const meta = (await page.textContent('#photos-fold-meta')).trim();
      ok(meta.length > 0, `${tag}: Photos summary says "${meta}"`);
    }
    // Open the emergency fold with the keyboard and check its content.
    await page.focus('[data-emergency-fold] > summary'); await page.keyboard.press('Enter'); await page.waitForTimeout(200);
    ok(await page.isVisible('[data-emergency-fold] .emergency-callout') && await page.isVisible('[data-emergency-fold] .emergency-fold-link'), `${tag}: Enter opens the fold (callout, steps, link)`);
    if (width === 390) {
      const box = await page.$('#contacts');
      await box.screenshot({ path: path.join(tmp, `${who}-expanded.png`) });
    } else {
      await page.screenshot({ path: path.join(tmp, `${who}-1280.png`), fullPage: true });
    }
    if (who === 'parent') {
      await page.click('#photos-fold > summary'); await page.waitForTimeout(200);
      ok(await page.$eval('#photos-fold', (d) => d.open), `${tag}: Photos fold opens`);
      await page.goto(after.base + '/parent.html?demo=1#album'); await page.waitForTimeout(800);
      ok(await page.$eval('#photos-fold', (d) => d.open) && !(await page.isVisible('#photos-fold > summary')) && !(await page.isVisible('#contacts')), `${tag}: album view shows the photo list without the fold`);
    }
    ok(errors.length === 0, `${tag}: no console or page errors (${errors.join(' | ')})`);
    await ctx.close();
  }
}
// ---- composites: Figma | Before | After ----
const figma = path.join(afterDir, 'docs/design-proof/figma/153-5.png');
const img = (f) => `data:image/png;base64,${fs.readFileSync(f).toString('base64')}`;
async function composite(file, cols) {
  const page = await browser.newPage({ viewport: { width: 390 * cols.length + 24 * (cols.length + 1), height: 400 }, deviceScaleFactor: 1 });
  await page.setContent(`<body style="margin:0;background:#e9ecef;font:600 15px system-ui"><div style="display:flex;gap:24px;padding:24px;align-items:flex-start">${cols
    .map(([label, src]) => `<figure style="margin:0;width:390px"><figcaption style="margin-bottom:8px;color:#1b2a4a">${label}</figcaption><img src="${img(src)}" style="width:390px;display:block;background:#fff"></figure>`)
    .join('')}</div></body>`);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(out, file), fullPage: true });
  await page.close();
}
await composite('sitter-home-vs-153-5.png', [['Figma 153:5 (sitter Home)', figma], ['Before (main)', path.join(tmp, 'sitter-before.png')], ['After (this PR)', path.join(tmp, 'sitter-after.png')]]);
await composite('parent-home.png', [['No parent frame in Figma; sitter 153:5 shown', figma], ['Before (main)', path.join(tmp, 'parent-before.png')], ['After (this PR)', path.join(tmp, 'parent-after.png')]]);
await composite('emergency-fold-expanded.png', [['Sitter: emergency fold opened', path.join(tmp, 'sitter-expanded.png')], ['Parent: emergency fold opened', path.join(tmp, 'parent-expanded.png')]]);
await browser.close(); before.server.close(); after.server.close();
console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
