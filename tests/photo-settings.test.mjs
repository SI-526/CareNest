// Authorization tests for 20261210000000_carenest_photo_settings.sql: the family's "Photo
// check-in" (households.moment_prompts) and "Allow photos" (households.photos_allowed) switches.
// Run against the LOCAL Supabase stack only, in the same style as photos.test.mjs.
//
//   cd tests && npm ci && npm run db:start && npm run db:reset && npm run test:rls
//
// Keys are read from `supabase status` at runtime and never written anywhere. Test users get
// random throwaway passwords and are deleted (with their photos) when the run ends.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { createClient } from "@supabase/supabase-js";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const testsDir = fileURLToPath(new URL(".", import.meta.url));
const status = JSON.parse(supabaseStatus());

function supabaseStatus() {
  try {
    return execFileSync("npx", ["supabase", "status", "-o", "json", "--workdir", repoRoot], {
      cwd: testsDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch (err) {
    if (err.stdout?.trim().startsWith("{")) return err.stdout;
    throw err;
  }
}
const apiUrl = status.API_URL;
const publicKey = status.PUBLISHABLE_KEY ?? status.ANON_KEY;
const serviceKey = status.SECRET_KEY ?? status.SERVICE_ROLE_KEY;

const host = new URL(apiUrl).hostname;
if (host !== "127.0.0.1" && host !== "localhost") {
  throw new Error(`Refusing to run against non-local Supabase at ${apiUrl}`);
}
const dbUrl = status.DB_URL;
if (!dbUrl || !["127.0.0.1", "localhost"].includes(new URL(dbUrl).hostname)) {
  throw new Error("Refusing to use a non-local database URL");
}

const clientOptions = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(apiUrl, serviceKey, clientOptions);
const anon = createClient(apiUrl, publicKey, clientOptions);

const run = randomUUID().slice(0, 8);
const createdUserIds = [];
const createdHouseholdIds = [];
const DEMO_HOUSEHOLD_ID = "00000000-0000-4000-8000-00000000c0de";

const JPEG = new Blob([Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9])], {
  type: "image/jpeg",
});

async function signUp(label) {
  const email = `${label}-${run}@example.test`;
  const password = randomUUID();
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: `Test ${label}` },
  });
  assert.ifError(error);
  createdUserIds.push(data.user.id);
  const client = createClient(apiUrl, publicKey, clientOptions);
  const signIn = await client.auth.signInWithPassword({ email, password });
  assert.ifError(signIn.error);
  return { client, email, id: data.user.id, token: signIn.data.session.access_token };
}

function localSql(sql) {
  const out = execFileSync(
    "npx",
    ["supabase", "db", "query", "--local", "--workdir", repoRoot, "--output-format", "json", sql],
    { cwd: testsDir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  );
  if (!/^\s*[[{]/.test(out)) return [];
  const parsed = JSON.parse(out);
  return Array.isArray(parsed) ? parsed : (parsed.rows ?? parsed.data ?? parsed.result);
}

// One psql session (status.DB_URL, checked local above), for a transaction that is rolled back.
function psql(sql) {
  return execFileSync("psql", [dbUrl, "-XAtq", "-v", "ON_ERROR_STOP=1"], { input: sql, encoding: "utf8" }).trim();
}

function uuid(value) {
  assert.match(value, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  return value;
}

let dbToday;
function isoDate(offsetDays) {
  const date = new Date(`${dbToday}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date.toISOString().slice(0, 10);
}

// A write is denied when Postgres raises (missing privilege / RLS check) or RLS hides every row.
function assertDenied(result, message) {
  if (result.error) return;
  assert.deepEqual(result.data ?? [], [], message);
}

function assertPhotosOff(result, message) {
  assert.ok(result.error, `${message}: expected photos_off, got success`);
  assert.match(result.error.message, /photos_off/, `${message}: ${result.error.message}`);
}

const photoPath = (householdId, visitId) => `${householdId}/${visitId}/${randomUUID()}.jpg`;
const upload = (user, path) => user.client.storage.from("photos").upload(path, JPEG, { contentType: "image/jpeg" });

async function uploadOk(user, householdId, visitId) {
  const path = photoPath(householdId, visitId);
  const { error } = await upload(user, path);
  assert.ifError(error);
  return path;
}

async function exists(bucket, path) {
  const { data } = await admin.storage.from(bucket).download(path);
  return Boolean(data);
}

// A resumable (TUS) upload, the path storage-api offers for large files: create, then send the
// bytes. Resolves to { ok, status, body } of the step that failed, or of the last step.
async function tusUpload(user, bucket, path) {
  const b64 = (text) => Buffer.from(text).toString("base64");
  const bytes = new Uint8Array(await JPEG.arrayBuffer());
  const headers = {
    authorization: `Bearer ${user.token}`,
    apikey: publicKey,
    "tus-resumable": "1.0.0",
    "x-upsert": "false",
  };
  const created = await fetch(`${apiUrl}/storage/v1/upload/resumable`, {
    method: "POST",
    headers: {
      ...headers,
      "upload-length": String(bytes.length),
      "upload-metadata": `bucketName ${b64(bucket)},objectName ${b64(path)},contentType ${b64("image/jpeg")}`,
    },
  });
  if (created.status !== 201) return { ok: false, status: created.status, body: await created.text() };
  const location = new URL(created.headers.get("location"), apiUrl).toString();
  const sent = await fetch(location, {
    method: "PATCH",
    headers: { ...headers, "upload-offset": "0", "content-type": "application/offset+octet-stream" },
    body: bytes,
  });
  return { ok: sent.status === 204, status: sent.status, body: await sent.text() };
}

const setSettings = (user, householdId, values) =>
  user.client.from("households").update(values).eq("id", householdId).select("moment_prompts, photos_allowed");

const settingsOf = async (householdId) =>
  (await admin.from("households").select("moment_prompts, photos_allowed").eq("id", householdId).single()).data;

async function invite(parent, householdId, label) {
  const user = await signUp(label);
  const token = await parent.client.rpc("create_invite", { target_household_id: householdId, invite_email: user.email });
  assert.ifError(token.error);
  assert.ifError((await user.client.rpc("accept_invite", { invite_token: token.data })).error);
  return user;
}

// A family with a parent, a sitter, a co-parent, one child, a plan with one task, and an open
// shift today whose check-in prompt has already passed.
async function newFamily(label) {
  const parent = await signUp(`ps-parent-${label}`);
  const h = await parent.client.rpc("create_household", { household_name: `Family ${label}`, acknowledged: true });
  assert.ifError(h.error);
  const hh = h.data;
  createdHouseholdIds.push(hh);
  const sitter = await invite(parent, hh, `ps-sitter-${label}`);
  const coParent = await signUp(`ps-coparent-${label}`);
  assert.ifError((await admin.from("household_members").insert({ household_id: hh, user_id: coParent.id, role: "parent", email: coParent.email })).error);
  const child = await parent.client.from("children").select("id").eq("household_id", hh).single();
  assert.ifError(child.error);
  const plan = (await parent.client.from("plans").insert({ household_id: hh, title: "Day" }).select().single()).data;
  const task = (await parent.client.from("tasks").insert({ plan_id: plan.id, title: "Snack" }).select().single()).data;
  const visit = await sitter.client.from("visits").insert({ plan_id: plan.id, visit_date: isoDate(0) }).select().single();
  assert.ifError(visit.error);
  localSql(`update public.visits set moment_at = now() - interval '1 hour' where id = '${uuid(visit.data.id)}'`);
  return { parent, coParent, sitter, hh, childId: child.data.id, plan, task, visitId: visit.data.id };
}

const photoMessage = (user, fam, path, extra = {}) =>
  user.client
    .from("messages")
    .insert({ household_id: fam.hh, visit_id: fam.visitId, kind: "chat", photo_path: path, ...extra })
    .select()
    .single();

const complete = (user, fam, taskId, path) =>
  user.client.rpc("complete_task", { target_visit_id: fam.visitId, target_task_id: taskId, proof_photo_path: path });

const addEntry = (user, fam, extra = {}) =>
  user.client
    .from("care_logs")
    .insert({ category: "note", note: "x", visit_id: fam.visitId, child_id: fam.childId, ...extra })
    .select()
    .single();

let fam;
let other;
let outsider;

before(async () => {
  const [row] = localSql("select ((now() at time zone 'utc')::date)::text as today");
  dbToday = String(row.today).slice(0, 10);
  fam = await newFamily("a");
  other = await newFamily("b");
  outsider = await signUp("ps-outsider");
});

after(async () => {
  for (const householdId of createdHouseholdIds) {
    for (const bucket of ["photos", "child-photos"]) {
      const { data: folders } = await admin.storage.from(bucket).list(householdId);
      for (const folder of folders ?? []) {
        const { data: files } = await admin.storage.from(bucket).list(`${householdId}/${folder.name}`, { limit: 1000 });
        const paths = (files ?? []).map((f) => `${householdId}/${folder.name}/${f.name}`);
        if (paths.length) await admin.storage.from(bucket).remove(paths);
      }
    }
  }
  if (createdHouseholdIds.length) await admin.from("households").delete().in("id", createdHouseholdIds);
  for (const id of createdUserIds) await admin.auth.admin.deleteUser(id);
});

test("both settings default to on: new families, the seed family, and rows that existed before the migration", () => {
  const [col] = localSql(`
    select bool_and(not attnotnull) as any_nullable,
           string_agg(pg_get_expr(d.adbin, d.adrelid), ',' order by a.attname) as defaults
      from pg_attribute a
      join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
     where a.attrelid = 'public.households'::regclass
       and a.attname in ('moment_prompts', 'photos_allowed')`);
  assert.equal(col.any_nullable, false, "both are not null");
  assert.equal(col.defaults, "true,true");

  const [seed] = localSql(`select moment_prompts, photos_allowed from public.households where id = '${DEMO_HOUSEHOLD_ID}'`);
  assert.deepEqual(seed, { moment_prompts: true, photos_allowed: true }, "the seed family");

  // The migration's own ALTER, run against a family that existed before it: inside a rolled-back
  // transaction, drop the two columns, add a family the old way, then re-add them exactly as the
  // migration does.
  const migration = readFileSync(
    new URL("../supabase/migrations/20261210000000_carenest_photo_settings.sql", import.meta.url),
    "utf8",
  );
  const alter = /alter table public\.households\s+add column moment_prompts[\s\S]*?;/.exec(migration);
  assert.ok(alter, "the migration's ALTER TABLE was found");
  const out = psql(`
    begin;
    alter table public.households drop column moment_prompts, drop column photos_allowed;
    insert into public.households (id, name, risk_acknowledged_at) values ('${randomUUID()}', 'Before the migration', now());
    ${alter[0]}
    select count(*) filter (where moment_prompts and photos_allowed) || '/' || count(*) from public.households;
    rollback;`);
  const [on, all] = out.split("\n").pop().split("/").map(Number);
  assert.ok(all > 0);
  assert.equal(on, all, "every existing family has both settings on");
});

test("only a parent of the family changes the settings; every member reads them", async () => {
  assert.deepEqual(await settingsOf(fam.hh), { moment_prompts: true, photos_allowed: true }, "a new family starts with both on");

  const read = await fam.sitter.client.from("households").select("moment_prompts, photos_allowed").eq("id", fam.hh).single();
  assert.ifError(read.error);
  assert.deepEqual(read.data, { moment_prompts: true, photos_allowed: true }, "the sitter reads them");
  assert.deepEqual(
    (await other.parent.client.from("households").select("photos_allowed").eq("id", fam.hh)).data,
    [],
    "another family cannot read them",
  );

  assertDenied(await setSettings(fam.sitter, fam.hh, { photos_allowed: false }), "the sitter");
  assertDenied(await setSettings(fam.sitter, fam.hh, { moment_prompts: false }), "the sitter");
  assertDenied(await setSettings(other.parent, fam.hh, { photos_allowed: false }), "another family's parent");
  assertDenied(await setSettings(outsider, fam.hh, { moment_prompts: false }), "a signed-in outsider");
  assertDenied(await anon.from("households").update({ photos_allowed: false }).eq("id", fam.hh).select(), "anon");
  assert.deepEqual(await settingsOf(fam.hh), { moment_prompts: true, photos_allowed: true }, "nothing changed");

  const off = await setSettings(fam.parent, fam.hh, { moment_prompts: false });
  assert.ifError(off.error);
  assert.deepEqual(off.data, [{ moment_prompts: false, photos_allowed: true }]);
  const coParent = await setSettings(fam.coParent, fam.hh, { moment_prompts: true });
  assert.ifError(coParent.error);
  assert.deepEqual(coParent.data, [{ moment_prompts: true, photos_allowed: true }], "a co-parent may too");
  assert.equal(
    (await setSettings(fam.parent, fam.hh, { photos_allowed: null })).error?.code,
    "23502",
    "never null",
  );
});

test("a change reaches an open sitter page through Realtime", async () => {
  const seen = [];
  const channel = await new Promise((resolve, reject) => {
    const ch = fam.sitter.client
      .channel(`ps-${randomUUID().slice(0, 8)}`)
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "households", filter: `id=eq.${fam.hh}` }, (p) =>
        seen.push(p),
      )
      .subscribe((state, err) => {
        if (state === "SUBSCRIBED") resolve(ch);
        if (state === "CHANNEL_ERROR" || state === "TIMED_OUT") reject(err ?? new Error(state));
      });
  });
  try {
    for (let i = 0; i < 40 && !seen.some((p) => p.new.moment_prompts === false); i += 1) {
      assert.ifError((await setSettings(fam.parent, fam.hh, { moment_prompts: i % 2 === 1 })).error);
      await new Promise((r) => setTimeout(r, 250));
    }
    assert.ok(seen.some((p) => p.new.moment_prompts === false), "the sitter heard Photo check-in turn off");
  } finally {
    await fam.sitter.client.removeChannel(channel);
    assert.ifError((await setSettings(fam.parent, fam.hh, { moment_prompts: true })).error);
  }
});

test("Photo check-in off: the database still sets each new shift's prompt time (the app hides the card)", async () => {
  const fresh = await newFamily("checkin");
  assert.ifError((await setSettings(fresh.parent, fresh.hh, { moment_prompts: false })).error);
  const next = await fresh.sitter.client
    .from("visits")
    .insert({ plan_id: fresh.plan.id, visit_date: isoDate(1) })
    .select("moment_at")
    .single();
  assert.ifError(next.error);
  assert.ok(next.data.moment_at, "moment_at is set, so turning the switch back on mid-shift brings the card back");
  // Photos are still allowed, so a sitter who shares a check-in photo anyway is not refused.
  const path = await uploadOk(fresh.sitter, fresh.hh, fresh.visitId);
  const moment = await fresh.sitter.client
    .from("messages")
    .insert({ household_id: fresh.hh, visit_id: fresh.visitId, kind: "moment", photo_path: path })
    .select("late")
    .single();
  assert.ifError(moment.error);
  assert.equal(moment.data.late, false, "an hour after the prompt, never late");
});

test("Allow photos off: nobody uploads or attaches photos, parents included; existing photos stay; on again restores it", async () => {
  const f = await newFamily("off");
  // Before: a photo message attached to a Care Log entry, and an unused upload.
  const earlierPath = await uploadOk(f.sitter, f.hh, f.visitId);
  const earlier = await photoMessage(f.sitter, f, earlierPath);
  assert.ifError(earlier.error);
  const entry = await addEntry(f.sitter, f, { photo_message_id: earlier.data.id });
  assert.ifError(entry.error);
  const spareMessagePath = await uploadOk(f.sitter, f.hh, f.visitId);
  const spare = await photoMessage(f.sitter, f, spareMessagePath);
  assert.ifError(spare.error);
  const unusedPath = await uploadOk(f.sitter, f.hh, f.visitId);

  const off = await setSettings(f.parent, f.hh, { photos_allowed: false });
  assert.ifError(off.error);

  // Storage: a normal upload, a resumable (TUS) upload, and a signed upload URL are refused.
  const refused = photoPath(f.hh, f.visitId);
  const up = await upload(f.sitter, refused);
  assert.ok(up.error, "the sitter's upload is refused");
  assert.match(up.error.message, /photos_off/, "with the reason");
  assert.equal(await exists("photos", refused), false);
  const tusPath = photoPath(f.hh, f.visitId);
  const tus = await tusUpload(f.sitter, "photos", tusPath);
  assert.equal(tus.ok, false, `the sitter's resumable upload is refused (${tus.status})`);
  assert.equal(await exists("photos", tusPath), false);
  assert.ok((await f.sitter.client.storage.from("photos").createSignedUploadUrl(photoPath(f.hh, f.visitId))).error, "no signed upload URL");

  // Rows: a photo message, a check-in photo, a task proof, and a Care Log photo link are refused,
  // even with a photo uploaded while photos were on.
  assertPhotosOff(await photoMessage(f.sitter, f, unusedPath), "photo message");
  assertPhotosOff(
    await f.sitter.client
      .from("messages")
      .insert({ household_id: f.hh, visit_id: f.visitId, kind: "moment", photo_path: unusedPath })
      .select(),
    "check-in photo",
  );
  assertPhotosOff(await complete(f.sitter, f, f.task.id, unusedPath), "task proof");
  assert.equal(
    (await admin.from("task_checks").select("task_id").eq("visit_id", f.visitId)).data.length,
    0,
    "the refused proof left no check behind",
  );
  assertPhotosOff(await addEntry(f.sitter, f, { photo_message_id: spare.data.id }), "a new entry with a photo");
  const plain = await addEntry(f.sitter, f);
  assert.ifError(plain.error, "an entry without a photo is fine");
  assertPhotosOff(
    await f.sitter.client.from("care_logs").update({ photo_message_id: spare.data.id }).eq("id", plain.data.id).select(),
    "linking a photo to an entry",
  );
  // Editing an entry that already has a photo, and taking a photo off, still work.
  const kept = await f.sitter.client.from("care_logs").update({ note: "Edited" }).eq("id", entry.data.id).select("photo_message_id");
  assert.ifError(kept.error);
  assert.equal(kept.data[0].photo_message_id, earlier.data.id);

  // Chat without a photo still works, and a sitter may check a task off without a photo now.
  const chat = await f.sitter.client.from("messages").insert({ household_id: f.hh, kind: "chat", body: "Hi" }).select("id");
  assert.ifError(chat.error);
  const noPhoto = await complete(f.sitter, f, f.task.id, null);
  assert.ifError(noPhoto.error, "no photo is required while photos are off");
  assert.equal(noPhoto.data, null, "no proof message");

  // Existing photos stay readable by members and removable by a parent.
  for (const user of [f.sitter, f.parent]) {
    assert.ifError((await user.client.storage.from("photos").download(earlierPath)).error, "existing photos stay readable");
  }
  const sitterRead = await f.sitter.client.from("messages").select("photo_path").eq("id", earlier.data.id).single();
  assert.equal(sitterRead.data.photo_path, earlierPath);
  const removed = await f.parent.client.rpc("remove_photo", { target_message_id: spare.data.id });
  assert.ifError(removed.error, "a parent still removes a photo");
  assert.equal(removed.data, spareMessagePath);
  assert.ifError((await f.parent.client.storage.from("photos").remove([spareMessagePath])).error);
  assert.equal(await exists("photos", spareMessagePath), false, "and deletes its file");
  assert.ifError((await f.parent.client.storage.from("photos").remove([unusedPath])).error, "a parent deletes an unused photo");
  assert.equal(await exists("photos", unusedPath), false);

  // Parents are refused too (20261213000000 removed their exemption): nobody adds photos.
  const parentPath = photoPath(f.hh, f.visitId);
  assertPhotosOff(await upload(f.parent, parentPath), "a parent's upload");
  assert.equal(await exists("photos", parentPath), false);
  const coParentPath = photoPath(f.hh, f.visitId);
  const coTus = await tusUpload(f.coParent, "photos", coParentPath);
  assert.equal(coTus.ok, false, `a co-parent's resumable upload is refused (${coTus.status})`);
  assert.equal(await exists("photos", coParentPath), false);
  // Child photos (parents only, their own bucket) are not affected.
  const childPhoto = `${f.hh}/${f.childId}/${randomUUID()}.jpg`;
  assert.ifError(
    (await f.parent.client.storage.from("child-photos").upload(childPhoto, JPEG, { contentType: "image/jpeg" })).error,
    "child photos still upload",
  );

  // Another family is untouched.
  assert.ifError((await upload(other.sitter, photoPath(other.hh, other.visitId))).error, "another family's sitter still uploads");

  // On again: the sitter uploads and shares again.
  assert.ifError((await setSettings(f.parent, f.hh, { photos_allowed: true })).error);
  const back = await uploadOk(f.sitter, f.hh, f.visitId);
  const shared = await photoMessage(f.sitter, f, back);
  assert.ifError(shared.error, "photo messages work again");
  const linked = await f.sitter.client.from("care_logs").update({ photo_message_id: shared.data.id }).eq("id", plain.data.id).select("id");
  assert.ifError(linked.error, "Care Log photos work again");
  const tusBack = photoPath(f.hh, f.visitId);
  const tusAgain = await tusUpload(f.sitter, "photos", tusBack);
  assert.ok(tusAgain.ok, `resumable uploads work again (${tusAgain.status} ${tusAgain.body})`);
});

test("Allow photos off does not leak to outsiders: they get the usual refusal, not the setting", async () => {
  const f = await newFamily("leak");
  assert.ifError((await setSettings(f.parent, f.hh, { photos_allowed: false })).error);
  const up = await upload(outsider, photoPath(f.hh, f.visitId));
  assert.ok(up.error, "refused");
  assert.doesNotMatch(up.error.message, /photos_off/, "an outsider is not told the family's setting");
});
