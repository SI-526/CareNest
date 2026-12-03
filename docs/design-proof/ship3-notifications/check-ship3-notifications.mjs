// Ship 3: the sitter's "Receive session update reminders" switch is gone from Profile >
// Notifications (nothing could deliver it). Both roles see only "How CareNest alerts you".
// Also checks the sitter's public-profile form still saves in demo, and the console stays clean.
// Usage: node docs/design-proof/ship3-notifications/check-ship3-notifications.mjs <repoDir> <beforeDir>
// <beforeDir> is a checkout of origin/main; writes Before | After composites at 390px.
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const root = path.resolve(process.argv[2]);
const beforeRoot = path.resolve(process.argv[3]);
const out = path.join(root, 'docs/design-proof/ship3-notifications');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json', '.webmanifest': 'application/json' };
async function serve(dir) {
  const server = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (p.endsWith('/')) p += 'index.html';
    const f = path.join(dir, p);
    fs.readFile(f, (e, d) => { if (e) { res.writeHead(404); res.end(); return; } res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); res.end(d); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}
const browser = await chromium.launch();
const errors = [];
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
async function newPage(label) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => (/fonts\.(googleapis|gstatic)/.test(r.request().url()) ? r.continue() : r.abort()));
  page.on('pageerror', (e) => errors.push(`${label}: ${e}`));
  // The blocked Supabase CDN script logs "Failed to load resource"; only our own failures count.
  page.on('console', (m) => { if (m.type() === 'error' && !/^Failed to load resource/.test(m.text())) errors.push(`${label} console: ${m.text()}`); });
  page.on('response', (r) => { if (r.url().startsWith('http://127.0.0.1') && r.status() >= 400) errors.push(`${label} ${r.status()}: ${r.url()}`); });
  return page;
}
const shot = async (page) => page.screenshot({ fullPage: false });
const url = (base, role, hash) => `${base}/profile.html?demo=1${role === 'parent' ? '&as=parent' : ''}${hash}`;

const before = await serve(beforeRoot);
const after = await serve(root);
const shots = {};
for (const role of ['sitter', 'parent']) {
  for (const [label, srv] of [['before', before], ['after', after]]) {
    const page = await newPage(`${label} ${role}`);
    await page.goto(url(srv.base, role, '#profile-notifications')); await page.waitForTimeout(800);
    shots[`${label}-${role}`] = await shot(page);
    if (label === 'after') {
      const tag = `${role} after`;
      ok(await page.isVisible('#profile-notifications'), `${tag}: Notifications sub-view open`);
      ok(!(await page.$('#profile-notifications input')) && !(await page.$('#profile-notifications form')), `${tag}: no switch or form`);
      const sections = await page.$$eval('#profile-notifications .profile-section', (els) => els.map((el) => el.querySelector('h2').textContent));
      ok(JSON.stringify(sections) === '["How CareNest alerts you"]', `${tag}: one section ${JSON.stringify(sections)}`);
      ok(/no push notifications/.test(await page.textContent('#profile-notifications')), `${tag}: explanation shown`);
      ok(!/reminders/i.test(await page.textContent('#profile-notifications')), `${tag}: no mention of reminders`);
      if (role === 'sitter') {
        // Public profile still saves, and a stored wants_updates value survives the save.
        await page.evaluate(() => sessionStorage.setItem('carenest:demo:sitter-profile', JSON.stringify({ updates: false })));
        await page.goto(url(srv.base, role, '#profile-management')); await page.reload(); await page.waitForTimeout(800);
        ok(await page.isVisible('#profile-settings-form'), `${tag}: public-profile form shown`);
        await page.fill('#profile-name', 'Bethany R'); await page.click('#profile-settings-form [type="submit"]'); await page.waitForTimeout(300);
        const status = await page.textContent('#profile-save-status');
        ok(status === 'Profile saved.', `${tag}: public profile saves (status "${status}")`);
        ok(await page.isEnabled('#profile-settings-form [type="submit"]'), `${tag}: Save button enabled`);
        const stored = await page.evaluate(() => JSON.parse(sessionStorage.getItem('carenest:demo:sitter-profile') || '{}'));
        ok(stored.updates === false && stored.name === 'Bethany R', `${tag}: stored reminders value kept, name saved`);
        shots['after-sitter-saved'] = await shot(page);
      }
    }
    await page.context().close();
  }
}

// Composite: labelled columns, drawn in a page from the PNG buffers.
async function composite(file, cols) {
  const page = await browser.newPage({ viewport: { width: 400 * cols.length + 40, height: 900 }, deviceScaleFactor: 1 });
  const html = `<body style="margin:0;padding:20px;background:#eee;font:600 16px system-ui;display:flex;gap:20px">${cols.map(([label, buf]) => `<figure style="margin:0;width:390px"><figcaption style="margin-bottom:8px">${label}</figcaption><img style="width:390px;border:1px solid #bbb" src="data:image/png;base64,${buf.toString('base64')}"></figure>`).join('')}</body>`;
  await page.setContent(html); await page.waitForTimeout(200);
  await page.screenshot({ path: path.join(out, file), fullPage: true, type: 'png' });
  await page.close();
}
await composite('sitter-notifications.png', [['Before (main)', shots['before-sitter']], ['After', shots['after-sitter']]]);
await composite('parent-notifications.png', [['Before (main)', shots['before-parent']], ['After (unchanged)', shots['after-parent']]]);
await composite('sitter-profile-saved.png', [['After: public profile saved', shots['after-sitter-saved']]]);

ok(errors.length === 0, `no page or console errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
await browser.close(); before.server.close(); after.server.close();
console.log(fails ? `${fails} FAILED` : 'ALL PASS');
process.exit(fails ? 1 : 0);
