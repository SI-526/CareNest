// Emergency Contacts on Home when the primary contact is the signed-in parent (SI-526/CareNest#93).
// The parent's Today page (parent.html?demo=1, Mary Ann Thomas, primary contact "mary") reads "You"
// with no Call button and a "Change in Family info" link; the sitter's Home is unchanged.
// Usage: node docs/design-proof/ship3-emergency-you/check-ship3-emergency-you.mjs <repoDir> [<beforeDir>]
// With <beforeDir> (a copy of origin/main) it also writes the parent Before | After composite.
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const root = path.resolve(process.argv[2]);
const beforeRoot = process.argv[3] ? path.resolve(process.argv[3]) : null;
const out = path.join(root, 'docs/design-proof/ship3-emergency-you');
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
async function newPage(tag) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => (/fonts\.(googleapis|gstatic)/.test(r.request().url()) ? r.continue() : r.abort()));
  page.on('pageerror', (e) => errors.push(`${tag}: ${e}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/^Failed to load resource/.test(m.text())) errors.push(`${tag} console: ${m.text()}`); });
  page.on('response', (r) => { if (r.url().startsWith('http://127.0.0.1') && r.status() >= 400) errors.push(`${tag} ${r.status()}: ${r.url()}`); });
  return page;
}
async function open(base, file, tag) {
  const page = await newPage(tag);
  await page.goto(`${base}/${file}?demo=1`); await page.waitForTimeout(800);
  return page;
}
const card = (page) => page.evaluate(() => {
  const c = document.querySelector('#contacts .contact-card');
  if (!c) return null;
  const link = c.querySelector('.contact-change-link');
  return {
    name: c.querySelector('.contact-name').textContent.trim(),
    role: (c.querySelector('.contact-role') || {}).textContent || '',
    phone: (c.querySelector('.contact-phone') || {}).textContent || '',
    call: Boolean(c.querySelector('.call-btn')),
    avatar: Boolean(c.querySelector('.contact-avatar')),
    link: link ? [link.textContent.trim(), link.getAttribute('href')] : null,
  };
});

const after = await serve(root);
const parent = await open(after.base, 'parent.html', 'parent');
const p = await card(parent);
ok(p && p.name === 'You' && p.role === 'Sitters call you first', `parent: card reads You / Sitters call you first (${JSON.stringify(p)})`);
ok(p && p.phone === '588 - 909 - 3489', 'parent: own number still shown');
ok(p && !p.call, 'parent: no Call button');
ok(p && p.avatar, 'parent: avatar stays');
ok(p && JSON.stringify(p.link) === JSON.stringify(['Change in Family info', 'manage.html#primary-contact']), 'parent: Change in Family info links to the primary contact control');
await parent.locator('#contacts .contact-change-link').focus();
ok(await parent.evaluate(() => getComputedStyle(document.activeElement).outlineStyle !== 'none'), 'parent: link has a visible focus outline');
await parent.evaluate(() => document.activeElement.blur());
await parent.locator('#contacts').screenshot({ path: path.join(out, 'after-parent.png') });
await parent.context().close();

const sitter = await open(after.base, 'index.html', 'sitter');
const s = await card(sitter);
ok(s && s.name === 'Mary Ann Thomas' && s.call && !s.link, `sitter: card unchanged with Call button (${JSON.stringify(s)})`);
await sitter.locator('#contacts').screenshot({ path: path.join(out, 'after-sitter.png') });
await sitter.context().close();

const dataUrl = (f) => `data:image/png;base64,${fs.readFileSync(f).toString('base64')}`;
async function composite(cols, name) {
  const page = await (await browser.newContext({ viewport: { width: 860, height: 400 }, deviceScaleFactor: 2 })).newPage();
  await page.setContent(`<body style="margin:0;padding:16px;background:#fff;font:600 16px sans-serif;display:flex;gap:20px;align-items:flex-start">${cols.map(([label, f]) => `<figure style="margin:0;width:390px"><figcaption style="margin-bottom:8px">${label}</figcaption><img style="width:390px;border:1px solid #ccc" src="${dataUrl(f)}"></figure>`).join('')}</body>`);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(out, name), fullPage: true });
  await page.context().close();
}
if (beforeRoot) {
  const before = await serve(beforeRoot);
  const tmp = path.join(out, '.tmp'); fs.mkdirSync(tmp, { recursive: true });
  for (const [file, tag] of [['parent.html', 'parent'], ['index.html', 'sitter']]) {
    const page = await open(before.base, file, `before ${tag}`);
    await page.locator('#contacts').screenshot({ path: path.join(tmp, `before-${tag}.png`) });
    await page.context().close();
  }
  before.server.close();
  await composite([['Before (main), parent Today', path.join(tmp, 'before-parent.png')], ['After (this branch), parent Today', path.join(out, 'after-parent.png')]], 'parent-home-emergency-contacts.png');
  await composite([['Before (main), sitter Home', path.join(tmp, 'before-sitter.png')], ['After (this branch), sitter Home', path.join(out, 'after-sitter.png')]], 'sitter-home-emergency-contacts.png');
  fs.rmSync(tmp, { recursive: true, force: true });
  for (const f of ['after-parent.png', 'after-sitter.png']) fs.rmSync(path.join(out, f));
}
ok(errors.length === 0, `no page or console errors (${errors.join(' | ')})`);
await browser.close(); after.server.close();
console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
