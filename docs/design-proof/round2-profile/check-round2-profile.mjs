// Round 2, Profile (Figma 316:2252 sitter, 316:2360 parent): header card, Personal information,
// Account settings rows, and the Profile management / Notifications sub-views (demo mode).
// Usage: node docs/design-proof/round2-profile/check-round2-profile.mjs <repoDir> [<beforeDir>]
// With <beforeDir> (a checkout of origin/main) it also writes the Figma | Before | After composites.
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const root = path.resolve(process.argv[2]);
const beforeRoot = process.argv[3] ? path.resolve(process.argv[3]) : null;
const out = path.join(root, 'docs/design-proof/round2-profile');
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
async function newPage(width) {
  const context = await browser.newContext({ viewport: { width, height: 844 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => (/fonts\.(googleapis|gstatic)/.test(r.request().url()) ? r.continue() : r.abort()));
  page.on('pageerror', (e) => errors.push(`${width}px: ${e}`));
  // External requests (the Supabase CDN script) are blocked above, which logs "Failed to load
  // resource"; that one is ours, so only a failed request to this server counts.
  page.on('console', (m) => { if (m.type() === 'error' && !/^Failed to load resource/.test(m.text())) errors.push(`${width}px console: ${m.text()}`); });
  page.on('requestfailed', (r) => { if (r.url().startsWith('http://127.0.0.1')) errors.push(`${width}px failed: ${r.url()}`); });
  page.on('response', (r) => { if (r.url().startsWith('http://127.0.0.1') && r.status() >= 400) errors.push(`${width}px ${r.status()}: ${r.url()}`); });
  return page;
}
const visible = (page, sel) => page.isVisible(sel);
// A full-page shot with the fixed bottom nav at the bottom: the viewport grows to the page height
// first (a plain fullPage shot leaves the nav where the first screen ended), then shrinks back.
async function fullShot(page, file) {
  const size = page.viewportSize();
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  await page.setViewportSize({ width: size.width, height: Math.max(size.height, height) });
  await page.waitForTimeout(150);
  await page.screenshot({ path: file, fullPage: true });
  await page.setViewportSize(size);
}
const focusedIsTitle = (page, id) => page.evaluate((id) => document.activeElement && document.activeElement.matches(`#${id} [data-profile-subview-title]`), id);

const after = await serve(root);
const url = (role, hash = '') => `${after.base}/profile.html?demo=1${role === 'parent' ? '&as=parent' : ''}${hash}`;
for (const width of [390, 1280]) {
  for (const role of ['sitter', 'parent']) {
    const tag = `${role} ${width}px`;
    const page = await newPage(width);
    await page.goto(url(role)); await page.waitForTimeout(700);
    const rows = await page.$$eval('.profile-settings-row', (as) => as.map((a) => [a.querySelector('.profile-settings-title').textContent, a.getAttribute('href')]));
    const expected = role === 'parent'
      ? [['Profile management', 'account.html'], ['Manage household', 'manage.html'], ['Notifications', '#profile-notifications']]
      : [['Profile management', '#profile-management'], ['Notifications', '#profile-notifications']];
    ok(JSON.stringify(rows) === JSON.stringify(expected), `${tag}: settings rows ${JSON.stringify(rows)}`);
    const order = await page.evaluate(() => ['.profile-identity', '#profile-info-title', '#profile-settings-title', '[data-sign-out]', '[data-delete-account]', '.account-links'].map((s) => document.querySelector(s)).every((el, i, all) => el && (i === 0 || Boolean(all[i - 1].compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING))));
    ok(order, `${tag}: header, Personal information, Account settings, Log out, Delete, Privacy/Terms in order`);
    ok(!(await page.$('#profile-settings-form')) || !(await visible(page, '#profile-settings-form')), `${tag}: public-profile form not shown on the list`);
    ok(!rows.some(([title]) => title === 'Family info'), `${tag}: no separate Family info row`);
    ok(!(await page.$('text=Login & security')), `${tag}: no Login & security row`);
    // Notifications: open by keyboard (Tab to the row, Enter), heading takes focus, browser back returns.
    const notify = page.locator('.profile-settings-row[href="#profile-notifications"]');
    await notify.focus(); await page.keyboard.press('Enter'); await page.waitForTimeout(200);
    ok(await visible(page, '#profile-notifications') && !(await visible(page, '[data-profile-home]')), `${tag}: Notifications opens from the keyboard and hides the list`);
    ok(await focusedIsTitle(page, 'profile-notifications'), `${tag}: focus on the Notifications heading`);
    if (role === 'parent') {
      ok(!(await page.$('#profile-notifications input[type="checkbox"]')), `${tag}: no switch for the parent`);
      ok(/no push notifications/.test(await page.textContent('#profile-notifications')), `${tag}: honest explanation shown`);
    } else {
      ok(await visible(page, '#profile-notifications input[name="updates"]'), `${tag}: session update reminders switch in Notifications`);
    }
    if (width === 390) await fullShot(page, path.join(out, `after-${role}-notifications.png`));
    await page.goBack(); await page.waitForTimeout(200);
    ok(await visible(page, '[data-profile-home]') && !(await visible(page, '#profile-notifications')), `${tag}: browser back returns to the list`);
    ok(await page.evaluate(() => document.activeElement && document.activeElement.getAttribute('href') === '#profile-notifications'), `${tag}: focus back on the Notifications row`);
    // Back control, by keyboard.
    await notify.click(); await page.waitForTimeout(200);
    await page.locator('#profile-notifications [data-profile-back]').focus(); await page.keyboard.press('Enter'); await page.waitForTimeout(300);
    ok(await visible(page, '[data-profile-home]') && new URL(page.url()).hash === '', `${tag}: Back control returns to the list`);
    if (role === 'sitter') {
      await page.click('.profile-settings-row[href="#profile-management"]'); await page.waitForTimeout(200);
      ok(await visible(page, '#profile-settings-form') && await visible(page, '.profile-preview'), `${tag}: Profile management shows the form and Parent preview`);
      ok(await focusedIsTitle(page, 'profile-management'), `${tag}: focus on the Profile management heading`);
      ok(!(await page.$('#profile-settings-form input[name="updates"]')), `${tag}: reminders switch no longer in the public-profile form`);
      if (width === 390) await fullShot(page, path.join(out, `after-sitter-profile-management.png`));
      // Saving: Notifications then the public profile; neither save undoes the other.
      await page.goBack(); await page.waitForTimeout(200);
      await page.goto(url(role, '#profile-notifications')); await page.waitForTimeout(700);
      ok(await visible(page, '#profile-notifications'), `${tag}: deep link opens Notifications`);
      const was = await page.isChecked('#profile-notifications input[name="updates"]');
      await page.setChecked('#profile-notifications input[name="updates"]', !was);
      await page.click('#profile-notifications-form [type="submit"]'); await page.waitForTimeout(200);
      ok((await page.textContent('#profile-notifications-status')) === 'Notification setting saved.', `${tag}: Notifications saves`);
      await page.click('#profile-notifications [data-profile-back]'); await page.waitForTimeout(200);
      ok(await visible(page, '[data-profile-home]') && page.url().includes('profile.html'), `${tag}: Back from a deep link stays on Profile`);
      await page.click('.profile-settings-row[href="#profile-management"]'); await page.waitForTimeout(200);
      await page.fill('#profile-name', 'Bethany R'); await page.click('#profile-settings-form [type="submit"]'); await page.waitForTimeout(200);
      ok((await page.textContent('#profile-save-status')) === 'Profile saved.', `${tag}: public profile saves`);
      await page.goto(url(role)); await page.waitForTimeout(700);
      ok((await page.textContent('.profile-identity h1')).trim() === 'Bethany R', `${tag}: saved name in the header`);
      await page.click('.profile-settings-row[href="#profile-notifications"]'); await page.waitForTimeout(200);
      ok((await page.isChecked('#profile-notifications input[name="updates"]')) === !was, `${tag}: reminders setting kept after the profile save`);
    } else {
      ok(!(await page.$('#profile-management')), `${tag}: parent has no Profile management sub-view (goes to account.html)`);
    }
    await page.context().close();
  }
}
ok(/href="people\.html"[^>]*>[\s\S]*People and invites/.test(fs.readFileSync(path.join(root, 'manage.html'), 'utf8')), 'manage.html links to People and invites (people.html)');

// Screenshots: list views after, and before (origin/main) when given; then the composites.
async function shoot(base, role, file) {
  const page = await newPage(390);
  await page.goto(`${base}/profile.html?demo=1${role === 'parent' ? '&as=parent' : ''}`); await page.waitForTimeout(800);
  await fullShot(page, file);
  await page.context().close();
}
for (const role of ['sitter', 'parent']) await shoot(after.base, role, path.join(out, `after-${role}-profile.png`));
if (beforeRoot) {
  const before = await serve(beforeRoot);
  const tmp = path.join(out, '.tmp'); fs.mkdirSync(tmp, { recursive: true });
  for (const role of ['sitter', 'parent']) await shoot(before.base, role, path.join(tmp, `before-${role}.png`));
  before.server.close();
  const dataUrl = (f) => `data:image/png;base64,${fs.readFileSync(f).toString('base64')}`;
  for (const [role, frame, name] of [['sitter', '316-2252', 'sitter-profile-vs-316-2252.png'], ['parent', '316-2360', 'parent-profile-vs-316-2360.png']]) {
    const cols = [[`Figma ${frame.replace('-', ':')}`, path.join(root, `docs/design-proof/figma/${frame}.png`)], ['Before (main)', path.join(tmp, `before-${role}.png`)], ['After (this branch)', path.join(out, `after-${role}-profile.png`)]];
    const page = await (await browser.newContext({ viewport: { width: 1250, height: 800 }, deviceScaleFactor: 1.5 })).newPage();
    await page.setContent(`<body style="margin:0;padding:16px;background:#fff;font:600 18px sans-serif;display:flex;gap:20px;align-items:flex-start">${cols.map(([label, f]) => `<figure style="margin:0;width:390px"><figcaption style="margin-bottom:8px">${label} (${role})</figcaption><img style="width:390px;border:1px solid #ccc" src="${dataUrl(f)}"></figure>`).join('')}</body>`);
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(out, name), fullPage: true });
    await page.context().close();
  }
  fs.rmSync(tmp, { recursive: true, force: true });
}
ok(errors.length === 0, `no page or console errors (${errors.join(' | ')})`);
await browser.close(); after.server.close();
console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
