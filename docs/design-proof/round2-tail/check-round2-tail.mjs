// Round 2 tail checks in demo mode (no database):
//  1. The parent's new-photo banner: a sitter's photo arriving from another tab raises it, and
//     View opens the Photos fold before scrolling, so the new photo is on screen and focused.
//  2. People's Back arrow goes to Family info (manage.html).
//  3. Deleting a child still works in the demo (the photo step is skipped there).
// Usage: node docs/design-proof/round2-tail/check-round2-tail.mjs <repoDir>
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const root = path.resolve(process.argv[2] || '.');
const outDir = path.dirname(new URL(import.meta.url).pathname);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json', '.webmanifest': 'application/json' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (p.endsWith('/')) p += 'index.html';
  const f = path.join(root, p);
  fs.readFile(f, (e, d) => { if (e) { res.writeHead(404); res.end(); return; } res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); res.end(d); });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, reducedMotion: 'reduce' });
const page = await ctx.newPage();
await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => (/fonts\.(googleapis|gstatic)/.test(r.request().url()) ? r.continue() : r.abort()));
const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };

// ---- 1. New-photo banner: View opens the Photos fold, then scrolls ----
await page.goto(`${base}/parent.html?demo=1`); await page.waitForTimeout(900);
ok(await page.isHidden('#new-photo-banner'), 'banner starts hidden');
// Close the Photos fold, as a parent who folded it away would have it.
await page.evaluate(() => { document.getElementById('photos-fold').open = false; window.scrollTo(0, 0); });
ok(!(await page.$eval('#photos-fold', (d) => d.open)), 'Photos fold is closed');
// The sitter posts a moment in "another tab": the demo store lives in sessionStorage, and the page
// listens for the storage event, so write the message there and fire the event it would get.
const posted = await page.evaluate(() => {
  const key = window.CareNestAuth.storeKey;
  const state = JSON.parse(sessionStorage.getItem(key));
  const now = Date.now();
  if (!state.shift || state.shift.endedAt) state.shift = { id: 'tail-shift', startedAt: now - 3600e3, endedAt: null, momentAt: now - 60e3, events: [] };
  const c = document.createElement('canvas'); c.width = 8; c.height = 8;
  const g = c.getContext('2d'); g.fillStyle = '#4f9d9a'; g.fillRect(0, 0, 8, 8);
  const id = 'tail-moment-1';
  state.messages.push({ id, kind: 'moment', body: 'Building a block tower', photo: c.toDataURL('image/jpeg'), shiftId: state.shift.id, late: false, sender: 'sitter', sentAt: now });
  sessionStorage.setItem(key, JSON.stringify(state));
  window.dispatchEvent(new StorageEvent('storage', { key }));
  return id;
});
await page.waitForTimeout(600);
ok(await page.isVisible('#new-photo-banner'), 'banner shows after the sitter posts a photo');
ok(/new photo/i.test(await page.textContent('#new-photo-text')), `banner text: "${(await page.textContent('#new-photo-text')).trim()}"`);
ok((await page.getAttribute('#new-photo-link', 'href')) === `#item-${posted}`, 'View points at the new feed item');
ok(!(await page.$eval('#photos-fold', (d) => d.open)), 'Photos fold still closed before View');
await page.screenshot({ path: path.join(outDir, 'banner-before-view__390.png') });
await page.click('#new-photo-link'); await page.waitForTimeout(400);
ok(await page.$eval('#photos-fold', (d) => d.open), 'View opened the Photos fold');
const box = await page.$eval(`#item-${posted}`, (a) => { const r = a.getBoundingClientRect(); return { top: r.top, h: r.height, vh: innerHeight, y: scrollY }; });
ok(box.h > 0 && box.top >= -1 && box.top < box.vh, `the new photo is on screen after View (top ${Math.round(box.top)}px, scrollY ${Math.round(box.y)})`);
ok(box.y > 0, 'the page scrolled');
ok(await page.$eval(`#item-${posted}`, (a) => document.activeElement === a), 'focus moved to the new photo');
ok(await page.isHidden('#new-photo-banner'), 'banner hides after View');
await page.screenshot({ path: path.join(outDir, 'banner-after-view__390.png') });

// ---- 2. People's Back arrow goes to Family info ----
await page.goto(`${base}/people.html?demo=1&as=parent`); await page.waitForTimeout(700);
ok((await page.getAttribute('.people-main .back-btn', 'href')) === 'manage.html', 'People Back arrow points at manage.html');
ok((await page.getAttribute('.people-main .back-btn', 'aria-label')) === 'Back to Family info', 'and is labelled "Back to Family info"');
await page.click('.people-main .back-btn'); await page.waitForTimeout(700);
ok(new URL(page.url()).pathname === '/manage.html' && /Family info/.test(await page.textContent('#manage-title')), 'Back lands on Family info, still in the demo');

// ---- 3. Demo: Delete child still works ----
await page.goto(`${base}/children.html?demo=1&as=parent&child=jack`); await page.waitForTimeout(800);
ok(await page.isVisible('[data-delete-child]'), 'demo parent: Delete Jack is offered');
await page.click('[data-delete-child]'); await page.click('dialog .danger-btn'); await page.waitForTimeout(800);
ok(!(await page.$('.children-error')), 'demo parent: no error after Delete');
const names = await page.$$eval('.child-avatar', (els) => els.length);
ok(!/child=jack/.test(page.url()) && !(await page.textContent('body')).includes('Jack Thomas'), `demo parent: back on the list without Jack (${names} avatars)`);

ok(errors.length === 0, `no page or console errors (${errors.join(' | ')})`);
await browser.close(); server.close();
console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
