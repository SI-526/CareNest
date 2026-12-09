// Slice 9 check: Shift Handover Readiness on the child's Care Log (demo mode).
// Usage: node docs/design-proof/align-9-handover/check-handover.mjs <repoDir>
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const root = path.resolve(process.argv[2]);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/json' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (p.endsWith('/')) p += 'index.html';
  const f = path.join(root, p);
  fs.readFile(f, (e, d) => { if (e) { res.writeHead(404); res.end(); return; } res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); res.end(d); });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 402, height: 900 } });
await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => (/fonts\.(googleapis|gstatic)/.test(r.request().url()) ? r.continue() : r.abort()));
const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const card = '#session-log-handover';
for (const role of ['', '&as=parent']) {
  const who = role ? 'parent' : 'sitter';
  await page.goto(`${base}/care-log.html?demo=1${role}&child=jack`); await page.waitForTimeout(800);
  ok(await page.isVisible(card), `${who}: card shows for the Thomas sample`);
  ok((await page.textContent(`${card} h3`)).trim() === 'Shift Handover Readiness', `${who}: title`);
  ok((await page.textContent('#session-log-handover-text')).startsWith('Dad pickup scheduled for 8:00pm.'), `${who}: note text`);
  const after = await page.evaluate(() => { const l = document.getElementById('session-log-list'); const c = document.getElementById('session-log-handover'); return Boolean(l.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING); });
  ok(after, `${who}: card comes after the timeline`);
  const chip = page.locator('#session-log-filters button', { hasText: 'Feeding' });
  if (await chip.count()) { await chip.first().click(); await page.waitForTimeout(200); ok(await page.isVisible(card), `${who}: still shown under the Feeding filter`); }
  ok(await page.$eval(card, (c) => c.tagName === 'SECTION' && c.getAttribute('aria-labelledby') === 'session-log-handover-title'), `${who}: labelled section`);
}
// Rivera sample: no handoff note, so the card is hidden. Switch with the family bar.
await page.goto(`${base}/care-log.html?demo=1`); await page.waitForTimeout(800);
const sel = await page.$('#family-bar-select');
if (sel) {
  const opts = await page.$$eval('#family-bar-select option', (os) => os.map((o) => [o.value, o.textContent]));
  const riv = opts.find(([, t]) => /rivera/i.test(t));
  ok(Boolean(riv), 'Rivera family is in the family bar');
  if (riv) { await page.selectOption('#family-bar-select', riv[0]); await page.waitForTimeout(1000); }
}
await page.goto(`${base}/care-log.html?demo=1&child=sofia`); await page.waitForTimeout(800);
ok((await page.textContent('#session-log-family')).match(/Rivera/i), 'on the Rivera child log');
// Since the writer (ship-tail-handover): the sitter sees an empty card with Add; the parent sees
// none (checked last, below, because the demo keeps the parent role once chosen).
ok(await page.isVisible(card) && await page.isVisible('#session-log-handover-add') && !(await page.isVisible('#session-log-handover-text')), 'Rivera (no note), sitter: empty card with Add');
// A blank note also hides it.
await page.evaluate(() => { for (const k of Object.keys(sessionStorage)) { if (!k.startsWith('carenest:demo')) continue; try { const v = JSON.parse(sessionStorage.getItem(k)); if (v && v.shift) { v.shift.handoffNote = '   '; sessionStorage.setItem(k, JSON.stringify(v)); } } catch (e) {} } });
const opts2 = await page.$$eval('#family-bar-select option', (os) => os.map((o) => [o.value, o.textContent]));
const tho = opts2.find(([, t]) => /thomas/i.test(t));
await page.goto(`${base}/care-log.html?demo=1`); await page.waitForTimeout(600);
if (tho) { await page.selectOption('#family-bar-select', tho[0]); await page.waitForTimeout(1000); }
await page.goto(`${base}/care-log.html?demo=1&child=jack`); await page.waitForTimeout(800);
ok(/Thomas/i.test(await page.textContent('#session-log-family')) && (await page.locator('#session-log-list li').count()) > 0, 'back on the Thomas child log with entries');
ok(await page.isVisible('#session-log-handover-add') && !(await page.isVisible('#session-log-handover-text')), 'blank note, sitter: empty card with Add');
await page.goto(`${base}/care-log.html?demo=1&as=parent&child=jack`); await page.waitForTimeout(800);
ok(!(await page.isVisible(card)), 'blank note, parent: card hidden');
ok(errors.length === 0, `no page errors (${errors.join(' | ')})`);
await browser.close(); server.close();
console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
