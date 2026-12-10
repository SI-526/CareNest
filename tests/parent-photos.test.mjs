// Authorization tests for 20261213000000_carenest_parent_album_photos.sql: parents add photos to
// the family album at any time, into `<household>/family/<uuid>.<ext>` of the photos bucket, as a
// chat message with no shift. Run against the LOCAL Supabase stack only, like photos.test.mjs.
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

// ---------------------------------------------------------------------------------------------
// Parent album photos
// ---------------------------------------------------------------------------------------------

const familyPath = (householdId, ext = "jpg") => `${householdId}/family/${randomUUID()}.${ext}`;

async function familyUploadOk(user, householdId) {
  const path = familyPath(householdId);
  const { error } = await upload(user, path);
  assert.ifError(error);
  return path;
}

const familyMessage = (user, householdId, path, extra = {}) =>
  user.client
    .from("messages")
    .insert({ household_id: householdId, kind: "chat", photo_path: path, body: "From home", ...extra })
    .select()
    .single();

function assertRefused(result, pattern, message) {
  assert.ok(result.error, `${message}: expected an error, got success`);
  if (pattern) assert.match(result.error.message, pattern, `${message}: ${result.error.message}`);
}

// A family whose only parent is `parent` (account deletion deletes it).
async function soleParentFamily(label) {
  const parent = await signUp(`pp-sole-${label}`);
  const h = await parent.client.rpc("create_household", { household_name: `Sole ${label}`, acknowledged: true });
  assert.ifError(h.error);
  createdHouseholdIds.push(h.data);
  return { parent, hh: h.data };
}

const backdateObject = (path, interval) =>
  localSql(`update storage.objects set created_at = now() - interval '${interval}'
             where bucket_id = 'photos' and name = '${path.replace(/'/g, "")}'`);

test("a parent adds a photo with no shift; members read it, other families and anon cannot", async () => {
  const f = await newFamily("pp-read");
  // No shift needed: end today's shift first.
  assert.ifError((await f.sitter.client.rpc("end_visit", { target_visit_id: f.visitId })).error);
  const path = await familyUploadOk(f.parent, f.hh);
  const posted = await familyMessage(f.parent, f.hh, path);
  assert.ifError(posted.error);
  assert.equal(posted.data.visit_id, null);
  assert.equal(posted.data.sender_role, "parent");
  assert.equal(posted.data.kind, "chat");
  // PNG and WebP keep their extension, like shift photos.
  assert.ifError((await upload(f.parent, familyPath(f.hh, "png"))).error);

  for (const user of [f.parent, f.coParent, f.sitter]) {
    assert.ifError((await user.client.storage.from("photos").download(path)).error, "members download it");
    const row = await user.client.from("messages").select("photo_path, visit_id").eq("id", posted.data.id).single();
    assert.ifError(row.error);
    assert.equal(row.data.photo_path, path, "members read the message");
  }
  for (const user of [other.parent, other.sitter, outsider]) {
    assert.ok((await user.client.storage.from("photos").download(path)).error, "another family cannot download it");
    assertDenied(await user.client.from("messages").select("id").eq("id", posted.data.id), "nor read the message");
  }
  assert.ok((await anon.storage.from("photos").download(path)).error, "anon cannot download it");
  assertDenied(await anon.from("messages").select("id").eq("id", posted.data.id), "anon cannot read it");
  // No signed URLs for family photos either.
  assert.ok((await f.parent.client.storage.from("photos").createSignedUrl(path, 60)).error, "no signed URL");
  assert.ok((await f.parent.client.storage.from("photos").createSignedUploadUrl(familyPath(f.hh))).error, "no signed upload URL");
});

test("only a parent of the family uploads to its family folder and posts a photo with no shift", async () => {
  const f = await newFamily("pp-who");
  assertRefused(await upload(f.sitter, familyPath(f.hh)), null, "a sitter cannot upload to the family folder");
  assertRefused(await upload(other.parent, familyPath(f.hh)), null, "another family's parent cannot");
  assertRefused(await upload(outsider, familyPath(f.hh)), null, "an outsider cannot");
  assertRefused(await upload({ client: anon }, familyPath(f.hh)), null, "anon cannot");
  assertRefused(await upload(f.parent, `${f.hh}/family/not-a-uuid.jpg`), null, "a malformed family path is refused");
  assertRefused(await upload(f.parent, familyPath(f.hh).replace(/\.jpg$/, ".gif")), null, "only jpg, png, webp");

  // A sitter's shift photo cannot be posted without its shift.
  const shiftPath = await uploadOk(f.sitter, f.hh, f.visitId);
  assertRefused(await familyMessage(f.sitter, f.hh, shiftPath), null, "a sitter cannot post a photo with no shift");
  // The parent's family photo cannot be posted by the sitter, nor attached to a shift.
  const path = await familyUploadOk(f.parent, f.hh);
  assertRefused(await familyMessage(f.sitter, f.hh, path), null, "a sitter cannot post the parent's family photo");
  assertRefused(await photoMessage(f.parent, f, path), null, "a family photo is not a shift photo");
  assertRefused(await photoMessage(f.sitter, f, path), null, "nor for the sitter");
  // A parent cannot post a shift-folder photo without a shift either.
  const parentShift = await uploadOk(f.parent, f.hh, f.visitId);
  assertRefused(await familyMessage(f.parent, f.hh, parentShift), null, "a shift path needs its shift");
  // Someone else's upload is not theirs to post.
  assertRefused(await familyMessage(f.coParent, f.hh, path), /photo_not_found/, "the co-parent cannot post the parent's upload");
  // A family photo is not a reply and not a moment or task proof.
  assertRefused(
    await f.parent.client.from("messages").insert({ household_id: f.hh, kind: "moment", photo_path: path }).select(),
    null,
    "not a moment",
  );
  const posted = await familyMessage(f.parent, f.hh, path);
  assert.ifError(posted.error, "the uploader posts it");
  assertRefused(await familyMessage(f.parent, f.hh, path), null, "a path is used once");
  // Uploading over a used path is refused.
  assertRefused(await upload(f.parent, path), null, "no overwrite");
});

test("a family upload over 23 hours old cannot be posted (the orphan sweep takes it at 24)", async () => {
  const f = await newFamily("pp-stale");
  const stale = await familyUploadOk(f.parent, f.hh);
  backdateObject(stale, "23 hours 5 minutes");
  assertRefused(await familyMessage(f.parent, f.hh, stale), /photo_not_found/, "a stale upload is refused");
  const recent = await familyUploadOk(f.parent, f.hh);
  backdateObject(recent, "22 hours");
  assert.ifError((await familyMessage(f.parent, f.hh, recent)).error, "a 22-hour-old upload still posts");
});

test("Allow photos off: nobody adds photos, parents included", async () => {
  const f = await newFamily("pp-off");
  const earlier = await familyUploadOk(f.parent, f.hh);
  assert.ifError((await setSettings(f.parent, f.hh, { photos_allowed: false })).error);

  assertPhotosOff(await upload(f.parent, familyPath(f.hh)), "a parent's family upload");
  assertPhotosOff(await upload(f.coParent, familyPath(f.hh)), "a co-parent's family upload");
  assertPhotosOff(await upload(f.parent, photoPath(f.hh, f.visitId)), "a parent's shift upload");
  assertPhotosOff(await upload(f.sitter, photoPath(f.hh, f.visitId)), "a sitter's shift upload");
  const tus = await tusUpload(f.parent, "photos", familyPath(f.hh));
  assert.equal(tus.ok, false, `a parent's resumable upload is refused (${tus.status})`);
  assertPhotosOff(await familyMessage(f.parent, f.hh, earlier), "posting an earlier upload");
  // A parent's task proof with a photo is refused too (no exemption left).
  const parentShift = photoPath(f.hh, f.visitId);
  assert.ifError((await admin.storage.from("photos").upload(parentShift, JPEG, { contentType: "image/jpeg" })).error);
  localSql(`update storage.objects set owner_id = '${uuid(f.parent.id)}', owner = '${uuid(f.parent.id)}'
             where bucket_id = 'photos' and name = '${parentShift}'`);
  assertPhotosOff(await complete(f.parent, f, f.task.id, parentShift), "a parent's task proof photo");
  // A parent can still check a task off without a photo, and child photos are unaffected.
  assert.ifError((await complete(f.parent, f, f.task.id, null)).error);

  assert.ifError((await setSettings(f.parent, f.hh, { photos_allowed: true })).error);
  assert.ifError((await familyMessage(f.parent, f.hh, earlier)).error, "on again: the earlier upload posts");
  await familyUploadOk(f.parent, f.hh);
});

test("a family takes 30 parent album uploads and 30 such photos per UTC day", async () => {
  const { parent, hh } = await soleParentFamily("cap");
  const paths = [];
  for (let i = 0; i < 30; i++) paths.push(await familyUploadOk(parent, hh));
  const over = await upload(parent, familyPath(hh));
  assertRefused(over, /photo_limit_reached/, "the 31st upload of the day is refused");
  // Yesterday's uploads do not count.
  backdateObject(paths[0], "1 day");
  const today = await familyUploadOk(parent, hh);

  // The message cap holds even when an object slipped past the Storage count (a race).
  for (const path of paths.slice(1)) assert.ifError((await familyMessage(parent, hh, path)).error);
  assert.ifError((await familyMessage(parent, hh, today)).error); // 30 today
  const extra = familyPath(hh);
  assert.ifError((await admin.storage.from("photos").upload(extra, JPEG, { contentType: "image/jpeg" })).error);
  localSql(`update storage.objects set owner_id = '${uuid(parent.id)}', owner = '${uuid(parent.id)}'
             where bucket_id = 'photos' and name = '${extra}'`);
  assertRefused(await familyMessage(parent, hh, extra), /photo_limit_reached/, "the 31st photo of the day is refused");
  // Sitters' shift photos are not limited by it.
  const f = await newFamily("pp-cap-shift");
  for (let i = 0; i < 3; i++) await familyUploadOk(f.parent, f.hh);
  await uploadOk(f.sitter, f.hh, f.visitId);
});

test("an account deletion in progress freezes family uploads", async () => {
  const { parent, hh } = await soleParentFamily("freeze");
  const before = await familyUploadOk(parent, hh);
  const listed = await parent.client.rpc("remove_all_photos");
  assert.ifError(listed.error);
  assert.deepEqual(listed.data, [before], "remove_all_photos lists the family folder");
  assertRefused(await upload(parent, familyPath(hh)), /household_being_deleted/, "a family upload is refused");
});

test("a parent removes any family photo; the uploader deletes their own unused upload", async () => {
  const f = await newFamily("pp-remove");
  const path = await familyUploadOk(f.parent, f.hh);
  const posted = await familyMessage(f.parent, f.hh, path);
  assert.ifError(posted.error);
  assertRefused(await f.sitter.client.rpc("remove_photo", { target_message_id: posted.data.id }), null, "a sitter cannot remove it");
  assert.equal((await f.sitter.client.storage.from("photos").remove([path])).data?.length ?? 0, 0, "nor delete its file");
  const removed = await f.coParent.client.rpc("remove_photo", { target_message_id: posted.data.id });
  assert.ifError(removed.error, "the other parent removes it");
  assert.equal(removed.data, path);
  assert.ok((await f.sitter.client.storage.from("photos").download(path)).error, "a removed photo is unreadable");
  assert.equal((await f.coParent.client.storage.from("photos").remove([path])).data?.length, 1, "and its file is deleted");
  assert.equal(await exists("photos", path), false);
  assertRefused(await upload(f.parent, path), null, "a removed path is never uploaded again");

  const unused = await familyUploadOk(f.parent, f.hh);
  assert.equal((await f.sitter.client.storage.from("photos").remove([unused])).data?.length ?? 0, 0, "a sitter cannot delete it");
  assert.equal((await other.parent.client.storage.from("photos").remove([unused])).data?.length ?? 0, 0, "nor another family");
  assert.equal((await f.parent.client.storage.from("photos").remove([unused])).data?.length, 1, "the uploader deletes it");
  const coUnused = await familyUploadOk(f.coParent, f.hh);
  assert.equal((await f.parent.client.storage.from("photos").remove([coUnused])).data?.length, 1, "any parent deletes an unused one");
  // A posted photo's file is never deleted directly.
  const kept = await familyUploadOk(f.parent, f.hh);
  assert.ifError((await familyMessage(f.parent, f.hh, kept)).error);
  assert.equal((await f.parent.client.storage.from("photos").remove([kept])).data?.length ?? 0, 0, "a posted photo stays");
  assert.ok(await exists("photos", kept));
});

test("photo_orphans keeps posted and fresh family photos, and selects stale unposted and removed ones", async () => {
  const f = await newFamily("pp-orphans");
  const posted = await familyUploadOk(f.parent, f.hh);
  assert.ifError((await familyMessage(f.parent, f.hh, posted)).error);
  backdateObject(posted, "30 days");
  const fresh = await familyUploadOk(f.parent, f.hh);
  backdateObject(fresh, "23 hours");
  const stale = await familyUploadOk(f.parent, f.hh);
  backdateObject(stale, "25 hours");
  const removedPath = await familyUploadOk(f.parent, f.hh);
  const removedMsg = await familyMessage(f.parent, f.hh, removedPath);
  assert.ifError(removedMsg.error);
  assert.ifError((await f.parent.client.rpc("remove_photo", { target_message_id: removedMsg.data.id })).error);

  const cases = { posted, fresh, stale, removedPath };
  const orphans = new Set(
    localSql(`select name from public.photo_orphans() as name
               where name in ('${Object.values(cases).join("','")}')`).map((r) => r.name),
  );
  assert.deepEqual(
    Object.fromEntries(Object.entries(cases).map(([k, p]) => [k, orphans.has(p)])),
    { posted: false, fresh: false, stale: true, removedPath: true },
  );
});

test("account deletion clears family photos: listed, deletable, and the guard waits for them", async () => {
  const { parent, hh } = await soleParentFamily("delete");
  const posted = await familyUploadOk(parent, hh);
  assert.ifError((await familyMessage(parent, hh, posted)).error);
  const unused = await familyUploadOk(parent, hh);
  const listed = await parent.client.rpc("remove_all_photos");
  assert.ifError(listed.error);
  assert.deepEqual([...listed.data].sort(), [posted, unused].sort());
  assertRefused(await parent.client.rpc("delete_my_account"), /photos_remaining/, "the guard counts family photos");
  const erased = await parent.client.storage.from("photos").remove(listed.data);
  assert.ifError(erased.error);
  assert.equal(erased.data.length, 2, "the parent deletes both");
  assert.ifError((await parent.client.rpc("delete_my_account")).error);
  const [left] = localSql(`select count(*)::int as n from storage.objects
                            where bucket_id = 'photos' and name like '${uuid(hh)}/%'`);
  assert.equal(left.n, 0);
});
