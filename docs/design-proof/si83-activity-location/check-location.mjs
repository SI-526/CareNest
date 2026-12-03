// SI-83 check: the parent saves, sees, edits and clears an activity's location (demo mode).
// Usage: node docs/design-proof/si83-activity-location/check-location.mjs <repoDir>
// (needs playwright resolvable, for example NODE_PATH=/opt/node-tools/node_modules)
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const root = path.resolve(process.argv[2] || '.');
const outDir = path.dirname(fileURLToPath(import.meta.url));
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/json' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (p.endsWith('/')) p += 'index.html';
  const f = path.join(root, p);
  fs.readFile(f, (e, d) => { if (e) { res.writeHead(404); res.end(); return; } res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); res.end(d); });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch();
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const PLACE = 'Riverside Park, 12 Elm St';

for (const width of [402, 1280]) {
  const page = await browser.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: 2 });
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => (/fonts\.(googleapis|gstatic)/.test(r.request().url()) ? r.continue() : r.abort()));
  const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
  const tag = `${width}px`;
  const openEditor = async () => {
    await page.click('.schedule-edit-button[data-edit-schedule]');
    await page.waitForSelector('dialog.schedule-sheet[open]');
    const title = (await page.textContent('dialog [data-activity-row] b')).trim();
    await page.click('dialog [data-activity-row] [data-edit-activity]');
    await page.waitForSelector('dialog [data-activity-editor] [data-field=location]');
    return title;
  };
  const rowFor = (title) => page.locator('.schedule-activity-list li', { has: page.locator('strong', { hasText: title }) }).first();
  const saveAll = async () => { await page.click('dialog [data-save-activity]'); await page.click('dialog button.schedule-save[value=save]'); await page.waitForSelector('dialog.schedule-sheet', { state: 'detached' }); };

  await page.goto(`${base}/schedule.html?demo=1&as=parent`); await page.waitForTimeout(800);
  ok(await page.isVisible('.schedule-activity-list'), `${tag}: Schedule page shows today's session`);

  // 1. Type a location and save.
  const title = await openEditor();
  const field = page.locator('dialog [data-activity-editor] [data-field=location]');
  ok(await field.evaluate((el) => el.closest('label') && /Location/.test(el.closest('label').textContent) && el.maxLength === 200 && el.placeholder === 'Address or place (optional)'), `${tag}: Location field labelled, max 200, placeholder`);
  await field.fill(`  ${PLACE}  `);
  await page.screenshot({ path: path.join(outDir, `editor-${width}.png`) });
  await saveAll(); await page.waitForTimeout(300);
  const loc = rowFor(title).locator('.schedule-activity-location');
  ok(await loc.count() === 1 && (await loc.textContent()).trim() === PLACE && await loc.locator('svg').count() === 1, `${tag}: "${title}" row shows the pin and trimmed location`);
  await rowFor(title).scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(outDir, `schedule-${width}.png`) });

  // 2. Survives a reload (demo store) and the editor opens prefilled.
  await page.reload(); await page.waitForTimeout(800);
  ok((await rowFor(title).locator('.schedule-activity-location').count()) === 1, `${tag}: location kept after reload`);
  await openEditor();
  ok((await field.inputValue()) === PLACE, `${tag}: editor prefilled with the saved location`);

  // 3. Clear it and save: the location is gone.
  await field.fill('');
  await saveAll(); await page.waitForTimeout(300);
  ok((await rowFor(title).locator('.schedule-activity-location').count()) === 0, `${tag}: cleared location no longer shown`);
  const stored = await page.evaluate((t) => { for (const k of Object.keys(sessionStorage)) { try { const v = JSON.parse(sessionStorage.getItem(k)); const a = v && Array.isArray(v.appointments) && v.appointments.flatMap((x) => x.activities || []).find((x) => x.title === t); if (a) return a.location; } catch (e) {} } return 'missing'; }, title);
  ok(stored === null, `${tag}: cleared location stored as null (got ${JSON.stringify(stored)})`);
  ok(errors.length === 0, `${tag}: no page errors (${errors.join(' | ')})`);
  await page.close();
}
await browser.close(); server.close();
console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
