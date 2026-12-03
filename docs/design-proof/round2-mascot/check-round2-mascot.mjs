// Round 2, PR 4: the chick mascot in the Home welcome row (both roles) and the empty Profile identity.
// Usage: node docs/design-proof/round2-mascot/check-round2-mascot.mjs <beforeDir> <afterDir>
// Checks the mascot markup and console errors (390px and 1280px), then writes Figma | Before | After composites.
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const [beforeDir, afterDir] = process.argv.slice(2).map((d) => path.resolve(d));
const outDir = path.join(afterDir, 'docs/design-proof/round2-mascot');
const figmaDir = path.join(afterDir, 'docs/design-proof/figma');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json', '.webmanifest': 'application/json' };
async function serve(root) {
  const server = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (p.endsWith('/')) p += 'index.html';
    const f = path.join(root, p);
    fs.readFile(f, (e, d) => { if (e) { res.writeHead(404); res.end(); return; } res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); res.end(d); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}
const browser = await chromium.launch();
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
// An empty demo sitter profile (no name, no phone) shows the Profile tab's "Default profile photo" state.
const emptyProfile = () => sessionStorage.setItem('carenest:demo:sitter-profile', JSON.stringify({ name: '', phone: '' }));
const shots = [
  { key: 'sitter-home', url: '/index.html?demo=1', clip: 330, figma: '153-5.png', figmaClip: 285 },
  { key: 'parent-home', url: '/parent.html?demo=1', clip: 330 },
  { key: 'profile-empty', url: '/profile.html?demo=1', clip: 330, figma: '316-2360.png', figmaClip: 400, init: emptyProfile },
];
async function capture(root, width, check) {
  const { server, base } = await serve(root);
  const out = {};
  for (const s of shots) {
    const ctx = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 2 });
    if (s.init) await ctx.addInitScript(s.init);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await page.goto(base + s.url); await page.waitForTimeout(1200);
    if (check) {
      ok(errors.length === 0, `${s.key} @${width}px: no console errors (${errors.join(' | ')})`);
      const img = s.key === 'profile-empty' ? '.profile-id-avatar--empty img' : '.home-mascot';
      const info = await page.$eval(img, (el) => ({ src: el.getAttribute('src'), alt: el.getAttribute('alt'), w: el.getAttribute('width'), h: el.getAttribute('height'), box: el.getBoundingClientRect().width, loaded: el.complete && el.naturalWidth > 0 })).catch(() => null);
      ok(info && info.src === 'assets/mascot-chick.png' && info.alt === '' && info.w === '40' && info.h === '40' && info.box === 40 && info.loaded, `${s.key} @${width}px: chick img, alt="", 40x40, loaded (${JSON.stringify(info)})`);
      if (s.key !== 'profile-empty') {
        const heading = await page.textContent(s.key === 'sitter-home' ? '#profile-heading' : '#parent-greeting');
        ok(/^(Welcome|Hi) \S/.test(heading.trim()), `${s.key} @${width}px: welcome text stays the accessible content ("${heading.trim()}")`);
        ok((await page.locator('.home-header .contact-initials, .parent-header .contact-initials').count()) === 0, `${s.key} @${width}px: no initials avatar in the welcome row`);
      }
    }
    if (width === 390) out[s.key] = await page.screenshot({ clip: { x: 0, y: 0, width, height: s.clip } });
    await ctx.close();
  }
  server.close();
  return out;
}
const before = await capture(beforeDir, 390, false);
const after = await capture(afterDir, 390, true);
await capture(afterDir, 1280, true);
// Composite: label over each column, all scaled to 390px wide.
const uri = (buf, type = 'png') => `data:image/${type};base64,${buf.toString('base64')}`;
async function composite(name, cols) {
  const page = await browser.newPage({ viewport: { width: 390 * cols.length + 16 * (cols.length + 1), height: 400 }, deviceScaleFactor: 1 });
  const html = `<body style="margin:0;padding:16px;background:#ddd;font:600 22px system-ui;display:flex;gap:16px;align-items:flex-start">${cols.map(([label, src, clipH]) => `<figure style="margin:0;width:390px"><figcaption style="padding:0 0 8px">${label}</figcaption><div style="width:390px;${clipH ? `height:${clipH}px;` : ''}overflow:hidden;background:#fff"><img src="${src}" style="width:390px;display:block"></div></figure>`).join('')}</body>`;
  await page.setContent(html); await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(outDir, name), fullPage: true });
  await page.close();
}
const figma = (f) => uri(fs.readFileSync(path.join(figmaDir, f)));
const s = Object.fromEntries(shots.map((x) => [x.key, x]));
await composite('sitter-home-vs-153-5.png', [['Figma 153:5', figma('153-5.png'), s['sitter-home'].figmaClip * 390 / 402], ['Before (main)', uri(before['sitter-home'])], ['After', uri(after['sitter-home'])]]);
await composite('parent-home.png', [['Before (main)', uri(before['parent-home'])], ['After', uri(after['parent-home'])]]);
await composite('profile-empty-vs-316-2360.png', [['Figma 316:2360', figma('316-2360.png'), s['profile-empty'].figmaClip * 390 / 432], ['Before (main)', uri(before['profile-empty'])], ['After', uri(after['profile-empty'])]]);
await browser.close();
console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
