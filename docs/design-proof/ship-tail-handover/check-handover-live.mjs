// Handover note writer, live against the LOCAL Supabase stack (tests/: npm run db:start). A signed-in
// sitter adds the note on a child's Care Log; the row is saved and stamped (handoff_by, handoff_at);
// the parent sees it read-only; the sitter clears it. A shift dated three days ago shows read-only.
// Reads the local stack's URL and keys from `supabase status` (never a real project).
// Usage: node docs/design-proof/ship-tail-handover/check-handover-live.mjs <repoDir> [outDir]
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const [repoArg, outArg] = process.argv.slice(2);
const repo = path.resolve(repoArg || '.');
const out = path.resolve(outArg || path.join(repo, 'docs/design-proof/ship-tail-handover/after'));
const req = createRequire(path.join(repo, 'tests/package.json'));
const { chromium } = createRequire(import.meta.url)('playwright');
const { createClient } = req('@supabase/supabase-js');
fs.mkdirSync(out, { recursive: true });

// The same lookup the RLS tests use: `supabase status` can exit non-zero but still print the JSON.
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
let failures = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) { failures++; process.exitCode = 1; } };
const must = (r) => { if (r.error) throw r.error; return r.data; };

async function user(label) {
  const email = `handover-${label}-${run}@example.test`;
  const u = must(await admin.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true, user_metadata: { full_name: label === 'parent' ? 'Mary Live' : 'Bethany Live' } }));
  users.push(u.user.id);
  const client = createClient(API, PUB, opts);
  must(await client.auth.signInWithPassword({ email, password: PASSWORD }));
  return { email, client, id: u.user.id };
}

const parent = await user('parent');
const sitter = await user('sitter');
const hh = must(await parent.client.rpc('create_household', { household_name: 'Live Family', acknowledged: true }));
const token = must(await parent.client.rpc('create_invite', { target_household_id: hh, invite_email: sitter.email }));
must(await sitter.client.rpc('accept_invite', { invite_token: token }));
const child = must(await parent.client.from('children').select('id').eq('household_id', hh).single());
must(await parent.client.from('children').update({ name: 'Jack Live' }).eq('id', child.id));
const plan = must(await parent.client.from('plans').insert({ household_id: hh, title: 'Day' }).select().single());
must(await parent.client.from('tasks').insert({ plan_id: plan.id, title: 'Snack', position: 0 }));
const dbToday = new Date().toISOString().slice(0, 10);
const visit = must(await sitter.client.from('visits').insert({ plan_id: plan.id, visit_date: dbToday }).select().single());

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg' };
const server = http.createServer((rq, res) => { let p = decodeURIComponent(new URL(rq.url, 'http://x').pathname); if (p.endsWith('/')) p += 'index.html'; const f = path.join(repo, p); if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res); });
await new Promise((r) => server.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${server.address().port}`;
const b = await chromium.launch();

async function signedIn(u) {
  const ctx = await b.newContext({ viewport: { width: 402, height: 900 } });
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon|ERR_FAILED|GSI_LOGGER/.test(m.text()) && !/accounts\.google\.com/.test((m.location() || {}).url || '')) errors.push(m.text() + ' @ ' + ((m.location() || {}).url || '')); });
  await page.goto(base + '/signin.html'); await page.waitForSelector('#dev-email', { timeout: 15000 });
  await page.fill('#dev-email', u.email); await page.click('.dev-signin button[type=submit]');
  await page.waitForURL((url) => !url.pathname.endsWith('signin.html'), { timeout: 15000 });
  await page.waitForTimeout(1000);
  return { page, errors, ctx };
}
const stored = async (id) => must(await admin.from('visits').select('handoff_note, handoff_by, handoff_at').eq('id', id).single());

try {
  const note = 'Dad pickup at 8:00pm.\nBath done, pajamas on.';
  // Sitter: empty card with Add, then save.
  const s = await signedIn(sitter);
  await s.page.goto(`${base}/care-log.html?child=${child.id}`); await s.page.waitForTimeout(2500);
  ok(await s.page.isVisible('#session-log-handover-add'), 'sitter: empty card with Add');
  await s.page.click('#session-log-handover-add');
  await s.page.fill('#session-log-handover-input', note);
  await s.page.click('#session-log-handover-save'); await s.page.waitForTimeout(2000);
  ok((await s.page.$eval('#session-log-handover-text', (e) => e.innerText)) === note, 'sitter: saved note shows');
  ok(await s.page.evaluate(() => document.activeElement && document.activeElement.id) === 'session-log-handover-edit', 'sitter: focus on Edit');
  let row = await stored(visit.id);
  ok(row.handoff_note === note, 'database: note persisted');
  ok(row.handoff_by === sitter.id && Boolean(row.handoff_at), 'database: handoff_by stamped with the sitter, handoff_at set');
  await s.page.screenshot({ path: path.join(out, 'live-sitter-filled__402.png'), fullPage: true });

  // Parent: read-only.
  const p = await signedIn(parent);
  await p.page.goto(`${base}/care-log.html?child=${child.id}&as=parent`); await p.page.waitForTimeout(2500);
  ok((await p.page.$eval('#session-log-handover-text', (e) => e.innerText)) === note, 'parent: sees the note');
  ok(!(await p.page.isVisible('#session-log-handover-edit')) && !(await p.page.isVisible('#session-log-handover-add')), 'parent: no Edit, no Add');
  await p.page.screenshot({ path: path.join(out, 'live-parent-filled__402.png'), fullPage: true });

  // Sitter clears it; the parent's open page follows through Realtime.
  await s.page.click('#session-log-handover-edit'); await s.page.fill('#session-log-handover-input', '');
  await s.page.click('#session-log-handover-save'); await s.page.waitForTimeout(2000);
  row = await stored(visit.id);
  ok(row.handoff_note === '' && await s.page.isVisible('#session-log-handover-add'), 'cleared: database empty, sitter sees Add');
  await p.page.waitForTimeout(2500);
  ok(!(await p.page.isVisible('#session-log-handover')), 'cleared: the parent page hides the card without a reload (Realtime)');

  // A shift dated three days ago: read-only for the sitter too.
  const old = new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10);
  must(await admin.from('visits').update({ visit_date: old, handoff_note: 'Older shift note.' }).eq('id', visit.id));
  await s.page.goto(`${base}/care-log.html?child=${child.id}`); await s.page.waitForTimeout(2500);
  ok((await s.page.textContent('#session-log-handover-text')).trim() === 'Older shift note.', 'old shift: note shows');
  ok(!(await s.page.isVisible('#session-log-handover-edit')) && !(await s.page.isVisible('#session-log-handover-add')), 'old shift: no Edit, no Add for the sitter');

  ok(s.errors.length === 0, 'sitter: no page errors ' + s.errors.join(' | '));
  ok(p.errors.length === 0, 'parent: no page errors ' + p.errors.join(' | '));
} finally {
  await b.close(); server.close();
  await admin.from('households').delete().eq('id', hh);
  for (const id of users) await admin.auth.admin.deleteUser(id);
}
console.log(failures ? `${failures} FAILED` : 'ALL PASS');
