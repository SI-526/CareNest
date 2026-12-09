// Authorization tests for child photos (round 2, PR 2 of 4): the `child-photos` Storage bucket,
// its policies, and children.photo_path (supabase/migrations/20261206000000_carenest_child_photos.sql),
// plus issue #93 (20261207000000_carenest_child_photo_cleanup.sql): sitters read only the current
// photo, and the hourly sweep of objects no child points at.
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
import { createRequire } from "node:module";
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
const dbUrl = status.DB_URL;
const publicKey = status.PUBLISHABLE_KEY ?? status.ANON_KEY;
const serviceKey = status.SECRET_KEY ?? status.SERVICE_ROLE_KEY;
if (!["127.0.0.1", "localhost"].includes(new URL(apiUrl).hostname)) {
  throw new Error(`Refusing to run against non-local Supabase at ${apiUrl}`);
}
if (dbUrl && !["127.0.0.1", "localhost"].includes(new URL(dbUrl).hostname)) {
  throw new Error("Refusing to use a non-local database URL");
}

const clientOptions = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(apiUrl, serviceKey, clientOptions);
const anon = createClient(apiUrl, publicKey, clientOptions);

const run = randomUUID().slice(0, 8);
const createdUserIds = [];
const createdHouseholdIds = [];

const BUCKET = "child-photos";
// The smallest byte sequence with JPEG start/end markers; Storage checks the declared type.
const TINY_JPEG = new Blob([Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9])], {
  type: "image/jpeg",
});

async function signUp(label) {
  const email = `cp-${label}-${run}@example.test`;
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
  return { client, email, id: data.user.id };
}

// Catalog helpers run as the local superuser through the Supabase CLI (`--local` only).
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

// The sweep tests talk to the local database directly with psql (as photos.test.mjs does).
function psqlAvailable() {
  try {
    execFileSync("psql", ["--version"], { stdio: "ignore" });
    return Boolean(dbUrl);
  } catch {
    return false;
  }
}

function psqlQuery(sql) {
  return execFileSync("psql", [dbUrl, "-XAtq", "-v", "ON_ERROR_STOP=1", "-c", sql], { encoding: "utf8" }).trim();
}

async function waitFor(condition, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    assert.ok(Date.now() < deadline, "timed out waiting");
    await new Promise((r) => setTimeout(r, 50));
  }
}

function assertPermissionDenied(result, message) {
  assert.ok(result.error, message);
  assert.ok(
    result.error.code === "42501" || /permission denied/i.test(result.error.message),
    `${message}: expected permission denied, got ${result.error.code} ${result.error.message}`,
  );
}

const childPath = (householdId, childId) => `${householdId}/${childId}/${randomUUID()}.jpg`;

function upload(user, path, body = TINY_JPEG, options = {}) {
  return (user?.client ?? anon).storage.from(BUCKET).upload(path, body, { contentType: body.type, ...options });
}

async function uploadOk(user, householdId, childId) {
  const path = childPath(householdId, childId);
  const { error } = await upload(user, path);
  assert.ifError(error);
  return path;
}

async function exists(path) {
  const { data } = await admin.storage.from(BUCKET).download(path);
  return Boolean(data);
}

async function setPhoto(user, childId, path) {
  const set = await user.client.from("children").update({ photo_path: path }).eq("id", childId).select("photo_path");
  assert.ifError(set.error);
  assert.deepEqual(set.data, [{ photo_path: path }]);
}

async function canList(user, path) {
  const folder = path.split("/").slice(0, 2).join("/");
  const { data } = await user.client.storage.from(BUCKET).list(folder, { limit: 100 });
  return (data ?? []).some((f) => `${folder}/${f.name}` === path);
}

async function canDownload(user, path) {
  const { data, error } = await (user?.client ?? anon).storage.from(BUCKET).download(path);
  return Boolean(data) && !error;
}

// A family: a parent, a sitter, and two children.
async function family(label) {
  const mom = await signUp(`${label}-parent`);
  const sitter = await signUp(`${label}-sitter`);
  const h = await mom.client.rpc("create_household", { household_name: `Child photos ${label}`, acknowledged: true });
  assert.ifError(h.error);
  const hh = h.data;
  createdHouseholdIds.push(hh);
  const invite = await mom.client.rpc("create_invite", { target_household_id: hh, invite_email: sitter.email });
  assert.ifError(invite.error);
  assert.ifError((await sitter.client.rpc("accept_invite", { invite_token: invite.data })).error);
  const kids = await mom.client
    .from("children")
    .insert([
      { household_id: hh, name: `${label} X`, position: 0 },
      { household_id: hh, name: `${label} Y`, position: 1 },
    ])
    .select("id, name");
  assert.ifError(kids.error);
  const [x, y] = kids.data.sort((a, b) => a.name.localeCompare(b.name));
  return { mom, sitter, hh, x: x.id, y: y.id };
}

let A;
let B;

before(async () => {
  A = await family("a");
  B = await family("b");
});

after(async () => {
  for (const householdId of createdHouseholdIds) {
    const { data: folders } = await admin.storage.from(BUCKET).list(householdId);
    for (const folder of folders ?? []) {
      const { data: files } = await admin.storage.from(BUCKET).list(`${householdId}/${folder.name}`, { limit: 1000 });
      const paths = (files ?? []).map((f) => `${householdId}/${folder.name}/${f.name}`);
      if (paths.length) await admin.storage.from(BUCKET).remove(paths);
    }
  }
  if (createdHouseholdIds.length) await admin.from("households").delete().in("id", createdHouseholdIds);
  for (const id of createdUserIds) await admin.auth.admin.deleteUser(id);
});

test("the bucket is private, JPEG only, and capped at 2 MB", async () => {
  const { data, error } = await admin.storage.getBucket(BUCKET);
  assert.ifError(error);
  assert.equal(data.public, false);
  assert.equal(data.file_size_limit, 2 * 1024 * 1024);
  assert.deepEqual(data.allowed_mime_types, ["image/jpeg"]);

  const png = new Blob([Uint8Array.from([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" });
  assert.ok((await upload(A.mom, childPath(A.hh, A.x), png)).error, "a PNG is refused");
  const pngName = `${A.hh}/${A.x}/${randomUUID()}.png`;
  assert.ok((await upload(A.mom, pngName)).error, "a name that does not end in .jpg is refused");
  const big = new Blob([new Uint8Array(2 * 1024 * 1024 + 1)], { type: "image/jpeg" });
  assert.ok((await upload(A.mom, childPath(A.hh, A.x), big)).error, "over 2 MB is refused");

  // Not served publicly even when the name is known.
  const path = await uploadOk(A.mom, A.hh, A.x);
  const res = await fetch(admin.storage.from(BUCKET).getPublicUrl(path).data.publicUrl);
  assert.notEqual(res.status, 200, "no public URL");
  await res.arrayBuffer();
});

test("a parent uploads a photo and sets photo_path; the family's sitter sees it", async () => {
  const path = await uploadOk(A.mom, A.hh, A.x);
  const set = await A.mom.client.from("children").update({ photo_path: path }).eq("id", A.x).select("photo_path");
  assert.ifError(set.error);
  assert.deepEqual(set.data, [{ photo_path: path }]);

  const seen = await A.sitter.client.from("children").select("id, photo_path").eq("id", A.x).single();
  assert.ifError(seen.error);
  assert.equal(seen.data.photo_path, path);
  assert.ok(await canDownload(A.sitter, path), "the sitter downloads it");
  assert.ok(await canDownload(A.mom, path), "the parent downloads it");
  const listed = await A.sitter.client.storage.from(BUCKET).list(`${A.hh}/${A.x}`);
  assert.ok((listed.data ?? []).some((f) => path.endsWith(f.name)), "the sitter can list the child's folder");

  // Replacing: a new name each time, never an overwrite (no UPDATE policy refuses upsert).
  const again = await upload(A.mom, path, TINY_JPEG, { upsert: true });
  assert.ok(again.error, "an upsert over an existing photo is refused");
});

test("no one gets a signed URL, not even the family", async () => {
  const path = await uploadOk(A.mom, A.hh, A.x);
  for (const user of [A.mom, A.sitter, B.mom]) {
    const signed = await user.client.storage.from(BUCKET).createSignedUrl(path, 60);
    assert.ok(signed.error || !signed.data?.signedUrl, "sign refused");
    const many = await user.client.storage.from(BUCKET).createSignedUrls([path], 60);
    assert.ok(many.error || !(many.data ?? []).some((r) => r.signedUrl), "sign_many refused");
  }
});

test("another family cannot download, list, or sign; anon reads nothing", async () => {
  const path = await uploadOk(A.mom, A.hh, A.x);
  for (const outsider of [B.mom, B.sitter]) {
    assert.equal(await canDownload(outsider, path), false, "no download");
    const listed = await outsider.client.storage.from(BUCKET).list(`${A.hh}/${A.x}`);
    assert.deepEqual(listed.data ?? [], [], "no listing");
    const row = await outsider.client.from("children").select("photo_path").eq("id", A.x);
    assert.deepEqual(row.data ?? [], [], "no row");
  }
  assert.equal(await canDownload(null, path), false, "anon: no download");
  assert.deepEqual((await anon.storage.from(BUCKET).list(`${A.hh}/${A.x}`)).data ?? [], [], "anon: no listing");
  const anonRow = await anon.from("children").select("photo_path").eq("id", A.x);
  assert.ok(anonRow.error || (anonRow.data ?? []).length === 0, "anon: no row");
  assert.ok((await upload(null, childPath(A.hh, A.x))).error, "anon: no upload");
});

test("a sitter cannot upload, delete, or set photo_path", async () => {
  assert.ok((await upload(A.sitter, childPath(A.hh, A.x))).error, "no upload");

  const path = await uploadOk(A.mom, A.hh, A.x);
  const removed = await A.sitter.client.storage.from(BUCKET).remove([path]);
  assert.deepEqual(removed.data ?? [], [], "nothing deleted");
  assert.ok(await exists(path), "still there");

  const before = (await admin.from("children").select("photo_path").eq("id", A.y).single()).data.photo_path;
  const set = await A.sitter.client.from("children").update({ photo_path: path.replace(A.x, A.y) }).eq("id", A.y).select();
  assert.ok(set.error || (set.data ?? []).length === 0, "update refused");
  assert.equal((await admin.from("children").select("photo_path").eq("id", A.y).single()).data.photo_path, before);
  const clear = await A.sitter.client.from("children").update({ photo_path: null }).eq("id", A.x).select();
  assert.ok(clear.error || (clear.data ?? []).length === 0, "clearing refused");
});

test("a parent cannot upload into another family's folder or under another family's child", async () => {
  assert.ok((await upload(A.mom, childPath(B.hh, B.x))).error, "B's folder, B's child");
  assert.ok((await upload(A.mom, childPath(A.hh, B.x))).error, "own folder, B's child");
  assert.ok((await upload(A.mom, childPath(B.hh, A.x))).error, "B's folder, own child");
  assert.ok((await upload(A.mom, `${A.hh}/${randomUUID()}/${randomUUID()}.jpg`)).error, "a child that does not exist");
  assert.ok((await upload(A.mom, `${A.hh}/${A.x}/photo.jpg`)).error, "a name that is not a uuid");
  const bPath = await uploadOk(B.mom, B.hh, B.x);
  const removed = await A.mom.client.storage.from(BUCKET).remove([bPath]);
  assert.deepEqual(removed.data ?? [], [], "A's parent cannot delete B's photo");
  assert.ok(await exists(bPath));
});

test("photo_path must be this child's own path (CHECK)", async () => {
  const xPath = await uploadOk(A.mom, A.hh, A.x);
  const cases = [
    [A.y, xPath, "child X's path on child Y"],
    [A.x, `${B.hh}/${A.x}/${randomUUID()}.jpg`, "another family's folder"],
    [A.x, `${A.hh}/${A.x}/${randomUUID()}.png`, "not .jpg"],
    [A.x, `${A.hh}/${A.x}/${randomUUID()}.jpg/extra`, "trailing text"],
    [A.x, `x${A.hh}/${A.x}/${randomUUID()}.jpg`, "leading text"],
  ];
  for (const [id, value, why] of cases) {
    const res = await A.mom.client.from("children").update({ photo_path: value }).eq("id", id).select();
    assert.ok(res.error, why);
    assert.equal(res.error.code, "23514", `${why}: check violation`);
  }
  // Inserting with a photo_path is not granted (the path needs the id the database chooses).
  const ins = await A.mom.client.from("children").insert({ household_id: A.hh, name: "Z", photo_path: null }).select();
  assert.ok(ins.error, "photo_path is not an insert column");
});

test("a removed sitter loses read at once", async () => {
  const fam = await family("removed");
  const path = await uploadOk(fam.mom, fam.hh, fam.x);
  await setPhoto(fam.mom, fam.x, path);
  assert.ok(await canDownload(fam.sitter, path));
  const gone = await fam.mom.client.from("household_members").delete().eq("household_id", fam.hh).eq("user_id", fam.sitter.id).select();
  assert.ifError(gone.error);
  assert.equal(gone.data.length, 1);
  assert.equal(await canDownload(fam.sitter, path), false, "no download after removal");
});

test("at most 10 photos per child folder", async () => {
  const fam = await family("cap");
  for (let i = 0; i < 10; i += 1) await uploadOk(fam.mom, fam.hh, fam.y);
  const over = await upload(fam.mom, childPath(fam.hh, fam.y));
  assert.ok(over.error);
  assert.match(over.error.message, /photo_limit_reached/);
});

test("a parent deletes a photo, also after its child is gone; account deletion lists them", async () => {
  const fam = await family("del");
  const keep = await uploadOk(fam.mom, fam.hh, fam.x);
  const orphan = await uploadOk(fam.mom, fam.hh, fam.y);

  // The sole parent's list covers every child photo of the family, and only that family.
  const list = await fam.mom.client.rpc("child_photos_to_delete");
  assert.ifError(list.error);
  assert.deepEqual([...list.data].sort(), [keep, orphan].sort());
  const sitterList = await fam.sitter.client.rpc("child_photos_to_delete");
  assert.ifError(sitterList.error);
  assert.deepEqual(sitterList.data, [], "a sitter is no family's sole parent");
  assert.ok((await anon.rpc("child_photos_to_delete")).error, "anon cannot call it");

  // Child row deleted first (best-effort object delete failed): nobody can read it any more,
  // but the parent can still delete it.
  assert.ifError((await fam.mom.client.from("children").delete().eq("id", fam.y)).error);
  assert.equal(await canDownload(fam.mom, orphan), false, "an orphan is unreadable");
  assert.equal(await canDownload(fam.sitter, orphan), false);
  const sitterDel = await fam.sitter.client.storage.from(BUCKET).remove([orphan]);
  assert.deepEqual(sitterDel.data ?? [], [], "the sitter cannot delete the orphan");
  const del = await fam.mom.client.storage.from(BUCKET).remove([orphan, keep]);
  assert.ifError(del.error);
  assert.equal(del.data.length, 2);
  assert.equal(await exists(orphan), false);
  assert.equal(await exists(keep), false);
});

test("the photos sweep never touches child photos", async () => {
  const path = await uploadOk(A.mom, A.hh, A.x);
  localSql(`update storage.objects set created_at = now() - interval '30 days'
             where bucket_id = '${BUCKET}' and name = '${path.replace(/'/g, "")}'`);
  const rows = localSql(`select count(*)::int as n from public.photo_orphans() o (name)
                          where o.name in (select name from storage.objects where bucket_id = '${BUCKET}')`);
  assert.equal(rows[0].n, 0, "photo_orphans() lists no child photo");
  const def = localSql(`select pg_get_functiondef('public.photo_orphans()'::regprocedure) as def`)[0].def;
  assert.match(def, /bucket_id = 'photos'/, "the sweep is scoped to the photos bucket");
  assert.ok(await exists(path));
});

// Review follow-ups (signed uploads, copy and move, removed parents, account deletion).

async function folderCount(householdId, childId) {
  const { data, error } = await admin.storage.from(BUCKET).list(`${householdId}/${childId}`, { limit: 100 });
  assert.ifError(error);
  return data.length;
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

test("no signed upload URL, so the 10 per child cap holds", async () => {
  const fam = await family("signup");
  const signedUpload = (user) => user.client.storage.from(BUCKET).createSignedUploadUrl(childPath(fam.hh, fam.x));
  const refused = (res) => Boolean(res.error) || !res.data?.signedUrl;

  // Refused even for the family's parent with an empty folder (the upload through the URL would
  // skip RLS, so each URL would be one more upload past the cap).
  assert.ok(refused(await signedUpload(fam.mom)), "parent: no signed upload URL");
  assert.ok(refused(await signedUpload(fam.sitter)), "sitter: no signed upload URL");
  assert.ok(refused(await signedUpload(B.mom)), "another family: no signed upload URL");

  for (let i = 0; i < 10; i += 1) await uploadOk(fam.mom, fam.hh, fam.x);
  assert.ok(refused(await signedUpload(fam.mom)), "at the cap: no signed upload URL");
  assert.ok((await upload(fam.mom, childPath(fam.hh, fam.x))).error, "at the cap: no upload");
  assert.equal(await folderCount(fam.hh, fam.x), 10, "the cap holds");
});

test("a sitter or another family cannot copy or move a child photo", async () => {
  const path = await uploadOk(A.mom, A.hh, A.x);
  // The row points at it, so the sitter can read the source: only the INSERT policy refuses them.
  await setPhoto(A.mom, A.x, path);
  assert.ok(await canDownload(A.sitter, path), "the sitter can read the source");
  const attempts = [
    [A.sitter, childPath(A.hh, A.x), "sitter, same folder"],
    [A.sitter, childPath(A.hh, A.y), "sitter, sibling's folder"],
    [B.mom, childPath(B.hh, B.x), "another family's parent, into their own folder"],
    [B.mom, childPath(A.hh, A.x), "another family's parent, same folder"],
    [B.sitter, childPath(B.hh, B.x), "another family's sitter"],
  ];
  for (const [user, to, why] of attempts) {
    const copied = await user.client.storage.from(BUCKET).copy(path, to);
    assert.ok(copied.error, `copy refused: ${why}`);
    assert.equal(await exists(to), false, `nothing copied: ${why}`);
    const moved = await user.client.storage.from(BUCKET).move(path, to);
    assert.ok(moved.error, `move refused: ${why}`);
    assert.equal(await exists(to), false, `nothing moved: ${why}`);
    assert.ok(await exists(path), `the original stays: ${why}`);
  }
  // Not even the parent moves one (no UPDATE policy).
  const to = childPath(A.hh, A.y);
  assert.ok((await A.mom.client.storage.from(BUCKET).move(path, to)).error, "parent: move refused");
  assert.ok(await exists(path));
  assert.equal(await exists(to), false);
});

test("a removed parent loses upload and delete", async () => {
  const fam = await family("exparent");
  const co = await addCoParent(fam, "exparent");
  const path = await uploadOk(co, fam.hh, fam.x);
  assert.ok(await canDownload(co, path), "a parent while a member");

  const gone = await admin.from("household_members").delete().eq("household_id", fam.hh).eq("user_id", co.id).select();
  assert.ifError(gone.error);
  assert.equal(gone.data.length, 1);

  assert.ok((await upload(co, childPath(fam.hh, fam.x))).error, "no upload after removal");
  const removed = await co.client.storage.from(BUCKET).remove([path]);
  assert.deepEqual(removed.data ?? [], [], "no delete after removal");
  assert.ok(await exists(path), "still there");
  assert.equal(await canDownload(co, path), false, "no download after removal");
  const set = await co.client.from("children").update({ photo_path: null }).eq("id", fam.x).select();
  assert.ok(set.error || (set.data ?? []).length === 0, "no photo_path change after removal");
});

test("delete_my_account refuses while a sole parent's child photo remains", async () => {
  const fam = await family("acct");
  const path = await uploadOk(fam.mom, fam.hh, fam.x);
  const orphan = await uploadOk(fam.mom, fam.hh, fam.y);
  assert.ifError((await fam.mom.client.from("children").delete().eq("id", fam.y)).error);

  const refused = await fam.mom.client.rpc("delete_my_account");
  assert.ok(refused.error, "refused");
  assert.match(refused.error.message, /child_photos_remaining/);
  assert.ok(await exists(path), "nothing deleted");
  const still = await admin.from("households").select("id").eq("id", fam.hh);
  assert.equal(still.data.length, 1, "the family space is kept");

  // The app's flow (js/auth.js removeChildPhotos): list, delete through Storage, then delete.
  const list = await fam.mom.client.rpc("child_photos_to_delete");
  assert.ifError(list.error);
  assert.deepEqual([...list.data].sort(), [path, orphan].sort());
  const del = await fam.mom.client.storage.from(BUCKET).remove(list.data);
  assert.ifError(del.error);
  assert.equal(del.data.length, 2);
  assert.ifError((await fam.mom.client.rpc("delete_my_account")).error);
  const remaining = await admin.from("households").select("id").eq("id", fam.hh);
  assert.deepEqual(remaining.data, [], "the family space went with the account");
});

test("delete_my_account is unaffected for a parent with a co-parent, and for a sitter", async () => {
  const fam = await family("acct2");
  const co = await addCoParent(fam, "acct2");
  const path = await uploadOk(fam.mom, fam.hh, fam.x);

  assert.deepEqual((await co.client.rpc("child_photos_to_delete")).data, [], "not a sole parent");
  assert.ifError((await co.client.rpc("delete_my_account")).error);
  assert.ifError((await fam.sitter.client.rpc("delete_my_account")).error);
  assert.ok(await exists(path), "the family's photo stays");
  assert.ok(await canDownload(fam.mom, path), "and the remaining parent still reads it");
});

// TUS resumable uploads (/storage/v1/upload/resumable) are a second way in, besides the plain
// upload the app uses. Raw protocol, no tus-js-client: POST creates the upload, PATCH sends the
// bytes. Storage checks the INSERT policy when the upload is created, so the same people are
// refused there (403 on the POST, before any bytes are sent).
const b64 = (s) => Buffer.from(s).toString("base64");
async function tusUpload(user, path) {
  const { data } = await user.client.auth.getSession();
  const auth = { Authorization: `Bearer ${data.session.access_token}`, apikey: publicKey, "Tus-Resumable": "1.0.0" };
  const bytes = new Uint8Array(await TINY_JPEG.arrayBuffer());
  const create = await fetch(`${apiUrl}/storage/v1/upload/resumable`, {
    method: "POST",
    headers: {
      ...auth,
      "Upload-Length": String(bytes.length),
      "Upload-Metadata": `bucketName ${b64(BUCKET)},objectName ${b64(path)},contentType ${b64("image/jpeg")}`,
    },
  });
  const createText = await create.text();
  const location = create.headers.get("location");
  if (create.status !== 201 || !location) return { created: create.status, patched: null, body: createText };
  const patch = await fetch(new URL(location, apiUrl), {
    method: "PATCH",
    headers: { ...auth, "Upload-Offset": "0", "Content-Type": "application/offset+octet-stream" },
    body: bytes,
  });
  return { created: create.status, patched: patch.status, body: await patch.text() };
}

test("TUS resumable upload: refused for the family's sitter and another family's parent", async (t) => {
  const fam = await family("tus");
  for (const [who, user] of [["sitter", fam.sitter], ["another family's parent", B.mom]]) {
    const path = childPath(fam.hh, fam.x);
    const res = await tusUpload(user, path);
    t.diagnostic(`${who}: POST ${res.created}, PATCH ${res.patched ?? "not reached"}`);
    assert.ok(res.created !== 201 || (res.patched !== null && res.patched >= 400), `${who}: refused (${JSON.stringify(res)})`);
    assert.equal(await exists(path), false, `${who}: nothing stored`);
  }
  // Another family's parent into their own folder but under this family's child: refused too.
  const mixed = `${B.hh}/${fam.x}/${randomUUID()}.jpg`;
  const res = await tusUpload(B.mom, mixed);
  t.diagnostic(`other family's parent, mixed path: POST ${res.created}, PATCH ${res.patched ?? "not reached"}`);
  assert.ok(res.created !== 201 || res.patched >= 400, `own folder, other family's child: refused (${JSON.stringify(res)})`);
  assert.equal(await exists(mixed), false);

  // The family's parent, within the rules (own folder, own child, uuid.jpg, JPEG): stored.
  const ok = childPath(fam.hh, fam.x);
  const done = await tusUpload(fam.mom, ok);
  assert.deepEqual([done.created, done.patched], [201, 204], `parent: stored (${done.body})`);
  assert.ok(await exists(ok), "the parent's TUS upload is there");
  await setPhoto(fam.mom, fam.x, ok);
  assert.ok(await canDownload(fam.sitter, ok), "and the family's sitter reads it once it is the child's photo");
});

// Issue #93: "remove means removed". A replaced or removed photo whose Storage delete failed is
// readable only by the family's parents, the app's next save deletes it, and the hourly sweep
// deletes whatever is left.

const age = (path, interval, bucket = BUCKET) =>
  localSql(`update storage.objects set created_at = now() - interval '${interval}'
             where bucket_id = '${bucket}' and name = '${path.replace(/'/g, "")}'`);

test("a sitter reads only the child's current photo; parents read every object in the folder", async () => {
  const fam = await family("current");
  // Photo 1, then photo 2 whose save "failed" to delete photo 1.
  const one = await uploadOk(fam.mom, fam.hh, fam.x);
  await setPhoto(fam.mom, fam.x, one);
  const two = await uploadOk(fam.mom, fam.hh, fam.x);
  await setPhoto(fam.mom, fam.x, two);
  const co = await addCoParent(fam, "current");

  assert.ok(await canDownload(fam.sitter, two), "sitter: downloads the current photo");
  assert.ok(await canList(fam.sitter, two), "sitter: lists the current photo");
  assert.equal(await canDownload(fam.sitter, one), false, "sitter: the replaced photo does not download");
  assert.equal(await canList(fam.sitter, one), false, "sitter: the replaced photo is not listed");
  for (const parent of [fam.mom, co]) {
    for (const path of [one, two]) {
      assert.ok(await canDownload(parent, path), "a parent downloads every object in the folder");
      assert.ok(await canList(parent, path), "a parent lists every object in the folder");
    }
  }
  // A sibling's photo never set on the row: parents only.
  const sibling = await uploadOk(fam.mom, fam.hh, fam.y);
  assert.equal(await canDownload(fam.sitter, sibling), false);
  assert.ok(await canDownload(fam.mom, sibling));
  // The current photo still never gets a signed URL.
  const signed = await fam.sitter.client.storage.from(BUCKET).createSignedUrl(two, 60);
  assert.ok(signed.error || !signed.data?.signedUrl, "sign refused");

  // Remove (photo_path null): the sitter loses the old object at once; the parent still lists it.
  await setPhoto(fam.mom, fam.x, null);
  assert.equal(await canDownload(fam.sitter, two), false, "sitter: the removed photo does not download");
  assert.equal(await canList(fam.sitter, two), false, "sitter: the removed photo is not listed");
  assert.ok(await canDownload(fam.mom, two), "the parent still reads it (to clean it up)");

  // create or replace kept the function's grants: authenticated only.
  const [grants] = localSql(`select has_function_privilege('authenticated', 'public.can_read_child_photo(text)', 'execute') as auth,
                                    has_function_privilege('anon', 'public.can_read_child_photo(text)', 'execute') as anon`);
  assert.deepEqual(grants, { auth: true, anon: false });
});

test("the app's save deletes stale objects in the child's folder and keeps the new photo and young uploads", async () => {
  const fam = await family("selfheal");
  const photos = createRequire(import.meta.url)("../js/child-photo.js");
  const old = await uploadOk(fam.mom, fam.hh, fam.x);
  await setPhoto(fam.mom, fam.x, old);
  const leftover = await uploadOk(fam.mom, fam.hh, fam.x); // an earlier failed delete
  age(leftover, "2 hours");
  const inFlight = await uploadOk(fam.mom, fam.hh, fam.x); // another parent's upload, row not yet set
  age(inFlight, "5 minutes");

  globalThis.CareNestStore = { downscaleImageBlob: async () => TINY_JPEG };
  try {
    await photos.save({ client: fam.mom.client, householdId: fam.hh, child: { id: fam.x, photoPath: old }, change: TINY_JPEG });
  } finally {
    delete globalThis.CareNestStore;
  }
  const { data: row } = await admin.from("children").select("photo_path").eq("id", fam.x).single();
  assert.ok(photos.isStoragePath(row.photo_path, fam.hh, fam.x));
  const outcome = {
    current: await exists(row.photo_path),
    old: await exists(old),
    leftover: await exists(leftover),
    inFlight: await exists(inFlight),
  };
  assert.deepEqual(outcome, { current: true, old: false, leftover: false, inFlight: true });

  // Remove: the photo goes; the young upload still stays (the server sweep takes it if unused).
  await photos.save({ client: fam.mom.client, householdId: fam.hh, child: { id: fam.x, photoPath: row.photo_path }, change: "remove" });
  assert.equal(await exists(row.photo_path), false);
  assert.ok(await exists(inFlight));
});

// The sweep covers the whole child-photos bucket, so this stays the last test of this file
// (test:rls runs files one at a time). Earlier tests' objects are under an hour old and stay.
test("the child photo sweep deletes orphans over an hour old and only those, in its own bucket", async (t) => {
  const fam = await family("sweep");
  const current = await uploadOk(fam.mom, fam.hh, fam.x);
  await setPhoto(fam.mom, fam.x, current);
  age(current, "30 days"); // a child's current photo stays, however old
  const oldOrphan = await uploadOk(fam.mom, fam.hh, fam.x); // a failed replace delete
  age(oldOrphan, "61 minutes");
  const youngOrphan = await uploadOk(fam.mom, fam.hh, fam.x); // under an hour: kept
  age(youngOrphan, "50 minutes");
  const goneChild = await uploadOk(fam.mom, fam.hh, fam.y); // child deleted, folder removal failed
  assert.ifError((await fam.mom.client.from("children").delete().eq("id", fam.y)).error);
  age(goneChild, "2 hours");
  const oddName = `${fam.hh}/${fam.x}/notes.jpg`; // a name the app never makes
  assert.ifError((await upload({ client: admin }, oddName)).error);
  age(oddName, "2 hours");
  // An old object in the photos bucket: never this sweep's business.
  const photosObject = `${randomUUID()}/${randomUUID()}/${randomUUID()}.jpg`;
  assert.ifError((await admin.storage.from("photos").upload(photosObject, TINY_JPEG, { contentType: "image/jpeg" })).error);
  age(photosObject, "30 days", "photos");

  try {
    // The selector, as postgres.
    const orphans = new Set(localSql("select o as name from public.child_photo_orphans() o").map((r) => r.name));
    const selected = Object.fromEntries(
      Object.entries({ current, oldOrphan, youngOrphan, goneChild, oddName, photosObject }).map(([k, p]) => [k, orphans.has(p)]),
    );
    assert.deepEqual(selected, { current: false, oldOrphan: true, youngOrphan: false, goneChild: true, oddName: true, photosObject: false });
    const photoOrphans = new Set(localSql("select o as name from public.photo_orphans() o").map((r) => r.name));
    assert.ok(photoOrphans.has(photosObject), "the photos sweep would take its own orphan");
    for (const p of [oldOrphan, goneChild, oddName]) assert.equal(photoOrphans.has(p), false, "the photos sweep never selects a child photo");
    const def = (fn) => localSql(`select pg_get_functiondef('${fn}'::regprocedure) as def`)[0].def;
    assert.match(def("public.child_photo_orphans()"), /bucket_id = 'child-photos'/);
    assert.doesNotMatch(def("public.child_photo_orphans()"), /'photos'/);
    assert.match(def("public.sweep_orphan_child_photos()"), /\/storage\/v1\/object\/child-photos'/);
    assert.doesNotMatch(def("public.sweep_orphan_child_photos()"), /object\/photos'|bucket_id = 'photos'/);

    // Only postgres (pg_cron) runs them.
    for (const fn of ["child_photo_orphans", "sweep_orphan_child_photos", "check_child_photo_sweep"]) {
      assertPermissionDenied(await fam.mom.client.rpc(fn), `a parent cannot call ${fn}`);
      assertPermissionDenied(await fam.sitter.client.rpc(fn), `a sitter cannot call ${fn}`);
      assertPermissionDenied(await anon.rpc(fn), `anon cannot call ${fn}`);
      const [priv] = localSql(`select has_function_privilege('anon', 'public.${fn}()', 'execute') as anon,
                                      has_function_privilege('authenticated', 'public.${fn}()', 'execute') as auth,
                                      has_function_privilege('service_role', 'public.${fn}()', 'execute') as service,
                                      has_function_privilege('postgres', 'public.${fn}()', 'execute') as postgres`);
      assert.deepEqual(priv, { anon: false, auth: false, service: false, postgres: true }, fn);
    }
    const jobs = localSql(`select jobname, schedule, command from cron.job where jobname like 'carenest-%photo-cleanup%' order by jobname`);
    assert.deepEqual(jobs, [
      { jobname: "carenest-child-photo-cleanup", schedule: "32 * * * *", command: "select public.sweep_orphan_child_photos()" },
      { jobname: "carenest-child-photo-cleanup-check", schedule: "2 * * * *", command: "select public.check_child_photo_sweep()" },
      { jobname: "carenest-photo-cleanup", schedule: "17 * * * *", command: "select public.sweep_orphan_photos()" },
      { jobname: "carenest-photo-cleanup-check", schedule: "47 * * * *", command: "select public.check_photo_sweep()" },
    ]);

    // End to end through the Storage API, as photos.test.mjs does for the photos sweep.
    if (!psqlAvailable()) {
      t.skip("psql is not on PATH; the end-to-end sweep needs a direct database connection");
      return;
    }
    const secretNames = "('carenest_project_url', 'carenest_photo_cleanup_key')";
    if (psqlQuery(`select count(*) from vault.secrets where name in ${secretNames}`) !== "0") {
      t.skip("this stack has photo cleanup secrets configured; the test would replace them");
      return;
    }
    assert.throws(() => psqlQuery("select public.sweep_orphan_child_photos()"), /child_photo_cleanup_not_configured/);
    const gateway = `http://supabase_kong_${process.env.SUPABASE_PROJECT_ID ?? "carenest"}:8000`;
    assert.match(gateway, /^http:\/\/[a-z0-9_-]+:8000$/);
    assert.match(serviceKey, /^[A-Za-z0-9._-]+$/);
    const sweep = () => psqlQuery("select public.sweep_orphan_child_photos()");
    const response = async (id) => {
      assert.match(id, /^\d+$/);
      await waitFor(() => psqlQuery(`select count(*) from net._http_response where id = ${id}`) === "1");
      return psqlQuery(`select coalesce(status_code::text, error_msg) from net._http_response where id = ${id}`);
    };
    const jobsActive = (active) =>
      psqlQuery(`select cron.alter_job(jobid, active := ${active}) from cron.job where jobname like 'carenest-%photo-cleanup%'`);
    jobsActive(false);
    // The checks may also judge the cron jobs' own runs (#107); forget the real ones so only this test's count.
    psqlQuery("delete from cron.job_run_details where jobid in (select jobid from cron.job where jobname like 'carenest-%photo-cleanup%')");
    try {
      psqlQuery(`select vault.create_secret('${gateway}', 'carenest_project_url');
                 select vault.create_secret('sb_secret_revoked', 'carenest_photo_cleanup_key');`);
      // A wrong key: Storage refuses, the sweep still succeeds, the check job fails loudly.
      const rejected = sweep();
      const status = await response(rejected);
      assert.ok(/^\d+$/.test(status) && !/^2/.test(status), `the wrong key is refused (${status})`);
      assert.throws(() => psqlQuery("select public.check_child_photo_sweep()"), new RegExp(`child_photo_cleanup_failed: request ${rejected}: ${status}`));
      psqlQuery("select public.check_photo_sweep()"); // the photos sweep's check is not affected

      // The right key: the refused paths back off, then go once their retry time has come.
      psqlQuery(`select vault.update_secret(id, '${serviceKey}') from vault.secrets where name = 'carenest_photo_cleanup_key'`);
      assert.equal(sweep(), "", "the refused paths back off, nothing else to send");
      assert.equal(psqlQuery("select count(*) from public.child_photo_sweep_requests"), "0", "the refused request is settled");
      assert.ok(Number(psqlQuery("select count(*) from public.child_photo_sweep_failures")) >= 3);
      psqlQuery("update public.child_photo_sweep_failures set retry_at = now() - interval '1 second'");
      for (let pass = 0; pass < 5; pass++) {
        const id = sweep();
        if (!id) break;
        assert.equal(await response(id), "200");
      }
      psqlQuery("select public.check_child_photo_sweep()"); // passes after successful runs
      assert.equal(psqlQuery("select count(*) from public.child_photo_sweep_requests"), "0");
      assert.equal(psqlQuery("select count(*) from public.child_photo_sweep_failures"), "0");
      assert.equal(psqlQuery("select count(*) from public.photo_sweep_requests"), "0", "the photos sweep's bookkeeping is untouched");
    } finally {
      psqlQuery(`delete from vault.secrets where name in ${secretNames}`);
      psqlQuery("delete from public.child_photo_sweep_requests; delete from public.child_photo_sweep_failures;");
      jobsActive(true);
    }

    const outcome = {};
    for (const [k, p] of Object.entries({ current, oldOrphan, youngOrphan, goneChild, oddName })) outcome[k] = await exists(p);
    const { data: photosLeft } = await admin.storage.from("photos").download(photosObject);
    outcome.photosObject = Boolean(photosLeft);
    assert.deepEqual(outcome, { current: true, oldOrphan: false, youngOrphan: true, goneChild: false, oddName: false, photosObject: true });
    assert.ok(await canDownload(fam.sitter, current), "the current photo still downloads for the sitter");
  } finally {
    await admin.storage.from("photos").remove([photosObject]);
    await admin.storage.from(BUCKET).remove([oddName]);
  }
});
