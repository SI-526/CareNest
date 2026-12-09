// SI-108: the "Edited" label on a Checklist to-do, live against the LOCAL Supabase stack, then in
// demo mode. An unedited to-do has no label; after an edit the label shows for the editor right
// away, and for the other role after a reload; a check-off alone shows no label. The tooltip and
// the screen reader text give the time ("Edited at 3:42 PM").
// Run once for both widths (402 and 1280, deviceScaleFactor 2); screenshots go next to this file.
// Reads the local stack's URL and keys from `supabase status` at runtime (never a real project,
// never written anywhere). Run it through the stack wrapper so a worktree uses its own stack:
//   cd tests && NODE_PATH=/opt/node-tools/node_modules ./stack.sh node ../docs/design-proof/si108-edited/check-edited.mjs ..
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const [repoArg, outArg] = process.argv.slice(2);
const repo = path.resolve(repoArg || '.');
const out = path.resolve(outArg || path.join(repo, 'docs/design-proof/si108-edited'));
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
const apiHost = new URL(API).hostname;
if (apiHost !== '127.0.0.1' && apiHost !== 'localhost') throw new Error(`Refusing to run against ${API}`);
const API_PORT = new URL(API).port;
const SECRET = status.SECRET_KEY ?? status.SERVICE_ROLE_KEY;
const PUB = status.PUBLISHABLE_KEY ?? status.ANON_KEY;
const PASSWORD = 'local-dev-only-password';
const opts = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(API, SECRET, opts);
const run = randomUUID().slice(0, 6);
const users = [];
const households = [];
let failures = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) { failures++; process.exitCode = 1; } };
const must = (r) => { if (r.error) throw r.error; return r.data; };

async function user(label, name) {
  const email = `todo-edited-${label}-${run}@example.test`;
  const u = must(await admin.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true, user_metadata: { full_name: name } }));
  users.push(u.user.id);
  const client = createClient(API, PUB, opts);
  must(await client.auth.signInWithPassword({ email, password: PASSWORD }));
  return { email, client, id: u.user.id };
}

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json', '.woff2': 'font/woff2' };
const server = http.createServer((rq, res) => { let p = decodeURIComponent(new URL(rq.url, 'http://x').pathname); if (p.endsWith('/')) p += 'index.html'; const f = path.join(repo, p); if (!f.startsWith(repo) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res); });
await new Promise((r) => server.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${server.address().port}`;
const b = await chromium.launch();

function watchErrors(page) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon|ERR_FAILED|GSI_LOGGER/.test(m.text()) && !/accounts\.google\.com/.test((m.location() || {}).url || '')) errors.push(m.text() + ' @ ' + ((m.location() || {}).url || '')); });
  return errors;
}

async function signedIn(u, width) {
  const ctx = await b.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const errors = watchErrors(page);
  // Point this origin at the stack's API port (remembered for the origin), then sign in.
  await page.goto(`${base}/signin.html?supabasePort=${API_PORT}`); await page.waitForSelector('#dev-email', { timeout: 15000 });
  await page.fill('#dev-email', u.email); await page.click('.dev-signin button[type=submit]');
  await page.waitForURL((url) => !url.pathname.endsWith('signin.html'), { timeout: 15000 });
  await page.waitForTimeout(1000);
  return { page, errors, ctx };
}
const stored = async (id) => must(await admin.from('checklist_tasks').select('title, notes, edited_at, created_by').eq('id', id).single());
const editBtn = (id) => `[data-todo-edit="${id}"]`;
const form = (id) => `[data-todo-edit-form="${id}"]`;
const focusedId = (page) => page.evaluate(() => document.activeElement && (document.activeElement.id || document.activeElement.dataset.todoEdit || ''));
const shot = (page, name, width) => page.screenshot({ path: path.join(out, `${name}__${width}.png`), fullPage: true });

// What a row's label says: null when there is none, else its visible text, tooltip and SR text.
const label = (page, id) => page.evaluate((id) => {
  const el = document.querySelector(`[data-todo-row="${id}"] [data-todo-edited]`);
  if (!el) return null;
  const sr = el.querySelector('.visually-hidden');
  const box = el.getBoundingClientRect();
  const row = el.closest('[data-todo-row]').getBoundingClientRect();
  const shown = el.querySelector('[aria-hidden="true"]');
  return { visible: shown ? shown.innerText.trim() : '', title: el.title, sr: sr ? sr.textContent : '', inside: box.width > 0 && box.right <= row.right + 0.5 && box.left >= row.left - 0.5, interactive: Boolean(el.closest('button, a')) || el.tabIndex >= 0 };
}, id);
const TODAY_TITLE = /^Edited at \d{1,2}:\d{2} (AM|PM)$/;
function goodLabel(l, who) {
  ok(Boolean(l) && l.visible === 'Edited', `${who}: shows "Edited"`);
  ok(Boolean(l) && TODAY_TITLE.test(l.title) && l.sr === l.title, `${who}: tooltip and screen reader text give the time (${l && l.title})`);
  ok(Boolean(l) && l.inside && !l.interactive, `${who}: label sits inside the row and is not interactive`);
}
const reloadAndWait = async (page, id) => { await page.reload(); await page.waitForSelector(`[data-todo-row="${id}"]`, { timeout: 15000 }); await page.waitForTimeout(500); };

async function liveAt(width) {
  const parent = await user(`parent-${width}`, 'Mary Live');
  const sitter = await user(`sitter-${width}`, 'Bethany Live');
  const hh = must(await parent.client.rpc('create_household', { household_name: 'Live Family', acknowledged: true }));
  households.push(hh);
  const token = must(await parent.client.rpc('create_invite', { target_household_id: hh, invite_email: sitter.email }));
  must(await sitter.client.rpc('accept_invite', { invite_token: token }));
  const child = must(await parent.client.from('children').select('id').eq('household_id', hh).single());
  must(await parent.client.from('children').update({ name: 'Jack Live' }).eq('id', child.id));
  const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const addTodo = async (u, title, notes = '') => must(await u.client.from('checklist_tasks').insert({ household_id: hh, task_date: today, title, notes }).select('id').single()).id;
  const byParent = await addTodo(parent, 'Pack the school bag');
  const bySitter = await addTodo(sitter, 'Read a bedtime story', 'Two short ones');
  const noMeta = await addTodo(sitter, 'Water the plants');

  // Parent, on Schedule: nothing edited yet, so no label anywhere.
  const p = await signedIn(parent, width);
  await p.page.goto(`${base}/schedule.html?as=parent`); await p.page.waitForSelector(editBtn(bySitter), { timeout: 15000 });
  ok(await p.page.locator('[data-todo-edited]').count() === 0, `${width} live parent: no label on unedited to-dos`);
  // Parent edits the sitter's to-do: the label shows at once, without a reload.
  await p.page.click(editBtn(bySitter));
  await p.page.fill(`#todo-edit-notes-${bySitter}`, 'Lights out by 8');
  await p.page.click(`${form(bySitter)} [data-todo-edit-save]`); await p.page.waitForSelector(editBtn(bySitter), { timeout: 10000 });
  goodLabel(await label(p.page, bySitter), `${width} live parent, right after Save`);
  ok((await p.page.textContent(`[data-todo-row="${bySitter}"] .todo-meta`)).includes('Lights out by 8'), `${width} live parent: notes and label share the meta line`);
  ok(Boolean((await stored(bySitter)).edited_at), `${width} database: edited_at stamped`);
  // A no-change save sends nothing and adds no label.
  await p.page.click(editBtn(byParent));
  await p.page.click(`${form(byParent)} [data-todo-edit-save]`); await p.page.waitForSelector(editBtn(byParent));
  ok(await label(p.page, byParent) === null && !(await stored(byParent)).edited_at, `${width} live parent: a save with no change shows no label`);
  await p.page.locator('#todo-panel').scrollIntoViewIfNeeded().catch(() => {});
  await shot(p.page, 'live-parent-edited', width);

  // Sitter, on Home: sees the parent's edit; checks off a to-do nobody edited.
  const s = await signedIn(sitter, width);
  await s.page.goto(`${base}/index.html`); await s.page.waitForSelector(`[data-todo-row="${bySitter}"]`, { timeout: 15000 });
  await s.page.waitForTimeout(800);
  goodLabel(await label(s.page, bySitter), `${width} live sitter, after loading`);
  await s.page.click(`[data-todo-row="${noMeta}"] .todo-row-label`);
  await s.page.waitForTimeout(800);
  const checked = await stored(noMeta);
  ok(!checked.edited_at, `${width} database: a check-off leaves edited_at empty`);
  ok(await label(s.page, noMeta) === null, `${width} live sitter: a check-off shows no label`);
  // Sitter edits their own to-do with no meta line: the label stands alone.
  await s.page.click(editBtn(noMeta));
  await s.page.fill(`#todo-edit-title-${noMeta}`, 'Water the porch plants');
  await s.page.keyboard.press('Enter'); await s.page.waitForSelector(editBtn(noMeta), { timeout: 10000 });
  goodLabel(await label(s.page, noMeta), `${width} live sitter, label with no notes`);
  await s.page.locator('#todo-panel').scrollIntoViewIfNeeded();
  await shot(s.page, 'live-sitter-edited', width);

  // Parent reloads: the sitter's edit shows; the check-off and the untouched to-do do not.
  await reloadAndWait(p.page, noMeta);
  goodLabel(await label(p.page, noMeta), `${width} live parent, after reload`);
  ok(await label(p.page, byParent) === null, `${width} live parent: untouched to-do still has no label`);
  ok(p.errors.length === 0, `${width} live parent: no page errors ` + p.errors.join(' | '));
  ok(s.errors.length === 0, `${width} live sitter: no page errors ` + s.errors.join(' | '));
  await p.ctx.close(); await s.ctx.close();
}

async function demoAt(width) {
  const ctx = await b.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const errors = watchErrors(page);
  await page.goto(`${base}/index.html?demo=1`); await page.waitForSelector('[data-todo-row]', { timeout: 15000 });
  ok(await page.locator('[data-todo-edited]').count() === 0, `${width} demo sitter: no label on unedited to-dos`);
  // A check-off alone: no label.
  const other = await page.$$eval('[data-todo-row]', (els) => els.map((e) => e.dataset.todoRow).find((id) => id !== 'todo-homework'));
  await page.click(`[data-todo-row="${other}"] .todo-row-label`); await page.waitForTimeout(300);
  ok(await label(page, other) === null, `${width} demo sitter: a check-off shows no label`);
  // The demo sitter edits their own to-do: the label shows at once.
  await page.click(editBtn('todo-homework'));
  await page.fill('#todo-edit-title-todo-homework', 'Finish the math homework');
  await page.click(`${form('todo-homework')} [data-todo-edit-save]`); await page.waitForSelector(editBtn('todo-homework'));
  goodLabel(await label(page, 'todo-homework'), `${width} demo sitter, right after Save`);
  await page.locator('#todo-panel').scrollIntoViewIfNeeded();
  await shot(page, 'demo-sitter-edited', width);
  // Demo parent, Schedule: sees the sitter's edit; the checked one has none.
  await page.goto(`${base}/schedule.html?demo=1&as=parent`); await page.waitForSelector('[data-todo-row="todo-homework"]', { timeout: 15000 });
  goodLabel(await label(page, 'todo-homework'), `${width} demo parent, after reload`);
  ok(await label(page, other) === null, `${width} demo parent: the checked to-do has no label`);
  await shot(page, 'demo-parent-edited', width);
  ok(errors.length === 0, `${width} demo: no page errors ` + errors.join(' | '));
  await ctx.close();
}

try {
  for (const width of [402, 1280]) {
    await liveAt(width);
    await demoAt(width);
  }
} finally {
  await b.close(); server.close();
  if (households.length) await admin.from('households').delete().in('id', households);
  for (const id of users) await admin.auth.admin.deleteUser(id);
}
console.log(failures ? `${failures} FAILED` : 'ALL PASS');
