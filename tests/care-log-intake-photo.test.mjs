// Authorization and integrity tests for a Care Log entry's Intake Type and attached photo
// (20261203200000_carenest_care_log_intake_photo.sql): care_logs.intake_type and
// care_logs.photo_message_id. Run against the LOCAL Supabase stack only.
//
//   cd tests && npm install && npm run db:start && npm run db:reset && npm run test:rls
//
// Keys are read from `supabase status` at runtime and never written anywhere. Test users get
// random throwaway passwords and are deleted when the run ends. Same helpers as
// care-log-entries.test.mjs and photos.test.mjs.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { createClient } from "@supabase/supabase-js";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const status = JSON.parse(supabaseStatus());

// `supabase status` exits non-zero when services were left out with `db:start -- -x ...`, but
// still prints the JSON; take it when there is any.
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
const JPEG = new Blob([Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9])], { type: "image/jpeg" });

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

function assertRaised(result, code, message) {
  assert.ok(result.error, `${message}: expected ${code}`);
  assert.match(result.error.message, new RegExp(code), `${message}: got ${result.error.code} ${result.error.message}`);
}

function assertPermissionDenied(result, message) {
  assert.ok(result.error, message);
  assert.ok(
    result.error.code === "42501" || /permission denied/i.test(result.error.message),
    `${message}: expected permission denied, got ${result.error.code} ${result.error.message}`,
  );
}

function assertCheckViolation(result, constraint, message) {
  assert.ok(result.error, message);
  assert.equal(result.error.code, "23514", `${message}: got ${result.error.code} ${result.error.message}`);
  assert.match(result.error.message, new RegExp(constraint), message);
}

// Only ever interpolate ids this run created.
function uuid(value) {
  assert.match(value, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  return value;
}

function localSql(sql) {
  const out = execFileSync(
    "npx",
    ["supabase", "db", "query", "--local", "--workdir", repoRoot, "--output-format", "json", sql],
    {
      cwd: fileURLToPath(new URL(".", import.meta.url)),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    },
  );
  const parsed = JSON.parse(out);
  return Array.isArray(parsed) ? parsed : (parsed.rows ?? parsed.data ?? parsed.result);
}

let dbToday;
function isoDate(offsetDays) {
  assert.ok(dbToday, "dbToday is read in before()");
  const date = new Date(`${dbToday}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date.toISOString().slice(0, 10);
}

async function invite(parent, householdId, label) {
  const user = await signUp(label);
  const token = await parent.client.rpc("create_invite", { target_household_id: householdId, invite_email: user.email });
  assert.ifError(token.error);
  assert.ifError((await user.client.rpc("accept_invite", { invite_token: token.data })).error);
  return user;
}

// A family space with a parent, two sitters, one child, a plan with one task, and an open
// shift today.
async function newFamily(label) {
  const parent = await signUp(`parent-${label}`);
  const h = await parent.client.rpc("create_household", { household_name: `Family ${label}`, acknowledged: true });
  assert.ifError(h.error);
  createdHouseholdIds.push(h.data);
  const sitter = await invite(parent, h.data, `sitter-${label}`);
  const sitter2 = await invite(parent, h.data, `sitter2-${label}`);
  const child = await parent.client.from("children").select("id").eq("household_id", h.data).single();
  assert.ifError(child.error);
  assert.ifError((await parent.client.from("children").update({ name: "Jack Thomas" }).eq("id", child.data.id)).error);
  const plan = await parent.client.from("plans").insert({ household_id: h.data, title: "Day" }).select().single();
  assert.ifError(plan.error);
  const task = await parent.client.from("tasks").insert({ plan_id: plan.data.id, title: "Snack", position: 0 }).select("id").single();
  assert.ifError(task.error);
  const visit = await sitter.client.from("visits").insert({ plan_id: plan.data.id, visit_date: isoDate(0) }).select().single();
  assert.ifError(visit.error);
  return {
    parent,
    sitter,
    sitter2,
    householdId: h.data,
    childId: child.data.id,
    planId: plan.data.id,
    taskId: task.data.id,
    visitId: visit.data.id,
  };
}

// A photo message (the Gallery's "Share a moment"): upload into the shift's folder, then a chat
// row with that photo. Returns the message id.
async function postPhoto(user, householdId, visitId) {
  const path = `${householdId}/${visitId}/${randomUUID()}.jpg`;
  const up = await user.client.storage.from("photos").upload(path, JPEG, { contentType: "image/jpeg" });
  assert.ifError(up.error);
  const msg = await user.client
    .from("messages")
    .insert({ household_id: householdId, visit_id: visitId, kind: "chat", photo_path: path })
    .select("id")
    .single();
  assert.ifError(msg.error);
  return msg.data.id;
}

const addEntry = (user, row) => user.client.from("care_logs").insert({ category: "note", note: "x", ...row }).select().single();
const editEntry = (user, id, row) => user.client.from("care_logs").update(row).eq("id", id).select();

let fam; // the family under test
let famB; // another family
let otherVisitId; // fam, tomorrow's open shift
let feedingEntry; // fam.sitter's Feeding entry

before(async () => {
  const [row] = localSql("select ((now() at time zone 'utc')::date)::text as today");
  dbToday = String(row.today).slice(0, 10);
  assert.match(dbToday, /^\d{4}-\d{2}-\d{2}$/);
  fam = await newFamily("clip-a");
  famB = await newFamily("clip-b");
  // Another open shift of the same family (tomorrow's, still in the window).
  const [v2] = localSql(`
    insert into public.visits (plan_id, visit_date)
    values ('${uuid(fam.planId)}', '${isoDate(1)}') returning id::text as id`);
  otherVisitId = v2.id;
});

after(async () => {
  if (createdHouseholdIds.length) await admin.from("households").delete().in("id", createdHouseholdIds);
  for (const id of createdUserIds) await admin.auth.admin.deleteUser(id);
});

test("the author sets and edits the Intake Type, for Feeding only, from the fixed list", async () => {
  const added = await addEntry(fam.sitter, {
    visit_id: fam.visitId,
    child_id: fam.childId,
    activity: "feeding",
    intake_type: "snack",
    offered_portion: "1 serving",
    eaten_portion: "All",
  });
  assert.ifError(added.error);
  assert.equal(added.data.intake_type, "snack");
  assert.equal(added.data.photo_message_id, null);
  feedingEntry = added.data;

  const edited = await editEntry(fam.sitter, feedingEntry.id, { intake_type: "full_meal" });
  assert.ifError(edited.error);
  assert.equal(edited.data[0].intake_type, "full_meal");
  assert.ok(edited.data[0].edited_at, "edited_at is stamped");

  assertCheckViolation(
    await addEntry(fam.sitter, { visit_id: fam.visitId, child_id: fam.childId, activity: "medication", intake_type: "snack" }),
    "care_logs_intake_feeding",
    "an Intake Type on a Medication entry",
  );
  assertCheckViolation(
    await addEntry(fam.sitter, { visit_id: fam.visitId, child_id: fam.childId, intake_type: "bottle_formula" }),
    "care_logs_intake_feeding",
    "an Intake Type with no activity",
  );
  assertCheckViolation(
    await addEntry(fam.sitter, { visit_id: fam.visitId, child_id: fam.childId, activity: "feeding", intake_type: "dessert" }),
    "care_logs_intake_type_check",
    "an unknown Intake Type",
  );
  assertCheckViolation(
    await editEntry(fam.sitter, feedingEntry.id, { intake_type: "brunch" }),
    "care_logs_intake_type_check",
    "editing to an unknown Intake Type",
  );
  // Moving the entry to another activity must clear the Intake Type in the same update.
  assertCheckViolation(
    await editEntry(fam.sitter, feedingEntry.id, { activity: "nap" }),
    "care_logs_intake_feeding",
    "changing to Nap & Rest while an Intake Type is set",
  );
  const moved = await editEntry(fam.sitter, feedingEntry.id, { activity: "nap", intake_type: null });
  assert.ifError(moved.error);
  const back = await editEntry(fam.sitter, feedingEntry.id, { activity: "feeding", intake_type: "bottle_formula" });
  assert.ifError(back.error);
  assert.equal(back.data[0].intake_type, "bottle_formula");
});

test("the author attaches their own photo message of the same shift; one photo, one entry", async () => {
  const photoId = await postPhoto(fam.sitter, fam.householdId, fam.visitId);
  const added = await addEntry(fam.sitter, {
    visit_id: fam.visitId,
    child_id: fam.childId,
    activity: "feeding",
    intake_type: "snack",
    photo_message_id: photoId,
  });
  assert.ifError(added.error);
  assert.equal(added.data.photo_message_id, photoId);

  // The same photo on a second entry is refused (care_logs_photo_message_key).
  const twice = await addEntry(fam.sitter, { visit_id: fam.visitId, child_id: fam.childId, photo_message_id: photoId });
  assert.ok(twice.error, "a photo attached twice");
  assert.equal(twice.error.code, "23505");
  assert.match(twice.error.message, /care_logs_photo_message_key/);

  // Editing: attach a photo to an entry that had none, replace it, and clear it.
  const second = await postPhoto(fam.sitter, fam.householdId, fam.visitId);
  const attach = await editEntry(fam.sitter, feedingEntry.id, { photo_message_id: second });
  assert.ifError(attach.error);
  assert.equal(attach.data[0].photo_message_id, second);
  const cleared = await editEntry(fam.sitter, feedingEntry.id, { photo_message_id: null });
  assert.ifError(cleared.error);
  assert.equal(cleared.data[0].photo_message_id, null);
  const again = await editEntry(fam.sitter, feedingEntry.id, { photo_message_id: second });
  assert.ifError(again.error);

  // The photo stays an ordinary photo message: the parent still reads it.
  const read = await fam.parent.client.from("messages").select("id, photo_path").eq("id", second).single();
  assert.ifError(read.error);
  assert.ok(read.data.photo_path, "the parent reads the attached photo message");
});

test("another family's, another shift's, someone else's, a removed photo, or a chat message cannot be attached", async () => {
  const otherFamily = await postPhoto(famB.sitter, famB.householdId, famB.visitId);
  const otherShift = await postPhoto(fam.sitter, fam.householdId, otherVisitId);
  const otherSitter = await postPhoto(fam.sitter2, fam.householdId, fam.visitId);
  const removed = await postPhoto(fam.sitter, fam.householdId, fam.visitId);
  const rm = await fam.parent.client.rpc("remove_photo", { target_message_id: removed });
  assert.ifError(rm.error);
  const chat = await fam.sitter.client
    .from("messages")
    .insert({ household_id: fam.householdId, kind: "chat", body: "Snack time!" })
    .select("id")
    .single();
  assert.ifError(chat.error);

  const bad = {
    "another family's photo": otherFamily,
    "another shift's photo": otherShift,
    "another sitter's photo": otherSitter,
    "a removed photo": removed,
    "a text chat message": chat.data.id,
    "no such message": randomUUID(),
  };
  for (const [label, id] of Object.entries(bad)) {
    assertRaised(
      await addEntry(fam.sitter, { visit_id: fam.visitId, child_id: fam.childId, photo_message_id: id }),
      "photo_message_not_found",
      `insert with ${label}`,
    );
    assertRaised(
      await editEntry(fam.sitter, feedingEntry.id, { photo_message_id: id }),
      "photo_message_not_found",
      `edit to ${label}`,
    );
  }
  // The other family's sitter cannot attach it to their own entry either.
  assertRaised(
    await addEntry(famB.sitter, { visit_id: famB.visitId, child_id: famB.childId, photo_message_id: otherSitter }),
    "photo_message_not_found",
    "another family's sitter attaches this family's photo",
  );

  // Task details (not 'note') never carry a photo.
  assert.ifError((await fam.parent.client.rpc("complete_task", { target_visit_id: fam.visitId, target_task_id: fam.taskId })).error);
  const own = await postPhoto(fam.sitter, fam.householdId, fam.visitId);
  assertCheckViolation(
    await fam.sitter.client
      .from("care_logs")
      .insert({ visit_id: fam.visitId, task_id: fam.taskId, category: "care", note: "Snack", photo_message_id: own })
      .select(),
    "care_logs_photo_entry_only",
    "a photo on a task detail",
  );
});

test("a parent cannot set the Intake Type or photo of the sitter's entry, nor attach the sitter's photo", async () => {
  const photoId = await postPhoto(fam.sitter, fam.householdId, fam.visitId);
  const before = (await admin.from("care_logs").select("*").eq("id", feedingEntry.id).single()).data;
  const parentEdit = await editEntry(fam.parent, feedingEntry.id, { intake_type: "snack", photo_message_id: photoId });
  assert.ifError(parentEdit.error);
  assert.deepEqual(parentEdit.data, [], "RLS limits editing to the author");
  const after = (await admin.from("care_logs").select("*").eq("id", feedingEntry.id).single()).data;
  assert.deepEqual(after, before, "the sitter's entry is unchanged");
  // The app never offers parents the form; the database also refuses the sitter's photo on an
  // entry a parent writes, because the photo's sender must be the entry's author.
  assertRaised(
    await addEntry(fam.parent, { visit_id: fam.visitId, child_id: fam.childId, photo_message_id: photoId }),
    "photo_message_not_found",
    "a parent attaches the sitter's photo",
  );
});

test("anonymous visitors and other families can neither read nor write the new columns", async () => {
  const anonRead = await anon.from("care_logs").select("id, intake_type, photo_message_id").eq("id", feedingEntry.id);
  assert.deepEqual(anonRead.data ?? [], []);
  assert.ok(
    (await anon.from("care_logs").insert({ visit_id: fam.visitId, category: "note", child_id: fam.childId, note: "x", intake_type: "snack" })).error,
    "anon insert",
  );
  const anonEdit = await anon.from("care_logs").update({ intake_type: "snack" }).eq("id", feedingEntry.id).select();
  assert.ok(anonEdit.error || (anonEdit.data ?? []).length === 0, "anon update changes nothing");

  const before = await admin.from("care_logs").select("intake_type, photo_message_id, activity, title").eq("id", feedingEntry.id).single();
  assert.ifError(before.error);
  for (const user of [famB.parent, famB.sitter]) {
    const read = await user.client.from("care_logs").select("id, intake_type, photo_message_id").eq("id", feedingEntry.id);
    assert.ifError(read.error);
    assert.deepEqual(read.data, [], "another family reads no row");
    const edit = await editEntry(user, feedingEntry.id, { intake_type: "snack", photo_message_id: null });
    assert.ifError(edit.error);
    assert.deepEqual(edit.data, [], "another family edits no row");
  }
  const after = await admin.from("care_logs").select("intake_type, photo_message_id, activity, title").eq("id", feedingEntry.id).single();
  assert.ifError(after.error);
  assert.deepEqual(after.data, before.data, "the row is unchanged after the other family's tries");

  assert.deepEqual(
    localSql(`
      select has_column_privilege('authenticated', 'public.care_logs', 'intake_type', 'insert') as intake_insert,
             has_column_privilege('authenticated', 'public.care_logs', 'intake_type', 'update') as intake_update,
             has_column_privilege('authenticated', 'public.care_logs', 'photo_message_id', 'insert') as photo_insert,
             has_column_privilege('authenticated', 'public.care_logs', 'photo_message_id', 'update') as photo_update,
             has_any_column_privilege('anon', 'public.care_logs', 'select, insert, update') as anon_any`),
    [{ intake_insert: true, intake_update: true, photo_insert: true, photo_update: true, anon_any: false }],
  );
});

test("after a parent removes a linked photo, the author can still edit the entry, but cannot link the removed photo again", async () => {
  const photoId = await postPhoto(fam.sitter, fam.householdId, fam.visitId);
  const entry = await addEntry(fam.sitter, { visit_id: fam.visitId, child_id: fam.childId, photo_message_id: photoId });
  assert.ifError(entry.error);
  const rm = await fam.parent.client.rpc("remove_photo", { target_message_id: photoId });
  assert.ifError(rm.error);

  // The link stays and is not checked again, so fixing the title still works.
  const fix = await editEntry(fam.sitter, entry.data.id, { title: "Fixed title" });
  assert.ifError(fix.error);
  assert.equal(fix.data.length, 1);
  assert.equal(fix.data[0].title, "Fixed title");
  assert.equal(fix.data[0].photo_message_id, photoId, "the link is kept");

  // Clearing the link is allowed; linking the removed photo again is not.
  const clear = await editEntry(fam.sitter, entry.data.id, { photo_message_id: null });
  assert.ifError(clear.error);
  assert.equal(clear.data[0].photo_message_id, null);
  assertRaised(await editEntry(fam.sitter, entry.data.id, { photo_message_id: photoId }), "photo_message_not_found", "linking a removed photo again");
  const stored = await admin.from("care_logs").select("photo_message_id").eq("id", entry.data.id).single();
  assert.equal(stored.data.photo_message_id, null, "the removed photo was not linked again");
});

test("deleting the photo message keeps the entry and clears its link", async () => {
  const photoId = await postPhoto(fam.sitter, fam.householdId, fam.visitId);
  const entry = await addEntry(fam.sitter, { visit_id: fam.visitId, child_id: fam.childId, photo_message_id: photoId });
  assert.ifError(entry.error);
  assert.ifError((await admin.from("messages").delete().eq("id", uuid(photoId))).error);
  const kept = await fam.sitter.client.from("care_logs").select("id, photo_message_id, note").eq("id", entry.data.id).single();
  assert.ifError(kept.error);
  assert.equal(kept.data.photo_message_id, null);
  assert.equal(kept.data.note, "x");
});

test("the triggers keep their owner, security mode, and empty search_path", () => {
  assert.deepEqual(
    localSql(`
      select p.proname as name, pg_get_userbyid(p.proowner) as owner, p.prosecdef as definer,
             array_to_string(p.proconfig, ',') as config
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname in ('stamp_care_log', 'stamp_care_log_edit')
       order by p.proname`),
    [
      { name: "stamp_care_log", owner: "postgres", definer: true, config: 'search_path=""' },
      { name: "stamp_care_log_edit", owner: "postgres", definer: false, config: 'search_path=""' },
    ],
  );
});
