// Handover note writer check (demo mode): the sitter adds, edits, and clears the shift's handover
// note on a child's Care Log; the parent reads it with no buttons. Also: the counter and maxlength,
// Cancel restores the saved text, a failed save keeps the draft, focus after each step, 0 page errors.
// Usage: node docs/design-proof/ship-tail-handover/check-handover-writer.mjs <repoDir> [outDir]
import { createRequire } from 'node:module';
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const { chromium } = createRequire(import.meta.url)('playwright');
const root = path.resolve(process.argv[2] || '.');
const out = path.resolve(process.argv[3] || path.join(root, 'docs/design-proof/ship-tail-handover/after'));
fs.mkdirSync(out, { recursive: true });
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/json' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (p.endsWith('/')) p += 'index.html';
  const f = path.join(root, p);
  fs.readFile(f, (e, d) => { if (e) { res.writeHead(404); res.end(); return; } res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); res.end(d); });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await browser0();
async function browser0() { return chromium.launch(); }
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const card = '#session-log-handover';
const vis = (page, sel) => page.isVisible(sel);
const active = (page) => page.evaluate(() => document.activeElement && document.activeElement.id);

for (const width of [402, 1280]) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => (/fonts\.(googleapis|gstatic)/.test(r.request().url()) ? r.continue() : r.abort()));
  const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
  const shot = async (name) => { await page.locator(card).scrollIntoViewIfNeeded(); await page.waitForTimeout(150); await page.screenshot({ path: path.join(out, `${name}__${width}.png`), fullPage: true }); };
  const sitterLog = async () => { await page.goto(`${base}/care-log.html?demo=1&child=jack`); await page.waitForTimeout(800); };
  const w = `[${width}]`;

  // Sitter, the seeded note: text plus Edit, no Add.
  await sitterLog();
  const seed = (await page.textContent('#session-log-handover-text')).trim();
  ok(seed.startsWith('Dad pickup scheduled'), `${w} sitter: seeded note shows`);
  ok(await vis(page, '#session-log-handover-edit') && !(await vis(page, '#session-log-handover-add')), `${w} sitter: Edit shows, Add doesn't`);
  const editBox = await page.locator('#session-log-handover-edit').boundingBox();
  ok(editBox.height >= 44 && editBox.width >= 44, `${w} Edit is at least 44px (${Math.round(editBox.width)}x${Math.round(editBox.height)})`);

  // Edit, change, Cancel: the saved text comes back and focus returns to Edit.
  await page.click('#session-log-handover-edit');
  ok(await active(page) === 'session-log-handover-input', `${w} Edit: focus in the box`);
  ok((await page.inputValue('#session-log-handover-input')) === seed, `${w} Edit: box holds the saved note`);
  ok(/covers the whole shift and shows on every child's log/.test(await page.textContent('#session-log-handover-hint')), `${w} Edit: says the note covers the whole shift`);
  ok(await page.getAttribute('#session-log-handover-input', 'maxlength') === '3000', `${w} maxlength 3000`);
  ok(await page.evaluate(() => { const i = document.getElementById('session-log-handover-input'); return Boolean(i.labels && i.labels.length && i.labels[0].textContent.trim() === 'Handover note'); }), `${w} the box is labelled`);
  await page.fill('#session-log-handover-input', 'Something else');
  ok((await page.textContent('#session-log-handover-count')).trim() === '14 / 3000', `${w} counter follows typing`);
  await page.click('#session-log-handover-cancel'); await page.waitForTimeout(150);
  ok(!(await vis(page, '#session-log-handover-form')) && (await page.textContent('#session-log-handover-text')).trim() === seed, `${w} Cancel restores the saved text`);
  ok(await active(page) === 'session-log-handover-edit', `${w} Cancel: focus back on Edit`);

  // Clear it: Edit, empty the box, Save. The card shows the empty sitter state, focus on Add.
  await page.click('#session-log-handover-edit');
  await page.fill('#session-log-handover-input', '   ');
  await page.click('#session-log-handover-save'); await page.waitForTimeout(300);
  ok(await vis(page, card) && await vis(page, '#session-log-handover-empty') && await vis(page, '#session-log-handover-add'), `${w} cleared: empty state with Add`);
  ok(!(await vis(page, '#session-log-handover-text')) && !(await vis(page, '#session-log-handover-edit')), `${w} cleared: no text, no Edit`);
  ok(await active(page) === 'session-log-handover-add', `${w} cleared: focus on Add`);
  ok((await page.textContent('#app-status')).includes('Handover note cleared.'), `${w} cleared: announced`);
  const addBox = await page.locator('#session-log-handover-add').boundingBox();
  ok(addBox.height >= 44, `${w} Add is at least 44px tall`);
  await shot('sitter-empty');

  // Add: counter and maxlength.
  await page.click('#session-log-handover-add');
  ok(await active(page) === 'session-log-handover-input' && (await page.inputValue('#session-log-handover-input')) === '', `${w} Add: empty box with focus`);
  ok((await page.textContent('#session-log-handover-count')).trim() === '0 / 3000', `${w} Add: counter 0 / 3000`);
  await page.fill('#session-log-handover-input', 'x'.repeat(2995));
  await page.keyboard.press('End'); await page.keyboard.type('abcdefghij');
  ok((await page.inputValue('#session-log-handover-input')).length === 3000, `${w} typing stops at 3000 characters`);
  ok((await page.textContent('#session-log-handover-count')).trim() === '3000 / 3000', `${w} counter 3000 / 3000`);
  const note = 'Dad pickup at 8:00pm.\nBath done, pajamas on. Jack ate all of his dinner.';
  await page.fill('#session-log-handover-input', note);
  await shot('sitter-editing');

  // A failed save keeps the draft and says so.
  await page.evaluate(() => { const real = window.CareNestStore.setHandoffNote; window.CareNestStore.setHandoffNote = function () { window.CareNestStore.setHandoffNote = real; throw new Error('Simulated failure'); }; });
  await page.click('#session-log-handover-save'); await page.waitForTimeout(300);
  ok(await vis(page, '#session-log-handover-error') && /wasn't saved/.test(await page.textContent('#session-log-handover-error')), `${w} failed save: error shows`);
  ok((await page.inputValue('#session-log-handover-input')) === note && await active(page) === 'session-log-handover-input', `${w} failed save: draft kept, focus in the box`);

  // Save: view mode, text with its line break, focus on Edit, announced.
  await page.click('#session-log-handover-save'); await page.waitForTimeout(300);
  ok(!(await vis(page, '#session-log-handover-form')), `${w} saved: form closed`);
  ok((await page.$eval('#session-log-handover-text', (e) => e.innerText)) === note, `${w} saved: note with its line break`);
  ok(await active(page) === 'session-log-handover-edit', `${w} saved: focus on Edit`);
  ok((await page.textContent('#app-status')).includes('Handover note saved.'), `${w} saved: announced`);
  ok(await page.$eval('#session-log-handover-text', (e) => getComputedStyle(e).whiteSpace) === 'pre-line', `${w} pre-line kept`);
  await shot('sitter-filled');

  // The note is for the whole shift: it shows on the other child's log too, and survives a reload.
  await page.goto(`${base}/care-log.html?demo=1&child=kylie`); await page.waitForTimeout(800);
  ok(/Kylie/.test(await page.textContent('#session-log-kids')) && (await page.$eval('#session-log-handover-text', (e) => e.innerText)) === note, `${w} same note on the other child's log`);

  // Plain text only: markup is shown as typed.
  await sitterLog();
  await page.click('#session-log-handover-edit');
  await page.fill('#session-log-handover-input', '<b>bold</b> & <img src=x onerror=alert(1)>');
  await page.click('#session-log-handover-save'); await page.waitForTimeout(300);
  ok(await page.$$eval('#session-log-handover-text *', (n) => n.length) === 0 && (await page.textContent('#session-log-handover-text')).includes('<b>bold</b>'), `${w} markup stays text`);
  await page.click('#session-log-handover-edit'); await page.fill('#session-log-handover-input', note);
  await page.click('#session-log-handover-save'); await page.waitForTimeout(300);

  // Parent: read-only, no buttons, no form.
  await page.goto(`${base}/care-log.html?demo=1&as=parent&child=jack`); await page.waitForTimeout(800);
  ok(await vis(page, card) && (await page.$eval('#session-log-handover-text', (e) => e.innerText)) === note, `${w} parent: sees the note`);
  ok(!(await vis(page, '#session-log-handover-edit')) && !(await vis(page, '#session-log-handover-add')) && !(await vis(page, '#session-log-handover-form')), `${w} parent: no Edit, no Add, no form`);
  ok(await page.$$eval(`${card} button`, (bs) => bs.every((b) => b.hidden || b.closest('[hidden]'))), `${w} parent: every button in the card is hidden`);
  await shot('parent-filled');

  // Sitter clears it; the parent's card is hidden.
  await sitterLog();
  await page.click('#session-log-handover-edit'); await page.fill('#session-log-handover-input', '');
  await page.click('#session-log-handover-save'); await page.waitForTimeout(300);
  await page.goto(`${base}/care-log.html?demo=1&as=parent&child=jack`); await page.waitForTimeout(800);
  ok(!(await vis(page, card)), `${w} parent: cleared note hides the card`);

  ok(errors.length === 0, `${w} 0 page errors (${errors.join(' | ')})`);
  await page.close();
}
await browser.close(); server.close();
console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
