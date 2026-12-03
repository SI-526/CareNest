// SI-83 signed-in verification, live against the LOCAL Supabase stack (tests/: npm run db:start).
// Seeds one family (parent, sitter, one child, a session today) through the app's own RPCs, then
// drives the real pages in Chromium at 402 and 1280 wide:
//   1. parent pages render, 2. sitter pages render without parent-only controls, 3. Log out,
//   4. Delete my account (a throwaway sitter only), 5. no-family Children state,
//   6. the ended-shift locked state on Home and Care Log.
// Reads the local stack's URL and keys from `supabase status` at runtime (never a real project).
// Usage: NODE_PATH=/opt/node-tools/node_modules node docs/design-proof/si83-signed-in/check-signed-in.mjs [repoDir] [outDir]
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
fs.mkdirSync(out, { recursive: true });

function supabaseStatus() {
  try {
    return execFileSync('npx', ['supabase', 'status', '-o', 'json', '--workdir', repo], {
      cwd: path.join(repo, 'tests'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch (err) {
    if (err.stdout?.trim().startsWith('{')) return err.stdout;
    throw err;
  }
}
const status = JSON.parse(supabaseStatus());
const API = status.API_URL;
const SECRET = status.SECRET_KEY ?? status.SERVICE_ROLE_KEY;
const PUB = status.PUBLISHABLE_KEY ?? status.ANON_KEY;
const PASSWORD = 'local-dev-only-password';
const opts = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(API, SECRET, opts);
const run = randomUUID().slice(0, 6);
const users = [];
const results = [];
let failures = 0;
const ok = (c, m) => { results.push((c ? 'PASS ' : 'FAIL ') + m); console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) { failures++; process.exitCode = 1; } };
const note = (m) => { results.push('NOTE ' + m); console.log('NOTE ' + m); };
const must = (r) => { if (r.error) throw r.error; return r.data; };
const WIDTHS = [402, 1280];

async function user(label, name) {
  const email = `si83-${label}-${run}@example.test`;
  const u = must(await admin.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true, user_metadata: { full_name: name } }));
  users.push(u.user.id);
  const client = createClient(API, PUB, opts);
  must(await client.auth.signInWithPassword({ email, password: PASSWORD }));
  return { email, client, id: u.user.id };
}

// ---------- seed one family ----------
const parent = await user('parent', 'Mary Signed');
const sitter = await user('sitter', 'Bethany Signed');
const hh = must(await parent.client.rpc('create_household', { household_name: 'SI83 Family', acknowledged: true }));
const invite = async (u) => must(await u.client.rpc('accept_invite', { invite_token: must(await parent.client.rpc('create_invite', { target_household_id: hh, invite_email: u.email })) }));
await invite(sitter);
const child = must(await parent.client.from('children').select('id').eq('household_id', hh).single());
must(await parent.client.from('children').update({ name: 'Jack Signed' }).eq('id', child.id));
const plan = must(await parent.client.from('plans').insert({ household_id: hh, title: 'Day' }).select().single());
must(await parent.client.from('tasks').insert([{ plan_id: plan.id, title: 'Snack', position: 0 }, { plan_id: plan.id, title: 'Bath', position: 1 }]));
const dbToday = new Date().toISOString().slice(0, 10);
must(await parent.client.from('appointments').insert({ household_id: hh, plan_id: plan.id, appointment_date: dbToday, start_time: '00:30', end_time: '23:30', note: 'SI-83 session' }));
const visit = must(await sitter.client.from('visits').insert({ plan_id: plan.id, visit_date: dbToday }).select().single());

// ---------- static server + browser ----------
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
const server = http.createServer((rq, res) => { let p = decodeURIComponent(new URL(rq.url, 'http://x').pathname); if (p.endsWith('/')) p += 'index.html'; const f = path.join(repo, p); if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res); });
await new Promise((r) => server.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${server.address().port}`;
const b = await chromium.launch();

async function signedIn(u, width) {
  const ctx = await b.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const errors = []; const failed = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon|ERR_FAILED|GSI_LOGGER/.test(m.text()) && !/accounts\.google\.com/.test((m.location() || {}).url || '')) errors.push(m.text() + ' @ ' + ((m.location() || {}).url || '')); });
  page.on('requestfailed', (r) => { if (r.url().startsWith(API)) failed.push(`${r.method()} ${r.url()} ${r.failure() && r.failure().errorText}`); });
  page.on('response', (r) => { if (r.url().startsWith(API) && r.status() >= 400) failed.push(`${r.request().method()} ${r.url()} -> ${r.status()}`); });
  await page.goto(base + '/signin.html'); await page.waitForSelector('#dev-email', { timeout: 15000 });
  await page.fill('#dev-email', u.email); await page.click('.dev-signin button[type=submit]');
  await page.waitForURL((url) => !url.pathname.endsWith('signin.html'), { timeout: 15000 });
  await page.waitForTimeout(1000);
  return { page, errors, failed, ctx };
}
const shot = (page, name, width) => page.screenshot({ path: path.join(out, `${name}__${width}.png`), fullPage: true });
const heading = (page) => page.evaluate(() => {
  const vis = (e) => e && e.offsetParent !== null && e.innerText.trim();
  const h = [...document.querySelectorAll('h1')].find(vis) || [...document.querySelectorAll('main h2, h2')].find(vis);
  const main = document.querySelector('main');
  return { tag: h ? h.tagName : null, text: h ? h.innerText.trim().slice(0, 60) : '', mainLen: main ? main.innerText.trim().length : 0 };
});
const check = async (label, fn) => { try { await fn(); } catch (e) { ok(false, `${label}: threw ${String(e).split('\n')[0]}`); } };

async function visitPages(u, role, width) {
  const s = await signedIn(u, width);
  const pages = role === 'parent'
    ? [['home', '/parent.html'], ['schedule', '/schedule.html'], ['care-log', '/care-log.html?as=parent'], ['children', '/children.html'], ['profile', '/profile.html'], ['account', '/account.html']]
    : [['home', '/index.html'], ['schedule', '/schedule.html'], ['care-log', '/care-log.html'], ['care-log-child', `/care-log.html?child=${child.id}`], ['children', '/children.html'], ['profile', '/profile.html'], ['account', '/account.html']];
  for (const [name, url] of pages) {
    await check(`${role} ${name} @${width}`, async () => {
      s.errors.length = 0; s.failed.length = 0;
      await s.page.goto(base + url); await s.page.waitForTimeout(2500);
      const h = await heading(s.page);
      const landed = new URL(s.page.url()).pathname;
      await shot(s.page, `${role}-${name}`, width);
      ok(Boolean(h.text) && h.mainLen > 20, `${role} ${name} @${width}: heading <${h.tag}> "${h.text}", main text ${h.mainLen} chars, landed ${landed}`);
      if (role === 'sitter' && name === 'account') ok(landed.endsWith('index.html'), `sitter account @${width}: parent-only account.html sends the sitter to Home (landed ${landed})`);
      ok(s.errors.length === 0, `${role} ${name} @${width}: no page/console errors ${s.errors.join(' | ')}`);
      ok(s.failed.length === 0, `${role} ${name} @${width}: no failed Supabase requests ${s.failed.join(' | ')}`);
      if (role === 'sitter' && name === 'schedule') {
        // Open the session the way a tap would, if the sitter has any opener at all.
        const opener = await s.page.$('[data-edit-schedule]');
        if (opener) { await opener.click().catch(() => {}); await s.page.waitForTimeout(800); }
        const del = await s.page.getByText('Delete Schedule').count();
        const parentMode = await s.page.$eval('[data-schedule-page]', (e) => e.dataset.parent).catch(() => 'missing');
        ok(del === 0 && parentMode !== 'true', `sitter schedule @${width}: no "Delete Schedule" (count ${del}, edit opener ${opener ? 'present' : 'absent'}, data-parent=${parentMode})`);
      }
      if (role === 'parent' && name === 'schedule') {
        const opener = await s.page.$('[data-edit-schedule]');
        if (opener) { await opener.click(); await s.page.waitForTimeout(800); }
        const del = await s.page.getByText('Delete Schedule').count();
        note(`parent schedule @${width}: control check, Schedule Details opened=${Boolean(opener)}, "Delete Schedule" count ${del}`);
        if (opener) { await shot(s.page, 'parent-schedule-details', width); await s.page.keyboard.press('Escape'); }
      }
      if (name === 'children') {
        const edit = await s.page.$$eval('[data-add-child], [data-edit-child], [data-edit-family], [data-edit-item]', (els) => els.filter((e) => e.offsetParent !== null).length);
        if (role === 'sitter') ok(edit === 0, `sitter children @${width}: no family editing controls (visible add/edit: ${edit})`);
        else note(`parent children @${width}: control check, visible add/edit controls ${edit}`);
      }
    });
  }
  return s;
}

try {
  // 1 and 2: every signed-in page, both roles, both widths.
  for (const width of WIDTHS) {
    const p = await visitPages(parent, 'parent', width); await p.ctx.close();
    const s = await visitPages(sitter, 'sitter', width); await s.ctx.close();
  }

  // 3: Log out from Profile; back and a direct visit both land on sign-in.
  for (const width of WIDTHS) {
    await check(`logout @${width}`, async () => {
      const s = await signedIn(sitter, width);
      await s.page.goto(base + '/profile.html'); await s.page.waitForTimeout(2000);
      await s.page.click('[data-sign-out]');
      await s.page.waitForURL((u) => u.pathname.endsWith('signin.html'), { timeout: 10000 }).catch(() => {});
      ok(new URL(s.page.url()).pathname.endsWith('signin.html'), `logout @${width}: lands on sign-in (${new URL(s.page.url()).pathname})`);
      await shot(s.page, 'logout-signin', width);
      await s.page.goBack(); await s.page.waitForTimeout(2500);
      ok(new URL(s.page.url()).pathname.endsWith('signin.html'), `logout @${width}: Back ends on sign-in (${new URL(s.page.url()).pathname})`);
      await s.page.goto(base + '/index.html'); await s.page.waitForTimeout(2500);
      ok(new URL(s.page.url()).pathname.endsWith('signin.html'), `logout @${width}: direct visit to Home ends on sign-in (${new URL(s.page.url()).pathname})`);
      await shot(s.page, 'logout-back', width);
      await s.ctx.close();
    });
  }

  // 4: Delete my account, for real, on a throwaway sitter (one per width).
  for (const width of WIDTHS) {
    await check(`delete @${width}`, async () => {
      const t = await user(`throwaway${width}`, 'Thea Throwaway'); await invite(t);
      const s = await signedIn(t, width);
      await s.page.goto(base + '/profile.html'); await s.page.waitForTimeout(2000);
      await s.page.click('[data-delete-account]');
      await s.page.waitForSelector('dialog[open] button[value=confirm]', { timeout: 5000 });
      await shot(s.page, 'delete-confirm', width);
      await s.page.click('dialog[open] button[value=confirm]');
      await s.page.waitForURL((u) => u.pathname.endsWith('signin.html'), { timeout: 15000 }).catch(() => {});
      await s.page.waitForTimeout(1000);
      ok(new URL(s.page.url()).pathname.endsWith('signin.html'), `delete @${width}: ends signed out on sign-in (${s.page.url().replace(base, '')})`);
      await shot(s.page, 'delete-done', width);
      const gone = await admin.auth.admin.getUserById(t.id);
      ok(Boolean(gone.error) || !gone.data?.user, `delete @${width}: admin API no longer finds the user (${gone.error ? gone.error.message : 'still present'})`);
      ok(s.errors.length === 0, `delete @${width}: no page errors ${s.errors.join(' | ')}`);
      await s.ctx.close();
    });
  }

  // 5: a signed-in user with no family sees "No Families Added Yet" on Children.
  const lone = await user('nofamily', 'Nora Nofamily');
  for (const width of WIDTHS) {
    await check(`no family @${width}`, async () => {
      const s = await signedIn(lone, width);
      note(`no family @${width}: after sign-in the app sent the user to ${new URL(s.page.url()).pathname}`);
      await s.page.goto(base + '/children.html'); await s.page.waitForTimeout(2500);
      const txt = await s.page.locator('main').innerText().catch(() => '');
      ok(/No Families Added Yet/.test(txt), `no family @${width}: Children shows "No Families Added Yet" (landed ${new URL(s.page.url()).pathname})`);
      ok(s.errors.length === 0, `no family @${width}: no page errors ${s.errors.join(' | ')}`);
      await shot(s.page, 'nofamily-children', width);
      await s.ctx.close();
    });
  }

  // 6a: today's shift ended (ended_at set). Home: locked note, check buttons disabled. Care Log: recorded.
  must(await admin.from('visits').update({ ended_at: new Date().toISOString(), ended_by: sitter.id }).eq('id', visit.id));
  for (const width of WIDTHS) {
    await check(`ended today @${width}`, async () => {
      const s = await signedIn(sitter, width);
      await s.page.goto(base + '/index.html'); await s.page.waitForTimeout(2500);
      const lock = await s.page.$eval('#schedule-locked', (e) => ({ hidden: e.hidden, text: e.innerText.trim() })).catch(() => ({ hidden: true, text: '' }));
      ok(!lock.hidden && lock.text.startsWith('This shift has ended'), `ended today @${width}: Home #schedule-locked "${lock.text}"`);
      const checks = await s.page.$$eval('[data-complete-id]', (els) => els.map((e) => e.disabled));
      ok(checks.length > 0 && checks.every(Boolean), `ended today @${width}: Home check buttons disabled (${checks.filter(Boolean).length}/${checks.length})`);
      await shot(s.page, 'ended-today-home', width);
      await s.page.goto(`${base}/care-log.html?child=${child.id}`); await s.page.waitForTimeout(2500);
      const logText = await s.page.locator('#care-log-content').innerText().catch(() => '');
      const addVisible = await s.page.isVisible('#session-log-add');
      note(`ended today @${width}: Care Log shows "This shift has ended" text: ${/This shift has ended/.test(logText)}; status "${(await s.page.textContent('#session-log-status').catch(() => '') || '').trim()}"; Log Activity visible: ${addVisible}`);
      await shot(s.page, 'ended-today-care-log', width);
      ok(s.errors.length === 0, `ended today @${width}: no page errors ${s.errors.join(' | ')}`);
      await s.ctx.close();
    });
  }

  // 6b: a session three days ago that ended (outside the log window). Care Log read-only.
  const old = new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10);
  must(await admin.from('visits').update({ visit_date: old, started_at: `${old}T09:00:00Z`, ended_at: `${old}T17:00:00Z` }).eq('id', visit.id));
  for (const width of WIDTHS) {
    await check(`past shift @${width}`, async () => {
      const s = await signedIn(sitter, width);
      await s.page.goto(`${base}/care-log.html?child=${child.id}`); await s.page.waitForTimeout(2500);
      const statusText = ((await s.page.textContent('#session-log-status').catch(() => '')) || '').trim();
      const addVisible = await s.page.isVisible('#session-log-add');
      const handoverEditable = await s.page.isVisible('#session-log-handover-add') || await s.page.isVisible('#session-log-handover-edit');
      ok(/read-only|has ended/.test(statusText) && !addVisible && !handoverEditable, `past shift @${width}: Care Log locked ("${statusText}", Log Activity visible ${addVisible}, handover editable ${handoverEditable})`);
      await shot(s.page, 'past-shift-care-log', width);
      await s.page.goto(base + '/index.html'); await s.page.waitForTimeout(2500);
      const lock = await s.page.$eval('#schedule-locked', (e) => ({ hidden: e.hidden, text: e.innerText.trim() })).catch(() => ({ hidden: true, text: '' }));
      const checks = await s.page.$$eval('[data-complete-id]', (els) => els.map((e) => e.disabled));
      note(`past shift @${width}: Home #schedule-locked hidden=${lock.hidden} "${lock.text}"; check buttons disabled ${checks.filter(Boolean).length}/${checks.length}`);
      await shot(s.page, 'past-shift-home', width);
      ok(s.errors.length === 0, `past shift @${width}: no page errors ${s.errors.join(' | ')}`);
      await s.ctx.close();
    });
  }
} finally {
  await b.close(); server.close();
  await admin.from('households').delete().eq('id', hh);
  for (const id of users) await admin.auth.admin.deleteUser(id).catch(() => {});
}
fs.writeFileSync(path.join(out, 'results.txt'), results.join('\n') + '\n');
console.log(failures ? `${failures} FAILED` : 'ALL PASS');
