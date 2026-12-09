// SI-106: editing a Checklist to-do, live against the LOCAL Supabase stack, then in demo mode.
// A parent edits a to-do the sitter added; the sitter sees Edit only on the to-dos they added and
// edits one; Cancel puts the old text back; the focus goes into the field and back to Edit.
// Run once per width (402 and 1280, deviceScaleFactor 2); screenshots go next to this file.
// Reads the local stack's URL and keys from `supabase status` at runtime (never a real project,
// never written anywhere). Run it through the stack wrapper so a worktree uses its own stack:
//   cd tests && NODE_PATH=/opt/node-tools/node_modules ./stack.sh node ../docs/design-proof/si106-todo-edit/check-todo-edit.mjs ..
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const [repoArg, outArg] = process.argv.slice(2);
const repo = path.resolve(repoArg || '.');
const out = path.resolve(outArg || path.join(repo, 'docs/design-proof/si106-todo-edit'));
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
  const email = `todo-edit-${label}-${run}@example.test`;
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

async function liveAt(width) {
  const parent = await user(`parent-${width}`, 'Mary Live');
  const sitter = await user(`sitter-${width}`, 'Bethany Live');
  const hh = must(await parent.client.rpc('create_household', { household_name: 'Live Family', acknowledged: true }));
  households.push(hh);
  const token = must(await parent.client.rpc('create_invite', { target_household_id: hh, invite_email: sitter.email }));
  must(await sitter.client.rpc('accept_invite', { invite_token: token }));
  const child = must(await parent.client.from('children').select('id').eq('household_id', hh).single());
  must(await parent.client.from('children').update({ name: 'Jack Live' }).eq('id', child.id));
  // The page's local date, as the client writes task_date.
  const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const addTodo = async (u, title, notes = '') => must(await u.client.from('checklist_tasks').insert({ household_id: hh, task_date: today, title, notes }).select('id').single()).id;
  const byParent = await addTodo(parent, 'Pack the school bag');
  const bySitter = await addTodo(sitter, 'Read a bedtime story', 'Two short ones');
  const sitterTwo = await addTodo(sitter, 'Water the plants');

  // Parent, on Schedule: Edit on every to-do; edits the sitter's.
  const p = await signedIn(parent, width);
  await p.page.goto(`${base}/schedule.html?as=parent`); await p.page.waitForSelector(editBtn(bySitter), { timeout: 15000 });
  ok(await p.page.locator('[data-todo-edit]').count() === 3, `${width} parent: Edit on all three to-dos`);
  ok(await p.page.getAttribute(editBtn(bySitter), 'aria-label') === 'Edit Read a bedtime story', `${width} parent: Edit button is labelled with the to-do`);
  await p.page.click(editBtn(bySitter));
  ok(await focusedId(p.page) === `todo-edit-title-${bySitter}`, `${width} parent: focus moves into Task name`);
  await p.page.fill(`#todo-edit-title-${bySitter}`, 'Read two bedtime stories');
  await p.page.fill(`#todo-edit-notes-${bySitter}`, 'Lights out by 8');
  await shot(p.page, 'live-parent-editing', width);
  await p.page.click(`${form(bySitter)} [data-todo-edit-save]`); await p.page.waitForSelector(editBtn(bySitter), { timeout: 10000 });
  let row = await stored(bySitter);
  ok(row.title === 'Read two bedtime stories' && row.notes === 'Lights out by 8', `${width} database: the parent's edit saved`);
  ok(Boolean(row.edited_at) && row.created_by === sitter.id, `${width} database: edited_at stamped, author kept`);
  ok(await focusedId(p.page) === bySitter, `${width} parent: focus back on Edit after Save`);
  await shot(p.page, 'live-parent-saved', width);

  // Sitter, on Home: Edit only on the two they added.
  const s = await signedIn(sitter, width);
  await s.page.goto(`${base}/index.html`); await s.page.waitForSelector('[data-todo-row]', { timeout: 15000 });
  await s.page.waitForTimeout(800);
  ok((await s.page.textContent(`[data-todo-row="${bySitter}"]`)).includes('Read two bedtime stories'), `${width} sitter: sees the parent's edit`);
  const ids = await s.page.$$eval('[data-todo-edit]', (els) => els.map((e) => e.dataset.todoEdit).sort());
  ok(JSON.stringify(ids) === JSON.stringify([bySitter, sitterTwo].sort()), `${width} sitter: Edit only on their own to-dos`);
  ok(await s.page.locator(editBtn(byParent)).count() === 0, `${width} sitter: no Edit on the parent's to-do`);
  await s.page.locator('#todo-panel').scrollIntoViewIfNeeded();
  await shot(s.page, 'live-sitter-own-only', width);

  // Sitter edits their own; a blank title cannot be saved.
  await s.page.click(editBtn(sitterTwo));
  await s.page.fill(`#todo-edit-title-${sitterTwo}`, '   ');
  ok(await s.page.isDisabled(`${form(sitterTwo)} [data-todo-edit-save]`), `${width} sitter: Save is off while the name is blank`);
  await s.page.fill(`#todo-edit-title-${sitterTwo}`, 'Water the plants on the porch');
  await s.page.keyboard.press('Enter'); await s.page.waitForSelector(editBtn(sitterTwo), { timeout: 10000 });
  row = await stored(sitterTwo);
  ok(row.title === 'Water the plants on the porch', `${width} database: the sitter's edit of their own saved`);
  ok(await focusedId(s.page) === sitterTwo, `${width} sitter: focus back on Edit after Save`);

  // Cancel (button, then Escape) puts the old text back and saves nothing.
  for (const how of ['button', 'Escape']) {
    await s.page.click(editBtn(sitterTwo));
    await s.page.fill(`#todo-edit-title-${sitterTwo}`, 'Should not be saved');
    if (how === 'button') { await shot(s.page, 'live-sitter-editing', width); await s.page.click(`${form(sitterTwo)} [data-todo-edit-cancel]`); }
    else await s.page.keyboard.press('Escape');
    await s.page.waitForSelector(editBtn(sitterTwo));
    ok((await s.page.textContent(`[data-todo-row="${sitterTwo}"] .todo-name`)) === 'Water the plants on the porch', `${width} sitter: Cancel (${how}) restores the old text`);
    ok(await focusedId(s.page) === sitterTwo, `${width} sitter: focus back on Edit after Cancel (${how})`);
  }
  ok((await stored(sitterTwo)).title === 'Water the plants on the porch', `${width} database: Cancel saved nothing`);
  await shot(s.page, 'live-sitter-after-cancel', width);

  ok(p.errors.length === 0, `${width} parent: no page errors ` + p.errors.join(' | '));
  ok(s.errors.length === 0, `${width} sitter: no page errors ` + s.errors.join(' | '));
  await p.ctx.close(); await s.ctx.close();
}

async function demoAt(width) {
  const ctx = await b.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const errors = watchErrors(page);
  // Demo sitter, Home: Edit only on "Finish homework", which the demo sitter added.
  await page.goto(`${base}/index.html?demo=1`); await page.waitForSelector('[data-todo-row]', { timeout: 15000 });
  const sitterIds = await page.$$eval('[data-todo-edit]', (els) => els.map((e) => e.dataset.todoEdit));
  ok(JSON.stringify(sitterIds) === JSON.stringify(['todo-homework']), `${width} demo sitter: Edit only on the to-do they added`);
  await page.click(editBtn('todo-homework'));
  await page.fill('#todo-edit-title-todo-homework', 'Finish the math homework');
  await page.click(`${form('todo-homework')} [data-todo-edit-save]`); await page.waitForSelector(editBtn('todo-homework'));
  ok((await page.textContent('[data-todo-row="todo-homework"] .todo-name')) === 'Finish the math homework', `${width} demo sitter: edit saved`);
  // A to-do the demo sitter adds is theirs to edit.
  await page.click('[data-todo-add]'); await page.fill('#todo-name', 'Feed the cat'); await page.click('[data-todo-submit]');
  await page.waitForTimeout(500);
  ok(await page.locator('[data-todo-edit]').count() === 2, `${width} demo sitter: Edit on a to-do they just added`);
  await page.locator('#todo-panel').scrollIntoViewIfNeeded();
  await shot(page, 'demo-sitter', width);
  // Demo parent, Schedule: Edit on every to-do, including the sitter's.
  await page.goto(`${base}/schedule.html?demo=1&as=parent`); await page.waitForSelector('[data-todo-row]', { timeout: 15000 });
  const rows = await page.locator('[data-todo-row]').count();
  ok(rows >= 3 && await page.locator('[data-todo-edit]').count() === rows, `${width} demo parent: Edit on every to-do (${rows})`);
  await page.click(editBtn('todo-bag'));
  await page.fill('#todo-edit-notes-todo-bag', 'Lunchbox and water bottle');
  await page.click(`${form('todo-bag')} [data-todo-edit-save]`); await page.waitForSelector(editBtn('todo-bag'));
  ok((await page.textContent('[data-todo-row="todo-bag"]')).includes('Lunchbox and water bottle'), `${width} demo parent: edit saved`);
  await shot(page, 'demo-parent', width);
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
