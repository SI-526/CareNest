// Run: node docs/design-proof/align-8-log-care/check-log-care.mjs "$PWD" <outDir> (needs Playwright with Chromium installed globally).
// Slice 8 check: fills the Log Care form in demo mode (Feeding, Snack, steppers, a photo), saves,
// and asserts the entry shows on the child's log with its intake type and photo (and no separate
// Photo Update). Also: keyboard on tiles and steppers, edit round trip, old free text, another
// category, the parent's read-only view. Usage: node s8check.mjs <repoDir> <outDir>
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const [repo, out] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg' };
const server = http.createServer((req, res) => { let p = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (p.endsWith('/')) p += 'index.html'; const f = path.join(repo, p); if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res); });
await new Promise((r) => server.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${server.address().port}`;
const b = await chromium.launch();
let failures = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) { failures++; process.exitCode = 1; } };

async function open(width) {
  const page = await b.newPage({ viewport: { width, height: 900 } });
  const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
  await page.route('**/*', (r) => (/^(data:|blob:|https:\/\/fonts\.)/.test(r.request().url()) || r.request().url().startsWith(base) ? r.continue() : r.abort()));
  return { page, errors };
}
async function shot(page, file) {
  const h = await page.evaluate(() => Math.max(document.documentElement.scrollHeight, document.body.scrollHeight));
  const w = page.viewportSize().width;
  await page.setViewportSize({ width: w, height: Math.min(h, 12000) });
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(out, file) });
  await page.setViewportSize({ width: w, height: 900 });
}

// A fixture photo: a JPEG drawn on a canvas (a plate of apple slices), made in the browser.
async function fixtureJpeg(page) {
  const dataUrl = await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 800; c.height = 600;
    const g = c.getContext('2d');
    g.fillStyle = '#e9dcc7'; g.fillRect(0, 0, 800, 600);
    g.fillStyle = '#ffffff'; g.beginPath(); g.arc(400, 300, 230, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#f3efe6'; g.beginPath(); g.arc(400, 300, 170, 0, Math.PI * 2); g.fill();
    for (let i = 0; i < 7; i++) { g.save(); g.translate(400, 300); g.rotate((i / 7) * Math.PI * 2); g.fillStyle = '#c0392b'; g.beginPath(); g.ellipse(95, 0, 60, 22, 0, 0, Math.PI * 2); g.fill(); g.fillStyle = '#fbeec1'; g.beginPath(); g.ellipse(95, 4, 52, 15, 0, 0, Math.PI * 2); g.fill(); g.restore(); }
    g.fillStyle = '#f5c242'; for (let i = 0; i < 5; i++) g.fillRect(360 + (i % 3) * 30, 270 + Math.floor(i / 3) * 30, 24, 24);
    return c.toDataURL('image/jpeg', 0.85);
  });
  return Buffer.from(dataUrl.split(',')[1], 'base64');
}

const { page, errors } = await open(402);
await page.goto(base + '/care-log.html?demo=1&child=jack#new'); await page.waitForTimeout(1200);
await page.evaluate(() => document.fonts && document.fonts.ready);
ok(await page.isVisible('#session-entry-view'), 'Log Care form is open');
ok((await page.$$('#entry-activity input[type=radio][name=activity]')).length === 6, 'six category tiles are radios');
ok(await page.$eval('.entry-category legend', (e) => e.textContent.trim()) === 'Activity Category', 'tiles are a fieldset named Activity Category');
ok(!(await page.isVisible('#entry-intake-field')) && !(await page.isVisible('#entry-portions')), 'no category: no intake, no steppers');

// Keyboard: arrows move and select within the group.
await page.focus('#entry-activity input[value=feeding]');
await page.keyboard.press('Space');
await page.keyboard.press('ArrowRight');
ok(await page.$eval('#entry-activity input[value=medication]', (e) => e.checked), 'ArrowRight selects Medication');
ok(!(await page.isVisible('#entry-intake-field')), 'Medication hides Intake Type');
await page.keyboard.press('ArrowLeft');
ok(await page.$eval('#entry-activity input[value=feeding]', (e) => e.checked), 'ArrowLeft back to Feeding');
ok(await page.isVisible('#entry-intake-field') && await page.isVisible('#entry-portions'), 'Feeding shows Intake Type and steppers');

await page.click('#entry-intake label:has-text("Snack")');
ok(await page.$eval('#entry-intake input[value=snack]', (e) => e.checked), 'Snack chosen');

// Steppers.
ok(await page.$eval('#entry-offered', (e) => e.getAttribute('aria-valuetext')) === 'Not set', 'offered starts Not set');
ok(await page.$eval('[aria-controls=entry-offered][data-step="-1"]', (e) => e.disabled), 'minus disabled while not set');
await page.click('[aria-controls=entry-offered][data-step="1"]');
ok(await page.$eval('#entry-offered', (e) => e.getAttribute('aria-valuetext')) === '1 serving', '+ picks 1 serving');
ok((await page.textContent('#entry-stepper-live')).includes('Offered Portion: 1 serving'), 'live region announces the new value');
await page.click('[aria-controls=entry-eaten][data-step="1"]');
ok(await page.$eval('#entry-eaten', (e) => e.getAttribute('aria-valuetext')) === 'All', 'eaten + picks All');
ok(await page.$eval('[aria-controls=entry-eaten][data-step="1"]', (e) => e.disabled), 'plus disabled at All (max)');
await page.focus('#entry-eaten'); await page.keyboard.press('ArrowDown');
ok(await page.$eval('#entry-eaten', (e) => e.getAttribute('aria-valuetext')) === 'Most', 'ArrowDown on the spinbutton: Most');
await page.keyboard.press('End');
ok(await page.$eval('#entry-eaten', (e) => e.getAttribute('aria-valuetext')) === 'All', 'End: All');

await page.fill('#entry-name', 'Apple slices & cheese');
await page.fill('#entry-note', 'Served peeled and sliced Honeycrisp apples with dairy-free cheddar cubes at the small table. He ate the whole plate with Beary sitting next to him.');
await page.evaluate(() => document.activeElement && document.activeElement.blur());
await shot(page, 'form-feeding__402.png');
await page.setViewportSize({ width: 1280, height: 900 }); await shot(page, 'form-feeding__1280.png'); await page.setViewportSize({ width: 402, height: 900 });

// Photo.
const jpeg = await fixtureJpeg(page);
fs.writeFileSync(path.join(out, 'fixture-meal.jpg'), jpeg);
await page.setInputFiles('#entry-photo-file', { name: 'meal.jpg', mimeType: 'image/jpeg', buffer: jpeg });
await page.waitForTimeout(300);
ok(await page.isVisible('#entry-photo-preview') && !(await page.isVisible('#entry-photo-add')), 'photo preview replaces the add tile');
await shot(page, 'form-feeding-photo__402.png');

// A save that fails after the photo was posted: the form keeps everything, now says the photo is
// shared, and the retry reuses the posted photo instead of posting it again.
const photosBefore = await page.evaluate(() => window.CareNestStore.getMessages().filter((m) => m.photo).length);
await page.evaluate(() => {
  const real = window.CareNestStore.addSessionEntry;
  window.CareNestStore.addSessionEntry = function () { window.CareNestStore.addSessionEntry = real; throw new Error('Simulated save failure'); };
});
await page.click('#entry-save'); await page.waitForTimeout(1200);
ok(await page.isVisible('#session-entry-view') && await page.isVisible('#entry-error'), 'failed save: the form stays open with an error');
ok((await page.textContent('#entry-photo-remove')).trim() === 'Remove from entry' && await page.isVisible('#entry-photo-shared'), 'failed save: the posted photo says it stays in the album');
await page.click('#entry-save'); await page.waitForTimeout(1500);
ok(!(await page.isVisible('#session-entry-view')) && await page.isVisible('#session-log-view'), 'saved: back on the child log');
const photosAfter = await page.evaluate(() => window.CareNestStore.getMessages().filter((m) => m.photo).length);
ok(photosAfter === photosBefore + 1, `the retry reused the posted photo (photos ${photosBefore} -> ${photosAfter})`);
const card = page.locator('.session-log-entry', { hasText: 'Apple slices & cheese' });
ok(await card.count() === 1, 'the new entry is listed');
ok((await card.locator('.session-log-kind').textContent()).trim() === 'Feeding · Snack', 'kind line shows Feeding · Snack');
ok((await card.locator('.session-log-fact').textContent()).trim() === '1 serving offered • Ate all', 'facts: 1 serving offered • Ate all');
const src = await card.locator('img.session-log-photo').getAttribute('src');
ok(Boolean(src && src.startsWith('data:image/jpeg')), 'the entry shows its photo');
ok(await page.locator('.session-log-entry--photo').count() === 0, 'the attached photo is not also a separate Photo Update');
ok((await page.locator('.session-log-entry', { hasText: 'Whole Milk' }).locator('.session-log-kind').textContent()).includes('Bottle / Formula'), 'seed entry shows Bottle / Formula');
await card.scrollIntoViewIfNeeded();
await shot(page, 'child-log-entry-photo__402.png');
await page.setViewportSize({ width: 1280, height: 900 }); await shot(page, 'child-log-entry-photo__1280.png'); await page.setViewportSize({ width: 402, height: 900 });

// Gallery still has it (a normal photo message).
// Edit round trip.
await card.locator('.session-log-edit').click(); await page.waitForTimeout(600);
ok(await page.$eval('#entry-activity input[value=feeding]', (e) => e.checked) && await page.$eval('#entry-intake input[value=snack]', (e) => e.checked), 'edit loads Feeding + Snack');
ok(await page.$eval('#entry-offered', (e) => e.getAttribute('aria-valuetext')) === '1 serving' && await page.$eval('#entry-eaten', (e) => e.getAttribute('aria-valuetext')) === 'All', 'edit loads the steppers');
ok(Boolean(await page.$eval('#entry-photo-preview', (e) => e.getAttribute('src'))), 'edit shows the attached photo');
ok((await page.textContent('#entry-photo-remove')).trim() === 'Remove from entry' && await page.isVisible('#entry-photo-shared'), 'a posted photo says it only comes off the entry and stays in the album');
await shot(page, 'form-edit-posted-photo__402.png');
// Remove photo keeps focus on something focusable: Add Photo when it shows.
await page.click('#entry-photo-remove'); await page.waitForTimeout(200);
ok(await page.evaluate(() => document.activeElement && document.activeElement.id) === 'entry-photo-add', 'Remove photo: focus moves to Add Photo');
await page.click('#entry-cancel'); await page.waitForTimeout(500);
// With the shift ended, Add Photo is hidden, so the note saying why takes focus.
await page.evaluate(() => window.CareNestStore.endShift()); await page.waitForTimeout(300);
await page.locator('.session-log-entry', { hasText: 'Apple slices & cheese' }).locator('.session-log-edit').click(); await page.waitForTimeout(600);
await page.click('#entry-photo-remove'); await page.waitForTimeout(200);
ok(await page.evaluate(() => document.activeElement && document.activeElement.id) === 'entry-photo-note', 'Remove photo with the shift ended: focus moves to the note');
await page.click('#entry-cancel'); await page.waitForTimeout(500);
await page.evaluate(() => window.CareNestStore.reopenShift()); await page.waitForTimeout(300);
await page.locator('.session-log-entry', { hasText: 'Apple slices & cheese' }).locator('.session-log-edit').click(); await page.waitForTimeout(600);
await page.click('[aria-controls=entry-eaten][data-step="-1"]');
await page.click('#entry-intake label:has-text("Full Meal")');
await page.click('#entry-save'); await page.waitForTimeout(1200);
const card2 = page.locator('.session-log-entry', { hasText: 'Apple slices & cheese' });
ok((await card2.locator('.session-log-kind').textContent()).trim() === 'Feeding · Full Meal', 'edit saved: Full Meal');
ok((await card2.locator('.session-log-fact').textContent()).trim() === '1 serving offered • Ate most', 'edit saved: Ate most');
ok(Boolean(await card2.locator('img.session-log-photo').getAttribute('src')), 'edit kept the photo');

// Seed bottle entry: "6 oz" sits on the ounce list.
await page.locator('.session-log-entry', { hasText: 'Whole Milk' }).locator('.session-log-edit').click(); await page.waitForTimeout(600);
ok(await page.$eval('#entry-intake input[value=bottle_formula]', (e) => e.checked), 'seed entry edit: Bottle / Formula');
ok(await page.$eval('#entry-offered', (e) => e.getAttribute('aria-valuetext')) === '6 oz' && await page.$eval('#entry-offered', (e) => e.getAttribute('aria-valuenow')) === '6', 'seed 6 oz is on the ounce list');
await page.click('#entry-cancel'); await page.waitForTimeout(600);

// Old free text: shown as it is, replaced by the first press.
const oldId = await page.evaluate(() => {
  const key = Object.keys(sessionStorage).find((k) => k.startsWith('carenest:demo:v1:'));
  const st = JSON.parse(sessionStorage.getItem(key));
  const log = st.logs.find((l) => l.title === 'Whole Milk & Afternoon Snack');
  log.offered = 'a small bowl'; log.intakeType = null;
  sessionStorage.setItem(key, JSON.stringify(st));
  return log.id;
});
await page.goto(base + `/care-log.html?demo=1&child=jack#edit=${oldId}`); await page.reload(); await page.waitForTimeout(1200);
ok(await page.$eval('#entry-offered', (e) => e.getAttribute('aria-valuetext')) === 'a small bowl', 'old free text is shown as it is');
await page.click('[aria-controls=entry-offered][data-step="1"]');
ok(await page.$eval('#entry-offered', (e) => e.getAttribute('aria-valuetext')) === '1 serving', 'first + replaces it with a list value');
await page.click('#entry-cancel'); await page.waitForTimeout(600);

// Another category (Figma 421:1282).
await page.goto(base + '/care-log.html?demo=1&child=jack#new'); await page.reload(); await page.waitForTimeout(1200);
await page.click('#entry-activity label:has-text("Nap & Rest")');
ok(!(await page.isVisible('#entry-intake-field')) && !(await page.isVisible('#entry-portions')), 'Nap & Rest: no intake, no steppers');
await page.evaluate(() => document.activeElement && document.activeElement.blur());
await shot(page, 'form-nap__402.png');
await page.setViewportSize({ width: 1280, height: 900 }); await shot(page, 'form-nap__1280.png'); await page.setViewportSize({ width: 402, height: 900 });

// Parent: read only, sees intake and photo.
await page.goto(base + '/care-log.html?demo=1&as=parent&child=jack'); await page.waitForTimeout(1500);
const pc = page.locator('.session-log-entry', { hasText: 'Apple slices & cheese' });
ok(await pc.count() === 1 && (await pc.locator('.session-log-kind').textContent()).includes('Full Meal'), 'parent sees the entry with its intake type');
ok(Boolean(await pc.locator('img.session-log-photo').getAttribute('src')), 'parent sees the photo');
ok(await page.locator('.session-log-edit').count() === 0 && !(await page.isVisible('#session-log-add')), 'parent cannot add or edit');
await pc.scrollIntoViewIfNeeded();
await shot(page, 'parent-child-log__402.png');

// Gallery: the photo is still a shared photo in the album.
await page.goto(base + '/gallery.html?demo=1'); await page.waitForTimeout(1200);
ok(await page.locator('#gallery-list img').count() >= 1, 'the photo is in the family album');

ok(errors.length === 0, 'no page errors ' + errors.join(' | '));
await b.close(); server.close();
console.log(failures ? `${failures} FAILED` : 'ALL PASS');
