// Round 2 tail: child photos end to end, signed in, against the LOCAL Supabase stack only.
// Seeds a family (parent, sitter, one child) through the app's own RPCs, signs in through
// signin.html's local dev form, and drives the real Children page in Chromium at 390px:
//   1. the parent adds a photo with the Edit form; the avatar shows it, the row and object exist;
//   2. the family's sitter sees the photo (detail and list);
//   3. the parent removes it; both fall back to initials, and the object is deleted;
//   4. Delete child when the row delete fails (forced with a routed 500): the photo goes first, so
//      the error says the child was not deleted but their photo was removed.
// Reads the local stack's URL and keys from `supabase status` at runtime (never a real project).
// Usage (stack running, tests/: npm run db:start):
//   node docs/design-proof/round2-tail/check-child-photo-e2e.mjs [repoDir] [outDir]
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const [repoArg, outArg] = process.argv.slice(2);
const repo = path.resolve(repoArg || path.join(here, '../../..'));
const out = path.resolve(outArg || here);
const req = createRequire(path.join(repo, 'tests/package.json'));
const { chromium } = createRequire(import.meta.url)('playwright');
const { createClient } = req('@supabase/supabase-js');

function supabaseStatus() {
  try {
    return execFileSync('npx', ['supabase', 'status', '-o', 'json', '--workdir', repo], { cwd: path.join(repo, 'tests'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch (err) {
    if (err.stdout?.trim().startsWith('{')) return err.stdout;
    throw err;
  }
}
const status = JSON.parse(supabaseStatus());
const API = status.API_URL;
if (!['127.0.0.1', 'localhost'].includes(new URL(API).hostname)) throw new Error(`Refusing to run against non-local Supabase at ${API}`);
const SECRET = status.SECRET_KEY ?? status.SERVICE_ROLE_KEY;
const PUB = status.PUBLISHABLE_KEY ?? status.ANON_KEY;
const PASSWORD = 'local-dev-only-password'; // what signin.html's local dev form signs in with
const opts = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(API, SECRET, opts);
const BUCKET = 'child-photos';
const run = randomUUID().slice(0, 6);
const users = [];
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const must = (r) => { if (r.error) throw r.error; return r.data; };

async function user(label, name) {
  const email = `tail-${label}-${run}@example.test`;
  const u = must(await admin.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true, user_metadata: { full_name: name } }));
  users.push(u.user.id);
  const client = createClient(API, PUB, opts);
  must(await client.auth.signInWithPassword({ email, password: PASSWORD }));
  return { email, client, id: u.user.id };
}

// ---------- seed one family ----------
const parent = await user('parent', 'Mary Tail');
const sitter = await user('sitter', 'Bethany Tail');
const hh = must(await parent.client.rpc('create_household', { household_name: 'Tail Family', acknowledged: true }));
must(await sitter.client.rpc('accept_invite', { invite_token: must(await parent.client.rpc('create_invite', { target_household_id: hh, invite_email: sitter.email })) }));
const child = must(await parent.client.from('children').select('id').eq('household_id', hh).single());
must(await parent.client.from('children').update({ name: 'Jack Tail' }).eq('id', child.id));

// ---------- static server + browser ----------
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
const server = http.createServer((rq, res) => { let p = decodeURIComponent(new URL(rq.url, 'http://x').pathname); if (p.endsWith('/')) p += 'index.html'; const f = path.join(repo, p); if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res); });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch();

async function signedIn(u) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon|ERR_FAILED|GSI_LOGGER/.test(m.text()) && !/accounts\.google\.com/.test((m.location() || {}).url || '')) errors.push(m.text()); });
  await page.goto(base + '/signin.html'); await page.waitForSelector('#dev-email', { timeout: 15000 });
  await page.fill('#dev-email', u.email); await page.click('.dev-signin button[type=submit]');
  await page.waitForURL((url) => !url.pathname.endsWith('signin.html'), { timeout: 15000 });
  await page.waitForTimeout(800);
  return { page, errors, ctx };
}
const hero = '.child-hero .child-avatar';
const avatarState = (page, sel) => page.$eval(sel, (el) => {
  const img = el.querySelector(':scope > img.avatar-photo');
  return { photo: el.classList.contains('has-photo') && Boolean(img && img.complete && img.naturalWidth), text: el.textContent.trim() };
});
const openChild = async (page) => { await page.goto(`${base}/children.html?child=${child.id}`); await page.waitForSelector(hero, { timeout: 15000 }); await page.waitForTimeout(1500); };
const shot = (page, name) => page.screenshot({ path: path.join(out, `${name}__390.png`), fullPage: false });
const objects = async () => ((await admin.storage.from(BUCKET).list(`${hh}/${child.id}`)).data || []).map((f) => `${hh}/${child.id}/${f.name}`);

try {
  // 1. Parent adds a photo through the Children tab's Edit form.
  const p = await signedIn(parent);
  await openChild(p.page);
  let a = await avatarState(p.page, hero);
  ok(!a.photo && a.text === 'JT', `parent: initials before ("${a.text}")`);
  await p.page.click('.child-edit');
  await p.page.waitForSelector('dialog.child-sheet [data-photo-pick]');
  const [chooser] = await Promise.all([p.page.waitForEvent('filechooser'), p.page.click('dialog.child-sheet [data-photo-pick]')]);
  await chooser.setFiles(path.join(repo, 'assets/demo/demo-jack.jpg'));
  await p.page.waitForTimeout(500);
  ok(await p.page.$eval('dialog.child-sheet .child-avatar', (el) => Boolean(el.querySelector('img.avatar-photo'))), 'parent: the form previews the chosen photo');
  ok(await p.page.isVisible('dialog.child-sheet [data-photo-remove]'), 'parent: Remove photo appears');
  await shot(p.page, 'e2e-parent-edit-form');
  await p.page.click('dialog.child-sheet .schedule-save');
  await p.page.waitForFunction((sel) => document.querySelector(sel)?.classList.contains('has-photo'), hero, { timeout: 15000 }).catch(() => {});
  a = await avatarState(p.page, hero);
  ok(a.photo, 'parent: the child avatar shows the photo after Save');
  const row = must(await admin.from('children').select('photo_path').eq('id', child.id).single());
  ok(typeof row.photo_path === 'string' && row.photo_path.startsWith(`${hh}/${child.id}/`), `the row points at the child's folder (${row.photo_path})`);
  ok((await objects()).includes(row.photo_path), 'the object is in child-photos');
  await shot(p.page, 'e2e-parent-with-photo');

  // 2. The family's sitter sees it, on the child page and in the list.
  const s = await signedIn(sitter);
  await openChild(s.page);
  a = await avatarState(s.page, hero);
  ok(a.photo, 'sitter: the child avatar shows the photo');
  ok(!(await s.page.isVisible('.child-edit')), 'sitter: no Edit button');
  await shot(s.page, 'e2e-sitter-with-photo');
  await s.page.goto(`${base}/children.html`); await s.page.waitForTimeout(2000);
  const listPhoto = await s.page.$$eval('.child-avatar', (els) => els.some((el) => el.classList.contains('has-photo')));
  ok(listPhoto, 'sitter: the Children list avatar shows the photo');
  await shot(s.page, 'e2e-sitter-list-with-photo');

  // 3. The parent removes it: initials again, row cleared, object deleted.
  await p.page.click('.child-edit');
  await p.page.waitForSelector('dialog.child-sheet [data-photo-remove]');
  await p.page.click('dialog.child-sheet [data-photo-remove]');
  await p.page.click('dialog.child-sheet .schedule-save');
  await p.page.waitForFunction((sel) => !document.querySelector(sel)?.classList.contains('has-photo'), hero, { timeout: 15000 }).catch(() => {});
  await p.page.waitForTimeout(1000);
  a = await avatarState(p.page, hero);
  ok(!a.photo && a.text === 'JT', `parent: initials after Remove ("${a.text}")`);
  ok(must(await admin.from('children').select('photo_path').eq('id', child.id).single()).photo_path === null, 'the row has no photo_path');
  ok((await objects()).length === 0, 'the object was deleted');
  await shot(p.page, 'e2e-parent-removed');
  await openChild(s.page);
  a = await avatarState(s.page, hero);
  ok(!a.photo && a.text === 'JT', `sitter: initials after the parent removed it ("${a.text}")`);
  await shot(s.page, 'e2e-sitter-removed');

  // 4. Delete child, with the row delete failing after the photo is removed.
  const again = `${hh}/${child.id}/${randomUUID()}.jpg`;
  must(await parent.client.storage.from(BUCKET).upload(again, fs.readFileSync(path.join(repo, 'assets/demo/demo-jack.jpg')), { contentType: 'image/jpeg' }));
  must(await parent.client.from('children').update({ photo_path: again }).eq('id', child.id).select('id'));
  await openChild(p.page);
  ok((await avatarState(p.page, hero)).photo, 'parent: photo back before the delete check');
  const childrenRest = (url) => url.pathname === '/rest/v1/children';
  await p.page.route(childrenRest, (r) => (r.request().method() === 'DELETE'
    ? r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'XX000', message: 'forced by the check' }) })
    : r.continue()));
  await p.page.click('[data-delete-child]');
  await p.page.click('dialog .danger-btn');
  await p.page.waitForSelector('.children-error', { timeout: 15000 });
  const msg = (await p.page.textContent('.children-error')).trim();
  ok(/^Jack was not deleted, but their photo was removed\./.test(msg), `delete error names the removed photo ("${msg}")`);
  ok(must(await admin.from('children').select('id').eq('id', child.id)).length === 1, 'the child row is still there');
  ok((await objects()).length === 0, 'the photo object is gone (removed before the row)');
  await shot(p.page, 'e2e-delete-failed-message');
  await p.page.unroute(childrenRest);
  // Expected: the routed 500 shows up as a console "Failed to load resource" error.
  p.errors.splice(0, p.errors.length, ...p.errors.filter((e) => !/status of 500/.test(e)));

  ok(p.errors.length === 0, `parent: no page or console errors (${p.errors.join(' | ')})`);
  ok(s.errors.length === 0, `sitter: no page or console errors (${s.errors.join(' | ')})`);
} finally {
  await browser.close(); server.close();
  const left = await objects().catch(() => []);
  if (left.length) await admin.storage.from(BUCKET).remove(left);
  await admin.from('households').delete().eq('id', hh);
  for (const id of users) await admin.auth.admin.deleteUser(id).catch(() => {});
}
console.log(fails ? `${fails} FAILED` : 'ALL PASS');
process.exit(fails ? 1 : 0);
