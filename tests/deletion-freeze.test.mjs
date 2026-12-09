// The upload freeze during account deletion (issue #26) and delete_my_account's Storage guard
// (issue #34): supabase/migrations/20261208000000_carenest_deletion_upload_freeze.sql.
// Runs against the LOCAL Supabase stack only, in the same style as photos.test.mjs:
//
//   cd tests && npm run db:reset && npm run test:rls
//
// Keys are read from `supabase status` at runtime and never written anywhere. Test users get
// random throwaway passwords and are deleted (with their photos) when the run ends.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { createClient } from "@supabase/supabase-js";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const testsDir = fileURLToPath(new URL(".", import.meta.url));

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
const status = JSON.parse(supabaseStatus());
const apiUrl = status.API_URL;
const publicKey = status.PUBLISHABLE_KEY ?? status.ANON_KEY;
const serviceKey = status.SECRET_KEY ?? status.SERVICE_ROLE_KEY;
if (!["127.0.0.1", "localhost"].includes(new URL(apiUrl).hostname)) {
  throw new Error(`Refusing to run against non-local Supabase at ${apiUrl}`);
}

const clientOptions = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(apiUrl, serviceKey, clientOptions);

const run = randomUUID().slice(0, 8);
const createdUserIds = [];
const createdHouseholdIds = [];

const PHOTOS = "photos";
const CHILD_PHOTOS = "child-photos";
// The smallest byte sequence with JPEG start/end markers; Storage checks the declared type.
const JPEG = new Blob([Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9])], {
  type: "image/jpeg",
});
const FROZEN = /household_being_deleted/;

async function signIn(email, password) {
  const client = createClient(apiUrl, publicKey, clientOptions);
  const res = await client.auth.signInWithPassword({ email, password });
  assert.ifError(res.error);
  return client;
}

async function signUp(label) {
  const email = `df-${label}-${run}@example.test`;
  const password = randomUUID();
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: `Test ${label}` },
  });
  assert.ifError(error);
  createdUserIds.push(data.user.id);
  return { client: await signIn(email, password), email, password, id: data.user.id };
}

// Catalog and setup helpers run as the local superuser through the Supabase CLI (`--local` only).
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

// Only ever interpolate ids this run created.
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

const photoPath = (fam) => `${fam.hh}/${fam.visit}/${randomUUID()}.jpg`;
const childPath = (fam) => `${fam.hh}/${fam.child}/${randomUUID()}.jpg`;

function upload(user, bucket, path) {
  return user.client.storage.from(bucket).upload(path, JPEG, { contentType: "image/jpeg" });
}

async function uploadOk(user, bucket, path) {
  const { error } = await upload(user, bucket, path);
  assert.ifError(error);
  return path;
}

async function assertFrozen(user, bucket, path, why) {
  const { error } = await upload(user, bucket, path);
  assert.ok(error, `${why}: refused`);
  assert.match(String(error.message), FROZEN, `${why}: says the family space is being deleted`);
  assert.equal(await exists(bucket, path), false, `${why}: nothing stored`);
}

async function exists(bucket, path) {
  const { data } = await admin.storage.from(bucket).download(path);
  return Boolean(data);
}

// Every object under the family space's folder in either bucket (as the superuser).
function objectsOf(hh) {
  return localSql(`select bucket_id, name from storage.objects
                    where bucket_id in ('photos', 'child-photos') and name like '${uuid(hh)}/%'
                    order by 1, 2`);
}

function freezeRow(hh) {
  return localSql(`select started_by::text as started_by, started_at > now() - interval '1 minute' as fresh
                     from public.household_deletions where household_id = '${uuid(hh)}'`)[0];
}

// TUS resumable uploads (/storage/v1/upload/resumable), raw protocol as in child-photos.test.mjs:
// POST creates the upload, PATCH sends the bytes. storage-api checks the INSERT policy on both.
const b64 = (s) => Buffer.from(s).toString("base64");
async function tusHeaders(user) {
  const { data } = await user.client.auth.getSession();
  return { Authorization: `Bearer ${data.session.access_token}`, apikey: publicKey, "Tus-Resumable": "1.0.0" };
}
async function tusCreate(user, bucket, path) {
  const create = await fetch(`${apiUrl}/storage/v1/upload/resumable`, {
    method: "POST",
    headers: {
      ...(await tusHeaders(user)),
      "Upload-Length": String(JPEG.size),
      "Upload-Metadata": `bucketName ${b64(bucket)},objectName ${b64(path)},contentType ${b64("image/jpeg")}`,
    },
  });
  return { status: create.status, location: create.headers.get("location"), body: await create.text() };
}
async function tusPatch(user, location) {
  const patch = await fetch(new URL(location, apiUrl), {
    method: "PATCH",
    headers: { ...(await tusHeaders(user)), "Upload-Offset": "0", "Content-Type": "application/offset+octet-stream" },
    body: new Uint8Array(await JPEG.arrayBuffer()),
  });
  return { status: patch.status, body: await patch.text() };
}
async function tusUpload(user, bucket, path) {
  const created = await tusCreate(user, bucket, path);
  if (created.status !== 201 || !created.location) return { created: created.status, patched: null, body: created.body };
  const patched = await tusPatch(user, created.location);
  return { created: created.status, patched: patched.status, body: patched.body };
}

// A family: a sole parent, a sitter, a plan with an open shift today, and the first child.
async function family(label) {
  const mom = await signUp(`${label}-parent`);
  const sitter = await signUp(`${label}-sitter`);
  const h = await mom.client.rpc("create_household", { household_name: `Freeze ${label}`, acknowledged: true });
  assert.ifError(h.error);
  const hh = h.data;
  createdHouseholdIds.push(hh);
  await invite(mom, hh, sitter);
  const plan = await mom.client.from("plans").insert({ household_id: hh, title: "Day" }).select().single();
  assert.ifError(plan.error);
  const visit = await sitter.client.from("visits").insert({ plan_id: plan.data.id, visit_date: isoDate(0) }).select().single();
  assert.ifError(visit.error);
  const kids = await mom.client.from("children").select("id").eq("household_id", hh);
  assert.ifError(kids.error);
  assert.equal(kids.data.length, 1, "create_household made the first child");
  return { mom, sitter, hh, plan: plan.data.id, visit: visit.data.id, child: kids.data[0].id };
}

async function invite(parent, hh, user) {
  const token = await parent.client.rpc("create_invite", { target_household_id: hh, invite_email: user.email });
  assert.ifError(token.error);
  assert.ifError((await user.client.rpc("accept_invite", { invite_token: token.data })).error);
}

async function addCoParent(fam, label) {
  const co = await signUp(`${label}-coparent`);
  const res = await admin.from("household_members").insert({
    household_id: fam.hh,
    user_id: co.id,
    role: "parent",
    email: co.email,
    display_name: `Co-parent ${label}`,
  });
  assert.ifError(res.error);
  return co;
}

before(() => {
  const [row] = localSql("select ((now() at time zone 'utc')::date)::text as today");
  dbToday = String(row.today).slice(0, 10);
});

after(async () => {
  // Database cascades do not remove Storage objects: remove what this run uploaded.
  for (const hh of createdHouseholdIds) {
    for (const bucket of [PHOTOS, CHILD_PHOTOS]) {
      const { data: folders } = await admin.storage.from(bucket).list(hh);
      for (const folder of folders ?? []) {
        const { data: files } = await admin.storage.from(bucket).list(`${hh}/${folder.name}`, { limit: 1000 });
        const paths = (files ?? []).map((f) => `${hh}/${folder.name}/${f.name}`);
        if (paths.length) await admin.storage.from(bucket).remove(paths);
      }
    }
  }
  if (createdHouseholdIds.length) await admin.from("households").delete().in("id", createdHouseholdIds);
  for (const id of createdUserIds) await admin.auth.admin.deleteUser(id);
});

test("remove_all_photos freezes every way into the family space's photos, in both buckets", async (t) => {
  const fam = await family("ways");
  const shiftPhoto = await uploadOk(fam.sitter, PHOTOS, photoPath(fam));
  const childPhoto = await uploadOk(fam.mom, CHILD_PHOTOS, childPath(fam));
  // Resumable uploads created before the deletion starts; their bytes arrive after it.
  const pendingShift = await tusCreate(fam.sitter, PHOTOS, photoPath(fam));
  const pendingChild = await tusCreate(fam.mom, CHILD_PHOTOS, childPath(fam));
  assert.deepEqual([pendingShift.status, pendingChild.status], [201, 201], "TUS uploads can be created before");
  assert.equal(freezeRow(fam.hh), undefined, "no freeze before the deletion starts");

  const bulk = await fam.mom.client.rpc("remove_all_photos");
  assert.ifError(bulk.error);
  assert.deepEqual(bulk.data, [shiftPhoto]);
  assert.deepEqual(freezeRow(fam.hh), { started_by: fam.mom.id, fresh: true }, "the deletion froze the family space");

  // Plain uploads: the sitter's shift photo, the parent's own shift photo, and a child photo.
  await assertFrozen(fam.sitter, PHOTOS, photoPath(fam), "sitter, shift photo");
  await assertFrozen(fam.mom, PHOTOS, photoPath(fam), "parent, shift photo");
  await assertFrozen(fam.mom, CHILD_PHOTOS, childPath(fam), "parent, child photo (another tab)");

  // New TUS uploads are refused when created; the ones created before are refused on PATCH.
  for (const [who, user, bucket, path] of [
    ["sitter", fam.sitter, PHOTOS, photoPath(fam)],
    ["parent", fam.mom, CHILD_PHOTOS, childPath(fam)],
  ]) {
    const res = await tusUpload(user, bucket, path);
    t.diagnostic(`${who} new TUS: POST ${res.created}, PATCH ${res.patched ?? "not reached"}`);
    assert.equal(res.created, 403, `${who}: new TUS upload refused when created`);
    assert.match(res.body, FROZEN);
    assert.equal(await exists(bucket, path), false);
  }
  for (const [who, user, pending] of [["sitter", fam.sitter, pendingShift], ["parent", fam.mom, pendingChild]]) {
    const res = await tusPatch(user, pending.location);
    t.diagnostic(`${who} TUS created before: PATCH ${res.status}`);
    assert.equal(res.status, 403, `${who}: the bytes of an earlier TUS upload are refused`);
    assert.match(res.body, FROZEN);
  }

  // Signed upload URLs stay refused (their upload would skip RLS), and a copy needs the upload
  // policy too.
  for (const [user, bucket, path] of [[fam.sitter, PHOTOS, photoPath(fam)], [fam.mom, CHILD_PHOTOS, childPath(fam)]]) {
    const signed = await user.client.storage.from(bucket).createSignedUploadUrl(path);
    assert.ok(signed.error || !signed.data?.signedUrl, `no signed upload URL in ${bucket}`);
  }
  const copied = childPath(fam);
  const copy = await fam.mom.client.storage.from(CHILD_PHOTOS).copy(childPhoto, copied);
  assert.ok(copy.error, "no copy into the family space");
  assert.equal(await exists(CHILD_PHOTOS, copied), false);

  assert.deepEqual(
    objectsOf(fam.hh).map((o) => o.name).sort(),
    [shiftPhoto, childPhoto].sort(),
    "only the photos from before the deletion started",
  );
});

test("only the family spaces the deletion deletes are frozen; outsiders learn nothing", async () => {
  // A: a sole parent who is also the sitter of family B. C: two parents.
  const A = await family("only-a");
  const B = await family("only-b");
  const C = await family("only-c");
  const co = await addCoParent(C, "only-c");
  await invite(B.mom, B.hh, A.mom);

  assert.deepEqual((await A.sitter.client.rpc("remove_all_photos")).data, [], "a sitter's deletion works on no family");
  assert.deepEqual((await co.client.rpc("remove_all_photos")).data, [], "a co-parent's deletion works on no family");
  assert.equal(freezeRow(A.hh), undefined, "a sitter freezes nothing");
  assert.equal(freezeRow(C.hh), undefined, "a co-parent freezes nothing");
  await uploadOk(C.sitter, PHOTOS, photoPath(C));
  await uploadOk(C.mom, CHILD_PHOTOS, childPath(C));

  assert.ifError((await A.mom.client.rpc("remove_all_photos")).error);
  assert.ok(freezeRow(A.hh), "A is frozen");
  assert.equal(freezeRow(B.hh), undefined, "B, where A's parent only sits, is not");
  await assertFrozen(A.sitter, PHOTOS, photoPath(A), "A's sitter");
  // A's parent, as B's sitter, and B's own people keep uploading into B.
  await uploadOk(A.mom, PHOTOS, photoPath(B));
  await uploadOk(B.sitter, PHOTOS, photoPath(B));
  await uploadOk(B.mom, CHILD_PHOTOS, childPath(B));

  // Someone outside A gets the ordinary refusal, never the deletion code.
  for (const [user, bucket, path] of [[B.mom, PHOTOS, photoPath(A)], [B.mom, CHILD_PHOTOS, childPath(A)]]) {
    const { error } = await upload(user, bucket, path);
    assert.ok(error, "an outsider is refused");
    assert.doesNotMatch(String(error.message), FROZEN, "and is not told that A is being deleted");
  }
});

test("the freeze lapses 10 minutes after the last remove round, and each round renews it", async () => {
  const fam = await family("expiry");
  assert.ifError((await fam.mom.client.rpc("remove_all_photos")).error);
  const backdate = (minutes) =>
    localSql(`update public.household_deletions set started_at = now() - interval '${Number(minutes)} minutes'
               where household_id = '${uuid(fam.hh)}'`);

  backdate(9);
  await assertFrozen(fam.sitter, PHOTOS, photoPath(fam), "9 minutes in");
  await assertFrozen(fam.mom, CHILD_PHOTOS, childPath(fam), "9 minutes in");

  // An abandoned deletion releases the family space on its own.
  backdate(11);
  await uploadOk(fam.sitter, PHOTOS, photoPath(fam));
  await uploadOk(fam.mom, CHILD_PHOTOS, childPath(fam));

  // The next attempt freezes it again from now.
  assert.ifError((await fam.mom.client.rpc("remove_all_photos")).error);
  assert.equal(freezeRow(fam.hh).fresh, true, "renewed");
  await assertFrozen(fam.sitter, PHOTOS, photoPath(fam), "after a new round");
});

test("the freeze goes with the account that started it; a family kept by a co-parent is released", async () => {
  const fam = await family("coparent");
  assert.ifError((await fam.mom.client.rpc("remove_all_photos")).error);
  await assertFrozen(fam.sitter, PHOTOS, photoPath(fam), "frozen");

  // A co-parent joins before the account goes, so delete_my_account keeps the family space.
  const co = await addCoParent(fam, "coparent");
  assert.ifError((await fam.mom.client.rpc("delete_my_account")).error);
  const kept = await admin.from("households").select("id").eq("id", fam.hh);
  assert.equal(kept.data.length, 1, "the family space stays with its co-parent");
  assert.equal(freezeRow(fam.hh), undefined, "the freeze went with the account that started it");
  await uploadOk(fam.sitter, PHOTOS, photoPath(fam));
  await uploadOk(co, CHILD_PHOTOS, childPath(fam));
});

// Issue #34. The storage-api checks an upload's policy before it receives the bytes and writes
// the storage.objects row later as a superuser, so an upload whose check passed just before the
// freeze can still land after the remove round. The service role's upload here is that late write.
test("delete_my_account refuses while either bucket holds a file of the family, then finishes", async () => {
  const fam = await family("guard");
  await uploadOk(fam.sitter, PHOTOS, photoPath(fam));
  await uploadOk(fam.mom, CHILD_PHOTOS, childPath(fam));

  const removeRound = async () => {
    const paths = await fam.mom.client.rpc("remove_all_photos");
    assert.ifError(paths.error);
    if (paths.data.length) assert.ifError((await fam.mom.client.storage.from(PHOTOS).remove(paths.data)).error);
    const childPaths = await fam.mom.client.rpc("child_photos_to_delete");
    assert.ifError(childPaths.error);
    if (childPaths.data.length) assert.ifError((await fam.mom.client.storage.from(CHILD_PHOTOS).remove(childPaths.data)).error);
    return [...paths.data, ...childPaths.data];
  };
  assert.equal((await removeRound()).length, 2);

  const lateShift = photoPath(fam);
  assert.ifError((await admin.storage.from(PHOTOS).upload(lateShift, JPEG, { contentType: "image/jpeg" })).error);
  const refused = await fam.mom.client.rpc("delete_my_account");
  assert.match(String(refused.error?.message), /photos_remaining/, "a shift photo is left: refused");
  assert.doesNotMatch(String(refused.error?.message), /child_photos_remaining/, "and the code says which bucket");
  assert.equal((await admin.from("households").select("id").eq("id", fam.hh)).data.length, 1, "nothing deleted");

  assert.deepEqual(await removeRound(), [lateShift], "the next round finds the late photo");
  const lateChild = childPath(fam);
  assert.ifError((await admin.storage.from(CHILD_PHOTOS).upload(lateChild, JPEG, { contentType: "image/jpeg" })).error);
  const refusedChild = await fam.mom.client.rpc("delete_my_account");
  assert.match(String(refusedChild.error?.message), /child_photos_remaining/, "a child photo is left: refused");

  assert.deepEqual(await removeRound(), [lateChild]);
  assert.ifError((await fam.mom.client.rpc("delete_my_account")).error);
  assert.deepEqual((await admin.from("households").select("id").eq("id", fam.hh)).data, [], "the family space is gone");
  assert.deepEqual(objectsOf(fam.hh), [], "and no file of it is left in either bucket");
  assert.equal(freezeRow(fam.hh), undefined);
});

// The app's sequence (js/auth.js deleteAccount, removeAllPhotos, removeChildPhotos), run with the
// parent's client while the sitter, and the parent in another tab, keep uploading.
// The retry rule of js/auth.js (DELETE_RETRY_WINDOW_MS, DELETE_MAX_ATTEMPTS, deleteRetryPause).
const DELETE_RETRY_WINDOW_MS = 20000;
const DELETE_MAX_ATTEMPTS = 10;
function deleteRetryPause(attempt, elapsedMs) {
  if (attempt >= DELETE_MAX_ATTEMPTS) return null;
  const pause = Math.min(3000, 1000 * attempt);
  return elapsedMs + pause > DELETE_RETRY_WINDOW_MS ? null : pause;
}

async function appDeletionFlow(client, log) {
  const retryable = /photos_remaining/; // child_photos_remaining too, as in js/auth.js photosLeft
  const startedAt = Date.now();
  for (let attempt = 1; ; attempt += 1) {
    let requested = new Set();
    for (let round = 0; ; round += 1) {
      const { data: paths, error } = await client.rpc("remove_all_photos");
      if (error) return { error, attempt };
      log.rounds += 1;
      // The freeze has committed once the first remove_all_photos() call has answered.
      log.frozenAt ??= Date.now();
      if (!paths.length) break;
      if (paths.some((p) => requested.has(p))) return { error: "a path came back", attempt };
      if (round === 5) return { error: "still sharing after 5 rounds", attempt };
      requested = new Set(paths);
      const { error: removeError } = await client.storage.from(PHOTOS).remove(paths);
      if (removeError) return { error: removeError, attempt };
    }
    const { data: childPaths, error: listError } = await client.rpc("child_photos_to_delete");
    if (listError) return { error: listError, attempt };
    if (childPaths.length) {
      const { error: removeError } = await client.storage.from(CHILD_PHOTOS).remove(childPaths);
      if (removeError) return { error: removeError, attempt };
    }
    const { error } = await client.rpc("delete_my_account");
    if (!error) return { error: null, attempt };
    if (!retryable.test(String(error.message))) return { error, attempt };
    const pause = deleteRetryPause(attempt, Date.now() - startedAt);
    if (pause === null) return { error, attempt };
    log.retries += 1;
    await new Promise((r) => setTimeout(r, pause));
  }
}

test("end to end: the app's account deletion finishes while a sitter keeps uploading", async (t) => {
  const fam = await family("e2e");
  const otherTab = { client: await signIn(fam.mom.email, fam.mom.password) };
  for (let i = 0; i < 3; i += 1) await uploadOk(fam.sitter, PHOTOS, photoPath(fam));
  await uploadOk(fam.mom, CHILD_PHOTOS, childPath(fam));

  // Uploads in a loop, one at a time, until told to stop; records what happened to each.
  let stop = false;
  const hammer = async (user, bucket, makePath, useTus) => {
    const results = [];
    for (let i = 0; !stop; i += 1) {
      const path = makePath();
      const begin = Date.now();
      const tus = useTus && i % 2 === 1;
      const res = tus ? await tusUpload(user, bucket, path) : await upload(user, bucket, path);
      const ok = tus ? res.patched === 204 : !res.error;
      results.push({ begin, at: Date.now(), ok, frozen: FROZEN.test(tus ? res.body : String(res.error?.message)) });
    }
    return results;
  };
  const sitterLoop = hammer(fam.sitter, PHOTOS, () => photoPath(fam), true);
  const tabLoop = hammer(otherTab, CHILD_PHOTOS, () => childPath(fam), false);
  // Let some uploads land first, so there is something to delete.
  await new Promise((r) => setTimeout(r, 300));

  const log = { rounds: 0, retries: 0 };
  const started = Date.now();
  const outcome = await appDeletionFlow(fam.mom.client, log);
  const finished = Date.now();
  await new Promise((r) => setTimeout(r, 300));
  stop = true;
  const [sitterResults, tabResults] = await Promise.all([sitterLoop, tabLoop]);
  const all = [...sitterResults, ...tabResults];
  t.diagnostic(
    `deletion: attempt ${outcome.attempt}, ${log.rounds} remove rounds, ${log.retries} retries, ${finished - started} ms; ` +
      `uploads: ${all.filter((r) => r.ok).length} stored, ${all.filter((r) => r.frozen).length} refused as frozen, ${all.length} tried`,
  );

  assert.equal(outcome.error, null, `the deletion finished: ${outcome.error?.message ?? outcome.error}`);
  assert.ok(outcome.attempt <= DELETE_MAX_ATTEMPTS, "within the app's automatic retries");
  assert.ok(finished - started < DELETE_RETRY_WINDOW_MS + 10000, "and within the app's retry window");
  assert.ok(all.some((r) => r.ok && r.at < started), "uploads went through before the deletion");
  assert.ok(all.some((r) => r.frozen), "and were refused as frozen while it ran");
  // The sharp check: an upload that starts after the freeze has committed is never stored. Only
  // one already on its way can still land (and the retry deletes it).
  assert.ok(log.frozenAt, "the deletion started");
  assert.deepEqual(all.filter((r) => r.ok && r.begin > log.frozenAt), [], "no upload started after the freeze was stored");
  assert.ok(!all.some((r) => r.ok && r.at > finished), "nothing was stored after the account was gone");
  assert.deepEqual((await admin.from("households").select("id").eq("id", fam.hh)).data, [], "the family space is gone");
  assert.deepEqual(objectsOf(fam.hh), [], "and no file of it is left in either bucket");
});
