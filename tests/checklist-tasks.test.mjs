// Authorization and integrity tests for the Checklist's to-dos
// (20261203100000_carenest_checklist_tasks.sql), run against the LOCAL Supabase stack only.
//
//   cd tests && npm install && npm run db:start && npm run db:reset && npm run test:rls
//
// Keys are read from `supabase status` at runtime and never written anywhere. Test users get
// random throwaway passwords and are deleted when the run ends.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { createClient } from "@supabase/supabase-js";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const status = JSON.parse(supabaseStatus());

// `supabase status` exits non-zero when services were left out with `db:start -- -x ...`, but
// still prints the JSON; take it when there is any, and fail as before when there is none.
function supabaseStatus() {
  try {
    return execFileSync("npx", ["supabase", "status", "-o", "json", "--workdir", repoRoot], {
      cwd: fileURLToPath(new URL(".", import.meta.url)),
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

const clientOptions = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(apiUrl, serviceKey, clientOptions);
const anon = createClient(apiUrl, publicKey, clientOptions);

const run = randomUUID().slice(0, 8);
const createdUserIds = [];
const createdHouseholdIds = [];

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
  return { client, email, id: data.user.id };
}

// No row came back: refused by RLS (empty result) or by a missing grant (error).
function assertDenied(result, message) {
  if (result.error) return;
  assert.deepEqual(result.data ?? [], [], message);
}

// Postgres "insufficient_privilege" (missing GRANT), as PostgREST reports it.
function assertPermissionDenied(result, message) {
  assert.ok(result.error, message);
  assert.ok(
    result.error.code === "42501" || /permission denied/i.test(result.error.message),
    `${message}: expected permission denied, got ${result.error.code} ${result.error.message}`,
  );
}

// A fresh family space: a parent, a sitter who accepted an invite, and the first child that
// create_household adds.
async function newFamily(label) {
  const parent = await signUp(`parent-${label}`);
  const sitter = await signUp(`sitter-${label}`);
  const h = await parent.client.rpc("create_household", {
    household_name: `Family ${label}`,
    acknowledged: true,
  });
  assert.ifError(h.error);
  createdHouseholdIds.push(h.data);
  const token = await parent.client.rpc("create_invite", {
    target_household_id: h.data,
    invite_email: sitter.email,
  });
  assert.ifError(token.error);
  assert.ifError((await sitter.client.rpc("accept_invite", { invite_token: token.data })).error);
  const kids = await admin.from("children").select("id").eq("household_id", h.data);
  assert.ifError(kids.error);
  assert.equal(kids.data.length, 1, "a new family has one first child");
  return { parent, sitter, householdId: h.data, childId: kids.data[0].id };
}

const TODAY = "2026-12-04";
let fam; // household A
let famB; // another family (outsiders to A)

const row = (extra) => Object.assign({ household_id: fam.householdId, task_date: TODAY, title: "Pack school bag" }, extra);
const add = (user, values) => user.client.from("checklist_tasks").insert(values).select("*").single();
// Insert with no RETURNING (Prefer: return=minimal). A refused insert must be checked this way:
// with .select(), the SELECT policy rejects the returned row and would hide a permissive INSERT
// policy (the statement errors either way).
const addBare = (client, values) => client.from("checklist_tasks").insert(values);
// Rows with this title, as the service role sees them (RLS off).
async function storedTitled(title) {
  const found = await admin.from("checklist_tasks").select("id, household_id, child_id").eq("title", title);
  assert.ifError(found.error);
  return found.data;
}
// A new sitter who accepted an invite to each family in `families`.
async function sitterIn(label, families) {
  const sitter = await signUp(label);
  for (const family of families) {
    const token = await family.parent.client.rpc("create_invite", {
      target_household_id: family.householdId,
      invite_email: sitter.email,
    });
    assert.ifError(token.error);
    assert.ifError((await sitter.client.rpc("accept_invite", { invite_token: token.data })).error);
  }
  return sitter;
}
const setDone = (user, id, done) =>
  user.client.from("checklist_tasks").update({ done }).eq("id", id).select("*").single();

before(async () => {
  fam = await newFamily("todo-a");
  famB = await newFamily("todo-b");
});

after(async () => {
  if (createdHouseholdIds.length) {
    await admin.from("households").delete().in("id", createdHouseholdIds);
  }
  for (const id of createdUserIds) {
    await admin.auth.admin.deleteUser(id);
  }
});

test("parents and sitters add to-dos; the database stamps who added them and when", async () => {
  const before = Date.now();
  const byParent = await add(fam.parent, row({ title: "Pack Jack's school bag", notes: "Lunchbox too" }));
  assert.ifError(byParent.error);
  assert.equal(byParent.data.created_by, fam.parent.id);
  assert.equal(byParent.data.done, false);
  assert.equal(byParent.data.done_by, null);
  assert.equal(byParent.data.done_at, null);
  assert.equal(byParent.data.child_id, null, "no child means All children");
  assert.equal(byParent.data.notes, "Lunchbox too");
  assert.ok(Date.parse(byParent.data.created_at) >= before - 5000, "created_at is now");

  const bySitter = await add(fam.sitter, row({ title: "Finish homework", child_id: fam.childId }));
  assert.ifError(bySitter.error);
  assert.equal(bySitter.data.created_by, fam.sitter.id);
  assert.equal(bySitter.data.child_id, fam.childId);
  assert.equal(bySitter.data.notes, "");

  // Both members read both.
  for (const user of [fam.parent, fam.sitter]) {
    const read = await user.client.from("checklist_tasks").select("id").eq("household_id", fam.householdId);
    assert.ifError(read.error);
    assert.deepEqual(
      read.data.map((r) => r.id).sort(),
      [byParent.data.id, bySitter.data.id].sort(),
    );
  }
});

test("title, notes, and date are checked: a visible title of at most 140 characters as stored", async () => {
  for (const [label, values] of [
    ["blank title", { title: "   " }],
    ["empty title", { title: "" }],
    ["long title", { title: "t".repeat(141) }],
    // Over 140 as stored, though 1 after a trim: the bound is on the raw value.
    ["padded title", { title: "a" + " ".repeat(140) }],
    ["hugely padded title", { title: "a" + " ".repeat(100000) }],
    ["tabs and newlines only", { title: "\t\n\r \t" }],
    ["NBSP only", { title: "\u00a0\u00a0\u00a0" }],
    ["NBSP and spaces", { title: " \u00a0 \u00a0 " }],
    ["other Unicode spaces only", { title: "\u2003\u3000\u202f\u2028" }],
    ["zero-width only", { title: "\u200b\ufeff" }],
    ["long notes", { notes: "n".repeat(501) }],
    ["date before 2000", { task_date: "1999-12-31" }],
    ["date after 2100", { task_date: "2101-01-01" }],
  ]) {
    const result = await add(fam.parent, row(values));
    assert.ok(result.error, `${label} was accepted`);
    assert.equal(result.error.code, "23514", `${label}: got ${result.error.code} ${result.error.message}`);
  }
  const longest = await add(fam.sitter, row({ title: "t".repeat(140), notes: "n".repeat(500) }));
  assert.ifError(longest.error);
  // A title with a visible character among spaces is kept as sent (the client trims).
  const spaced = await add(fam.sitter, row({ title: "\u00a0Pack bag " }));
  assert.ifError(spaced.error);
  assert.equal(spaced.data.title, "\u00a0Pack bag ");
});

test("sitter and parent check and uncheck; the database stamps who checked it and when", async () => {
  const created = await add(fam.parent, row({ title: "Bring Kylie's jacket" }));
  assert.ifError(created.error);
  const id = created.data.id;

  const checked = await setDone(fam.sitter, id, true);
  assert.ifError(checked.error);
  assert.equal(checked.data.done, true);
  assert.equal(checked.data.done_by, fam.sitter.id);
  assert.ok(checked.data.done_at, "done_at is stamped");
  assert.equal(checked.data.title, "Bring Kylie's jacket");
  assert.equal(checked.data.created_by, fam.parent.id, "checking keeps the author");

  // Saving the same value again keeps the original stamp.
  const again = await setDone(fam.parent, id, true);
  assert.ifError(again.error);
  assert.equal(again.data.done_by, fam.sitter.id);
  assert.equal(again.data.done_at, checked.data.done_at);

  const unchecked = await setDone(fam.parent, id, false);
  assert.ifError(unchecked.error);
  assert.equal(unchecked.data.done, false);
  assert.equal(unchecked.data.done_by, null);
  assert.equal(unchecked.data.done_at, null);

  const rechecked = await setDone(fam.parent, id, true);
  assert.ifError(rechecked.error);
  assert.equal(rechecked.data.done_by, fam.parent.id);
});

test("clients cannot set or change authorship, stamps, family, title, notes, child, or date", async () => {
  // Insert: no column privilege on the stamps or done.
  for (const [label, values] of [
    ["created_by", { created_by: fam.sitter.id }],
    ["created_at", { created_at: "2000-01-01T00:00:00Z" }],
    ["done", { done: true }],
    ["done_by", { done_by: fam.parent.id }],
    ["done_at", { done_at: "2000-01-01T00:00:00Z" }],
    ["id", { id: randomUUID() }],
  ]) {
    assertPermissionDenied(await add(fam.parent, row(values)), `parent sent ${label} on insert`);
  }

  const created = await add(fam.sitter, row({ title: "Original", notes: "Original notes" }));
  assert.ifError(created.error);
  const id = created.data.id;
  // Update: only `done` is granted.
  for (const [label, values] of [
    ["household_id", { household_id: famB.householdId }],
    ["title", { title: "Changed" }],
    ["notes", { notes: "Changed" }],
    ["child_id", { child_id: fam.childId }],
    ["task_date", { task_date: "2030-01-01" }],
    ["created_by", { created_by: fam.parent.id }],
    ["created_at", { created_at: "2000-01-01T00:00:00Z" }],
    ["done_by", { done_by: fam.parent.id }],
    ["done_at", { done_at: "2000-01-01T00:00:00Z" }],
  ]) {
    for (const user of [fam.parent, fam.sitter]) {
      assertPermissionDenied(
        await user.client.from("checklist_tasks").update(values).eq("id", id).select(),
        `${label} was updated`,
      );
    }
  }
  const stored = await admin.from("checklist_tasks").select("*").eq("id", id).single();
  assert.ifError(stored.error);
  assert.deepEqual(stored.data, created.data, "the row is unchanged");
});

test("the trigger keeps everything but done, even for a privileged writer", async () => {
  // The service role bypasses grants and RLS; the trigger still holds the row's identity.
  const created = await add(fam.parent, row({ title: "Kept", notes: "Kept notes", child_id: fam.childId }));
  assert.ifError(created.error);
  const forced = await admin
    .from("checklist_tasks")
    .update({
      title: "Forced",
      household_id: famB.householdId,
      created_at: "2000-01-01T00:00:00Z",
      task_date: "2030-01-01",
      child_id: null,
      notes: "Forced notes",
      created_by: fam.sitter.id,
      done: true,
    })
    .eq("id", created.data.id)
    .select("*")
    .single();
  assert.ifError(forced.error);
  assert.equal(forced.data.title, "Kept");
  assert.equal(forced.data.household_id, fam.householdId);
  assert.equal(forced.data.created_at, created.data.created_at);
  assert.equal(forced.data.task_date, TODAY);
  assert.equal(forced.data.child_id, fam.childId);
  assert.equal(forced.data.notes, "Kept notes");
  assert.equal(forced.data.created_by, fam.parent.id);
  assert.equal(forced.data.done, true);
  assert.equal(forced.data.done_by, null, "no signed-in user checked it");
  assert.ok(forced.data.done_at);
});

test("a child from another family is refused; deleting the child deletes its to-dos", async () => {
  const foreign = await add(fam.parent, row({ child_id: famB.childId }));
  assert.ok(foreign.error, "another family's child was accepted");
  assert.equal(foreign.error.code, "23503", `got ${foreign.error.code} ${foreign.error.message}`);
  const unknown = await add(fam.sitter, row({ child_id: randomUUID() }));
  assert.ok(unknown.error, "an unknown child was accepted");

  // A second child, then delete it: its to-do goes, the All children one stays.
  const kid = await fam.parent.client
    .from("children")
    .insert({ household_id: fam.householdId, name: "Second", position: 1 })
    .select("id")
    .single();
  assert.ifError(kid.error);
  const forKid = await add(fam.sitter, row({ title: "For the second child", child_id: kid.data.id }));
  assert.ifError(forKid.error);
  const forAll = await add(fam.sitter, row({ title: "For everyone" }));
  assert.ifError(forAll.error);
  const removed = await fam.parent.client.from("children").delete().eq("id", kid.data.id).select("id");
  assert.ifError(removed.error);
  assert.equal(removed.data.length, 1);
  const left = await admin.from("checklist_tasks").select("id").in("id", [forKid.data.id, forAll.data.id]);
  assert.ifError(left.error);
  assert.deepEqual(left.data.map((r) => r.id), [forAll.data.id]);
});

test("nobody deletes a to-do", async () => {
  const created = await add(fam.parent, row({ title: "Stays" }));
  assert.ifError(created.error);
  for (const user of [fam.parent, fam.sitter]) {
    assertPermissionDenied(
      await user.client.from("checklist_tasks").delete().eq("id", created.data.id).select(),
      "a member deleted a to-do",
    );
  }
  const still = await admin.from("checklist_tasks").select("id").eq("id", created.data.id);
  assert.ifError(still.error);
  assert.equal(still.data.length, 1);
});

test("a member of another family cannot read, add, or check; anon cannot read or add", async () => {
  const created = await add(fam.parent, row({ title: "Private" }));
  assert.ifError(created.error);
  const id = created.data.id;

  for (const user of [famB.parent, famB.sitter]) {
    const read = await user.client.from("checklist_tasks").select("*").eq("household_id", fam.householdId);
    assert.ifError(read.error);
    assert.deepEqual(read.data, [], "another family reads A's to-dos");
    const injected = `Injected ${randomUUID()}`;
    const inserted = await addBare(user.client, row({ title: injected }));
    assert.ok(inserted.error, "another family's insert into A was accepted");
    assert.deepEqual(await storedTitled(injected), [], "another family added to A");
    assertDenied(
      await user.client.from("checklist_tasks").update({ done: true }).eq("id", id).select(),
      "another family checked A's to-do",
    );
  }
  // Their own family's to-dos still work, and do not leak into A.
  const own = await add(famB.sitter, { household_id: famB.householdId, task_date: TODAY, title: "B's own" });
  assert.ifError(own.error);
  const aRead = await fam.parent.client.from("checklist_tasks").select("id").eq("id", own.data.id);
  assert.ifError(aRead.error);
  assert.deepEqual(aRead.data, []);

  const anonRead = await anon.from("checklist_tasks").select("*");
  assert.ok(anonRead.error || anonRead.data.length === 0, "anon read to-dos");
  const anonTitle = `Anon ${randomUUID()}`;
  assert.ok((await addBare(anon, row({ title: anonTitle }))).error, "anon's insert was accepted");
  assert.deepEqual(await storedTitled(anonTitle), [], "anon inserted");
  assertDenied(await anon.from("checklist_tasks").update({ done: true }).eq("id", id).select(), "anon checked");

  const after = await admin.from("checklist_tasks").select("done, done_by").eq("id", id).single();
  assert.ifError(after.error);
  assert.deepEqual(after.data, { done: false, done_by: null });
});

test("deleting the account that checked a to-do keeps the check, without the person", async () => {
  const temp = await signUp("todo-temp-sitter");
  const token = await fam.parent.client.rpc("create_invite", {
    target_household_id: fam.householdId,
    invite_email: temp.email,
  });
  assert.ifError(token.error);
  assert.ifError((await temp.client.rpc("accept_invite", { invite_token: token.data })).error);
  const created = await add(temp, row({ title: "Checked by a departing sitter" }));
  assert.ifError(created.error);
  const checked = await setDone(temp, created.data.id, true);
  assert.ifError(checked.error);
  assert.equal(checked.data.done_by, temp.id);

  const { error } = await admin.auth.admin.deleteUser(temp.id);
  assert.ifError(error);
  const after = await admin.from("checklist_tasks").select("*").eq("id", created.data.id).single();
  assert.ifError(after.error);
  assert.equal(after.data.done, true);
  assert.equal(after.data.done_by, null);
  assert.equal(after.data.created_by, null);
  assert.equal(after.data.done_at, checked.data.done_at);
});

test("a member removed from the family loses read, check, and add", async () => {
  const leaving = await sitterIn("todo-removed-sitter", [fam]);
  const created = await add(leaving, row({ title: "Added before leaving" }));
  assert.ifError(created.error);
  const id = created.data.id;

  const removed = await admin
    .from("household_members")
    .delete()
    .eq("household_id", fam.householdId)
    .eq("user_id", leaving.id)
    .select("user_id");
  assert.ifError(removed.error);
  assert.equal(removed.data.length, 1);

  const read = await leaving.client.from("checklist_tasks").select("id").eq("household_id", fam.householdId);
  assert.ifError(read.error);
  assert.deepEqual(read.data, [], "a removed member still reads the family's to-dos");

  assertDenied(
    await leaving.client.from("checklist_tasks").update({ done: true }).eq("id", id).select(),
    "a removed member checked a to-do",
  );
  const stored = await admin.from("checklist_tasks").select("done, done_by").eq("id", id).single();
  assert.ifError(stored.error);
  assert.deepEqual(stored.data, { done: false, done_by: null });

  const title = `After leaving ${randomUUID()}`;
  assert.ok((await addBare(leaving.client, row({ title }))).error, "a removed member's insert was accepted");
  assert.deepEqual(await storedTitled(title), [], "a removed member added a to-do");
});

test("a sitter in two families cannot put one family's child on the other's to-do", async () => {
  const both = await sitterIn("todo-two-family-sitter", [fam, famB]);
  for (const [home, other] of [
    [fam, famB],
    [famB, fam],
  ]) {
    const title = `Cross-family child ${randomUUID()}`;
    const result = await addBare(both.client, {
      household_id: home.householdId,
      task_date: TODAY,
      title,
      child_id: other.childId,
    });
    assert.ok(result.error, "another family's child was accepted");
    // The sitter belongs to both families, so RLS lets the row through and only the composite
    // foreign key can refuse it.
    assert.equal(result.error.code, "23503", `expected a foreign key error, got ${result.error.code} ${result.error.message}`);
    assert.deepEqual(await storedTitled(title), [], "a to-do with another family's child was stored");
  }
  // The same sitter can add for each family's own child.
  for (const family of [fam, famB]) {
    const own = await add(both, { household_id: family.householdId, task_date: TODAY, title: "Own child", child_id: family.childId });
    assert.ifError(own.error);
  }
});
