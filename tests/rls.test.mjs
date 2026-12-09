// Authorization tests for the CareNest database, run against the LOCAL Supabase stack only.
//
//   cd tests && npm install && npm run db:start && npm run db:reset && npm run test:rls
//
// Keys are read from `supabase status` at runtime and never written anywhere. Test users get
// random throwaway passwords and are deleted when the run ends.

import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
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

// A write is denied when Postgres raises (missing privilege / RLS check) or RLS hides every row.
function assertDenied(result, message) {
  if (result.error) return;
  assert.deepEqual(result.data ?? [], [], message);
}

function assertRpcError(result, code) {
  assert.ok(result.error, `expected RPC error ${code}`);
  assert.match(result.error.message, new RegExp(code));
}

// Postgres "insufficient_privilege" (missing GRANT), as PostgREST reports it.
function assertPermissionDenied(result, message) {
  assert.ok(result.error, message);
  assert.ok(
    result.error.code === "42501" || /permission denied/i.test(result.error.message),
    `${message}: expected permission denied, got ${result.error.code} ${result.error.message}`,
  );
}

// The database's UTC date, read once in before(). Test dates derive from it (not the JS clock),
// so the suite cannot disagree with the visits insert policy near 00:00 UTC.
let dbToday;

// A calendar date `offsetDays` from the database's UTC date, as YYYY-MM-DD.
function isoDate(offsetDays) {
  assert.ok(dbToday, "dbToday is read in before()");
  const date = new Date(`${dbToday}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date.toISOString().slice(0, 10);
}

// Since T3a a task is checked only through complete_task(), which needs a photo uploaded into the
// shift's folder of the private `photos` bucket. Direct task_checks inserts are refused.
const TINY_JPEG = new Blob([Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9])], {
  type: "image/jpeg",
});
async function completeTask(user, householdId, targetVisitId, taskId) {
  const path = `${householdId}/${targetVisitId}/${randomUUID()}.jpg`;
  const up = await user.client.storage
    .from("photos")
    .upload(path, TINY_JPEG, { contentType: "image/jpeg" });
  assert.ifError(up.error);
  return user.client.rpc("complete_task", {
    target_visit_id: targetVisitId,
    target_task_id: taskId,
    proof_photo_path: path,
  });
}

// Multi-row inserts whose rows set different columns. supabase-js defaults to defaultToNull:
// true, which makes PostgREST send NULL for a column a row omits (and NOT NULL columns with a
// default then fail). defaultToNull: false sends `Prefer: missing=default`, so omitted columns
// take their column default, exactly as a single-row insert does.
const BULK_INSERT = { defaultToNull: false };

const DEMO_HOUSEHOLD_ID = "00000000-0000-4000-8000-00000000c0de";

const tables = [
  "households",
  "household_members",
  "invites",
  "care_items",
  "contacts",
  "plans",
  "tasks",
  "visits",
  "task_checks",
  "shift_events",
  // T3a (20261015000000_carenest_photos_messages.sql); tested in photos.test.mjs.
  "messages",
  "message_reads",
  "photo_saves",
  "concept_flags",
  // SI-28 (20261016000000_carenest_care_logs.sql); tested in care-logs.test.mjs.
  "care_logs",
  // 20261016100000_carenest_day_notes.sql; tested in "day notes: ...".
  "day_notes",
  // 20261026000000_carenest_appointments.sql, hardened in 20261026100000; tested in "appointments: ...".
  "appointments",
  // SI-51 (20261026110000_carenest_sitter_profiles.sql); tested in "sitter profiles: ...".
  "sitter_profiles",
  // 20261112000000_carenest_parent_profiles.sql; tested in "parent profiles: ...".
  "parent_profiles",
  // SI-50 (20261026120000_carenest_schedule_requests.sql); tested in "schedule requests: ...".
  "schedule_requests",
  // SI-45 (20261102000000_carenest_children.sql); tested in "children: ...".
  "children",
  // 20261203100000_carenest_checklist_tasks.sql; tested in checklist-tasks.test.mjs.
  "checklist_tasks",
];

// Internal tables: RLS on, and no anon or authenticated privilege at all (only SECURITY DEFINER
// functions use them). T3a: removed_photos. Issue #27: the photo sweep's bookkeeping. Issue #93:
// the child photo sweep's bookkeeping.
const internalTables = [
  "removed_photos",
  "photo_sweep_requests",
  "photo_sweep_failures",
  "child_photo_sweep_requests",
  "child_photo_sweep_failures",
];

// Issue #26: the account deletion upload freeze (20261208000000; tested in deletion-freeze.test.mjs).
internalTables.push("household_deletions");

const rpcs = [
  ["create_household", { household_name: "X", acknowledged: true }],
  ["create_invite", { target_household_id: randomUUID(), invite_email: "x@example.test" }],
  ["accept_invite", { invite_token: "x" }],
  ["end_visit", { target_visit_id: randomUUID() }],
  ["reopen_visit", { target_visit_id: randomUUID() }],
  ["delete_my_account", {}],
  ["is_member", { target_household_id: randomUUID() }],
  ["is_parent", { target_household_id: randomUUID() }],
  ["household_sitter_profiles", { target_household_id: randomUUID() }],
  ["household_parent_phones", { target_household_id: randomUUID() }],
];

let parentA;
let parentB;
let caretaker;
let outsider;
let householdA;
let householdB;
let planA;
let taskIds;
let careItemIds;
let contactIds;
let visitId;
let parentVisitId;
let oldVisitId;

before(async () => {
  const [row] = localSql("select ((now() at time zone 'utc')::date)::text as today");
  dbToday = String(row.today).slice(0, 10);
  assert.match(dbToday, /^\d{4}-\d{2}-\d{2}$/);
  parentA = await signUp("parent-a");
  parentB = await signUp("parent-b");
  caretaker = await signUp("caretaker");
  outsider = await signUp("outsider");
});

after(async () => {
  // Database cascades do not remove Storage objects: remove the photos this run uploaded.
  for (const householdId of createdHouseholdIds) {
    const { data: visits } = await admin.storage.from("photos").list(householdId);
    for (const folder of visits ?? []) {
      const { data: files } = await admin.storage
        .from("photos")
        .list(`${householdId}/${folder.name}`, { limit: 1000 });
      const paths = (files ?? []).map((f) => `${householdId}/${folder.name}/${f.name}`);
      if (paths.length) await admin.storage.from("photos").remove(paths);
    }
  }
  if (createdHouseholdIds.length) {
    await admin.from("households").delete().in("id", createdHouseholdIds);
  }
  for (const id of createdUserIds) {
    await admin.auth.admin.deleteUser(id);
  }
});

test("creating a household requires the risk acknowledgement", async () => {
  const refused = await parentA.client.rpc("create_household", {
    household_name: "Family A",
    acknowledged: false,
  });
  assertRpcError(refused, "risk_not_acknowledged");

  const a = await parentA.client.rpc("create_household", {
    household_name: "Family A",
    acknowledged: true,
  });
  assert.ifError(a.error);
  householdA = a.data;
  createdHouseholdIds.push(householdA);

  const b = await parentB.client.rpc("create_household", {
    household_name: "Family B",
    acknowledged: true,
  });
  assert.ifError(b.error);
  householdB = b.data;
  createdHouseholdIds.push(householdB);

  const second = await parentA.client.rpc("create_household", {
    household_name: "Another",
    acknowledged: true,
  });
  assertRpcError(second, "already_member");

  const { data } = await admin
    .from("households")
    .select("risk_acknowledged_at")
    .eq("id", householdA)
    .single();
  assert.ok(data.risk_acknowledged_at);
});

test("parent can set the child's details but not system columns", async () => {
  const a = parentA.client;
  const updated = await a
    .from("households")
    .update({ child_name: "Jack Thomas", child_age_label: "Age 3" })
    .eq("id", householdA)
    .select()
    .single();
  assert.ifError(updated.error);
  assert.equal(updated.data.child_name, "Jack Thomas");

  const backdate = await a
    .from("households")
    .update({ risk_acknowledged_at: "2000-01-01T00:00:00Z" })
    .eq("id", householdA)
    .select();
  assert.ok(backdate.error, "risk_acknowledged_at is not client-writable");
  const reassign = await a
    .from("households")
    .update({ created_by: parentB.id })
    .eq("id", householdA)
    .select();
  assert.ok(reassign.error, "created_by is not client-writable");
  assertDenied(await a.from("households").delete().eq("id", householdA).select());
  assertDenied(
    await a
      .from("households")
      .insert({ name: "Sneaky", risk_acknowledged_at: new Date().toISOString() })
      .select(),
  );
});

test("parent can create plans, tasks, care items, and contacts", async () => {
  const a = parentA.client;
  const plan = await a
    .from("plans")
    .insert({ household_id: householdA, title: "Weekday afternoon", schedule: "3:00pm - 7:00pm" })
    .select()
    .single();
  assert.ifError(plan.error);
  planA = plan.data;

  const tasks = await a
    .from("tasks")
    .insert([
      { plan_id: planA.id, title: "Snack", time_of_day: "13:30", detail: "Apples", position: 0 },
      {
        plan_id: planA.id,
        title: "Playground",
        time_of_day: "15:00",
        location: "3175 Gallup Park Rd",
        care_note: "Pack snacks",
        position: 1,
      },
    ], BULK_INSERT)
    .select();
  assert.ifError(tasks.error);
  taskIds = tasks.data.map((t) => t.id);
  assert.equal(tasks.data[0].time_of_day, "13:30:00");

  const items = await a
    .from("care_items")
    .insert([
      { household_id: householdA, category: "preferences", title: "Comfort item", detail: "Ellie" },
      { household_id: householdA, category: "food", title: "Nut-free", severity: "Severe" },
      { household_id: householdA, category: "emergency", title: "Call 911", position: 1 },
    ], BULK_INSERT)
    .select();
  assert.ifError(items.error);
  careItemIds = items.data.map((i) => i.id);

  const contacts = await a
    .from("contacts")
    .insert([
      { household_id: householdA, name: "Mary Ann Thomas", role: "Parent", phone: "588-909-3489" },
      { household_id: householdA, name: "Mott", role: "Hospital", address: "1540 E Hospital Dr" },
    ], BULK_INSERT)
    .select();
  assert.ifError(contacts.error);
  contactIds = contacts.data.map((c) => c.id);

  // Parents edit only the schedule label (title and household are fixed once created).
  const tooLong = await a.from("plans").update({ schedule: "x".repeat(101) }).eq("id", planA.id).select();
  assert.equal(tooLong.error?.code, "23514", "schedule over 100 characters is rejected");
  // The title CHECK runs before the one-plan-per-household unique index.
  const longTitle = await a.from("plans").insert({ household_id: householdA, title: "x".repeat(81) }).select();
  assert.equal(longTitle.error?.code, "23514", "title over 80 characters is rejected");
  // One plan per household: a second plan (e.g. two tabs racing to create it) is refused.
  const secondPlan = await a
    .from("plans")
    .insert({ household_id: householdA, title: "Second plan" })
    .select();
  assert.equal(secondPlan.error?.code, "23505", "a household has at most one plan");
  const badCategory = await a
    .from("care_items")
    .insert({ household_id: householdA, category: "secrets", title: "x" });
  assert.ok(badCategory.error, "unknown care category is rejected");
  const badSeverity = await a
    .from("care_items")
    .insert({ household_id: householdA, category: "food", title: "x", severity: "Deadly" });
  assert.ok(badSeverity.error, "unknown severity is rejected");
  const severityOutsideFood = await a
    .from("care_items")
    .insert({ household_id: householdA, category: "where", title: "x", severity: "Mild" });
  assert.ok(severityOutsideFood.error, "severity only applies to food items");
});

test("parent B cannot read or modify household A", async () => {
  assert.ok(householdA, "householdA was not created by an earlier test");
  assert.ok(planA?.id, "planA was not created by an earlier test");
  assert.ok(taskIds?.length, "taskIds were not created by an earlier test");
  const b = parentB.client;
  for (const table of tables) {
    const { data, error } = await b.from(table).select("*");
    assert.ifError(error);
    const leaked = data.filter(
      (row) => [row.household_id, row.id].includes(householdA) || row.plan_id === planA.id,
    );
    assert.deepEqual(leaked, [], `parent B sees household A rows in ${table}`);
  }

  assertDenied(
    await b.from("households").update({ child_name: "Hacked" }).eq("id", householdA).select(),
  );
  assertDenied(
    await b.from("plans").insert({ household_id: householdA, title: "Intruder" }).select(),
  );
  // schedule: the one column parents may update, so this reaches the "Parents can update plans" policy.
  assertDenied(await b.from("plans").update({ schedule: "Hacked" }).eq("id", planA.id).select());
  assert.notEqual((await admin.from("plans").select("schedule").eq("id", planA.id).single()).data.schedule, "Hacked");
  assertDenied(await b.from("plans").delete().eq("id", planA.id).select());
  assertDenied(await b.from("tasks").insert({ plan_id: planA.id, title: "Intruder" }).select());
  assertDenied(await b.from("tasks").update({ title: "Hacked" }).in("id", taskIds).select());
  assertDenied(await b.from("tasks").delete().in("id", taskIds).select());
  assertDenied(
    await b
      .from("care_items")
      .insert({ household_id: householdA, category: "where", title: "Intruder" })
      .select(),
  );
  assertDenied(
    await b.from("care_items").update({ title: "Hacked" }).in("id", careItemIds).select(),
  );
  assertDenied(await b.from("care_items").delete().in("id", careItemIds).select());
  assertDenied(
    await b.from("contacts").insert({ household_id: householdA, name: "Intruder" }).select(),
  );
  assertDenied(await b.from("contacts").update({ phone: "911" }).in("id", contactIds).select());
  assertDenied(await b.from("contacts").delete().in("id", contactIds).select());
  assertDenied(await b.from("visits").insert({ plan_id: planA.id }).select());
  assertRpcError(
    await b.rpc("create_invite", {
      target_household_id: householdA,
      invite_email: "x@example.test",
    }),
    "not_parent",
  );

  // Moving one's own row into another household is refused too.
  const own = await b
    .from("contacts")
    .insert({ household_id: householdB, name: "Mine" })
    .select()
    .single();
  assert.ifError(own.error);
  assertDenied(
    await b.from("contacts").update({ household_id: householdA }).eq("id", own.data.id).select(),
  );

  const { data: household } = await admin
    .from("households")
    .select("child_name")
    .eq("id", householdA)
    .single();
  assert.equal(household.child_name, "Jack Thomas");
  const { data: plan } = await admin.from("plans").select("title").eq("id", planA.id).single();
  assert.equal(plan.title, "Weekday afternoon");
  for (const [table, column, value, expected] of [
    ["tasks", "plan_id", planA.id, 2],
    ["care_items", "household_id", householdA, 3],
    ["contacts", "household_id", householdA, 2],
  ]) {
    const { count } = await admin
      .from(table)
      .select("*", { count: "exact", head: true })
      .eq(column, value);
    assert.equal(count, expected, `${table} count changed`);
  }
});

// js/manage.js writes with `.update(values).eq("id", id).select("id")` and treats an empty result
// as "not saved": RLS hides another household's row without raising, so the only signal is [].
test("an update RLS filters out returns no error and no rows; an own-row update returns one id", async () => {
  assert.ok(householdA && householdB, "households were not created by an earlier test");
  assert.ok(careItemIds?.length && contactIds?.length, "household A care items/contacts missing");
  const b = parentB.client;
  const before = {
    household: (await admin.from("households").select("*").eq("id", householdA).single()).data,
    careItem: (await admin.from("care_items").select("*").eq("id", careItemIds[0]).single()).data,
    contact: (await admin.from("contacts").select("*").eq("id", contactIds[0]).single()).data,
  };

  for (const [table, id, values] of [
    ["households", householdA, { child_name: "Hacked" }],
    ["care_items", careItemIds[0], { title: "Hacked" }],
    ["contacts", contactIds[0], { phone: "911" }],
  ]) {
    const result = await b.from(table).update(values).eq("id", id).select("id");
    assert.ifError(result.error);
    assert.deepEqual(result.data, [], `${table}: a filtered-out update returns []`);
  }
  assert.deepEqual(
    (await admin.from("households").select("*").eq("id", householdA).single()).data,
    before.household,
    "household A unchanged",
  );
  assert.deepEqual(
    (await admin.from("care_items").select("*").eq("id", careItemIds[0]).single()).data,
    before.careItem,
    "care item unchanged",
  );
  assert.deepEqual(
    (await admin.from("contacts").select("*").eq("id", contactIds[0]).single()).data,
    before.contact,
    "contact unchanged",
  );

  const ownHousehold = await b.from("households").update({ child_name: "Own Child" }).eq("id", householdB).select("id");
  assert.ifError(ownHousehold.error);
  assert.deepEqual(ownHousehold.data, [{ id: householdB }]);
  // Reuse household B's existing contact; later tests count B's contacts.
  const ownContact = await b.from("contacts").select("id").eq("household_id", householdB).limit(1).single();
  assert.ifError(ownContact.error);
  const ownUpdate = await b.from("contacts").update({ phone: "555-0100" }).eq("id", ownContact.data.id).select("id");
  assert.ifError(ownUpdate.error);
  assert.deepEqual(ownUpdate.data, [{ id: ownContact.data.id }]);
});

test("a signed-in user with no household sees nothing, including the seeded demo family", async () => {
  // Without this, the test would also pass if seed.sql had not loaded.
  const demo = await admin.from("households").select("id").eq("id", DEMO_HOUSEHOLD_ID);
  assert.ifError(demo.error);
  assert.equal(demo.data.length, 1, "seed.sql loaded the demo household (run `npm run db:reset`)");
  const { count: demoItems } = await admin
    .from("care_items")
    .select("*", { count: "exact", head: true })
    .eq("household_id", DEMO_HOUSEHOLD_ID);
  assert.ok(demoItems > 0, "seed.sql loaded the demo care items");

  for (const table of tables) {
    const { data, error } = await outsider.client.from(table).select("*");
    assert.ifError(error);
    assert.deepEqual(data, [], `outsider reads ${table}`);
  }
});

test("invite acceptance enforces email, expiry, revocation, and single use", async () => {
  const a = parentA.client;
  const invite = () =>
    a.rpc("create_invite", { target_household_id: householdA, invite_email: caretaker.email });
  const accept = (user, token) => user.client.rpc("accept_invite", { invite_token: token });

  const expired = await invite();
  assert.ifError(expired.error);
  await admin
    .from("invites")
    .update({ expires_at: new Date(Date.now() - 1000).toISOString() })
    .eq("token_hash", sha256(expired.data));
  assertRpcError(await accept(caretaker, expired.data), "invite_expired");

  const revoked = await invite();
  assert.ifError(revoked.error);
  const revoke = await a
    .from("invites")
    .update({ revoked_at: new Date().toISOString() })
    .eq("token_hash", sha256(revoked.data))
    .select();
  assert.equal(revoke.data?.length, 1, "parent can revoke an invite");
  const unrevoke = await a
    .from("invites")
    .update({ revoked_at: null })
    .eq("token_hash", sha256(revoked.data))
    .select();
  assert.ok(unrevoke.error, "a revoked invite cannot be reactivated");
  assertRpcError(await accept(caretaker, revoked.data), "invite_revoked");

  const superseded = await invite();
  assert.ifError(superseded.error);
  const good = await invite();
  assert.ifError(good.error);
  assertRpcError(await accept(caretaker, superseded.data), "invite_revoked");
  assertRpcError(await accept(outsider, good.data), "invite_wrong_email");
  assertRpcError(await accept(caretaker, "not-a-real-token"), "invite_not_found");

  // The right address is not enough: it must also be verified.
  const setConfirmed = (value) =>
    localSql(`
      with u as (
        update auth.users set email_confirmed_at = ${value}
         where id = '${uuid(caretaker.id)}'
        returning id
      )
      select count(*)::int as n from u`);
  assert.equal(setConfirmed("null")[0].n, 1);
  try {
    assertRpcError(await accept(caretaker, good.data), "invite_wrong_email");
  } finally {
    assert.equal(setConfirmed("now()")[0].n, 1);
  }

  const accepted = await accept(caretaker, good.data);
  assert.ifError(accepted.error);
  assert.equal(accepted.data, householdA);

  assertRpcError(await accept(caretaker, good.data), "invite_used");
  assertRpcError(await accept(outsider, good.data), "invite_used");

  const { data: stored } = await admin
    .from("invites")
    .select("token_hash")
    .eq("household_id", householdA);
  assert.ok(stored.every((row) => /^[0-9a-f]{64}$/.test(row.token_hash)));
  assert.ok(!stored.some((row) => row.token_hash === good.data), "plain token is not stored");
});

test("caretaker can read the household's schedule and care info", async () => {
  const c = caretaker.client;
  const household = await c.from("households").select("*");
  assert.deepEqual(
    household.data.map((h) => h.id),
    [householdA],
  );

  const plans = await c.from("plans").select("*");
  assert.ifError(plans.error);
  assert.deepEqual(
    plans.data.map((p) => p.id),
    [planA.id],
  );

  for (const [table, expected] of [
    ["tasks", 2],
    ["care_items", 3],
    ["contacts", 2],
  ]) {
    const { data, error } = await c.from(table).select("*");
    assert.ifError(error);
    assert.equal(data.length, expected, `caretaker reads ${table}`);
  }

  const members = await c.from("household_members").select("role");
  assert.ifError(members.error);
  assert.deepEqual(members.data.map((m) => m.role).sort(), ["caretaker", "parent"]);
});

test("caretaker cannot change the household, schedule, care info, invites, or members", async () => {
  const c = caretaker.client;
  assertDenied(
    await c.from("households").update({ child_name: "Changed" }).eq("id", householdA).select(),
  );
  assertDenied(await c.from("plans").insert({ household_id: householdA, title: "New" }).select());
  assertDenied(await c.from("plans").update({ schedule: "Changed" }).eq("id", planA.id).select());
  assert.notEqual((await admin.from("plans").select("schedule").eq("id", planA.id).single()).data.schedule, "Changed");
  assertDenied(await c.from("plans").delete().eq("id", planA.id).select());
  assertDenied(await c.from("tasks").insert({ plan_id: planA.id, title: "New" }).select());
  assertDenied(await c.from("tasks").update({ title: "Changed" }).in("id", taskIds).select());
  assertDenied(await c.from("tasks").delete().in("id", taskIds).select());
  assertDenied(
    await c
      .from("care_items")
      .insert({ household_id: householdA, category: "where", title: "New" })
      .select(),
  );
  assertDenied(
    await c.from("care_items").update({ detail: "Changed" }).in("id", careItemIds).select(),
  );
  assertDenied(await c.from("care_items").delete().in("id", careItemIds).select());
  assertDenied(await c.from("contacts").insert({ household_id: householdA, name: "New" }).select());
  assertDenied(await c.from("contacts").update({ phone: "000" }).in("id", contactIds).select());
  assertDenied(await c.from("contacts").delete().in("id", contactIds).select());

  assertRpcError(
    await c.rpc("create_invite", {
      target_household_id: householdA,
      invite_email: "friend@example.test",
    }),
    "not_parent",
  );
  const invites = await c.from("invites").select("*");
  assert.deepEqual(invites.data, [], "caretaker cannot list invites");
  assertDenied(
    await c
      .from("invites")
      .update({ revoked_at: new Date().toISOString() })
      .eq("household_id", householdA)
      .select(),
  );

  assertDenied(
    await c
      .from("household_members")
      .insert({
        household_id: householdA,
        user_id: outsider.id,
        role: "caretaker",
        email: outsider.email,
      })
      .select(),
  );
  assertDenied(await c.from("household_members").delete().eq("user_id", parentA.id).select());
  assertDenied(
    await c
      .from("household_members")
      .update({ role: "parent" })
      .eq("user_id", caretaker.id)
      .select(),
  );

  const { data: household } = await admin
    .from("households")
    .select("child_name")
    .eq("id", householdA)
    .single();
  assert.equal(household.child_name, "Jack Thomas");
  const { data: tasks } = await admin.from("tasks").select("title").eq("plan_id", planA.id);
  assert.deepEqual(tasks.map((t) => t.title).sort(), ["Playground", "Snack"]);
  const { data: items } = await admin.from("care_items").select("detail").in("id", careItemIds);
  assert.ok(!items.some((i) => i.detail === "Changed"));
  const { count: contactCount } = await admin
    .from("contacts")
    .select("*", { count: "exact", head: true })
    .eq("household_id", householdA);
  assert.equal(contactCount, 2);
  const { data: roles } = await admin
    .from("household_members")
    .select("role")
    .eq("household_id", householdA);
  assert.deepEqual(roles.map((m) => m.role).sort(), ["caretaker", "parent"]);
});

test("day notes: parents write, members read, and the database stamps who edited them and when", async () => {
  assert.ok(householdA && householdB, "households were not created by an earlier test");
  const p = parentA.client;
  const c = caretaker.client;
  const date = isoDate(0);
  const row = (extra) =>
    Object.assign({ household_id: householdA, note_date: date, category: "other", title: "x" }, extra);

  // Clients cannot send authorship or edit times (no column privilege).
  assertPermissionDenied(
    await p.from("day_notes").insert(row({ updated_at: "2999-01-01T00:00:00Z" })).select(),
    "parent sent updated_at on insert",
  );
  assertPermissionDenied(
    await p.from("day_notes").insert(row({ created_by: caretaker.id })).select(),
    "parent sent created_by on insert",
  );
  assertPermissionDenied(
    await p.from("day_notes").insert(row({ updated_by: parentA.id })).select(),
    "parent sent updated_by on insert",
  );

  // Check constraints.
  assert.ok((await p.from("day_notes").insert(row({ category: "bogus" })).select()).error, "bad category");
  assert.ok((await p.from("day_notes").insert(row({ title: "   " })).select()).error, "blank title");
  assert.ok((await p.from("day_notes").insert(row({ title: "t".repeat(141) })).select()).error, "long title");
  assert.ok((await p.from("day_notes").insert(row({ detail: "d".repeat(2001) })).select()).error, "long detail");

  // Parent creates: a new note is not "Updated", and the author is the caller.
  const created = await p
    .from("day_notes")
    .insert(row({ category: "schedule", title: "Pickup at 4:30", detail: "Soccer ran late." }))
    .select("*")
    .single();
  assert.ifError(created.error);
  const note = created.data;
  assert.equal(note.created_by, parentA.id);
  assert.equal(note.updated_by, null);
  assert.equal(note.updated_at, note.created_at, "a new note is not marked Updated");
  const plain = await p
    .from("day_notes")
    .insert(row({ category: "food_meds", title: "No juice today" }))
    .select("*")
    .single();
  assert.ifError(plain.error);
  assert.equal(plain.data.detail, "");

  // The caretaker reads the household's notes but cannot write any.
  const read = await c.from("day_notes").select("id").eq("household_id", householdA);
  assert.ifError(read.error);
  assert.deepEqual(read.data.map((r) => r.id).sort(), [note.id, plain.data.id].sort());
  assertDenied(await c.from("day_notes").insert(row({ title: "From sitter" })).select(), "caretaker inserted a note");
  assertDenied(await c.from("day_notes").update({ title: "Changed" }).eq("id", note.id).select(), "caretaker edited a note");
  assertDenied(await c.from("day_notes").delete().eq("id", note.id).select(), "caretaker deleted a note");

  // Parent B and a user with no household see nothing and cannot write household A's notes.
  for (const [label, user] of [["parent B", parentB], ["outsider", outsider]]) {
    const own = await user.client.from("day_notes").select("*");
    assert.ifError(own.error);
    assert.deepEqual(own.data, [], `${label} reads day notes`);
    assertDenied(await user.client.from("day_notes").insert(row({ title: "Injected" })).select(), `${label} inserted`);
    assertDenied(await user.client.from("day_notes").update({ title: "Changed" }).eq("id", note.id).select(), `${label} edited`);
    assertDenied(await user.client.from("day_notes").delete().eq("id", note.id).select(), `${label} deleted`);
  }

  // Anonymous visitors read and write nothing.
  const anonRead = await anon.from("day_notes").select("*");
  assert.ok(anonRead.error || anonRead.data.length === 0, "anon read day notes");
  assertDenied(await anon.from("day_notes").insert(row({ title: "Anon" })).select(), "anon inserted");

  // A note never moves to another family space, and its stamps cannot be forged on update.
  for (const values of [
    { household_id: householdB },
    { updated_at: "2999-01-01T00:00:00Z" },
    { updated_by: parentA.id },
    { created_at: "2000-01-01T00:00:00Z" },
    { created_by: caretaker.id },
  ]) {
    assertPermissionDenied(
      await p.from("day_notes").update(values).eq("id", note.id).select(),
      `parent updated ${Object.keys(values)[0]}`,
    );
  }

  // Saving unchanged content does not mark the note Updated.
  const same = await p.from("day_notes").update({ title: note.title, detail: note.detail }).eq("id", note.id).select("*").single();
  assert.ifError(same.error);
  assert.equal(same.data.updated_at, note.created_at);
  assert.equal(same.data.updated_by, null);

  // A real edit is stamped by the database; the original author and time are kept.
  const edited = await p
    .from("day_notes")
    .update({ detail: "Soccer runs late on Thursdays." })
    .eq("id", note.id)
    .select("*")
    .single();
  assert.ifError(edited.error);
  assert.equal(edited.data.updated_by, parentA.id);
  assert.equal(edited.data.created_by, parentA.id);
  assert.equal(edited.data.created_at, note.created_at);
  assert.equal(edited.data.household_id, householdA);
  assert.notEqual(edited.data.updated_at, edited.data.created_at);
  assert.ok(Date.parse(edited.data.updated_at) >= Date.parse(edited.data.created_at), "updated_at moved forward");

  // The caretaker sees the latest version, marked Updated.
  const latest = await c.from("day_notes").select("detail, created_at, updated_at").eq("id", note.id).single();
  assert.ifError(latest.error);
  assert.equal(latest.data.detail, "Soccer runs late on Thursdays.");
  assert.notEqual(latest.data.updated_at, latest.data.created_at);

  // Parents delete. The edited note stays so later cross-household checks cover day_notes.
  const removed = await p.from("day_notes").delete().eq("id", plain.data.id).select("id");
  assert.ifError(removed.error);
  assert.equal(removed.data.length, 1);
});

test("appointments: parents book and edit in their own plan, members read, nothing moves, only parents delete", async () => {
  const a = await newFamily("appt-a", 1);
  const b = await newFamily("appt-b", 1);
  const p = a.parent.client;
  const c = a.sitter.client;
  const row = (fam, extra) =>
    Object.assign(
      {
        household_id: fam.householdId,
        plan_id: fam.planId,
        appointment_date: isoDate(7),
        start_time: "09:00",
        end_time: "12:00",
        note: "Pickup at noon",
        activities: [],
      },
      extra,
    );

  // A parent books in their own family space and plan.
  const booked = await p.from("appointments").insert(row(a)).select("*").single();
  assert.ifError(booked.error);
  const appt = booked.data;
  assert.equal(appt.household_id, a.householdId);
  assert.equal(appt.plan_id, a.planId);

  // Another family's plan is refused, whichever household the row names.
  assertDenied(
    await p.from("appointments").insert(row(a, { plan_id: b.planId, appointment_date: isoDate(8) })).select(),
    "parent A booked into another family's plan",
  );
  assertDenied(
    await b.parent.client.from("appointments").insert(row(b, { plan_id: a.planId })).select(),
    "parent B booked into A's plan under B's household",
  );

  // The caretaker reads the household's appointments but cannot write any.
  const read = await c.from("appointments").select("id").eq("household_id", a.householdId);
  assert.ifError(read.error);
  assert.deepEqual(read.data.map((r) => r.id), [appt.id]);
  assertDenied(
    await c.from("appointments").insert(row(a, { appointment_date: isoDate(9) })).select(),
    "caretaker booked an appointment",
  );
  assertDenied(
    await c.from("appointments").update({ note: "From sitter" }).eq("id", appt.id).select(),
    "caretaker edited an appointment",
  );

  // Parent B and a user with no household see nothing and cannot write A's appointments.
  for (const [label, user] of [["parent B", b.parent], ["outsider", outsider]]) {
    const own = await user.client.from("appointments").select("*").eq("household_id", a.householdId);
    assert.ifError(own.error);
    assert.deepEqual(own.data, [], `${label} reads A's appointments`);
    assertDenied(
      await user.client.from("appointments").insert(row(a, { appointment_date: isoDate(10) })).select(),
      `${label} booked into A`,
    );
    assertDenied(
      await user.client.from("appointments").update({ note: "Changed" }).eq("id", appt.id).select(),
      `${label} edited A's appointment`,
    );
  }
  const anonRead = await anon.from("appointments").select("*");
  assert.ok(anonRead.error || anonRead.data.length === 0, "anon read appointments");

  // The parent edits the booking details (what js/secondary.js sends on save).
  const edited = await p
    .from("appointments")
    .update({
      appointment_date: isoDate(8),
      start_time: "10:00",
      end_time: "13:30",
      note: "Pickup at 1:30",
      activities: [{ title: "Park" }],
    })
    .eq("id", appt.id)
    .select("*")
    .single();
  assert.ifError(edited.error);
  assert.equal(edited.data.appointment_date, isoDate(8));
  assert.equal(edited.data.start_time, "10:00:00");
  assert.equal(edited.data.end_time, "13:30:00");
  assert.equal(edited.data.note, "Pickup at 1:30");
  assert.deepEqual(edited.data.activities, [{ title: "Park" }]);

  // An appointment never moves to another family space or plan.
  for (const values of [
    { plan_id: b.planId },
    { household_id: b.householdId },
    { id: randomUUID() },
    { created_at: "2000-01-01T00:00:00Z" },
  ]) {
    assertPermissionDenied(
      await p.from("appointments").update(values).eq("id", appt.id).select(),
      `parent updated ${Object.keys(values)[0]}`,
    );
  }
  const { data: kept } = await admin.from("appointments").select("household_id, plan_id").eq("id", appt.id).single();
  assert.deepEqual(kept, { household_id: a.householdId, plan_id: a.planId });

  // SI-75: a session records its children, only children of its own family space.
  const kidsA = await admin.from("children").select("id").eq("household_id", a.householdId);
  const kidsB = await admin.from("children").select("id").eq("household_id", b.householdId);
  assert.ifError(kidsA.error);
  assert.ifError(kidsB.error);
  const childA = kidsA.data[0].id;
  const childB = kidsB.data[0].id;
  const picked = await p
    .from("appointments")
    .update({ child_ids: [childA], activities: [{ title: "Park", childIds: [childA] }] })
    .eq("id", appt.id)
    .select("child_ids, activities")
    .single();
  assert.ifError(picked.error);
  assert.deepEqual(picked.data.child_ids, [childA]);
  assert.deepEqual(picked.data.activities, [{ title: "Park", childIds: [childA] }]);
  for (const [label, ids] of [["another family's child", [childB]], ["an unknown id", [randomUUID()]], ["a mix", [childA, childB]]]) {
    const refused = await p.from("appointments").update({ child_ids: ids }).eq("id", appt.id).select();
    assert.ok(refused.error, `parent picked ${label}`);
    assert.match(refused.error.message, /child_not_found/);
  }
  const refusedInsert = await p
    .from("appointments")
    .insert(row(a, { appointment_date: isoDate(11), child_ids: [childB] }))
    .select();
  assert.ok(refusedInsert.error, "parent booked a session for another family's child");
  assert.match(refusedInsert.error.message, /child_not_found/);
  assertDenied(
    await c.from("appointments").update({ child_ids: [] }).eq("id", appt.id).select(),
    "caretaker changed a session's children",
  );
  // The refused updates left the session's children as they were.
  const { data: still } = await admin.from("appointments").select("child_ids").eq("id", appt.id).single();
  assert.deepEqual(still.child_ids, [childA]);

  // SI-79: only a parent of the family space deletes a session. Refusals are zero rows (RLS).
  assertDenied(
    await c.from("appointments").delete().eq("id", appt.id).select(),
    "caretaker deleted an appointment",
  );
  for (const [label, user] of [["parent B", b.parent], ["outsider", outsider]]) {
    assertDenied(
      await user.client.from("appointments").delete().eq("id", appt.id).select(),
      `${label} deleted A's appointment`,
    );
  }
  const anonDelete = await anon.from("appointments").delete().eq("id", appt.id).select();
  assert.ok(anonDelete.error || (anonDelete.data ?? []).length === 0, "anon deleted an appointment");
  const { data: survived } = await admin.from("appointments").select("id").eq("id", appt.id);
  assert.equal(survived.length, 1, "a refused delete removed the appointment");
  const deleted = await p.from("appointments").delete().eq("id", appt.id).select("id");
  assert.ifError(deleted.error);
  assert.deepEqual(deleted.data.map((r) => r.id), [appt.id]);
  const { data: gone } = await admin.from("appointments").select("id").eq("id", appt.id);
  assert.deepEqual(gone, []);
});

// 20261109100000_carenest_overnight_sessions.sql (SI-80): an end before the start ends the next
// day; an end equal to the start is refused. Overlaps between sessions are covered by the SI-82
// tests below (20261205000000_carenest_appointment_overlap_constraint.sql).
test("appointments: overnight sessions are accepted, equal start and end are refused, same-day is unchanged", async () => {
  const a = await newFamily("appt-night", 1);
  const p = a.parent.client;
  const book = (date, start_time, end_time) =>
    p
      .from("appointments")
      .insert({ household_id: a.householdId, plan_id: a.planId, appointment_date: date, start_time, end_time })
      .select("id, appointment_date, start_time, end_time")
      .single();

  // 7:00 PM to 1:00 AM is booked on the day it starts.
  const night = await book(isoDate(7), "19:00", "01:00");
  assert.ifError(night.error);
  assert.equal(night.data.appointment_date, isoDate(7));
  assert.equal(night.data.start_time, "19:00:00");
  assert.equal(night.data.end_time, "01:00:00");

  // Ending at midnight, and just under a day, are fine too.
  const midnight = await book(isoDate(8), "21:00", "00:00");
  assert.ifError(midnight.error);
  const long = await book(isoDate(9), "00:05", "00:00");
  assert.ifError(long.error);

  // The same start and end is not a session, on insert or on edit.
  const equal = await book(isoDate(10), "19:00", "19:00");
  assert.ok(equal.error, "equal start and end were booked");
  assert.equal(equal.error.code, "23514");
  const flattened = await p.from("appointments").update({ end_time: "19:00" }).eq("id", night.data.id).select("id");
  assert.ok(flattened.error, "an edit made start and end equal");
  assert.equal(flattened.error.code, "23514");

  // A parent edits an overnight session like any other, and can make it same-day again.
  const moved = await p.from("appointments").update({ start_time: "20:00", end_time: "00:30" }).eq("id", night.data.id).select("start_time, end_time");
  assert.ifError(moved.error);
  assert.deepEqual(moved.data, [{ start_time: "20:00:00", end_time: "00:30:00" }]);
  const sameDay = await p.from("appointments").update({ start_time: "09:00", end_time: "12:00" }).eq("id", night.data.id).select("start_time, end_time");
  assert.ifError(sameDay.error);
  assert.deepEqual(sameDay.data, [{ start_time: "09:00:00", end_time: "12:00:00" }]);

  // The sitter still reads but cannot book, overnight or not.
  const sitterBook = await a.sitter.client
    .from("appointments")
    .insert({ household_id: a.householdId, plan_id: a.planId, appointment_date: isoDate(11), start_time: "22:00", end_time: "02:00" })
    .select();
  assertDenied(sitterBook, "caretaker booked an overnight appointment");
  const seen = await a.sitter.client.from("appointments").select("id").eq("household_id", a.householdId);
  assert.ifError(seen.error);
  assert.equal(seen.data.length, 3);

  // The same-day rule is gone and the new one is the only time check on the table.
  if (psqlAvailable()) {
    const checks = psqlQuery(
      "select string_agg(conname || ': ' || pg_get_constraintdef(oid), E'\\n' order by conname) from pg_constraint where conrelid = 'public.appointments'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%end_time%'",
    );
    assert.equal(checks, "appointments_end_differs_from_start: CHECK ((end_time <> start_time))");
  }
});

// 20261205000000_carenest_appointment_overlap_constraint.sql (SI-82): the database refuses
// overlapping sessions on one plan with the same rule as js/schedule-dates.js sessionsOverlap:
// half-open [start, end), overnight sessions end the next day, touching ends are fine. An
// exclusion constraint (appointments_no_overlap) replaced the 20261204000000 trigger.
function assertOverlap(result, label) {
  assert.ok(result.error, `${label}: the overlap was saved`);
  assert.equal(result.error.code, "23P01", label);
  assert.match(result.error.message, /appointments_no_overlap/, label);
  // RLS is on, so Postgres leaves the keys out of the detail: no other session's dates leak.
  assert.equal(result.error.details, "Key conflicts with existing key.", label);
}

test("appointments: the database refuses overlapping sessions on one plan, across midnight too", async () => {
  const a = await newFamily("appt-overlap-a", 1);
  const b = await newFamily("appt-overlap-b", 1);
  const book = (family, date, start_time, end_time) =>
    family.parent.client
      .from("appointments")
      .insert({ household_id: family.householdId, plan_id: family.planId, appointment_date: date, start_time, end_time })
      .select("id")
      .single();

  const morning = await book(a, isoDate(20), "09:00", "12:00");
  assert.ifError(morning.error);
  // Same plan, same day, overlapping: refused, and nothing was saved.
  assertOverlap(await book(a, isoDate(20), "11:00", "13:00"), "same-day overlap");
  assertOverlap(await book(a, isoDate(20), "08:00", "13:00"), "a session around another");
  // Touching ends do not overlap, on either side.
  const after = await book(a, isoDate(20), "12:00", "14:00");
  assert.ifError(after.error);
  const before = await book(a, isoDate(20), "07:00", "09:00");
  assert.ifError(before.error);

  // An overnight session clashes with an early session the next day, and the reverse.
  const night = await book(a, isoDate(21), "22:00", "02:00");
  assert.ifError(night.error);
  assertOverlap(await book(a, isoDate(22), "01:00", "03:00"), "early next-day session");
  assertOverlap(await book(a, isoDate(22), "00:00", "00:30"), "a session from midnight");
  const evening = await book(a, isoDate(20), "21:00", "23:00");
  assert.ifError(evening.error);
  assertOverlap(await book(a, isoDate(20), "22:30", "00:30"), "overnight session over an evening one");
  // Starting when the overnight session ends is fine.
  const early = await book(a, isoDate(22), "02:00", "04:00");
  assert.ifError(early.error);

  // Another family's plan is separate: the same times are fine there.
  const other = await book(b, isoDate(20), "11:00", "13:00");
  assert.ifError(other.error);
  const otherNight = await book(b, isoDate(22), "01:00", "03:00");
  assert.ifError(otherNight.error);

  // An edit into an overlap is refused too, and leaves the session as it was.
  const moved = await a.parent.client.from("appointments").update({ start_time: "01:30" }).eq("id", early.data.id).select("id");
  assertOverlap(moved, "edit into an overlap");
  const { data: kept } = await admin.from("appointments").select("start_time, end_time").eq("id", early.data.id).single();
  assert.deepEqual(kept, { start_time: "02:00:00", end_time: "04:00:00" });
  // Moving the overnight session forward into the next day's 2:00 AM is refused as well.
  const stretched = await a.parent.client.from("appointments").update({ end_time: "03:00" }).eq("id", night.data.id).select("id");
  assertOverlap(stretched, "stretching an overnight session");
  // Edits that keep clear of other sessions still work.
  const shifted = await a.parent.client.from("appointments").update({ start_time: "13:00", end_time: "15:00" }).eq("id", after.data.id).select("start_time");
  assert.ifError(shifted.error);
  assert.deepEqual(shifted.data, [{ start_time: "13:00:00" }]);
  const { data: rows } = await admin.from("appointments").select("id").eq("plan_id", a.planId);
  assert.equal(rows.length, 6, "only the sessions that fit were saved");
});

test("appointments: moving only the date into an overlap is refused, across midnight both ways", async () => {
  const a = await newFamily("appt-overlap-date", 1);
  const book = (date, start_time, end_time) =>
    a.parent.client
      .from("appointments")
      .insert({ household_id: a.householdId, plan_id: a.planId, appointment_date: date, start_time, end_time })
      .select("id")
      .single();
  const moveDate = (id, date) => a.parent.client.from("appointments").update({ appointment_date: date }).eq("id", id).select("id");

  // An early session moved onto the day after an overnight session.
  const night = await book(isoDate(50), "22:00", "02:00");
  assert.ifError(night.error);
  const early = await book(isoDate(52), "01:00", "03:00");
  assert.ifError(early.error);
  assertOverlap(await moveDate(early.data.id, isoDate(51)), "early session moved after an overnight one");

  // An overnight session moved onto the day before a morning session it runs into.
  const morning = await book(isoDate(56), "08:00", "10:00");
  assert.ifError(morning.error);
  const late = await book(isoDate(53), "23:00", "09:00");
  assert.ifError(late.error);
  assertOverlap(await moveDate(late.data.id, isoDate(55)), "overnight session moved before a morning one");

  const { data: kept } = await admin.from("appointments").select("id, appointment_date").in("id", [early.data.id, late.data.id]);
  assert.deepEqual(
    Object.fromEntries(kept.map((r) => [r.id, r.appointment_date])),
    { [early.data.id]: isoDate(52), [late.data.id]: isoDate(53) },
    "refused moves left both dates as they were",
  );
  // A date move that stays clear still works.
  const clear = await moveDate(early.data.id, isoDate(60));
  assert.ifError(clear.error);
  assert.equal(clear.data.length, 1);
});

test("appointments: one insert of two sessions that overlap each other is refused as a whole", async () => {
  const a = await newFamily("appt-overlap-multi", 1);
  const both = await a.parent.client
    .from("appointments")
    .insert([
      { household_id: a.householdId, plan_id: a.planId, appointment_date: isoDate(45), start_time: "09:00", end_time: "11:00" },
      { household_id: a.householdId, plan_id: a.planId, appointment_date: isoDate(45), start_time: "10:00", end_time: "12:00" },
    ])
    .select("id");
  assert.ok(both.error, "two overlapping sessions in one insert were saved");
  assert.equal(both.error.code, "23P01");
  assert.match(both.error.message, /appointments_no_overlap/);
  const { data: rows } = await admin.from("appointments").select("id").eq("plan_id", a.planId);
  assert.deepEqual(rows, [], "neither session was saved");
});

test("appointments: an overlap is refused at repeatable read and serializable too", async (t) => {
  if (!psqlAvailable()) {
    t.skip("psql is not on PATH; this test needs a direct database connection");
    return;
  }
  const a = await newFamily("appt-overlap-iso", 1);
  const insert = (start, end) => `insert into public.appointments (household_id, plan_id, appointment_date, start_time, end_time)
    values ('${uuid(a.householdId)}', '${uuid(a.planId)}', '${isoDate(46)}', '${start}', '${end}');`;
  const first = psqlScript(`begin isolation level read committed; ${insert("09:00", "11:00")} commit;`);
  assert.equal(first.code, 0, first.stderr);
  for (const level of ["repeatable read", "serializable"]) {
    // Already committed: refused at once.
    const run = psqlScript(`\\set VERBOSITY verbose
      begin isolation level ${level};
      ${insert("10:00", "12:00")}
      commit;`);
    assert.notEqual(run.code, 0, `an overlapping insert at ${level} was saved`);
    assert.match(run.stderr, /23P01: conflicting key value violates exclusion constraint "appointments_no_overlap"/, level);
  }
  // Two writers at serializable at the same moment: the second waits on the first's index entry
  // and is refused once it commits. The trigger could not check this level at all.
  const run = a.householdId.slice(0, 8);
  const holderName = `overlap-holder-${run}`;
  const secondName = `overlap-second-${run}`;
  const holder = spawnPsql(
    `set application_name = '${holderName}';
    begin isolation level serializable; ${insert("13:00", "15:00")} select pg_sleep(5); commit;`,
  );
  await waitFor(
    () =>
      psqlQuery(`select count(*) from pg_stat_activity
                  where application_name = '${holderName}' and wait_event = 'PgSleep'`) === "1",
    5000,
  );
  const second = spawnPsql(`\\set VERBOSITY verbose
    set application_name = '${secondName}';
    begin isolation level serializable; ${insert("14:00", "16:00")} commit;`, { captureStderr: true });
  // Proof that the second writer really waited: its backend is blocked on the first writer's
  // transaction (the exclusion constraint's recheck). This query can only match while the first
  // still holds its transaction open, so a second writer that failed for some other reason, or
  // never conflicted, times out here instead of passing. The deadline sits about a second before
  // the first commits, so a slow machine reports a clear timeout rather than a race.
  await waitFor(
    () =>
      psqlQuery(`select count(*) from pg_stat_activity w
                  join pg_stat_activity h on h.application_name = '${holderName}'
                  where w.application_name = '${secondName}'
                    and w.wait_event_type = 'Lock'
                    and w.wait_event = 'transactionid'
                    and h.pid = any (pg_blocking_pids(w.pid))`) === "1",
    4000,
  );
  assert.equal(await holder, 0);
  const refused = await second;
  assert.notEqual(refused.code, 0, "both serializable writers saved an overlap");
  assert.match(refused.stderr, /23P01: conflicting key value violates exclusion constraint "appointments_no_overlap"/, refused.stderr);
  const { data: rows } = await admin.from("appointments").select("start_time").eq("plan_id", a.planId).order("start_time");
  assert.deepEqual(rows, [{ start_time: "09:00:00" }, { start_time: "13:00:00" }]);
});

test("appointments: a session whose date and times stay the same can still be edited", async () => {
  const a = await newFamily("appt-overlap-keep", 1);
  const book = (start_time, end_time) =>
    a.parent.client
      .from("appointments")
      .insert({ household_id: a.householdId, plan_id: a.planId, appointment_date: isoDate(30), start_time, end_time })
      .select("id")
      .single();
  const morning = await book("09:00", "12:00");
  assert.ifError(morning.error);
  const noon = await book("12:00", "13:00");
  assert.ifError(noon.error);
  // Same date and times sent again (as the app's save does) with a new note: allowed, the row
  // does not clash with itself or with the session it touches.
  const noted = await a.parent.client
    .from("appointments")
    .update({ appointment_date: isoDate(30), start_time: "12:00", end_time: "13:00", note: "Pick up at 1" })
    .eq("id", noon.data.id)
    .select("note");
  assert.ifError(noted.error);
  assert.deepEqual(noted.data, [{ note: "Pick up at 1" }]);
  // Moving it into the morning session is still refused.
  const nudged = await a.parent.client.from("appointments").update({ start_time: "11:30" }).eq("id", noon.data.id).select("id");
  assertOverlap(nudged, "moving into another session");
});

test("appointments: two clashing saves at the same moment cannot both succeed", async (t) => {
  if (!psqlAvailable()) {
    t.skip("psql is not on PATH; this test needs a direct database connection");
    return;
  }
  const a = await newFamily("appt-overlap-race", 1);
  // A first save written but not yet committed: the second, clashing save waits on it and is
  // refused once it commits.
  const holder = spawnPsql(
    `begin;
     insert into public.appointments (household_id, plan_id, appointment_date, start_time, end_time)
     values ('${uuid(a.householdId)}', '${uuid(a.planId)}', '${isoDate(40)}', '09:00', '11:00');
     select pg_sleep(3);
     commit;`,
  );
  await waitFor(
    () =>
      psqlQuery(`select count(*) from pg_stat_activity
                  where query ilike '%pg_sleep(3)%' and wait_event = 'PgSleep' and pid <> pg_backend_pid()`) === "1",
    5000,
  );
  // Promise.resolve sends the request now (a supabase-js query only runs once something awaits it).
  const save = Promise.resolve(
    a.parent.client
      .from("appointments")
      .insert({ household_id: a.householdId, plan_id: a.planId, appointment_date: isoDate(40), start_time: "10:00", end_time: "12:00" })
      .select("id")
      .single(),
  );
  await waitFor(
    () =>
      psqlQuery(`select count(*) from pg_stat_activity
                  where query ilike '%appointments%' and wait_event_type = 'Lock'
                    and pid <> pg_backend_pid()`) === "1",
    5000,
  );
  assert.equal(await holder, 0);
  const refused = await save;
  assert.ok(refused.error, "both clashing saves succeeded");
  assert.equal(refused.error.code, "23P01");
  assert.match(refused.error.message, /appointments_no_overlap/);
  const { data: rows } = await admin.from("appointments").select("start_time").eq("plan_id", a.planId);
  assert.deepEqual(rows, [{ start_time: "09:00:00" }]);
});

test("appointments: the overlap trigger and its function are gone, replaced by the constraint", async (t) => {
  if (!psqlAvailable()) {
    t.skip("psql is not on PATH; this test needs a direct database connection");
    return;
  }
  assert.equal(psqlQuery(`select count(*) from pg_trigger where tgname = 'appointments_no_overlap'`), "0");
  assert.equal(psqlQuery(`select count(*) from pg_proc where proname = 'check_appointment_overlap'`), "0");
  assert.equal(
    psqlQuery(`select contype from pg_constraint
                where conname = 'appointments_no_overlap' and conrelid = 'public.appointments'::regclass`),
    "x",
  );
});

test("appointments: the update policy refuses a plan from another family space even if plan_id were updatable", async (t) => {
  if (!psqlAvailable()) {
    t.skip("psql is not on PATH; this test needs a direct database connection");
    return;
  }
  const a = await newFamily("apptpol-a", 1);
  const b = await newFamily("apptpol-b", 1);
  const booked = await b.parent.client
    .from("appointments")
    .insert({ household_id: b.householdId, plan_id: b.planId, appointment_date: isoDate(7), start_time: "09:00", end_time: "10:00" })
    .select("id")
    .single();
  assert.ifError(booked.error);

  // Grants block plan_id on their own, so widen them inside a rolled-back transaction and act as
  // parent B: only the policy's with check stands between B and A's plan.
  const claims = JSON.stringify({ sub: uuid(b.parent.id), role: "authenticated" });
  const repoint = (planId) =>
    psqlScript(`
      begin;
      grant update (plan_id) on public.appointments to authenticated;
      set local role authenticated;
      select set_config('request.jwt.claims', '${claims}', true) is not null;
      with u as (
        update public.appointments set plan_id = '${uuid(planId)}' where id = '${uuid(booked.data.id)}' returning id
      ) select count(*) from u;
      rollback;`);

  // Control: the same statement with B's own plan updates the row, so the setup is sound.
  const own = repoint(b.planId);
  assert.equal(own.code, 0, own.stderr);
  assert.equal(own.stdout.split("\n").at(-1), "1", "the control update reached B's appointment");

  const moved = repoint(a.planId);
  assert.notEqual(moved.code, 0, "parent B repointed an appointment at A's plan");
  assert.match(moved.stderr, /new row violates row-level security policy/);

  const { data: kept } = await admin.from("appointments").select("plan_id").eq("id", booked.data.id).single();
  assert.equal(kept.plan_id, b.planId);
});

test("schedule requests: sitters ask, parents read and dismiss, booking that date resolves it", async () => {
  const a = await newFamily("sreq-a", 1);
  const b = await newFamily("sreq-b", 1);
  const p = a.parent.client;
  const c = a.sitter.client;
  const req = (date, extra) => Object.assign({ household_id: a.householdId, request_date: date }, extra);
  const openFor = async (date) => {
    const { data, error } = await admin
      .from("schedule_requests")
      .select("id, requested_by, resolved_at")
      .eq("household_id", a.householdId)
      .eq("request_date", date);
    assert.ifError(error);
    return data;
  };

  // The caretaker asks for today (what js/secondary.js sends); requested_by is the caller.
  const asked = await c.from("schedule_requests").insert(req(isoDate(0))).select("*").single();
  assert.ifError(asked.error);
  assert.equal(asked.data.requested_by, a.sitter.id);
  assert.equal(asked.data.resolved_at, null);

  // A second open request for the same date is a unique violation ("already sent").
  const again = await c.from("schedule_requests").insert(req(isoDate(0))).select();
  assert.equal(again.error && again.error.code, "23505", "second open request for the same date");

  // A parent cannot file a request; the caretaker cannot dismiss one.
  assertDenied(await p.from("schedule_requests").insert(req(isoDate(3))).select(), "parent filed a schedule request");
  assertDenied(
    await c.from("schedule_requests").update({ resolved_at: new Date().toISOString() }).eq("id", asked.data.id).select(),
    "caretaker dismissed a schedule request",
  );
  assert.equal((await openFor(isoDate(0)))[0].resolved_at, null, "the caretaker's update changed nothing");

  // requested_by is not insertable (comes from auth.uid()); dates before yesterday are refused.
  assertPermissionDenied(
    await c.from("schedule_requests").insert(req(isoDate(4), { requested_by: a.parent.id })).select(),
    "caretaker sent a request in the parent's name",
  );
  assertDenied(await c.from("schedule_requests").insert(req(isoDate(-2))).select(), "request for a date 2 days ago");
  const yesterday = await c.from("schedule_requests").insert(req(isoDate(-1))).select("id").single();
  assert.ifError(yesterday.error);
  // Up to a year ahead (today + 366, UTC); later dates are refused.
  assertDenied(await c.from("schedule_requests").insert(req(isoDate(367))).select(), "request for a date over a year ahead");
  const farthest = await c.from("schedule_requests").insert(req(isoDate(366))).select("id").single();
  assert.ifError(farthest.error);

  // The parent reads the household's open requests and dismisses one.
  const listed = await p.from("schedule_requests").select("id").eq("household_id", a.householdId).is("resolved_at", null);
  assert.ifError(listed.error);
  assert.deepEqual(listed.data.map((r) => r.id).sort(), [asked.data.id, yesterday.data.id, farthest.data.id].sort());
  const dismissed = await p
    .from("schedule_requests")
    .update({ resolved_at: new Date().toISOString() })
    .eq("id", asked.data.id)
    .select("resolved_at")
    .single();
  assert.ifError(dismissed.error);
  assert.ok(dismissed.data.resolved_at, "dismiss set resolved_at");
  // A dismissed request is not reopened.
  assertDenied(
    await p.from("schedule_requests").update({ resolved_at: null }).eq("id", asked.data.id).select(),
    "parent reopened a dismissed request",
  );
  // After a dismiss the caretaker can ask for that date again.
  const reasked = await c.from("schedule_requests").insert(req(isoDate(0))).select("id").single();
  assert.ifError(reasked.error);

  // Nothing else moves, and nobody deletes.
  for (const values of [{ household_id: b.householdId }, { request_date: isoDate(5) }, { requested_by: a.sitter.id }]) {
    assertPermissionDenied(
      await p.from("schedule_requests").update(values).eq("id", reasked.data.id).select(),
      `parent updated ${Object.keys(values)[0]}`,
    );
  }
  for (const [label, client] of [["parent", p], ["caretaker", c]]) {
    assertPermissionDenied(
      await client.from("schedule_requests").delete().eq("id", reasked.data.id).select(),
      `${label} deleted a schedule request`,
    );
  }

  // Parent B and a user with no household see nothing and cannot write A's requests.
  for (const [label, user] of [["parent B", b.parent], ["caretaker B", b.sitter], ["outsider", outsider]]) {
    const read = await user.client.from("schedule_requests").select("*").eq("household_id", a.householdId);
    assert.ifError(read.error);
    assert.deepEqual(read.data, [], `${label} reads A's schedule requests`);
    assertDenied(await user.client.from("schedule_requests").insert(req(isoDate(6))).select(), `${label} asked in A`);
    assertDenied(
      await user.client.from("schedule_requests").update({ resolved_at: new Date().toISOString() }).eq("id", reasked.data.id).select(),
      `${label} dismissed A's request`,
    );
  }
  const anonRead = await anon.from("schedule_requests").select("*");
  assert.ok(anonRead.error || anonRead.data.length === 0, "anon read schedule requests");
  assertDenied(await anon.from("schedule_requests").insert(req(isoDate(6))).select(), "anon asked in A");

  // Booking an appointment for a requested date resolves that request; moving one onto another
  // requested date resolves that one too. Other dates and other households are untouched.
  const asked1 = await c.from("schedule_requests").insert(req(isoDate(1))).select("id").single();
  const asked2 = await c.from("schedule_requests").insert(req(isoDate(2))).select("id").single();
  const otherFamily = await b.sitter.client
    .from("schedule_requests")
    .insert({ household_id: b.householdId, request_date: isoDate(1) })
    .select("id")
    .single();
  assert.ifError(asked1.error || asked2.error || otherFamily.error);
  const booked = await p
    .from("appointments")
    .insert({ household_id: a.householdId, plan_id: a.planId, appointment_date: isoDate(1), start_time: "09:00", end_time: "12:00" })
    .select("id")
    .single();
  assert.ifError(booked.error);
  assert.ok((await openFor(isoDate(1)))[0].resolved_at, "booking the requested date resolved the request");
  assert.equal((await openFor(isoDate(2)))[0].resolved_at, null, "another date's request stayed open");
  const { data: bRow } = await admin.from("schedule_requests").select("resolved_at").eq("id", otherFamily.data.id).single();
  assert.equal(bRow.resolved_at, null, "another family's request stayed open");
  const moved = await p.from("appointments").update({ appointment_date: isoDate(2) }).eq("id", booked.data.id).select("id");
  assert.ifError(moved.error);
  assert.ok((await openFor(isoDate(2)))[0].resolved_at, "moving an appointment onto a requested date resolved it");

  // A day that already has a session cannot be requested (the policy reads appointments as the
  // caretaker, through appointments RLS); the day the appointment moved off can be again.
  assertDenied(await c.from("schedule_requests").insert(req(isoDate(2))).select(), "request for a day that has a session");
  assert.equal((await openFor(isoDate(2))).length, 1, "no new request row for the booked day");
  const freed = await c.from("schedule_requests").insert(req(isoDate(1))).select("id").single();
  assert.ifError(freed.error);
  // Another family's appointment on a date does not block this family's request for it.
  const bPlan = await admin.from("plans").select("id").eq("household_id", b.householdId).single();
  assert.ifError(bPlan.error);
  assert.ifError(
    (
      await b.parent.client
        .from("appointments")
        .insert({ household_id: b.householdId, plan_id: bPlan.data.id, appointment_date: isoDate(7), start_time: "09:00", end_time: "10:00" })
    ).error,
  );
  const unblocked = await c.from("schedule_requests").insert(req(isoDate(7))).select("id").single();
  assert.ifError(unblocked.error);
});

test("sitter profiles: sitters own their profile; parents get only shared fields of current sitters", async () => {
  const a = await newFamily("sp-a", 1);
  const b = await newFamily("sp-b", 1);
  const outsiderUser = await signUp("sp-outsider");
  const sitter = a.sitter.client;
  const profile = {
    display_name: "Sam Sitter",
    bio: "Former preschool teacher",
    phone: "734-555-0199",
    availability: "Weekday afternoons",
    show_bio: true,
    show_phone: false,
    show_availability: true,
    wants_updates: false,
  };

  // The sitter creates and edits their own row; user_id comes from the session.
  const created = await sitter.from("sitter_profiles").upsert(profile, { onConflict: "user_id" }).select("*").single();
  assert.ifError(created.error);
  assert.equal(created.data.user_id, a.sitter.id);
  const edited = await sitter
    .from("sitter_profiles")
    .upsert({ ...profile, bio: "Former preschool teacher, CPR certified" }, { onConflict: "user_id" })
    .select("bio")
    .single();
  assert.ifError(edited.error);
  assert.equal(edited.data.bio, "Former preschool teacher, CPR certified");
  const own = await sitter.from("sitter_profiles").select("*");
  assert.equal(own.data?.length, 1);

  // A forged user_id is refused on insert and update; the parent's row is not touched.
  assertPermissionDenied(
    await sitter.from("sitter_profiles").insert({ ...profile, user_id: a.parent.id }).select(),
    "sitter inserted a profile for another user",
  );
  assertPermissionDenied(
    await sitter.from("sitter_profiles").update({ user_id: a.parent.id }).eq("user_id", a.sitter.id).select(),
    "sitter moved their profile to another user",
  );
  // Nor can anyone edit someone else's row (RLS hides it).
  assertDenied(
    await a.parent.client.from("sitter_profiles").update({ bio: "hijacked" }).eq("user_id", a.sitter.id).select(),
  );

  // Nobody deletes a profile directly; account deletion cascades.
  assertPermissionDenied(
    await sitter.from("sitter_profiles").delete().eq("user_id", a.sitter.id).select(),
    "sitter deleted their profile",
  );

  // The parent cannot read the table row, only the shared fields through the RPC.
  const direct = await a.parent.client.from("sitter_profiles").select("*").eq("user_id", a.sitter.id);
  assert.deepEqual(direct.data ?? [], [], "parent read the sitter's profile row directly");
  const shared = await a.parent.client.rpc("household_sitter_profiles", { target_household_id: a.householdId });
  assert.ifError(shared.error);
  assert.deepEqual(shared.data, [
    {
      user_id: a.sitter.id,
      display_name: "Sam Sitter",
      bio: "Former preschool teacher, CPR certified",
      phone: null,
      availability: "Weekday afternoons",
    },
  ]);
  assert.ok(!("wants_updates" in shared.data[0]), "the private preference reached a parent");
  assert.ok(!("show_phone" in shared.data[0]), "the visibility flags reached a parent");

  // Flipping the flags changes what the parent sees; empty shared text comes back NULL.
  assert.ifError(
    (await sitter.from("sitter_profiles").update({ show_phone: true, show_bio: false, availability: "" }).eq("user_id", a.sitter.id)).error,
  );
  const flipped = await a.parent.client.rpc("household_sitter_profiles", { target_household_id: a.householdId });
  assert.ifError(flipped.error);
  assert.deepEqual(flipped.data, [
    { user_id: a.sitter.id, display_name: "Sam Sitter", bio: null, phone: "734-555-0199", availability: null },
  ]);

  // Another family's parent, an outsider, and the sitter themselves get nothing for household A.
  for (const [who, client] of [
    ["parent B", b.parent.client],
    ["outsider", outsiderUser.client],
    ["the caretaker", sitter],
  ]) {
    const res = await client.rpc("household_sitter_profiles", { target_household_id: a.householdId });
    assert.ifError(res.error);
    assert.deepEqual(res.data, [], `${who} read household A's sitter profiles`);
  }

  // Anonymous visitors read nothing and cannot call the RPC.
  const anonRead = await anon.from("sitter_profiles").select("*");
  assert.ok(anonRead.error || anonRead.data.length === 0, "anon read sitter_profiles");
  assertPermissionDenied(
    await anon.rpc("household_sitter_profiles", { target_household_id: a.householdId }),
    "anon called household_sitter_profiles",
  );

  // A parent who also keeps a sitter profile (e.g. they sit for another family) is not returned:
  // only caretakers of the household are.
  assert.ifError(
    (await a.parent.client.from("sitter_profiles").upsert({ ...profile, display_name: "Pat Parent" }, { onConflict: "user_id" })).error,
  );
  const withParentProfile = await a.parent.client.rpc("household_sitter_profiles", { target_household_id: a.householdId });
  assert.ifError(withParentProfile.error);
  assert.deepEqual(
    withParentProfile.data.map((row) => row.user_id),
    [a.sitter.id],
    "a parent's own sitter profile was returned as the household's sitter",
  );

  // Once the parent removes the sitter, their profile is no longer returned to that family.
  const removed = await a.parent.client
    .from("household_members")
    .delete()
    .eq("household_id", a.householdId)
    .eq("user_id", a.sitter.id)
    .select();
  assert.equal(removed.data?.length, 1);
  const afterRemoval = await a.parent.client.rpc("household_sitter_profiles", { target_household_id: a.householdId });
  assert.ifError(afterRemoval.error);
  assert.deepEqual(afterRemoval.data, [], "a removed sitter's profile is still shared with the family");

  // Privileges: select, plus insert/update of the editable columns only; never user_id or delete.
  assert.deepEqual(
    localSql(`
      select has_table_privilege('authenticated', 'public.sitter_profiles', 'delete, truncate') as table_delete,
             has_column_privilege('authenticated', 'public.sitter_profiles', 'user_id', 'insert, update') as user_id_write,
             has_column_privilege('authenticated', 'public.sitter_profiles', 'bio', 'insert') as bio_insert,
             has_column_privilege('authenticated', 'public.sitter_profiles', 'bio', 'update') as bio_update`),
    [{ table_delete: false, user_id_write: false, bio_insert: true, bio_update: true }],
  );
});

test("parent profiles: parents own their details; members see a parent's phone only while it is shared", async () => {
  const a = await newFamily("pp-a", 1);
  const b = await newFamily("pp-b", 1);
  const outsiderUser = await signUp("pp-outsider");
  const parent = a.parent.client;
  const phones = (client) => client.rpc("household_parent_phones", { target_household_id: a.householdId });

  // The parent creates their own row; sharing defaults to on, and the name reaches the roster.
  const created = await parent
    .from("parent_profiles")
    .upsert({ display_name: "  Pat Parent ", phone: "734-555-0100" }, { onConflict: "user_id" })
    .select("*")
    .single();
  assert.ifError(created.error);
  assert.equal(created.data.user_id, a.parent.id);
  assert.equal(created.data.share_phone, true);
  const roster = await admin.from("household_members").select("display_name").eq("user_id", a.parent.id);
  assert.deepEqual(roster.data, [{ display_name: "Pat Parent" }]);

  // A blank name leaves the roster name alone.
  assert.ifError((await parent.from("parent_profiles").update({ display_name: "" }).eq("user_id", a.parent.id)).error);
  const kept = await admin.from("household_members").select("display_name").eq("user_id", a.parent.id);
  assert.deepEqual(kept.data, [{ display_name: "Pat Parent" }]);

  // Members of the family (the sitter, the parent) see the shared phone; nobody reads the table row.
  for (const [who, client] of [["the sitter", a.sitter.client], ["the parent", parent]]) {
    const res = await phones(client);
    assert.ifError(res.error);
    assert.deepEqual(res.data, [{ user_id: a.parent.id, display_name: "Pat Parent", phone: "734-555-0100" }], who);
  }
  const direct = await a.sitter.client.from("parent_profiles").select("*");
  assert.deepEqual(direct.data ?? [], [], "the sitter read the parent's profile row directly");

  // Another family's parent and an outsider get nothing for household A.
  for (const [who, client] of [["parent B", b.parent.client], ["outsider", outsiderUser.client]]) {
    const res = await phones(client);
    assert.ifError(res.error);
    assert.deepEqual(res.data, [], `${who} read household A's parent phones`);
  }

  // Turning sharing off hides the number from everyone, the parent included.
  assert.ifError((await parent.from("parent_profiles").update({ share_phone: false }).eq("user_id", a.parent.id)).error);
  for (const client of [a.sitter.client, parent]) {
    const res = await phones(client);
    assert.ifError(res.error);
    assert.deepEqual(res.data, [], "an unshared phone was returned");
  }

  // A sitter cannot create a parent profile; nobody writes another user's row or user_id.
  const sitterInsert = await a.sitter.client.from("parent_profiles").insert({ display_name: "Sam" }).select();
  assert.equal(sitterInsert.error?.code, "42501", "a sitter created a parent profile");
  assertPermissionDenied(
    await parent.from("parent_profiles").insert({ user_id: b.parent.id, display_name: "x" }).select(),
    "parent inserted a profile for another user",
  );
  assertDenied(
    await b.parent.client.from("parent_profiles").update({ phone: "hijacked" }).eq("user_id", a.parent.id).select(),
  );
  assertPermissionDenied(
    await parent.from("parent_profiles").delete().eq("user_id", a.parent.id).select(),
    "parent deleted their profile",
  );

  // Anonymous visitors read nothing and cannot call the RPC.
  const anonRead = await anon.from("parent_profiles").select("*");
  assert.ok(anonRead.error || anonRead.data.length === 0, "anon read parent_profiles");
  assertPermissionDenied(await phones(anon), "anon called household_parent_phones");

  assert.deepEqual(
    localSql(`
      select has_table_privilege('authenticated', 'public.parent_profiles', 'delete, truncate') as table_delete,
             has_column_privilege('authenticated', 'public.parent_profiles', 'user_id', 'insert, update') as user_id_write,
             has_column_privilege('authenticated', 'public.parent_profiles', 'phone', 'insert') as phone_insert,
             has_column_privilege('authenticated', 'public.parent_profiles', 'phone', 'update') as phone_update`),
    [{ table_delete: false, user_id_write: false, phone_insert: true, phone_update: true }],
  );
});

test("deleting an account that wrote or edited a day note keeps the note without their name", async () => {
  // The app has one parent per family space; a second parent is attached with the admin client
  // so the household outlives the deleted author (the `on delete set null` path).
  const parent = await signUp("parent-d");
  const coParent = await signUp("coparent-d");
  const h = await parent.client.rpc("create_household", {
    household_name: "Family D",
    acknowledged: true,
  });
  assert.ifError(h.error);
  createdHouseholdIds.push(h.data);
  assert.ifError(
    (
      await admin.from("household_members").insert({
        household_id: h.data,
        user_id: coParent.id,
        role: "parent",
        email: coParent.email,
        display_name: "Co-parent D",
      })
    ).error,
  );

  // The co-parent writes and then edits one note (author and editor), and edits the parent's note
  // (editor only).
  const note = (extra) =>
    Object.assign({ household_id: h.data, note_date: isoDate(0), category: "other" }, extra);
  const own = await coParent.client.from("day_notes").insert(note({ title: "Mine" })).select("*").single();
  assert.ifError(own.error);
  const ownEdited = await coParent.client
    .from("day_notes")
    .update({ detail: "Edited" })
    .eq("id", own.data.id)
    .select("*")
    .single();
  assert.ifError(ownEdited.error);
  assert.equal(ownEdited.data.created_by, coParent.id);
  assert.equal(ownEdited.data.updated_by, coParent.id);
  const theirs = await parent.client.from("day_notes").insert(note({ title: "Parent's" })).select("*").single();
  assert.ifError(theirs.error);
  const theirsEdited = await coParent.client
    .from("day_notes")
    .update({ detail: "Edited by co-parent" })
    .eq("id", theirs.data.id)
    .select("*")
    .single();
  assert.ifError(theirsEdited.error);
  assert.equal(theirsEdited.data.updated_by, coParent.id);

  const deleted = await admin.auth.admin.deleteUser(coParent.id);
  assert.ifError(deleted.error);

  const { data: notes, error } = await admin
    .from("day_notes")
    .select("id, title, detail, created_by, created_at, updated_by, updated_at")
    .eq("household_id", h.data);
  assert.ifError(error);
  const byId = Object.fromEntries(notes.map((n) => [n.id, n]));
  assert.equal(notes.length, 2, "both notes survive the account deletion");
  assert.equal(byId[own.data.id].created_by, null);
  assert.equal(byId[own.data.id].updated_by, null);
  assert.equal(byId[own.data.id].detail, "Edited");
  assert.equal(byId[own.data.id].updated_at, ownEdited.data.updated_at, "still marked Updated, same time");
  assert.equal(byId[own.data.id].created_at, own.data.created_at);
  assert.equal(byId[theirs.data.id].created_by, parent.id);
  assert.equal(byId[theirs.data.id].updated_by, null);
  assert.equal(byId[theirs.data.id].updated_at, theirsEdited.data.updated_at);

  // The remaining parent still cannot write authorship back.
  assertPermissionDenied(
    await parent.client.from("day_notes").update({ created_by: null }).eq("id", theirs.data.id).select(),
    "parent cleared created_by",
  );
});

test("caretaker can start a shift, check tasks, and write the handoff", async () => {
  const c = caretaker.client;
  const forgedEnd = await c
    .from("visits")
    .insert({ plan_id: planA.id, visit_date: isoDate(0), ended_at: new Date().toISOString() })
    .select();
  assert.ok(forgedEnd.error, "ended_at cannot be set when starting a shift");

  // A shift can only be started for yesterday, today, or tomorrow (database UTC date). The
  // refusal checks use ±3 days so they hold even if the date rolls over mid-suite.
  // Visit dates used on planA in this suite: 0 (caretaker), -1 (parent), +1 (refused after
  // removal), so no two can collide on unique (plan_id, visit_date).
  for (const offset of [-3, 3, 365]) {
    const outOfRange = await c
      .from("visits")
      .insert({ plan_id: planA.id, visit_date: isoDate(offset) })
      .select();
    assert.ok(outOfRange.error, `a shift ${offset} days away is refused`);
  }

  const visit = await c
    .from("visits")
    .insert({ plan_id: planA.id, visit_date: isoDate(0) })
    .select()
    .single();
  assert.ifError(visit.error);
  visitId = visit.data.id;
  assert.equal(visit.data.started_by, caretaker.id);
  assert.equal(visit.data.ended_at, null);

  const spoofed = await c
    .from("task_checks")
    .insert({ visit_id: visitId, task_id: taskIds[0], checked_by: parentA.id })
    .select();
  assert.ok(spoofed.error, "checked_by cannot be chosen by the client");
  assertPermissionDenied(
    await c
      .from("task_checks")
      .insert({ visit_id: visitId, task_id: taskIds[0], checked_at: "2000-01-01T00:00:00Z" })
      .select(),
    "checked_at cannot be chosen by the client",
  );

  assertPermissionDenied(
    await c.from("task_checks").insert({ visit_id: visitId, task_id: taskIds[0] }).select(),
    "task_checks are inserted only by complete_task",
  );
  assert.ifError((await completeTask(caretaker, householdA, visitId, taskIds[0])).error);
  const check = await c
    .from("task_checks")
    .select("checked_by")
    .eq("visit_id", visitId)
    .eq("task_id", taskIds[0])
    .single();
  assert.ifError(check.error);
  assert.equal(check.data.checked_by, caretaker.id);
  assertPermissionDenied(
    await c
      .from("task_checks")
      .upsert(
        { visit_id: visitId, task_id: taskIds[0], checked_at: "2000-01-01T00:00:00Z" },
        { onConflict: "visit_id,task_id" },
      )
      .select(),
    "an upsert cannot rewrite checked_at",
  );

  const uncheck = await c
    .from("task_checks")
    .delete()
    .eq("visit_id", visitId)
    .eq("task_id", taskIds[0])
    .select();
  assert.equal(uncheck.data?.length, 1, "caretaker can uncheck");
  const { count: earlyEvents } = await admin
    .from("shift_events")
    .select("*", { count: "exact", head: true })
    .eq("visit_id", visitId);
  assert.equal(earlyEvents, 0, "an uncheck before the shift ever ended is not logged");
  assert.ifError((await completeTask(caretaker, householdA, visitId, taskIds[0])).error);

  const handoff = await c
    .from("visits")
    .update({ handoff_note: "Great afternoon." })
    .eq("id", visitId)
    .select()
    .single();
  assert.ifError(handoff.error);
  assert.equal(handoff.data.handoff_by, caretaker.id);
  assert.ok(handoff.data.handoff_at);

  const rewrite = await c
    .from("visits")
    .update({ started_by: parentA.id })
    .eq("id", visitId)
    .select();
  assert.ok(rewrite.error, "only the handoff note is writable on a visit");
  const directEnd = await c
    .from("visits")
    .update({ ended_at: new Date().toISOString() })
    .eq("id", visitId)
    .select();
  assert.ok(directEnd.error, "ending a shift only goes through end_visit");

  const b = parentB.client;
  assertDenied(
    await b.from("task_checks").insert({ visit_id: visitId, task_id: taskIds[1] }).select(),
  );
  assertDenied(await b.from("task_checks").delete().eq("visit_id", visitId).select());
  assertDenied(
    await b.from("visits").update({ handoff_note: "Hacked" }).eq("id", visitId).select(),
  );
  const parentView = await parentA.client.from("task_checks").select("*").eq("visit_id", visitId);
  assert.equal(parentView.data.length, 1, "parent sees the caretaker's check");
});

test("a shift ends once, only by a member, and its checks are then frozen", async () => {
  assertRpcError(
    await parentB.client.rpc("end_visit", { target_visit_id: visitId }),
    "visit_not_found",
  );
  assertRpcError(
    await outsider.client.rpc("end_visit", { target_visit_id: visitId }),
    "visit_not_found",
  );
  assertRpcError(
    await caretaker.client.rpc("end_visit", { target_visit_id: randomUUID() }),
    "visit_not_found",
  );

  const ended = await caretaker.client.rpc("end_visit", { target_visit_id: visitId });
  assert.ifError(ended.error);
  assert.ok(ended.data, "end_visit returns the end time");
  assertRpcError(
    await parentA.client.rpc("end_visit", { target_visit_id: visitId }),
    "visit_already_ended",
  );

  const { data: visit } = await admin
    .from("visits")
    .select("ended_at, ended_by")
    .eq("id", visitId)
    .single();
  assert.ok(visit.ended_at);
  assert.equal(visit.ended_by, caretaker.id);
  // One timestamp for the visit's end, the 'ended' event, and the return value.
  const { data: endEvent } = await admin
    .from("shift_events")
    .select("created_at")
    .eq("visit_id", visitId)
    .eq("kind", "ended")
    .single();
  assert.deepEqual(
    [ended.data, endEvent.created_at].map(Date.parse),
    [Date.parse(visit.ended_at), Date.parse(visit.ended_at)],
    "end_visit's return value, visits.ended_at, and the event's created_at agree",
  );
  assert.deepEqual(
    localSql(`
      select (v.ended_at = e.created_at) as same
        from public.visits v join public.shift_events e on e.visit_id = v.id
       where v.id = '${uuid(visitId)}' and e.kind = 'ended'`),
    [{ same: true }],
    "visits.ended_at equals the 'ended' event's created_at to the microsecond",
  );

  const c = caretaker.client;
  assertDenied(
    await c.from("task_checks").insert({ visit_id: visitId, task_id: taskIds[1] }).select(),
    "cannot check after the shift ended",
  );
  assertDenied(
    await c.from("task_checks").delete().eq("visit_id", visitId).select(),
    "cannot uncheck after the shift ended",
  );
  const { count } = await admin
    .from("task_checks")
    .select("*", { count: "exact", head: true })
    .eq("visit_id", visitId);
  assert.equal(count, 1);

  const lateNote = await c
    .from("visits")
    .update({ handoff_note: "Added after the shift." })
    .eq("id", visitId)
    .select();
  assert.equal(lateNote.data?.length, 1, "handoff note stays writable after the shift");

  // A parent can start and end a shift too.
  const parentVisit = await parentA.client
    .from("visits")
    .insert({ plan_id: planA.id, visit_date: isoDate(-1) })
    .select()
    .single();
  assert.ifError(parentVisit.error);
  parentVisitId = parentVisit.data.id;
  assert.ifError(
    (await parentA.client.rpc("end_visit", { target_visit_id: parentVisitId })).error,
  );
});

test("any member can reopen an ended shift in the start window, and every end and reopen is logged", async () => {
  const reopen = (user, id) => user.client.rpc("reopen_visit", { target_visit_id: id });
  const events = (user) =>
    user.client
      .from("shift_events")
      .select("kind, actor_id, created_at")
      .eq("visit_id", visitId)
      .order("created_at")
      .order("id");

  // Not a member of the household (or no such shift): indistinguishable.
  assertRpcError(await reopen(parentB, visitId), "visit_not_found");
  assertRpcError(await reopen(outsider, visitId), "visit_not_found");
  assertRpcError(await reopen(parentA, randomUUID()), "visit_not_found");
  const stillEnded = await admin.from("visits").select("ended_at").eq("id", visitId).single();
  assert.ok(stillEnded.data.ended_at, "a refused reopen leaves the shift ended");

  // The caretaker can reopen (e.g. they ended it by mistake).
  assert.ifError((await reopen(caretaker, visitId)).error);
  const { data: reopened } = await admin
    .from("visits")
    .select("ended_at, ended_by, handoff_note")
    .eq("id", visitId)
    .single();
  assert.deepEqual(reopened, {
    ended_at: null,
    ended_by: null,
    handoff_note: "Added after the shift.",
  });
  assertRpcError(await reopen(parentA, visitId), "visit_not_ended");

  // Open again: the caretaker checks another task (a backfill), then ends the shift again.
  const c = caretaker.client;
  assert.ifError((await completeTask(caretaker, householdA, visitId, taskIds[1])).error);
  assert.ifError((await c.rpc("end_visit", { target_visit_id: visitId })).error);
  assertDenied(
    await c.from("task_checks").delete().eq("visit_id", visitId).select(),
    "checks are frozen again after the second end",
  );

  // A parent can reopen too, and end it.
  assert.ifError((await reopen(parentA, visitId)).error);
  assert.ifError((await parentA.client.rpc("end_visit", { target_visit_id: visitId })).error);

  // History: every end and reopen, in order, with who did it. Both members read it.
  const expected = [
    ["ended", caretaker.id],
    ["reopened", caretaker.id],
    ["ended", caretaker.id],
    ["reopened", parentA.id],
    ["ended", parentA.id],
  ];
  for (const member of [parentA, caretaker]) {
    const { data, error } = await events(member);
    assert.ifError(error);
    assert.deepEqual(
      data.map((e) => [e.kind, e.actor_id]),
      expected,
      "shift events are recorded in order with their actors",
    );
  }
  const { data: current } = await admin
    .from("visits")
    .select("ended_by")
    .eq("id", visitId)
    .single();
  assert.equal(current.ended_by, parentA.id, "visits keeps the latest end as current state");

  // Backfill: "Added after reopen" = the shift has a 'reopened' event and the check's
  // checked_at is later than the first 'ended' event.
  const { data: history } = await events(parentA);
  const firstEnd = Date.parse(history.find((e) => e.kind === "ended").created_at);
  const wasReopened = history.some((e) => e.kind === "reopened");
  const { data: checks } = await parentA.client
    .from("task_checks")
    .select("task_id, checked_at")
    .eq("visit_id", visitId);
  const afterReopen = Object.fromEntries(
    checks.map((row) => [row.task_id, wasReopened && Date.parse(row.checked_at) > firstEnd]),
  );
  assert.deepEqual(afterReopen, { [taskIds[0]]: false, [taskIds[1]]: true });

  // Other households and signed-in strangers see no events.
  for (const stranger of [parentB, outsider]) {
    const { data, error } = await events(stranger);
    assert.ifError(error);
    assert.deepEqual(data, [], "non-members read no shift events");
  }

  // Nobody writes shift_events directly; only end_visit/reopen_visit do.
  for (const member of [parentA, caretaker]) {
    const s = member.client.from("shift_events");
    assertPermissionDenied(
      await s.insert({ visit_id: visitId, kind: "reopened", actor_id: member.id }).select(),
      "direct insert into shift_events",
    );
    assertPermissionDenied(
      await s.update({ kind: "ended" }).eq("visit_id", visitId).select(),
      "direct update of shift_events",
    );
    assertPermissionDenied(
      await s.delete().eq("visit_id", visitId).select(),
      "direct delete from shift_events",
    );
  }
  const { count: eventCount } = await admin
    .from("shift_events")
    .select("*", { count: "exact", head: true })
    .eq("visit_id", visitId);
  assert.equal(eventCount, expected.length, "refused writes left the history unchanged");

  // A shift outside the start window (database UTC date ±1) cannot be reopened, so old days
  // cannot be backfilled. Clients cannot create such a visit, so the local SQL helper does.
  [{ id: oldVisitId }] = localSql(`
    insert into public.visits (plan_id, visit_date, ended_at)
    values ('${uuid(planA.id)}', '${isoDate(-5)}', now())
    returning id::text as id`);
  uuid(oldVisitId);
  assertRpcError(await reopen(parentA, oldVisitId), "visit_too_old");
  assertRpcError(await reopen(caretaker, oldVisitId), "visit_too_old");
  const { data: old } = await admin.from("visits").select("ended_at").eq("id", oldVisitId).single();
  assert.ok(old.ended_at, "a too-old shift stays ended");
});

test("unchecking an original-shift task after a reopen is logged; later checks are not", async () => {
  const fam = await newFamily("uncheck", 5);
  const t = fam.taskIds;
  const s = fam.sitter.client;
  const p = fam.parent.client;
  const visit = await s.from("visits").insert({ plan_id: fam.planId }).select().single();
  assert.ifError(visit.error);
  const id = visit.data.id;
  for (const task of t.slice(0, 4)) {
    assert.ifError((await completeTask(fam.sitter, fam.householdId, id, task)).error);
  }
  assert.ifError((await s.rpc("end_visit", { target_visit_id: id })).error);
  assert.ifError((await p.rpc("reopen_visit", { target_visit_id: id })).error);
  assert.ifError((await completeTask(fam.sitter, fam.householdId, id, t[4])).error);

  const uncheck = (user, task) =>
    user.client.from("task_checks").delete().eq("visit_id", id).eq("task_id", task).select();
  assert.equal((await uncheck(fam.sitter, t[0])).data?.length, 1, "sitter unchecks an original check");
  assert.equal((await uncheck(fam.parent, t[1])).data?.length, 1, "parent unchecks an original check");
  assert.equal((await uncheck(fam.sitter, t[4])).data?.length, 1, "sitter unchecks a post-reopen check");

  // Members cannot delete a task at all; archiving one keeps its original-shift check and
  // logs no uncheck.
  assertPermissionDenied(await p.from("tasks").delete().eq("id", t[2]).select(), "parent deletes a task");
  const archived = await p
    .from("tasks")
    .update({ archived_at: new Date().toISOString() })
    .eq("id", t[2])
    .select();
  assert.ifError(archived.error);
  assert.equal(archived.data.length, 1);
  const { count: t2Checks } = await admin
    .from("task_checks")
    .select("*", { count: "exact", head: true })
    .eq("visit_id", id)
    .eq("task_id", t[2]);
  assert.equal(t2Checks, 1, "archiving a task keeps its check");

  const history = (user) =>
    user.client
      .from("shift_events")
      .select("kind, actor_id, task_id")
      .eq("visit_id", id)
      .order("created_at")
      .order("id");
  const expected = [
    { kind: "ended", actor_id: fam.sitter.id, task_id: null },
    { kind: "reopened", actor_id: fam.parent.id, task_id: null },
    { kind: "unchecked", actor_id: fam.sitter.id, task_id: t[0] },
    { kind: "unchecked", actor_id: fam.parent.id, task_id: t[1] },
  ];
  for (const member of [fam.parent, fam.sitter]) {
    const { data, error } = await history(member);
    assert.ifError(error);
    assert.deepEqual(data, expected, "only original-shift unchecks are logged, with task and actor");
  }

  // An archived task's 'unchecked' event keeps its task.
  assert.ifError(
    (await p.from("tasks").update({ archived_at: new Date().toISOString() }).eq("id", t[0])).error,
  );
  const { data: afterArchive } = await history(fam.parent);
  assert.deepEqual(afterArchive, expected, "archiving a task leaves its history untouched");

  // The service role (no signed-in member) removing an original check after the reopen is not
  // a member's uncheck and logs nothing.
  const serviceDelete = await admin
    .from("task_checks")
    .delete()
    .eq("visit_id", id)
    .eq("task_id", t[3])
    .select();
  assert.ifError(serviceDelete.error);
  assert.equal(serviceDelete.data.length, 1);
  assert.equal(await countEvents((q) => q.eq("visit_id", id)), expected.length, "service delete logged nothing");

  // A plan with shifts cannot be deleted (its shifts' checks and history would go with it).
  assertDenied(await p.from("plans").delete().eq("id", fam.planId).select(), "delete plan with shifts");
  const { count: planCount } = await admin
    .from("plans")
    .select("*", { count: "exact", head: true })
    .eq("id", fam.planId);
  assert.equal(planCount, 1, "the plan survived");
  assert.equal(await countEvents((q) => q.eq("visit_id", id)), expected.length);

  // A plan with no shifts yet can still be deleted (its tasks go with it).
  const fresh = await newFamily("fresh-plan", 2);
  const deletedPlan = await fresh.parent.client.from("plans").delete().eq("id", fresh.planId).select();
  assert.ifError(deletedPlan.error);
  assert.equal(deletedPlan.data.length, 1);
  const { count: freshTasks } = await admin
    .from("tasks")
    .select("*", { count: "exact", head: true })
    .in("id", fresh.taskIds);
  assert.equal(freshTasks, 0);
});

test("re-checking a task after a reopen and unchecking it after a second reopen logs nothing", async () => {
  const fam = await newFamily("recheck", 1);
  const [x] = fam.taskIds;
  const s = fam.sitter.client;
  const visit = await s.from("visits").insert({ plan_id: fam.planId }).select().single();
  assert.ifError(visit.error);
  const id = visit.data.id;
  const rpc = (name) => s.rpc(name, { target_visit_id: id });
  assert.ifError((await rpc("end_visit")).error);
  assert.ifError((await rpc("reopen_visit")).error);
  assert.ifError((await completeTask(fam.sitter, fam.householdId, id, x)).error);
  assert.ifError((await rpc("end_visit")).error);
  assert.ifError((await rpc("reopen_visit")).error);
  const unchecked = await s.from("task_checks").delete().eq("visit_id", id).eq("task_id", x).select();
  assert.equal(unchecked.data?.length, 1);
  const { data } = await s.from("shift_events").select("kind").eq("visit_id", id).order("created_at");
  assert.deepEqual(
    data.map((e) => e.kind),
    ["ended", "reopened", "ended", "reopened"],
    "a check made after the first end is not an original-shift check",
  );
});

test("a parent archives a task: its past checks and history stay, and it cannot be checked again", async () => {
  const fam = await newFamily("archive", 2);
  const [t0, t1] = fam.taskIds;
  const s = fam.sitter.client;
  const p = fam.parent.client;
  const visit = await s.from("visits").insert({ plan_id: fam.planId }).select().single();
  assert.ifError(visit.error);
  const id = visit.data.id;
  assert.ifError((await completeTask(fam.sitter, fam.householdId, id, t0)).error);
  assert.ifError((await s.rpc("end_visit", { target_visit_id: id })).error);

  // A caretaker cannot archive (or delete) a task.
  assertDenied(
    await s.from("tasks").update({ archived_at: new Date().toISOString() }).eq("id", t0).select(),
    "caretaker archives a task",
  );
  assertPermissionDenied(await s.from("tasks").delete().eq("id", t0).select(), "caretaker deletes a task");
  const { data: stillActive } = await admin.from("tasks").select("archived_at").eq("id", t0).single();
  assert.equal(stillActive.archived_at, null, "caretaker's archive was refused");

  const archived = await p
    .from("tasks")
    .update({ archived_at: new Date().toISOString() })
    .eq("id", t0)
    .select();
  assert.ifError(archived.error);
  assert.equal(archived.data.length, 1);
  assert.ok(archived.data[0].archived_at);

  // The past check and the shift's history remain, and members still read the archived task.
  for (const member of [fam.parent, fam.sitter]) {
    const checks = await member.client.from("task_checks").select("task_id").eq("visit_id", id);
    assert.deepEqual(checks.data, [{ task_id: t0 }], "the past check remains");
    const events = await member.client.from("shift_events").select("kind").eq("visit_id", id);
    assert.deepEqual(events.data, [{ kind: "ended" }], "the shift's history remains");
    const task = await member.client.from("tasks").select("id, archived_at").eq("id", t0);
    assert.equal(task.data?.length, 1, "members still read the archived task");
    const schedule = await member.client
      .from("tasks")
      .select("id")
      .eq("plan_id", fam.planId)
      .is("archived_at", null);
    assert.deepEqual(schedule.data, [{ id: t1 }], "the schedule shows only active tasks");
  }

  // After a reopen, the archived task cannot be checked; an active task can.
  assert.ifError((await s.rpc("reopen_visit", { target_visit_id: id })).error);
  assert.ifError((await s.from("task_checks").delete().eq("visit_id", id).eq("task_id", t0)).error);
  assertPermissionDenied(
    await s.from("task_checks").insert({ visit_id: id, task_id: t0 }).select(),
    "direct check on an archived task",
  );
  assertRpcError(await completeTask(fam.sitter, fam.householdId, id, t0), "task_archived");
  assertRpcError(
    await p.rpc("complete_task", { target_visit_id: id, target_task_id: t0 }),
    "task_archived",
  );
  const active = await completeTask(fam.sitter, fam.householdId, id, t1);
  assert.ifError(active.error);
  assert.ok(active.data, "the proof message id");

  // Archived tasks are frozen: a parent cannot relabel one (past shifts keep their wording) or
  // un-archive it (re-create the task instead). Active tasks stay editable.
  const before = (await admin.from("tasks").select("*").eq("id", t0).single()).data;
  assertDenied(await p.from("tasks").update({ title: "Renamed" }).eq("id", t0).select(), "relabel");
  assertDenied(await p.from("tasks").update({ archived_at: null }).eq("id", t0).select(), "un-archive");
  assertDenied(
    await p.from("tasks").update({ archived_at: new Date().toISOString() }).eq("id", t0).select(),
    "re-archive (moves archived_at)",
  );
  const after = (await admin.from("tasks").select("*").eq("id", t0).single()).data;
  assert.deepEqual(after, before, "the archived task is unchanged");
  const renamed = await p.from("tasks").update({ title: "Renamed" }).eq("id", t1).select();
  assert.equal(renamed.data?.length, 1, "an active task is still editable");
  // archived_at is stamped by the database, not back-dated by the client.
  const { data: stamped } = await admin.from("tasks").select("archived_at").eq("id", t0).single();
  assert.ok(Date.parse(stamped.archived_at) > Date.now() - 10 * 60_000, "archived_at is the server's time");
  const backdated = await p.from("tasks").insert({ plan_id: fam.planId, title: "Old", archived_at: "2000-01-01T00:00:00Z" }).select().single();
  assert.ifError(backdated.error);
  assert.ok(Date.parse(backdated.data.archived_at) > Date.now() - 10 * 60_000, "a client cannot back-date archived_at");
  const serviceUnarchive = await admin.from("tasks").update({ archived_at: null }).eq("id", t0).select();
  assert.match(serviceUnarchive.error?.message ?? "", /task_archived/, "nobody un-archives, not even the service role");

  // Even the service role cannot delete a task that still has checks: the foreign key no longer
  // cascades, so history cannot be erased by deleting a task.
  const serviceDelete = await admin.from("tasks").delete().eq("id", t1).select();
  assert.equal(serviceDelete.error?.code, "23503", "a checked task cannot be deleted");
  const { count } = await admin
    .from("task_checks")
    .select("*", { count: "exact", head: true })
    .eq("visit_id", id);
  assert.equal(count, 1);
});

test("an uncheck that races end_visit is refused once the shift has ended", async (t) => {
  if (!psqlAvailable()) {
    t.skip("psql is not on PATH; this two-session test needs a direct database connection");
    return;
  }
  const fam = await newFamily("race", 1);
  const [task] = fam.taskIds;
  const s = fam.sitter.client;
  const visit = await s.from("visits").insert({ plan_id: fam.planId }).select().single();
  assert.ifError(visit.error);
  const id = visit.data.id;
  assert.ifError((await completeTask(fam.sitter, fam.householdId, id, task)).error);

  // Session 1 (psql, as the parent): end the shift and hold the transaction open.
  const marker = `race-${randomUUID()}`;
  const claims = JSON.stringify({ sub: uuid(fam.parent.id), role: "authenticated" });
  const session = spawnPsql(`
    begin;
    set local role authenticated;
    select set_config('request.jwt.claims', '${claims}', true);
    select public.end_visit('${uuid(id)}');
    select pg_sleep(4) /* ${marker} */;
    commit;`);
  // Wait until session 1 has ended the shift (it is now sleeping, holding the visit's lock).
  await waitFor(() =>
    psqlQuery(`select count(*) from pg_stat_activity where state = 'active' and query like '%${marker}%' and query not like '%pg_stat_activity%'`) === "1",
  );

  // Session 2 (the sitter, through the API): the delete policy still sees the shift open, so
  // the uncheck waits on the visit's lock and, once the end commits, is refused.
  const raced = await s.from("task_checks").delete().eq("visit_id", id).eq("task_id", task).select();
  assert.equal(await session, 0, "session 1 committed");
  assert.ok(raced.error, "the racing uncheck is refused");
  assert.match(raced.error.message, /visit_ended/);
  const { count } = await admin
    .from("task_checks")
    .select("*", { count: "exact", head: true })
    .eq("visit_id", id);
  assert.equal(count, 1, "the check survived on the ended shift");
  const { data: ended } = await admin.from("visits").select("ended_at").eq("id", id).single();
  assert.ok(ended.ended_at);
});

test("a check-off that races end_visit is refused once the shift has ended (photo or not)", async (t) => {
  if (!psqlAvailable()) {
    t.skip("psql is not on PATH; this two-session test needs a direct database connection");
    return;
  }
  const fam = await newFamily("checkrace", 2);
  const s = fam.sitter.client;
  const visit = await s.from("visits").insert({ plan_id: fam.planId }).select().single();
  assert.ifError(visit.error);
  const id = visit.data.id;
  const path = `${fam.householdId}/${id}/${randomUUID()}.jpg`;
  assert.ifError(
    (await s.storage.from("photos").upload(path, TINY_JPEG, { contentType: "image/jpeg" })).error,
  );

  // Every path that creates a task check: a sitter with a photo, a parent without one, and a
  // raw insert as a signed-in user (psql as the table owner with the sitter's claims: no RPC
  // lock, so only the task_checks_lock_visit trigger stands in the way).
  const refusedWith = (code) => (result) => assertRpcError(result, code);
  const attempts = [
    ["sitter with a photo", fam.parent, () =>
      s.rpc("complete_task", { target_visit_id: id, target_task_id: fam.taskIds[0], proof_photo_path: path }),
      refusedWith("visit_ended")],
    ["parent without a photo", fam.sitter, () =>
      fam.parent.client.rpc("complete_task", { target_visit_id: id, target_task_id: fam.taskIds[1] }),
      refusedWith("visit_ended")],
    ["raw insert (trigger only)", fam.parent, () =>
      spawnPsql(`
        begin;
        select set_config('request.jwt.claims', '${JSON.stringify({ sub: uuid(fam.sitter.id), role: "authenticated" })}', true);
        insert into public.task_checks (visit_id, task_id, checked_by)
        values ('${uuid(id)}', '${uuid(fam.taskIds[0])}', '${uuid(fam.sitter.id)}');
        commit;`, { captureStderr: true }),
      ({ code, stderr }) => {
        assert.notEqual(code, 0, "the raw insert failed");
        assert.match(stderr, /visit_ended/, `the raw insert failed with visit_ended: ${stderr}`);
      }],
  ];
  for (const [label, ender, attempt, expectRefused] of attempts) {
    // Session 1 (psql): another member ends the shift and holds the transaction open.
    const marker = `checkrace-${randomUUID()}`;
    const claims = JSON.stringify({ sub: uuid(ender.id), role: "authenticated" });
    const session = spawnPsql(`
      begin;
      set local role authenticated;
      select set_config('request.jwt.claims', '${claims}', true);
      select public.end_visit('${uuid(id)}');
      select pg_sleep(4) /* ${marker} */;
      commit;`);
    await waitFor(() =>
      psqlQuery(`select count(*) from pg_stat_activity where state = 'active' and query like '%${marker}%' and query not like '%pg_stat_activity%'`) === "1",
    );
    // Session 2 (through the API): the RPC waits on the visit's share lock, then sees the end.
    const raced = await attempt();
    assert.equal(await session, 0, `${label}: session 1 committed`);
    expectRefused(raced);
    const { count } = await admin
      .from("task_checks")
      .select("*", { count: "exact", head: true })
      .eq("visit_id", id);
    assert.equal(count, 0, `${label}: no check landed on the ended shift`);
    assert.ifError((await s.rpc("reopen_visit", { target_visit_id: id })).error);
  }
  const { count: proofs } = await admin
    .from("messages")
    .select("*", { count: "exact", head: true })
    .eq("visit_id", id);
  assert.equal(proofs, 0, "no proof message landed either");
});

test("parents may check off without a photo; caretakers must send one", async () => {
  const fam = await newFamily("nophoto", 2);
  const visit = await fam.sitter.client.from("visits").insert({ plan_id: fam.planId }).select().single();
  assert.ifError(visit.error);
  const id = visit.data.id;
  assert.ifError(
    (await fam.parent.client
      .from("tasks")
      .update({ time_of_day: "15:00", detail: "Apple slices", location: "Kitchen" })
      .eq("id", fam.taskIds[0])).error,
  );
  assertRpcError(
    await fam.sitter.client.rpc("complete_task", { target_visit_id: id, target_task_id: fam.taskIds[0] }),
    "photo_required",
  );
  const done = await fam.parent.client.rpc("complete_task", {
    target_visit_id: id,
    target_task_id: fam.taskIds[0],
  });
  assert.ifError(done.error);
  assert.equal(done.data, null, "no proof message without a photo");
  const { data: check } = await fam.sitter.client
    .from("task_checks")
    .select("checked_by")
    .eq("visit_id", id)
    .eq("task_id", fam.taskIds[0])
    .single();
  assert.equal(check.checked_by, fam.parent.id, "shown as done by the parent");

  // The check keeps a snapshot of the task as it was; later edits do not rewrite past shifts.
  assert.ifError(
    (await fam.parent.client
      .from("tasks")
      .update({ title: "Renamed", time_of_day: "16:30", detail: "Crackers", location: "Garden" })
      .eq("id", fam.taskIds[0])).error,
  );
  const { data: snap } = await fam.sitter.client
    .from("task_checks")
    .select("task_title, task_time_of_day, task_detail, task_location")
    .eq("visit_id", id)
    .eq("task_id", fam.taskIds[0])
    .single();
  assert.deepEqual(snap, {
    task_title: "Task 0",
    task_time_of_day: "15:00:00",
    task_detail: "Apple slices",
    task_location: "Kitchen",
  });
  // Nobody writes the snapshot directly (no INSERT or UPDATE privilege on task_checks).
  assertPermissionDenied(
    await fam.parent.client.from("task_checks").update({ task_title: "Forged" }).eq("visit_id", id).select(),
    "snapshot is not client-writable",
  );
  const { count } = await admin.from("messages").select("*", { count: "exact", head: true }).eq("visit_id", id);
  assert.equal(count, 0);
  assertRpcError(
    await fam.parent.client.rpc("complete_task", { target_visit_id: id, target_task_id: fam.taskIds[0] }),
    "task_already_done",
  );
  // A parent with a photo still writes a proof.
  const withPhoto = await completeTask(fam.parent, fam.householdId, id, fam.taskIds[1]);
  assert.ifError(withPhoto.error);
  assert.ok(withPhoto.data);
});

test("a shift dated outside yesterday..tomorrow (UTC) is read-only, under any session time zone", async () => {
  const fam = await newFamily("window", 2);
  const [t0, t1] = fam.taskIds;
  const visitOn = {};
  // Clients cannot start these shifts, so the local SQL helper does: open shifts 2 days before
  // and after the database's UTC date, and an open shift 3 days old, each with one check on it
  // (so the refused unchecks below have a row to refuse).
  for (const offset of [-3, -2, 2]) {
    [{ id: visitOn[offset] }] = localSql(`
      insert into public.visits (plan_id, visit_date, started_by)
      values ('${uuid(fam.planId)}', '${isoDate(offset)}', '${uuid(fam.sitter.id)}')
      returning id::text as id`);
    uuid(visitOn[offset]);
  }
  localSql(`
    insert into public.task_checks (visit_id, task_id, checked_by)
    select v.id, '${uuid(t0)}', '${uuid(fam.sitter.id)}'
      from unnest(array['${uuid(visitOn[-3])}', '${uuid(visitOn[-2])}', '${uuid(visitOn[2])}']::uuid[]) as v(id)
    returning task_id::text as task_id`);
  for (const offset of [-1, 1]) {
    const v = await fam.sitter.client
      .from("visits")
      .insert({ plan_id: fam.planId, visit_date: isoDate(offset) })
      .select()
      .single();
    assert.ifError(v.error);
    visitOn[offset] = v.data.id;
  }

  // The window is the database's UTC date, whatever session time zone the client asks for.
  // The time-zone clients send PostgREST's `Prefer: timezone=...` header on every request.
  const members = [
    ["default time zone", fam.sitter],
    ["Etc/GMT-14 (UTC+14)", await inTimeZone(fam.sitter, "Etc/GMT-14")],
    ["Etc/GMT+12 (UTC-12)", await inTimeZone(fam.sitter, "Etc/GMT+12")],
  ];
  // Out of the window the RPC refuses before it looks for a photo (uploads are refused there
  // too); in the window a check goes through complete_task with an uploaded photo.
  const checkOld = (user, offset, task) =>
    user.client.rpc("complete_task", { target_visit_id: visitOn[offset], target_task_id: task });
  const check = (user, offset, task) => completeTask(user, fam.householdId, visitOn[offset], task);
  const uncheck = (user, offset) =>
    user.client.from("task_checks").delete().eq("visit_id", visitOn[offset]).select();
  const rpc = (user, name, offset) => user.client.rpc(name, { target_visit_id: visitOn[offset] });

  for (const [label, user] of members) {
    // Out of the window: no check, no uncheck, no handoff note, even though nobody ended it.
    for (const offset of [-3, -2, 2]) {
      assertRpcError(await checkOld(user, offset, t1), "visit_too_old");
      assertDenied(await uncheck(user, offset), `${label}: uncheck ${offset} days away`);
      assertDenied(
        await user.client
          .from("visits")
          .update({ handoff_note: "Late" })
          .eq("id", visitOn[offset])
          .select(),
        `${label}: handoff note ${offset} days away`,
      );
    }
    // In the window: check and uncheck work.
    for (const offset of [-1, 1]) {
      const checked = await check(user, offset, t0);
      assert.ifError(checked.error, `${label}: check ${offset} days away`);
      assert.equal((await uncheck(user, offset)).data?.length, 1, `${label}: uncheck ${offset}`);
    }
  }
  const { data: oldChecks } = await admin
    .from("task_checks")
    .select("task_id")
    .in("visit_id", [visitOn[-3], visitOn[-2], visitOn[2]]);
  assert.deepEqual(
    oldChecks,
    [{ task_id: t0 }, { task_id: t0 }, { task_id: t0 }],
    "every out-of-window shift's check survived the refusals",
  );

  // A shift nobody ended can still be ended for the record, in or out of the window...
  for (const offset of [-3, -2, 2, -1, 1]) {
    assert.ifError((await rpc(fam.sitter, "end_visit", offset)).error, `end ${offset}`);
  }
  // ...but only yesterday, today, or tomorrow can be reopened, under every time zone.
  for (const [label, user] of members) {
    for (const offset of [-3, -2, 2]) {
      assertRpcError(await rpc(user, "reopen_visit", offset), "visit_too_old");
    }
    for (const offset of [-1, 1]) {
      assert.ifError((await rpc(user, "reopen_visit", offset)).error, `${label}: reopen ${offset}`);
      assert.ifError((await rpc(user, "end_visit", offset)).error, `${label}: end ${offset}`);
    }
  }
  for (const [label, user] of members.slice(1)) {
    assert.ok(user.applied() > 0, `${label}: PostgREST did not confirm the Prefer: timezone header`);
  }
});

test("after shifts exist, parent B still sees nothing of household A", async () => {
  // Every household A id must exist first: an undefined id would match any row lacking that
  // column (undefined === undefined) and report a false leak instead of the real cause.
  for (const [name, id] of Object.entries({ householdA, visitId, parentVisitId, oldVisitId })) {
    assert.ok(id, `${name} was not created by an earlier test`);
  }
  assert.ok(planA?.id, "planA was not created by an earlier test");
  assert.ok(taskIds?.length, "taskIds were not created by an earlier test");
  const b = parentB.client;
  for (const table of tables) {
    const { data, error } = await b.from(table).select("*");
    assert.ifError(error);
    const leaked = data.filter(
      (row) =>
        [row.household_id, row.id].includes(householdA) ||
        row.plan_id === planA.id ||
        [visitId, parentVisitId, oldVisitId].includes(row.visit_id) ||
        taskIds.includes(row.task_id),
    );
    assert.deepEqual(leaked, [], `parent B sees household A rows in ${table}`);
  }
});

test("anonymous visitors can read nothing and call no RPC", async () => {
  for (const table of tables) {
    const { data, error } = await anon.from(table).select("*");
    assert.ok(error || data.length === 0, `anon read ${table}`);
  }
  for (const [name, args] of rpcs) {
    assertPermissionDenied(await anon.rpc(name, args), `anon called ${name}`);
  }
  assertDenied(
    await anon.from("care_items").insert({ household_id: householdA, category: "where", title: "x" }).select(),
  );
  assertDenied(await anon.from("contacts").insert({ household_id: householdA, name: "x" }).select());
});

test("parent can remove a caretaker, who then loses access", async () => {
  const removed = await parentA.client
    .from("household_members")
    .delete()
    .eq("household_id", householdA)
    .eq("user_id", caretaker.id)
    .select();
  assert.equal(removed.data?.length, 1);

  for (const table of [
    "households",
    "plans",
    "tasks",
    "care_items",
    "contacts",
    "visits",
    "task_checks",
    "shift_events",
  ]) {
    const { data } = await caretaker.client.from(table).select("*");
    assert.deepEqual(data, [], `removed caretaker still reads ${table}`);
  }
  assertDenied(
    await caretaker.client
      .from("visits")
      .update({ handoff_note: "Still here?" })
      .eq("id", visitId)
      .select(),
  );
  assertDenied(
    await caretaker.client.from("visits").insert({ plan_id: planA.id, visit_date: isoDate(1) }).select(),
  );
  for (const rpc of ["end_visit", "reopen_visit"]) {
    assertRpcError(
      await caretaker.client.rpc(rpc, { target_visit_id: visitId }),
      "visit_not_found",
    );
  }
});

test("delete_my_account removes the sole parent's household data and account", async () => {
  // Leave an open, reopened shift with an original-shift check in household A: the cascade
  // must neither fail on that check nor log it as an uncheck.
  const a = parentA.client;
  const open = await a
    .from("visits")
    .insert({ plan_id: planA.id, visit_date: isoDate(1) })
    .select()
    .single();
  assert.ifError(open.error);
  assert.ifError(
    (await a.rpc("complete_task", { target_visit_id: open.data.id, target_task_id: taskIds[0] }))
      .error,
  );
  assert.ifError((await a.rpc("end_visit", { target_visit_id: open.data.id })).error);
  assert.ifError((await a.rpc("reopen_visit", { target_visit_id: open.data.id })).error);
  const householdVisits = [visitId, parentVisitId, oldVisitId, open.data.id];
  const before = await countEvents();
  const own = await countEvents((q) => q.in("visit_id", householdVisits));
  assert.ok(own > 0);

  // The app's flow (js/auth.js): photos first, since Storage objects do not cascade.
  assertRpcError(await a.rpc("delete_my_account"), "photos_remaining");
  const photos = await a.rpc("remove_all_photos");
  assert.ifError(photos.error);
  assert.ok(photos.data.length > 0);
  assert.ifError((await a.storage.from("photos").remove(photos.data)).error);
  const result = await a.rpc("delete_my_account");
  assert.ifError(result.error);
  assert.equal(
    await countEvents(),
    before - own,
    "the cascade removed household A's history and logged nothing new",
  );

  for (const [table, column, value] of [
    ["households", "id", householdA],
    ["household_members", "household_id", householdA],
    ["invites", "household_id", householdA],
    ["care_items", "household_id", householdA],
    ["contacts", "household_id", householdA],
    ["plans", "household_id", householdA],
    ["tasks", "plan_id", planA.id],
    ["visits", "plan_id", planA.id],
    ["task_checks", "visit_id", visitId],
    ["shift_events", "visit_id", visitId],
  ]) {
    const { count } = await admin
      .from(table)
      .select("*", { count: "exact", head: true })
      .eq(column, value);
    assert.equal(count, 0, `${table} rows remain after account deletion`);
  }

  const { data } = await admin.auth.admin.getUserById(parentA.id);
  assert.equal(data.user, null, "auth user is deleted");

  for (const [table, column, value] of [
    ["households", "id", householdB],
    ["contacts", "household_id", householdB],
  ]) {
    const { count } = await admin
      .from(table)
      .select("*", { count: "exact", head: true })
      .eq(column, value);
    assert.equal(count, 1, `other households' ${table} are untouched`);
  }
});

test("a caretaker deleting their account keeps the family's history without their name", async () => {
  // Fresh family with a caretaker who checks a task, then deletes their account.
  const parent = await signUp("parent-c");
  const sitter = await signUp("sitter-c");
  const h = await parent.client.rpc("create_household", {
    household_name: "Family C",
    acknowledged: true,
  });
  assert.ifError(h.error);
  createdHouseholdIds.push(h.data);
  const token = await parent.client.rpc("create_invite", {
    target_household_id: h.data,
    invite_email: sitter.email,
  });
  assert.ifError((await sitter.client.rpc("accept_invite", { invite_token: token.data })).error);
  const plan = await parent.client
    .from("plans")
    .insert({ household_id: h.data, title: "Day" })
    .select()
    .single();
  const task = await parent.client
    .from("tasks")
    .insert({ plan_id: plan.data.id, title: "Nap" })
    .select()
    .single();
  const visit = await sitter.client.from("visits").insert({ plan_id: plan.data.id }).select().single();
  assert.ifError(visit.error);
  assert.ifError((await completeTask(sitter, h.data, visit.data.id, task.data.id)).error);
  assert.ifError((await sitter.client.rpc("end_visit", { target_visit_id: visit.data.id })).error);
  assert.ifError((await sitter.client.rpc("reopen_visit", { target_visit_id: visit.data.id })).error);
  assert.ifError((await parent.client.rpc("end_visit", { target_visit_id: visit.data.id })).error);

  assert.ifError((await sitter.client.rpc("delete_my_account")).error);

  const { data: checks } = await admin
    .from("task_checks")
    .select("checked_by")
    .eq("visit_id", visit.data.id);
  assert.deepEqual(checks, [{ checked_by: null }]);
  const { data: v } = await admin
    .from("visits")
    .select("started_by, ended_by")
    .eq("id", visit.data.id)
    .single();
  assert.deepEqual(v, { started_by: null, ended_by: parent.id });
  // The shift history keeps every row; the departed sitter's become "a former member".
  const { data: history } = await parent.client
    .from("shift_events")
    .select("kind, actor_id")
    .eq("visit_id", visit.data.id)
    .order("created_at")
    .order("id");
  assert.deepEqual(history, [
    { kind: "ended", actor_id: null },
    { kind: "reopened", actor_id: null },
    { kind: "ended", actor_id: parent.id },
  ]);
  const { count } = await admin
    .from("households")
    .select("*", { count: "exact", head: true })
    .eq("id", h.data);
  assert.equal(count, 1, "the family space survives a caretaker leaving");
});

// A fresh family space: a parent, a sitter who accepted an invite, the plan, and `taskCount`
// tasks (ids in position order).
async function newFamily(label, taskCount) {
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
  const plan = await parent.client
    .from("plans")
    .insert({ household_id: h.data, title: "Day" })
    .select()
    .single();
  assert.ifError(plan.error);
  const tasks = await parent.client
    .from("tasks")
    .insert(
      Array.from({ length: taskCount }, (_, i) => ({
        plan_id: plan.data.id,
        title: `Task ${i}`,
        position: i,
      })),
    )
    .select("id, position");
  assert.ifError(tasks.error);
  const taskIds = tasks.data.sort((x, y) => x.position - y.position).map((row) => row.id);
  return { parent, sitter, householdId: h.data, planId: plan.data.id, taskIds };
}

// The same signed-in user, but every request carries PostgREST's `Prefer: timezone=<tz>`, which
// sets the session time zone for that request's transaction. `applied()` counts responses where
// PostgREST confirmed it (`Preference-Applied`), so the test cannot pass vacuously if the header
// is ignored.
async function inTimeZone(user, tz) {
  const { data, error } = await user.client.auth.getSession();
  assert.ifError(error);
  const token = data.session.access_token;
  let applied = 0;
  const client = createClient(apiUrl, publicKey, {
    ...clientOptions,
    accessToken: async () => token,
    global: {
      fetch: async (input, init = {}) => {
        const headers = new Headers(init.headers);
        const prefer = headers.get("Prefer");
        headers.set("Prefer", prefer ? `${prefer}, timezone=${tz}` : `timezone=${tz}`);
        const response = await fetch(input, { ...init, headers });
        if ((response.headers.get("Preference-Applied") ?? "").includes(`timezone=${tz}`)) {
          applied += 1;
        }
        return response;
      },
    },
  });
  return { client, id: user.id, email: user.email, applied: () => applied };
}

// Number of shift_events rows (service role), optionally narrowed by `filter`.
async function countEvents(filter = (q) => q) {
  const { count, error } = await filter(
    admin.from("shift_events").select("*", { count: "exact", head: true }),
  );
  assert.ifError(error);
  return count;
}

// Two-session tests talk to the local database directly with psql (status.DB_URL is local-only,
// checked below), because one PostgREST request cannot hold a transaction open.
const dbUrl = status.DB_URL;
if (dbUrl && !["127.0.0.1", "localhost"].includes(new URL(dbUrl).hostname)) {
  throw new Error("Refusing to use a non-local database URL");
}

function psqlAvailable() {
  try {
    execFileSync("psql", ["--version"], { stdio: "ignore" });
    return Boolean(dbUrl);
  } catch {
    return false;
  }
}

function psqlQuery(sql) {
  return execFileSync("psql", [dbUrl, "-XAtq", "-v", "ON_ERROR_STOP=1", "-c", sql], {
    encoding: "utf8",
  }).trim();
}

// Runs a psql script (stdin) in one session; returns its exit code, unaligned stdout, and stderr.
function psqlScript(sql) {
  const r = spawnSync("psql", [dbUrl, "-XAtq", "-v", "ON_ERROR_STOP=1"], { input: sql, encoding: "utf8" });
  if (r.error) throw r.error;
  return { code: r.status, stdout: r.stdout.trim(), stderr: r.stderr };
}

// Runs `sql` in its own psql session; resolves to psql's exit code, or to { code, stderr } with
// captureStderr (so a test can assert which error psql printed).
function spawnPsql(sql, { captureStderr = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn("psql", [dbUrl, "-Xq", "-v", "ON_ERROR_STOP=1"], {
      stdio: ["pipe", "ignore", captureStderr ? "pipe" : "inherit"],
    });
    let stderr = "";
    if (captureStderr) child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve(captureStderr ? { code, stderr } : code));
    child.stdin.end(sql);
  });
}

async function waitFor(condition, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    assert.ok(Date.now() < deadline, "timed out waiting for the other session");
    await new Promise((r) => setTimeout(r, 50));
  }
}

// Catalog checks run as the local superuser through the Supabase CLI (`--local` only), so they
// see every table, including any a future migration adds without enabling RLS.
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

test("every relation in public has RLS (tables), invoker rights (views), and grants anon nothing", () => {
  // Views, materialized views, and foreign tables are included: they are reachable through the
  // API like tables, and materialized/foreign tables cannot have RLS at all.
  const rows = localSql(`
    select c.relname as name,
           c.relkind as kind,
           c.relrowsecurity as rls,
           exists (
             select 1 from pg_options_to_table(c.reloptions) o
              where o.option_name = 'security_invoker'
                and lower(o.option_value) in ('true', 'on', 'yes', '1')
           ) as security_invoker,
           (has_table_privilege('anon', c.oid, 'select, insert, update, delete, truncate, references, trigger')
             or has_any_column_privilege('anon', c.oid, 'select, insert, update, references')) as anon_any,
           (has_table_privilege('authenticated', c.oid, 'select, insert, update, delete, truncate, references, trigger')
             or has_any_column_privilege('authenticated', c.oid, 'select, insert, update, references')) as authenticated_any
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f')
     order by 1`);
  assert.deepEqual(
    rows
      .filter((r) => r.kind === "r" || r.kind === "p")
      .map((r) => r.name)
      .sort(),
    [...tables, ...internalTables].sort(),
    "the test's table list matches the schema",
  );
  for (const row of rows) {
    if (internalTables.includes(row.name)) {
      assert.equal(row.authenticated_any, false, `authenticated has privileges on internal public.${row.name}`);
    }
    assert.equal(row.anon_any, false, `anon has privileges on public.${row.name}`);
    if (row.kind === "r" || row.kind === "p") {
      assert.equal(row.rls, true, `RLS disabled on public.${row.name}`);
    }
    if (row.kind === "v") {
      assert.equal(row.security_invoker, true, `view public.${row.name} lacks security_invoker=true`);
    }
    if (row.kind === "m" || row.kind === "f") {
      assert.equal(
        row.authenticated_any,
        false,
        `public.${row.name} bypasses RLS but is granted to authenticated`,
      );
    }
  }

  // Clients cannot write the shift history at all, or choose when or by whom a task was checked.
  assert.deepEqual(
    localSql(`
      select has_table_privilege('authenticated', 'public.shift_events',
               'insert, update, delete, truncate') as shift_events_table_write,
             has_any_column_privilege('authenticated', 'public.shift_events',
               'insert, update') as shift_events_column_write,
             has_column_privilege('authenticated', 'public.task_checks', 'checked_at',
               'insert, update') as checked_at_write,
             has_column_privilege('authenticated', 'public.task_checks', 'checked_by',
               'insert, update') as checked_by_write,
             has_table_privilege('authenticated', 'public.task_checks', 'update')
               as task_checks_update,
             has_table_privilege('authenticated', 'public.appointments', 'update, truncate')
               as appointments_table_write,
             has_column_privilege('authenticated', 'public.appointments', 'plan_id', 'update')
               as appointments_plan_update,
             has_column_privilege('authenticated', 'public.appointments', 'household_id', 'update')
               as appointments_household_update`),
    [
      {
        shift_events_table_write: false,
        shift_events_column_write: false,
        checked_at_write: false,
        checked_by_write: false,
        task_checks_update: false,
        appointments_table_write: false,
        appointments_plan_update: false,
        appointments_household_update: false,
      },
    ],
    "authenticated has a write privilege it must not have",
  );

  const anonFunctions = localSql(`
    select p.proname
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and has_function_privilege('anon', p.oid, 'execute')`);
  assert.deepEqual(anonFunctions, [], "anon can execute a public function");

  // Objects created by later migrations must start closed: no schema-scoped default grant to
  // anon/authenticated in public...
  const defaults = localSql(`
    select count(*)::int as open_defaults
      from pg_default_acl d
      join pg_namespace n on n.oid = d.defaclnamespace
      cross join lateral aclexplode(d.defaclacl) a
     where n.nspname = 'public'
       and d.defaclrole = 'postgres'::regrole
       and a.grantee in ('anon'::regrole, 'authenticated'::regrole)`);
  assert.equal(defaults[0].open_defaults, 0, "default privileges still open new objects");

  // ...and a global (all-schema) default for postgres's functions that drops Postgres's
  // built-in EXECUTE for PUBLIC, which a schema-scoped revoke cannot remove.
  const globalFunctionDefaults = localSql(`
    select d.defaclacl::text as acl,
           exists (
             select 1 from aclexplode(d.defaclacl) a
              where a.privilege_type = 'EXECUTE'
                and a.grantee in (0, 'anon'::regrole, 'authenticated'::regrole)
           ) as open_execute
      from pg_default_acl d
     where d.defaclnamespace = 0
       and d.defaclobjtype = 'f'
       and d.defaclrole = 'postgres'::regrole`);
  assert.equal(globalFunctionDefaults.length, 1, "no global default ACL for postgres functions");
  assert.equal(
    globalFunctionDefaults[0].open_execute,
    false,
    `new functions are still executable by PUBLIC: ${globalFunctionDefaults[0].acl}`,
  );
});

test("authenticated can execute only the pinned public functions; Realtime publishes only the pinned tables", () => {
  // A new grant (e.g. on the security-definer trigger function resolve_schedule_requests) must be
  // a deliberate change to this list. log_original_uncheck and stamp_handoff are trigger
  // functions: Postgres refuses to run a trigger function outside a trigger.
  const executable = localSql(`
    select p.oid::regprocedure::text as fn
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and has_function_privilege('authenticated', p.oid, 'execute')`)
    .map((r) => r.fn)
    .sort();
  assert.deepEqual(
    executable,
    [
      "accept_invite(text)",
      // Granted by 20261206000000_carenest_child_photos.sql: the child-photos Storage policy
      // helpers and the account-deletion list (see child-photos.test.mjs). Its path parser,
      // child_photo_path_parts(text), is called only inside those security definer helpers and
      // stays ungranted.
      "can_delete_child_photo(text)",
      "can_delete_photo(text,text)",
      "can_delete_removed_photo(text)",
      "can_read_child_photo(text)",
      "can_read_photo(text)",
      "can_see_child_photo_for_delete(text)",
      "can_upload_child_photo(text)",
      "can_upload_photo(text)",
      "child_photos_to_delete()",
      "complete_task(uuid,uuid,text,text,text)",
      "create_household(text,boolean)",
      "create_invite(uuid,text)",
      "delete_my_account()",
      "end_visit(uuid)",
      // Granted by 20261210000000_carenest_photo_settings.sql: the photos bucket's restrictive
      // insert policy calls it ("Allow photos" off refuses sitters' uploads; photo-settings.test.mjs).
      // Its helper photos_allowed_for(uuid) runs only inside security definer code and stays ungranted.
      "family_allows_photo(text)",
      // Granted by 20261112000000_carenest_parent_profiles.sql: the only way members read a
      // parent's shared phone (security definer, is_member gate; see the "parent profiles" test).
      "household_parent_phones(uuid)",
      "household_sitter_profiles(uuid)",
      "is_member(uuid)",
      "is_parent(uuid)",
      "log_original_uncheck()",
      "photo_path_parts(text)",
      "remove_all_photos()",
      "remove_photo(uuid)",
      "reopen_visit(uuid)",
      "stamp_handoff()",
      "trigger_moment_now(uuid)",
    ],
    "the public functions authenticated can execute changed",
  );

  // Realtime INSERT/UPDATE events are RLS-filtered, but DELETE events are not (README), so the
  // publication is pinned too. sitter_profiles is private to its owner and stays out.
  const published = localSql(`
    select tablename
      from pg_publication_tables
     where pubname = 'supabase_realtime' and schemaname = 'public'`)
    .map((r) => r.tablename)
    .sort();
  assert.deepEqual(
    published,
    [
      "appointments",
      "care_items",
      "care_logs",
      "checklist_tasks",
      "children",
      "contacts",
      "day_notes",
      "households",
      "messages",
      "plans",
      "schedule_requests",
      "shift_events",
      "task_checks",
      "tasks",
      "visits",
    ],
    "the public tables in the supabase_realtime publication changed",
  );
  assert.ok(!published.includes("sitter_profiles"), "sitter_profiles is published to Realtime");
});

// SI-45 slice A. Each test builds its own family, so these run in any order and leave the shared
// families above alone. familyWithChild returns the parent, the household, and its first child.
async function familyWithChild(label) {
  const parent = await signUp(`${label}-parent-${randomUUID().slice(0, 6)}`);
  const created = await parent.client.rpc("create_household", {
    household_name: `Family ${label}`,
    acknowledged: true,
  });
  assert.ifError(created.error);
  createdHouseholdIds.push(created.data);
  const children = await childrenOf(created.data);
  assert.equal(children.length, 1, "a new family has one first child");
  return { parent, household: created.data, firstChild: children[0] };
}

async function addSitter(household, label) {
  const sitter = await signUp(`${label}-sitter-${randomUUID().slice(0, 6)}`);
  const joined = await admin
    .from("household_members")
    .insert({ household_id: household, user_id: sitter.id, role: "caretaker", email: sitter.email });
  assert.ifError(joined.error);
  return sitter;
}

// Service-role reads: what is really stored, whatever a client was told.
async function childrenOf(household) {
  const { data, error } = await admin
    .from("children")
    .select("*")
    .eq("household_id", household)
    .order("position")
    .order("created_at");
  assert.ifError(error);
  return data;
}

async function addChild(family, values) {
  const { data, error } = await family.parent.client
    .from("children")
    .insert({ household_id: family.household, ...values })
    .select()
    .single();
  assert.ifError(error);
  return data;
}

async function careItem(id) {
  const { data, error } = await admin.from("care_items").select("*").eq("id", id).single();
  assert.ifError(error);
  return data;
}

// Collects UPDATE events on one table into `seen`, as this client's own user.
function listenForUpdates(client, name, table, seen) {
  return new Promise((resolve, reject) => {
    const channel = client
      .channel(`${name}-${randomUUID().slice(0, 8)}`)
      .on("postgres_changes", { event: "UPDATE", schema: "public", table }, (payload) => seen.push(payload))
      .subscribe((state, err) => {
        if (state === "SUBSCRIBED") resolve(channel);
        if (state === "CHANNEL_ERROR" || state === "TIMED_OUT") reject(err ?? new Error(state));
      });
  });
}

// One Realtime poll goes out to every subscriber together, so once one listener has heard a write,
// this short wait is enough for anything sent to another listener to have arrived too.
function realtimeSettled() {
  return new Promise((resolve) => setTimeout(resolve, 500));
}

test("children: create_household makes one blank first child, and the seed's care info is on its children", async () => {
  const family = await familyWithChild("first");
  assert.equal(family.firstChild.name, "");
  assert.equal(family.firstChild.age_label, "");
  assert.equal(family.firstChild.stage_label, "");
  assert.equal(family.firstChild.pinned_note, "");
  assert.equal(family.firstChild.position, 0);

  // Slice C: create_household makes the child, not a trigger, so a household inserted directly
  // (only the service role can) starts with none.
  const direct = await admin
    .from("households")
    .insert({
      name: "Direct",
      child_name: "Ada",
      child_age_label: "Age 4",
      risk_acknowledged_at: new Date().toISOString(),
    })
    .select("id")
    .single();
  assert.ifError(direct.error);
  createdHouseholdIds.push(direct.data.id);
  assert.deepEqual(await childrenOf(direct.data.id), [], "no trigger creates a child any more");
  const [trigger] = localSql("select count(*) as n from pg_trigger where tgname = 'households_create_first_child'");
  assert.equal(Number(trigger.n), 0, "households_create_first_child is gone");

  // The seed names its children itself: Jack first, Kylie second.
  const [demo, kylie, ...others] = await childrenOf(DEMO_HOUSEHOLD_ID);
  assert.deepEqual([demo.name, demo.stage_label], ["Jack Thomas", "Preschooler"]);
  assert.deepEqual([kylie.name, kylie.pinned_note], ["Kylie Thomas", "Currently recovering from a cold"]);
  assert.equal(others.length, 0);
  const { data: items, error } = await admin
    .from("care_items")
    .select("category, child_id, title")
    .eq("household_id", DEMO_HOUSEHOLD_ID);
  assert.ifError(error);
  assert.ok(items.length, "the demo family has care items");
  const kylieTitles = ["Reading", "Rest"];
  for (const item of items) {
    const perChild = ["food", "preferences", "instructions"].includes(item.category);
    const owner = kylieTitles.includes(item.title) ? kylie.id : demo.id;
    assert.equal(item.child_id, perChild ? owner : null, `demo ${item.category} item ${item.title}`);
  }
});

test("children: members read; a parent adds, edits, reorders, and removes", async () => {
  const family = await familyWithChild("rw");
  const sitter = await addSitter(family.household, "rw");
  const added = await addChild(family, {
    name: "Bea",
    age_label: "Age 2",
    stage_label: "Preschooler",
    pinned_note: "Currently recovering from a cold",
    position: 1,
  });

  const read = await sitter.client.from("children").select("*").eq("household_id", family.household).order("position");
  assert.ifError(read.error);
  assert.deepEqual(read.data.map((c) => c.id), [family.firstChild.id, added.id]);
  assert.equal(read.data[1].pinned_note, "Currently recovering from a cold");
  const parentRead = await family.parent.client.from("children").select("id").eq("household_id", family.household);
  assert.equal(parentRead.data?.length, 2, "the parent reads the family's children too");

  const edited = await family.parent.client
    .from("children")
    .update({ name: "Beatrice", age_label: "Age 3", stage_label: "Toddler", pinned_note: "", position: 2 })
    .eq("id", added.id)
    .select()
    .single();
  assert.ifError(edited.error);
  assert.deepEqual(
    [edited.data.name, edited.data.age_label, edited.data.stage_label, edited.data.pinned_note, edited.data.position],
    ["Beatrice", "Age 3", "Toddler", "", 2],
  );

  const removed = await family.parent.client.from("children").delete().eq("id", added.id).select("id");
  assert.ifError(removed.error);
  assert.equal(removed.data.length, 1);
  assert.deepEqual((await childrenOf(family.household)).map((c) => c.id), [family.firstChild.id]);
});

test("children: length limits hold, and a child's household, id, and created_at are not client-writable", async () => {
  const family = await familyWithChild("limits");
  const other = await familyWithChild("limits-other");
  const write = (values) =>
    family.parent.client.from("children").update(values).eq("id", family.firstChild.id).select();

  assert.equal((await write({ name: "x".repeat(81) })).error?.code, "23514", "name over 80");
  assert.equal((await write({ age_label: "x".repeat(41) })).error?.code, "23514", "age_label over 40");
  assert.equal((await write({ stage_label: "x".repeat(41) })).error?.code, "23514", "stage_label over 40");
  assert.equal((await write({ pinned_note: "x".repeat(201) })).error?.code, "23514", "pinned_note over 200");
  assert.ifError((await write({ name: "x".repeat(80), pinned_note: "x".repeat(200) })).error);

  assertPermissionDenied(await write({ household_id: other.household }), "moving a child to another family");
  assertPermissionDenied(await write({ id: randomUUID() }), "changing a child's id");
  assertPermissionDenied(await write({ created_at: "2000-01-01T00:00:00Z" }), "backdating a child");
  assertPermissionDenied(
    await family.parent.client
      .from("children")
      .insert({ id: randomUUID(), household_id: family.household, name: "Chosen id" })
      .select(),
    "choosing a child's id",
  );
  assertPermissionDenied(
    await family.parent.client
      .from("children")
      .insert({ household_id: family.household, created_at: "2000-01-01T00:00:00Z" })
      .select(),
    "choosing a child's created_at",
  );

  // Pinned by column: a future column starts closed, and nothing is granted table-wide but delete.
  const [row] = localSql(`
    select has_table_privilege('authenticated', 'public.children', 'select') as table_select,
           has_table_privilege('authenticated', 'public.children', 'insert') as table_insert,
           has_table_privilege('authenticated', 'public.children', 'update') as table_update,
           has_table_privilege('authenticated', 'public.children', 'truncate') as table_truncate,
           has_table_privilege('authenticated', 'public.children', 'delete') as table_delete,
           has_table_privilege('authenticated', 'public.households', 'update') as households_update,
           has_column_privilege('authenticated', 'public.children', 'household_id', 'update') as household_update,
           has_column_privilege('authenticated', 'public.children', 'id', 'update') as id_update,
           has_column_privilege('authenticated', 'public.children', 'created_at', 'update') as created_update,
           has_column_privilege('authenticated', 'public.children', 'id', 'insert') as id_insert,
           has_column_privilege('authenticated', 'public.children', 'created_at', 'insert') as created_insert`);
  assert.deepEqual(row, {
    table_select: false,
    table_insert: false,
    table_update: false,
    table_truncate: false,
    table_delete: true,
    households_update: false,
    household_update: false,
    id_update: false,
    created_update: false,
    id_insert: false,
    created_insert: false,
  });
});

test("children: a sitter cannot write", async () => {
  const family = await familyWithChild("sitter");
  const sitter = await addSitter(family.household, "sitter");
  const id = family.firstChild.id;

  const inserted = await sitter.client
    .from("children")
    .insert({ household_id: family.household, name: "Intruder" })
    .select();
  assert.equal(inserted.error?.code, "42501", "a sitter cannot add a child");
  assertDenied(await sitter.client.from("children").update({ name: "Hacked" }).eq("id", id).select());
  assertDenied(await sitter.client.from("children").delete().eq("id", id).select());

  const [child, ...rest] = await childrenOf(family.household);
  assert.deepEqual([child.id, child.name, rest.length], [id, "", 0]);
});

test("children: a parent of another family cannot read or write them", async () => {
  const family = await familyWithChild("mine");
  const stranger = await familyWithChild("stranger");
  const b = stranger.parent.client;
  const id = family.firstChild.id;

  const read = await b.from("children").select("*").eq("household_id", family.household);
  assert.ifError(read.error);
  assert.deepEqual(read.data, [], "another family's children are invisible");
  // No .select(): RETURNING would apply the read policy and hide a too-wide insert policy.
  assert.equal(
    (await b.from("children").insert({ household_id: family.household, name: "Intruder" })).error?.code,
    "42501",
    "cannot add a child to another family",
  );
  assertDenied(await b.from("children").update({ name: "Hacked" }).eq("id", id).select());
  assertDenied(await b.from("children").delete().eq("id", id).select());

  const [child, ...rest] = await childrenOf(family.household);
  assert.deepEqual([child.id, child.name, rest.length], [id, "", 0]);
});

test("children: with no filter at all, another family's update and delete touch only their own", async (t) => {
  if (!psqlAvailable()) {
    t.skip("psql is not on PATH; this test needs a direct database connection");
    return;
  }
  const family = await familyWithChild("nofilter");
  const stranger = await familyWithChild("nofilter-other");
  // Any filter, and PostgREST insists on one, also applies the read policy. Raw SQL with no WHERE
  // reaches the update and delete policies alone. Rolled back.
  const result = psqlScript(`
    begin;
    select set_config('request.jwt.claims', '{"sub":"${uuid(stranger.parent.id)}","role":"authenticated"}', true);
    set local role authenticated;
    update public.children set pinned_note = 'Hacked';
    delete from public.children;
    reset role;
    select count(*) from public.children where id = '${uuid(family.firstChild.id)}' and pinned_note = '';
    select count(*) from public.children where id = '${uuid(stranger.firstChild.id)}';
    rollback;
  `);
  assert.equal(result.code, 0, result.stderr);
  const [theirs, own] = result.stdout.split("\n").slice(-2);
  assert.equal(theirs, "1", "the other family's child is untouched");
  assert.equal(own, "0", "the statements ran: the caller's own child went");
});

test("care items: the update policy alone refuses moving an item to another family", async (t) => {
  if (!psqlAvailable()) {
    t.skip("psql is not on PATH; this test needs a direct database connection");
    return;
  }
  const family = await familyWithChild("move");
  const stranger = await familyWithChild("move-other");
  // A family-wide item has no child, so the foreign key is not involved, and with no WHERE the read
  // policy does not run either: only the update policy's with check stands in the way.
  const made = await family.parent.client
    .from("care_items")
    .insert({ household_id: family.household, category: "where", title: "Spare key" })
    .select("id")
    .single();
  assert.ifError(made.error);
  const result = psqlScript(`
    begin;
    select set_config('request.jwt.claims', '{"sub":"${uuid(family.parent.id)}","role":"authenticated"}', true);
    set local role authenticated;
    update public.care_items set household_id = '${uuid(stranger.household)}';
    rollback;
  `);
  assert.notEqual(result.code, 0, "the move was refused");
  assert.match(result.stderr, /row-level security/);
  assert.equal((await careItem(made.data.id)).household_id, family.household);
});

test("home address: parents write it, members read it, a removed sitter loses it at once", async () => {
  const family = await familyWithChild("address");
  const stranger = await familyWithChild("address-other");
  const sitter = await addSitter(family.household, "address");
  const outsiderUser = await signUp(`address-outsider-${randomUUID().slice(0, 6)}`);
  const home = "12 Maple St, Ann Arbor, MI";
  const address = (client) =>
    client.from("households").select("home_address").eq("id", family.household);

  assert.equal((await address(admin)).data[0].home_address, "", "it is optional, and empty until set");

  const saved = await family.parent.client
    .from("households")
    .update({ home_address: home })
    .eq("id", family.household)
    .select("home_address");
  assert.ifError(saved.error);
  assert.equal(saved.data[0].home_address, home);
  const tooLong = await family.parent.client
    .from("households")
    .update({ home_address: "x".repeat(201) })
    .eq("id", family.household)
    .select();
  assert.equal(tooLong.error?.code, "23514", "address over 200 characters is rejected");

  assert.equal((await address(sitter.client)).data?.[0]?.home_address, home, "a sitter of the family reads it");
  assert.deepEqual((await address(stranger.parent.client)).data, [], "another family cannot read it");
  assert.deepEqual((await address(outsiderUser.client)).data, [], "a non-member cannot read it");
  assert.ok((await address(anon)).error || !(await address(anon)).data?.length, "anon cannot read it");

  assertDenied(
    await sitter.client.from("households").update({ home_address: "Hacked" }).eq("id", family.household).select(),
  );
  assertDenied(
    await stranger.parent.client
      .from("households")
      .update({ home_address: "Hacked" })
      .eq("id", family.household)
      .select(),
  );
  assert.equal((await address(admin)).data[0].home_address, home, "only the parent changed it");

  const removal = await family.parent.client
    .from("household_members")
    .delete()
    .eq("household_id", family.household)
    .eq("user_id", sitter.id)
    .select();
  assert.ifError(removal.error);
  assert.equal(removal.data.length, 1, "the parent removed the sitter");
  assert.deepEqual((await address(sitter.client)).data, [], "a removed sitter cannot read the address");
  const children = await sitter.client.from("children").select("id").eq("household_id", family.household);
  assert.deepEqual(children.data, [], "a removed sitter cannot read the children");
});

test("home address: a removed sitter's open Realtime subscription stops delivering it", async () => {
  const family = await familyWithChild("address-live");
  const sitter = await addSitter(family.household, "address-live");
  const parent = family.parent.client;
  const setAddress = async (home) => {
    const { data, error } = await parent
      .from("households")
      .update({ home_address: home })
      .eq("id", family.household)
      .select("id");
    assert.ifError(error);
    assert.equal(data.length, 1);
  };
  const sitterSeen = [];
  const parentSeen = [];
  const sitterChannel = await listenForUpdates(sitter.client, "sitter", "households", sitterSeen);
  const parentChannel = await listenForUpdates(parent, "parent", "households", parentSeen);
  try {
    // The sitter's silence below only counts if this listener worked while they were a member.
    for (let i = 0; i < 40 && !(sitterSeen.length && parentSeen.length); i += 1) {
      await setAddress(`tick ${i}`);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    assert.ok(parentSeen.length, "the parent's listener works");
    assert.ok(sitterSeen.length, "a current sitter hears the household");
    assert.match(sitterSeen[0].new.home_address, /^tick /, "the event carries the address");

    const removal = await parent
      .from("household_members")
      .delete()
      .eq("household_id", family.household)
      .eq("user_id", sitter.id)
      .select();
    assert.ifError(removal.error);
    assert.equal(removal.data.length, 1, "the parent removed the sitter");

    // The subscription stays open. The parent hearing this exact write proves Realtime sent it.
    const home = `after removal ${randomUUID().slice(0, 8)}`;
    await setAddress(home);
    await waitFor(() => parentSeen.some((event) => event.new.home_address === home), 10000);
    await realtimeSettled();
    assert.ok(
      !sitterSeen.some((event) => JSON.stringify(event).includes(home)),
      "the removed sitter's open subscription did not deliver the new address",
    );
  } finally {
    await sitter.client.removeChannel(sitterChannel);
    await parent.removeChannel(parentChannel);
    sitter.client.realtime.disconnect();
    parent.realtime.disconnect();
  }
});

test("children: the migration's backfill gives each family one child and moves its per-child items", (t) => {
  if (!psqlAvailable()) {
    t.skip("psql is not on PATH; this test needs a direct database connection");
    return;
  }
  const migration = readFileSync(
    new URL("../supabase/migrations/20261102000000_carenest_children.sql", import.meta.url),
    "utf8",
  );
  const section = (name) => {
    const match = migration.match(new RegExp(`-- SI-45 backfill: ${name} start\\n([\\s\\S]*?)-- SI-45 backfill: ${name} end`));
    assert.ok(match, `the migration has its ${name} backfill markers`);
    return match[1];
  };
  const named = uuid(randomUUID());
  const blank = uuid(randomUUID());
  // No care items: nothing but the children backfill can give this family its child.
  const empty = uuid(randomUUID());
  // Rolled back. With the triggers off these rows look exactly like a family from before this
  // migration: no child, and care items with no child id.
  const result = psqlScript(`
    begin;
    alter table public.care_items disable trigger care_items_default_child;
    -- Slice C's check postdates these rows too, so it is off for this rolled-back look back.
    alter table public.care_items drop constraint care_items_per_child_has_child;
    insert into public.households (id, name, child_name, child_age_label, risk_acknowledged_at)
    values ('${named}', 'Named', 'Ada', 'Age 4', now());
    insert into public.households (id, name, risk_acknowledged_at)
    values ('${blank}', 'Blank', now()), ('${empty}', 'Empty', now());
    insert into public.care_items (household_id, category, title)
    select h, c, c
      from unnest(array['${named}', '${blank}']::uuid[]) as h,
           unnest(array['food', 'preferences', 'instructions', 'where', 'emergency']) as c;
    ${section("children")}
    ${section("children")}
    ${section("care items")}
    select json_build_object(
      'children', (select json_agg(json_build_object('household', household_id, 'name', name,
                     'age', age_label, 'position', position) order by name desc, household_id)
                     from public.children where household_id in ('${named}', '${blank}', '${empty}')),
      'items', (select json_agg(json_build_object('household', i.household_id, 'category', i.category,
                     'child', c.household_id) order by i.household_id, i.category)
                     from public.care_items i
                     left join public.children c on c.id = i.child_id
                    where i.household_id in ('${named}', '${blank}')));
    rollback;
  `);
  assert.equal(result.code, 0, result.stderr);
  const { children, items } = JSON.parse(result.stdout);
  assert.deepEqual(
    children,
    [
      { household: named, name: "Ada", age: "Age 4", position: 0 },
      ...[blank, empty].sort().map((household) => ({ household, name: "", age: "", position: 0 })),
    ],
    "exactly one child per family, blank ones included, from the household's columns",
  );
  assert.equal(items.length, 10);
  for (const item of items) {
    const perChild = ["food", "preferences", "instructions"].includes(item.category);
    assert.equal(item.child, perChild ? item.household : null, `${item.category} item`);
  }
});

test("children: old-client saves of the child's name and age reach the first child only", async () => {
  const family = await familyWithChild("sync");
  const client = family.parent.client;
  const second = await addChild(family, { name: "Bea", age_label: "Age 2", position: 1 });
  const save = async (values) => {
    const { data, error } = await client.from("households").update(values).eq("id", family.household).select("id");
    assert.ifError(error);
    assert.equal(data.length, 1);
  };
  const names = async () => (await childrenOf(family.household)).map((c) => [c.name, c.age_label]);

  await save({ child_name: "Ada", child_age_label: "Age 4" });
  assert.deepEqual(await names(), [["Ada", "Age 4"], ["Bea", "Age 2"]]);
  await save({ child_age_label: "Age 5" });
  assert.deepEqual(await names(), [["Ada", "Age 5"], ["Bea", "Age 2"]], "a change to the age alone copies");

  // The old client sends both child columns on every save and never the family's name, so a form
  // resubmitted unchanged must not undo a direct edit of the child. Nor must a change to the
  // family's name alone, which no client sends today.
  const direct = await client
    .from("children")
    .update({ name: "Ada Lovelace" })
    .eq("id", family.firstChild.id)
    .select("id");
  assert.ifError(direct.error);
  await save({ child_name: "Ada", child_age_label: "Age 5" });
  await save({ name: "Renamed" });
  assert.deepEqual(await names(), [["Ada Lovelace", "Age 5"], ["Bea", "Age 2"]]);

  // "First" is the lowest position.
  const reorder = await client.from("children").update({ position: -1 }).eq("id", second.id).select("id");
  assert.ifError(reorder.error);
  await save({ child_name: "Bea Lovelace" });
  assert.deepEqual(await names(), [["Bea Lovelace", "Age 2"], ["Ada Lovelace", "Age 5"]]);

  // Every child deleted: a save that changes nothing makes no child, and the next real change
  // lands on a new first child.
  const cleared = await client.from("children").delete().eq("household_id", family.household).select("id");
  assert.equal(cleared.data?.length, 2);
  await save({ child_name: "Bea Lovelace", child_age_label: "Age 5" });
  assert.deepEqual(await names(), [], "a resubmitted form does not bring a child back");
  await save({ child_name: "Cleo" });
  assert.deepEqual(await names(), [["Cleo", "Age 5"]]);
});

test("children: an old tab's save changes only the column it changed, not a direct edit of the other", async () => {
  const family = await familyWithChild("clobber");
  const client = family.parent.client;
  // The old client's exact update, whichever field the parent touched.
  const oldTabSave = async (childName, childAge) => {
    const { data, error } = await client
      .from("households")
      .update({ child_name: childName, child_age_label: childAge })
      .eq("id", family.household)
      .select("id");
    assert.ifError(error);
    assert.equal(data.length, 1);
  };
  const editChild = async (values) => {
    const { data, error } = await client.from("children").update(values).eq("id", family.firstChild.id).select("id");
    assert.ifError(error);
    assert.equal(data.length, 1);
  };
  const stored = async () => (await childrenOf(family.household)).map((c) => [c.name, c.age_label]);

  await oldTabSave("Ada", "Age 4");
  await editChild({ name: "Ada Lovelace" });
  await oldTabSave("Ada", "Age 5");
  assert.deepEqual(await stored(), [["Ada Lovelace", "Age 5"]], "a new age keeps the directly edited name");

  await editChild({ age_label: "Five" });
  await oldTabSave("Ada L", "Age 5");
  assert.deepEqual(await stored(), [["Ada L", "Five"]], "a new name keeps the directly edited age");
});

test("children: two old-client saves at once in a family with no children make one child", async (t) => {
  if (!psqlAvailable()) {
    t.skip("psql is not on PATH; this two-session test needs a direct database connection");
    return;
  }
  const family = await familyWithChild("race");
  const cleared = await admin.from("children").delete().eq("household_id", family.household).select("id");
  assert.equal(cleared.data?.length, 1);

  // Session 1 saves a care item, which creates the child, and holds the transaction open.
  const marker = `first-child-${randomUUID()}`;
  const insert = (title, comment = "") =>
    `insert into public.care_items (household_id, category, title)
     values ('${uuid(family.household)}', 'food', '${title}') ${comment};`;
  const first = spawnPsql(`
    begin;
    ${insert("Tab one")}
    select pg_sleep(3) /* ${marker} */;
    commit;`);
  await waitFor(() =>
    psqlQuery(`select count(*) from pg_stat_activity where state = 'active' and query like '%${marker}%' and query not like '%pg_stat_activity%'`) === "1",
  );
  assert.deepEqual(await childrenOf(family.household), [], "session 2 cannot see session 1's child yet");

  // Session 2 saves its own item while that child is still invisible to it: it must wait on the
  // household's lock, then find session 1's child instead of creating another.
  const secondMarker = `second-${marker}`;
  let secondDone = false;
  const second = spawnPsql(insert("Tab two", `/* ${secondMarker} */`), { captureStderr: true }).finally(() => {
    secondDone = true;
  });
  let waited = false;
  await waitFor(() => {
    waited =
      psqlQuery(`select count(*) from pg_stat_activity where wait_event_type = 'Lock' and query like '%${secondMarker}%' and query not like '%pg_stat_activity%'`) === "1";
    return waited || secondDone;
  }, 5000);

  assert.equal(await first, 0, "session 1 committed");
  const secondResult = await second;
  assert.equal(secondResult.code, 0, secondResult.stderr);

  const children = await childrenOf(family.household);
  assert.equal(children.length, 1, "exactly one child, not one per session");
  const { data: items, error } = await admin.from("care_items").select("title, child_id").eq("household_id", family.household);
  assert.ifError(error);
  assert.deepEqual(
    items.filter((item) => item.title.startsWith("Tab ")).map((item) => item.child_id),
    [children[0].id, children[0].id],
    "both items belong to that child",
  );
  assert.ok(waited, "session 2 waited for session 1");
});

test("children: a care item saved with no child goes to the first child, by category", async () => {
  const family = await familyWithChild("items");
  const client = family.parent.client;
  const first = family.firstChild.id;
  const second = await addChild(family, { name: "Bea", position: 1 });
  // The old client's exact insert: no child id.
  const save = async (category, extra = {}) => {
    const { data, error } = await client
      .from("care_items")
      .insert({ household_id: family.household, category, title: category, detail: "", position: 0, ...extra })
      .select()
      .single();
    assert.ifError(error);
    return data;
  };

  assert.equal((await save("food")).child_id, first);
  assert.equal((await save("preferences")).child_id, first);
  assert.equal((await save("instructions")).child_id, first);
  const where = await save("where");
  const emergency = await save("emergency");
  assert.equal(where.child_id, null, "where things are is family-wide");
  assert.equal(emergency.child_id, null, "emergency steps are family-wide");

  assert.equal((await save("food", { child_id: second.id })).child_id, second.id, "a chosen child is kept");

  const shared = await client
    .from("care_items")
    .insert({ household_id: family.household, category: "where", title: "x", child_id: first })
    .select();
  assert.equal(shared.error?.code, "23514", "a family-wide category cannot belong to a child");

  // A change of category keeps the rule: into a per-child category finds an owner, out of one is refused.
  const moved = await client.from("care_items").update({ category: "food" }).eq("id", where.id).select().single();
  assert.ifError(moved.error);
  assert.equal(moved.data.child_id, first);
  const out = await client.from("care_items").update({ category: "emergency" }).eq("id", where.id).select();
  assert.equal(out.error?.code, "23514");

  // Clearing the child keeps the rule too: the item returns to the first child, not to nobody.
  const hers = await save("food", { child_id: second.id });
  const unset = await client.from("care_items").update({ child_id: null }).eq("id", hers.id).select().single();
  assert.ifError(unset.error);
  assert.equal(unset.data.child_id, first, "a food item cannot be left with no child");
  assert.equal((await careItem(hers.id)).child_id, first);

  // "First" is the lowest position, and with no child left a save creates one.
  const reorder = await client.from("children").update({ position: -1 }).eq("id", second.id).select("id");
  assert.ifError(reorder.error);
  assert.equal((await save("food")).child_id, second.id);
  const cleared = await client.from("children").delete().eq("household_id", family.household).select("id");
  assert.equal(cleared.data?.length, 2);
  const orphanSafe = await save("food");
  const remaining = await childrenOf(family.household);
  assert.equal(remaining.length, 1, "exactly one new child");
  assert.equal(orphanSafe.child_id, remaining[0].id);
});

test("children: a care item cannot point at another family's child or leave its family", async () => {
  const family = await familyWithChild("fk");
  const stranger = await familyWithChild("fk-other");
  const sitter = await addSitter(family.household, "fk");
  const a = family.parent.client;
  const second = await addChild(family, { name: "Bea", position: 1 });
  const theirChild = stranger.firstChild.id;

  const made = await a
    .from("care_items")
    .insert({ household_id: family.household, category: "food", title: "Nut-free" })
    .select()
    .single();
  assert.ifError(made.error);
  const id = made.data.id;

  const inserted = await a
    .from("care_items")
    .insert({ household_id: family.household, category: "food", title: "x", child_id: theirChild })
    .select();
  assert.equal(inserted.error?.code, "23503", "a new item cannot point at another family's child");
  const updated = await a.from("care_items").update({ child_id: theirChild }).eq("id", id).select();
  assert.equal(updated.error?.code, "23503", "an item cannot be re-pointed at another family's child");

  // No .select(): RETURNING would apply the read policy and hide a too-wide with check.
  const left = await a.from("care_items").update({ household_id: stranger.household }).eq("id", id);
  assert.equal(left.error?.code, "42501", "an item cannot move to another family");
  const leftWithChild = await a
    .from("care_items")
    .update({ household_id: stranger.household, child_id: theirChild })
    .eq("id", id);
  assert.equal(leftWithChild.error?.code, "42501", "an item cannot move to another family's child");
  assertDenied(
    await a
      .from("care_items")
      .insert({ household_id: stranger.household, category: "food", title: "x", child_id: theirChild })
      .select(),
  );
  assertDenied(await stranger.parent.client.from("care_items").update({ child_id: theirChild }).eq("id", id).select());
  assertDenied(await sitter.client.from("care_items").update({ child_id: second.id }).eq("id", id).select());
  assertDenied(
    await sitter.client
      .from("care_items")
      .insert({ household_id: family.household, category: "food", title: "x" })
      .select(),
  );

  const stored = await careItem(id);
  assert.deepEqual([stored.household_id, stored.child_id], [family.household, family.firstChild.id]);
  assert.equal((await childrenOf(family.household)).length, 2);

  const moved = await a.from("care_items").update({ child_id: second.id }).eq("id", id).select().single();
  assert.ifError(moved.error);
  assert.equal(moved.data.child_id, second.id, "moving between the family's own children is allowed");
});

test("children (slice C): the per-child check exists and the second migration validated it", () => {
  const [check] = localSql(
    "select convalidated as valid, pg_get_constraintdef(oid) as def from pg_constraint where conname = 'care_items_per_child_has_child'",
  );
  assert.ok(check, "care_items_per_child_has_child exists");
  assert.equal(check.valid, true, "the second migration validated it");
  assert.match(check.def, /child_id IS NOT NULL/);
});

test("children (slice C): food, preferences, and instructions must name a child", (t) => {
  if (!psqlAvailable()) {
    t.skip("psql is not on PATH; this test needs a direct database connection");
    return;
  }
  // With the old client's default-child trigger off (rolled back), nothing fills child_id, so the
  // check alone decides. A family-wide category with no child is still fine.
  const household = uuid(randomUUID());
  const run = (category) =>
    psqlScript(`
      begin;
      alter table public.care_items disable trigger care_items_default_child;
      insert into public.households (id, name, risk_acknowledged_at) values ('${household}', 'Check', now());
      insert into public.care_items (household_id, category, title) values ('${household}', '${category}', 'x');
      rollback;`);
  for (const category of ["food", "preferences", "instructions"]) {
    const refused = run(category);
    assert.notEqual(refused.code, 0, `${category} with no child is refused`);
    assert.match(refused.stderr, /care_items_per_child_has_child/, `${category}: refused by the new check`);
  }
  for (const category of ["where", "emergency"]) {
    const kept = run(category);
    assert.equal(kept.code, 0, `${category} stays family-wide: ${kept.stderr}`);
  }
});

test("children (slice C): onboarding names the first child directly, and an old tab's onboarding still reaches it", async () => {
  // The new client: create_household, then an update of the child row it made.
  const fresh = await familyWithChild("onboard-new");
  const named = await fresh.parent.client
    .from("children")
    .update({ name: "Ada", age_label: "Age 4" })
    .eq("household_id", fresh.household)
    .select("id");
  assert.ifError(named.error);
  assert.deepEqual(named.data.map((row) => row.id), [fresh.firstChild.id], "exactly the one child");
  const [child] = await childrenOf(fresh.household);
  assert.deepEqual([child.name, child.age_label], ["Ada", "Age 4"]);

  // A tab still on the old client: the same RPC, then the household columns.
  const old = await familyWithChild("onboard-old");
  const saved = await old.parent.client
    .from("households")
    .update({ child_name: "Bea", child_age_label: "Age 2" })
    .eq("id", old.household)
    .select("id");
  assert.ifError(saved.error);
  const kids = await childrenOf(old.household);
  assert.deepEqual(kids.map((c) => [c.id, c.name, c.age_label]), [[old.firstChild.id, "Bea", "Age 2"]]);
});

test("children: a sitter or outsider saving a care item into a family with no children makes no child", async () => {
  // The default-child trigger runs as definer before the insert policy, so it creates the child
  // first. The policy's refusal must roll that child back with the statement.
  const family = await familyWithChild("childless-refused");
  const stranger = await familyWithChild("childless-stranger");
  const sitter = await addSitter(family.household, "childless-refused");
  const cleared = await admin.from("children").delete().eq("household_id", family.household).select("id");
  assert.equal(cleared.data?.length, 1);
  for (const [who, client] of [["sitter", sitter.client], ["another family's parent", stranger.parent.client]]) {
    const saved = await client.from("care_items").insert({ household_id: family.household, category: "food", title: "x" });
    assert.equal(saved.error?.code, "42501", `${who} is refused`);
    assert.deepEqual(await childrenOf(family.household), [], `${who}'s refused save left no child behind`);
  }
});

test("children: deleting a child removes only that child's items; deleting a family removes its children", async () => {
  const family = await familyWithChild("delete");
  const a = family.parent.client;
  const second = await addChild(family, { name: "Bea", position: 1 });
  const insert = await a
    .from("care_items")
    .insert([
      { household_id: family.household, category: "food", title: "Hers", child_id: second.id },
      { household_id: family.household, category: "food", title: "First's" },
      { household_id: family.household, category: "where", title: "Family's" },
    ])
    .select();
  assert.ifError(insert.error);

  const removed = await a.from("children").delete().eq("id", second.id).select("id");
  assert.equal(removed.data?.length, 1);
  const { data: left } = await admin.from("care_items").select("title").eq("household_id", family.household).order("title");
  assert.deepEqual(left.map((i) => i.title), ["Family's", "First's"]);

  const gone = await admin.from("households").delete().eq("id", family.household).select("id");
  assert.ifError(gone.error);
  assert.equal(gone.data.length, 1);
  assert.deepEqual(await childrenOf(family.household), []);
});

test("contacts: one primary per family, and only parents set it", async () => {
  const family = await familyWithChild("primary");
  const stranger = await familyWithChild("primary-other");
  const sitter = await addSitter(family.household, "primary");
  const a = family.parent.client;
  const contact = async (client, household, name, extra = {}) =>
    client.from("contacts").insert({ household_id: household, name, ...extra }).select().single();

  const plain = await contact(a, family.household, "Grandma");
  assert.ifError(plain.error);
  assert.equal(plain.data.is_primary, false, "off by default, so the old client's inserts are unchanged");
  assert.ifError((await contact(a, family.household, "Grandpa")).error);

  const first = await contact(a, family.household, "Mom", { is_primary: true });
  assert.ifError(first.error);
  assert.equal((await contact(a, family.household, "Dad", { is_primary: true })).error?.code, "23P01");
  const promote = await a.from("contacts").update({ is_primary: true }).eq("id", plain.data.id).select();
  assert.equal(promote.error?.code, "23P01", "a second primary is refused on update too");
  assert.ifError((await contact(stranger.parent.client, stranger.household, "Mom", { is_primary: true })).error);

  // Handing primary over: clear, then set.
  assert.ifError((await a.from("contacts").update({ is_primary: false }).eq("id", first.data.id).select()).error);
  const swapped = await a.from("contacts").update({ is_primary: true }).eq("id", plain.data.id).select().single();
  assert.ifError(swapped.error);
  assert.equal(swapped.data.is_primary, true);

  assertDenied(await sitter.client.from("contacts").update({ is_primary: false }).eq("id", plain.data.id).select());
  assertDenied(
    await stranger.parent.client.from("contacts").update({ is_primary: false }).eq("id", plain.data.id).select(),
  );
  const stored = await admin.from("contacts").select("is_primary").eq("id", plain.data.id).single();
  assert.equal(stored.data.is_primary, true, "neither a sitter nor another family changed it");
});

test("contacts: one update can hand primary to another contact, whichever row comes first", async (t) => {
  if (!psqlAvailable()) {
    t.skip("psql is not on PATH; this test runs one multi-row update directly");
    return;
  }
  const family = await familyWithChild("primary-swap");
  const a = family.parent.client;
  const add = async (name, is_primary) => {
    const { data, error } = await a.from("contacts").insert({ household_id: family.household, name, is_primary }).select().single();
    assert.ifError(error);
    return data.id;
  };
  const mom = await add("Mom", true);
  const dad = await add("Dad", false);
  const primary = () =>
    psqlQuery(`select string_agg(id::text, ',') from public.contacts where household_id = '${uuid(family.household)}' and is_primary`);
  // A unique index checks row by row, so this fails or not depending on which row Postgres
  // visits first. Both directions must work.
  for (const target of [dad, mom, dad]) {
    psqlQuery(`update public.contacts set is_primary = (id = '${uuid(target)}') where household_id = '${uuid(family.household)}'`);
    assert.equal(primary(), target);
  }
});

test("children: Realtime delivers a change to the family's members and nobody else", async () => {
  const family = await familyWithChild("realtime");
  const stranger = await familyWithChild("realtime-other");
  const sitter = await addSitter(family.household, "realtime");
  const sitterSeen = [];
  const strangerSeen = [];
  const sitterChannel = await listenForUpdates(sitter.client, "sitter", "children", sitterSeen);
  const strangerChannel = await listenForUpdates(stranger.parent.client, "stranger", "children", strangerSeen);
  try {
    // The change listener attaches just after SUBSCRIBED, so keep writing until one arrives.
    for (let i = 0; i < 40 && !sitterSeen.length; i += 1) {
      const write = await family.parent.client
        .from("children")
        .update({ pinned_note: `tick ${i}` })
        .eq("id", family.firstChild.id)
        .select("id");
      assert.ifError(write.error);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    assert.ok(sitterSeen.length, "the sitter received the child's update");
    assert.match(sitterSeen[0].new.pinned_note, /^tick /, "every granted column is in the event");
    assert.equal(sitterSeen[0].new.household_id, family.household);
    // A stranger's silence proves nothing unless their listener works, so make it hear its own
    // family first. The family's writes above may have stopped before it was live.
    for (let i = 0; i < 40 && !strangerSeen.length; i += 1) {
      const write = await stranger.parent.client
        .from("children")
        .update({ pinned_note: `tick ${i}` })
        .eq("id", stranger.firstChild.id)
        .select("id");
      assert.ifError(write.error);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    assert.ok(strangerSeen.length, "the other family's parent hears their own child");
    // Now both listeners are live: one more family write, heard by the sitter, not by the stranger.
    const last = `last ${randomUUID().slice(0, 8)}`;
    const write = await family.parent.client
      .from("children")
      .update({ pinned_note: last })
      .eq("id", family.firstChild.id)
      .select("id");
    assert.ifError(write.error);
    await waitFor(() => sitterSeen.some((event) => event.new.pinned_note === last), 10000);
    await realtimeSettled();
    assert.deepEqual(
      [...new Set(strangerSeen.map((event) => event.new.household_id))],
      [stranger.household],
      "another family received nothing of this one",
    );
  } finally {
    await sitter.client.removeChannel(sitterChannel);
    await stranger.parent.client.removeChannel(strangerChannel);
    // An open socket keeps this test file's process alive for another minute.
    sitter.client.realtime.disconnect();
    stranger.parent.client.realtime.disconnect();
  }
});

// Only ever interpolate ids this run created.
function uuid(value) {
  assert.match(value, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  return value;
}

function sha256(text) {
  return createHash("sha256").update(text).digest("hex");
}

// ---------------------------------------------------------------------------------------------
// SI-45 slice B (20261105000000_carenest_several_families.sql): an account is a parent in at most
// one family and a sitter in any number. Each test builds its own families.
// ---------------------------------------------------------------------------------------------

// `user` accepts a fresh invite into `householdId`, sent by `parent`. Returns the RPC result.
async function joinByInvite(parent, householdId, user) {
  const token = await parent.client.rpc("create_invite", {
    target_household_id: householdId,
    invite_email: user.email,
  });
  assert.ifError(token.error);
  return user.client.rpc("accept_invite", { invite_token: token.data });
}

async function membershipsOf(userId) {
  const { data, error } = await admin
    .from("household_members")
    .select("household_id, role")
    .eq("user_id", userId)
    .order("created_at");
  assert.ifError(error);
  return data;
}

// Two families, and family one's sitter also sits for family two.
async function sharedSitter(label) {
  const one = await newFamily(`${label}-1`, 1);
  const two = await newFamily(`${label}-2`, 1);
  const joined = await joinByInvite(two.parent, two.householdId, one.sitter);
  assert.ifError(joined.error);
  assert.equal(joined.data, two.householdId);
  return { one, two, sitter: one.sitter };
}

test("several families: a sitter joins a second family by invite and reads both, and only both", async () => {
  const { one, two, sitter } = await sharedSitter("multi-read");
  const third = await newFamily("multi-read-3", 0);
  assert.deepEqual(
    (await membershipsOf(sitter.id)).map((m) => [m.household_id, m.role]),
    [
      [one.householdId, "caretaker"],
      [two.householdId, "caretaker"],
    ],
  );
  for (const household of [one.householdId, two.householdId]) {
    const member = await sitter.client.rpc("is_member", { target_household_id: household });
    assert.equal(member.data, true);
    const parent = await sitter.client.rpc("is_parent", { target_household_id: household });
    assert.equal(parent.data, false);
  }
  const { data: households } = await sitter.client.from("households").select("id");
  assert.deepEqual(
    households.map((h) => h.id).sort(),
    [one.householdId, two.householdId].sort(),
    "the sitter reads both families and no third",
  );
  const { data: roster } = await sitter.client.from("household_members").select("household_id, user_id");
  assert.ok(roster.every((r) => [one.householdId, two.householdId].includes(r.household_id)));
  assert.ok(!roster.some((r) => r.household_id === third.householdId));
  const { data: plans } = await sitter.client.from("plans").select("household_id");
  assert.deepEqual(new Set(plans.map((p) => p.household_id)), new Set([one.householdId, two.householdId]));

  // Each family's parent still sees only their own family, not the other one the sitter is in.
  for (const [family, other] of [
    [one, two],
    [two, one],
  ]) {
    const { data: theirs } = await family.parent.client.from("household_members").select("household_id");
    assert.ok(theirs.every((r) => r.household_id === family.householdId), "a parent sees only their roster");
    const { data: otherPlans } = await family.parent.client.from("plans").select("id").eq("household_id", other.householdId);
    assert.deepEqual(otherPlans, []);
    // household_sitter_profiles: the shared sitter shows to both parents, the other family's own
    // sitter to neither of the wrong parents.
    const profile = await sitter.client
      .from("sitter_profiles")
      .upsert({ display_name: "Shared Sitter" }, { onConflict: "user_id" });
    assert.ifError(profile.error);
    const profiles = await family.parent.client.rpc("household_sitter_profiles", {
      target_household_id: family.householdId,
    });
    assert.ifError(profiles.error);
    assert.ok(profiles.data.some((p) => p.user_id === sitter.id), "the shared sitter is listed");
    const cross = await family.parent.client.rpc("household_sitter_profiles", {
      target_household_id: other.householdId,
    });
    assert.deepEqual(cross.data ?? [], [], "no profiles of another family's sitters");
  }
});

test("several families: messages and care logs stamp the role of the family they are written in", async () => {
  const parentAlso = await newFamily("dual-role", 0);
  const sits = await newFamily("dual-role-sits", 0);
  // parentAlso.parent is a parent of their own family and now a sitter for `sits`.
  assert.ifError((await joinByInvite(sits.parent, sits.householdId, parentAlso.parent)).error);
  assert.deepEqual(
    (await membershipsOf(parentAlso.parent.id)).map((m) => [m.household_id, m.role]),
    [
      [parentAlso.householdId, "parent"],
      [sits.householdId, "caretaker"],
    ],
  );
  const c = parentAlso.parent.client;
  const own = await c.from("messages").insert({ household_id: parentAlso.householdId, kind: "chat", body: "Home" }).select("sender_role").single();
  assert.ifError(own.error);
  assert.equal(own.data.sender_role, "parent");
  const away = await c.from("messages").insert({ household_id: sits.householdId, kind: "chat", body: "Sitting" }).select("sender_role").single();
  assert.ifError(away.error);
  assert.equal(away.data.sender_role, "caretaker");

  // Parent rights stay in their own family: as a sitter elsewhere they cannot act as a parent.
  assert.equal((await c.rpc("is_parent", { target_household_id: parentAlso.householdId })).data, true);
  assert.equal((await c.rpc("is_parent", { target_household_id: sits.householdId })).data, false);
  assertRpcError(
    await c.rpc("create_invite", { target_household_id: sits.householdId, invite_email: "x@example.test" }),
    "not_parent",
  );
  assertDenied(await c.from("households").update({ name: "Taken over" }).eq("id", sits.householdId).select());
  assertDenied(await c.from("care_items").insert({ household_id: sits.householdId, category: "where", title: "x" }).select());
  assertDenied(
    await c.from("household_members").delete().eq("household_id", sits.householdId).eq("user_id", sits.sitter.id).select(),
  );
});

test("several families: accept_invite refuses only a second membership in the same family", async () => {
  const family = await newFamily("dup-join", 0);
  const parent = family.parent;
  const user = await signUp(`dup-join-user-${randomUUID().slice(0, 6)}`);

  // Already a member (added directly), then an invite for them is accepted: refused, unused.
  const token = await parent.client.rpc("create_invite", {
    target_household_id: family.householdId,
    invite_email: user.email,
  });
  assert.ifError(token.error);
  const added = await admin
    .from("household_members")
    .insert({ household_id: family.householdId, user_id: user.id, role: "caretaker", email: user.email });
  assert.ifError(added.error);
  assertRpcError(await user.client.rpc("accept_invite", { invite_token: token.data }), "already_member");
  const { data: invite } = await admin
    .from("invites")
    .select("accepted_at, accepted_by")
    .eq("token_hash", sha256(token.data))
    .single();
  assert.deepEqual(invite, { accepted_at: null, accepted_by: null }, "the refused invite stays unused");

  // The family's parent accepting an invite into their own family: also already_member.
  const self = `${randomUUID()}${randomUUID()}`.replace(/-/g, "").slice(0, 64);
  assert.ifError(
    (
      await admin.from("invites").insert({
        household_id: family.householdId,
        email: parent.email,
        token_hash: sha256(self),
      })
    ).error,
  );
  assertRpcError(await parent.client.rpc("accept_invite", { invite_token: self }), "already_member");
  assert.deepEqual(
    (await membershipsOf(parent.id)).map((m) => m.role),
    ["parent"],
    "a parent never gains a sitter row in their own family",
  );
});

test("several families: two invites to one family accepted at once make one membership", async (t) => {
  if (!psqlAvailable()) return t.skip("psql is not installed");
  const family = await newFamily("race-join", 0);
  const user = await signUp(`race-join-user-${randomUUID().slice(0, 6)}`);
  // create_invite keeps one live invite per address, so the second is inserted directly (as two
  // create_invite calls at the same moment could leave).
  const first = await family.parent.client.rpc("create_invite", {
    target_household_id: family.householdId,
    invite_email: user.email,
  });
  assert.ifError(first.error);
  const second = randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, "");
  assert.ifError(
    (await admin.from("invites").insert({ household_id: family.householdId, email: user.email, token_hash: sha256(second) }))
      .error,
  );
  // Real overlap: a session holds SHARE on household_members (reads go on, inserts wait) until
  // both acceptances have passed every check and are waiting to insert. A check-then-insert
  // version would let both through its check here and end with a raw 23505.
  const holder = spawnPsql(
    "begin; lock table public.household_members in share mode; select pg_sleep(6); commit;",
  );
  await waitFor(
    () =>
      psqlQuery(`select count(*) from pg_locks l join pg_class c on c.oid = l.relation
                  where c.relname = 'household_members' and l.mode = 'ShareLock' and l.granted`) === "1",
    5000,
  );
  const results = Promise.all(
    [first.data, second].map((token) => user.client.rpc("accept_invite", { invite_token: token })),
  );
  await waitFor(
    () =>
      psqlQuery(`select count(*) from pg_stat_activity
                  where query ilike '%accept_invite%' and wait_event_type = 'Lock'
                    and pid <> pg_backend_pid()`) === "2",
    5000,
  );
  assert.equal(await holder, 0);
  const settled = await results;
  const ok = settled.filter((r) => !r.error);
  const refused = settled.filter((r) => r.error);
  assert.equal(ok.length, 1, "exactly one acceptance succeeds");
  assert.equal(refused.length, 1);
  assert.match(refused[0].error.message, /already_member/, "the other gets already_member, not a raw 23505");
  assert.equal((await membershipsOf(user.id)).length, 1);
});

test("several families: create_household still refuses any member, and an account is a parent of one family at most", async () => {
  const { one, two, sitter } = await sharedSitter("create-block");
  assertRpcError(
    await sitter.client.rpc("create_household", { household_name: "Mine", acknowledged: true }),
    "already_member",
  );
  assertRpcError(
    await one.parent.client.rpc("create_household", { household_name: "Second", acknowledged: true }),
    "already_member",
  );
  // A parent who sits elsewhere is refused too.
  assert.ifError((await joinByInvite(two.parent, two.householdId, one.parent)).error);
  assertRpcError(
    await one.parent.client.rpc("create_household", { household_name: "Third", acknowledged: true }),
    "already_member",
  );

  // The database rule, whatever path writes it: a second parent row is refused (23505), a
  // second sitter row is not.
  const asParent = await admin
    .from("household_members")
    .insert({ household_id: two.householdId, user_id: two.parent.id, role: "parent", email: "dup@example.test" });
  assert.ok(asParent.error, "same family twice is refused by the primary key");
  const newcomer = await newFamily("create-block-3", 0);
  const secondParent = await admin
    .from("household_members")
    .insert({ household_id: newcomer.householdId, user_id: one.parent.id, role: "parent", email: one.parent.email });
  assert.equal(secondParent.error?.code, "23505", "a parent of two families is refused");
  const asSitter = await admin
    .from("household_members")
    .insert({ household_id: newcomer.householdId, user_id: two.parent.id, role: "caretaker", email: two.parent.email });
  assert.ifError(asSitter.error);
  // A co-parent (a second parent in the same family) is still allowed: the rule is per account.
  const coParent = await signUp(`create-block-co-${randomUUID().slice(0, 6)}`);
  assert.ifError(
    (
      await admin
        .from("household_members")
        .insert({ household_id: newcomer.householdId, user_id: coParent.id, role: "parent", email: coParent.email })
    ).error,
  );
});

test("several families: the parent-only unique index replaced the one-family index", () => {
  const indexes = localSql(`
    select indexname, indexdef
      from pg_indexes
     where schemaname = 'public' and tablename = 'household_members'
     order by indexname`);
  const names = indexes.map((i) => i.indexname);
  assert.ok(!names.includes("household_members_one_household_per_user"), "the old index is gone");
  const parentOnly = indexes.find((i) => i.indexname === "household_members_one_parent_household_per_user");
  assert.ok(parentOnly, "the parent-only index exists");
  assert.match(parentOnly.indexdef, /CREATE UNIQUE INDEX .* \(user_id\) WHERE \(role = 'parent'::text\)/);
});

test("several families: photos follow each family's membership, never the other family's", async () => {
  const { one, two, sitter } = await sharedSitter("multi-photo");
  const visitOne = await sitter.client.from("visits").insert({ plan_id: one.planId }).select("id").single();
  const visitTwo = await sitter.client.from("visits").insert({ plan_id: two.planId }).select("id").single();
  assert.ifError(visitOne.error);
  assert.ifError(visitTwo.error);
  const upload = (householdId, visit) =>
    sitter.client.storage
      .from("photos")
      .upload(`${householdId}/${visit}/${randomUUID()}.jpg`, TINY_JPEG, { contentType: "image/jpeg" });

  const inOne = await upload(one.householdId, visitOne.data.id);
  const inTwo = await upload(two.householdId, visitTwo.data.id);
  assert.ifError(inOne.error);
  assert.ifError(inTwo.error);
  // A path that mixes one family's folder with the other family's shift is refused.
  assert.ok((await upload(one.householdId, visitTwo.data.id)).error, "family one folder, family two shift");
  assert.ok((await upload(two.householdId, visitOne.data.id)).error, "family two folder, family one shift");

  const pathOne = inOne.data.path;
  const pathTwo = inTwo.data.path;
  assert.ifError((await sitter.client.storage.from("photos").download(pathOne)).error);
  assert.ifError((await sitter.client.storage.from("photos").download(pathTwo)).error);
  // Each parent reads only their own family's photo.
  assert.ifError((await one.parent.client.storage.from("photos").download(pathOne)).error);
  assert.ok((await one.parent.client.storage.from("photos").download(pathTwo)).error);
  assert.ok((await two.parent.client.storage.from("photos").download(pathOne)).error);

  // Family one removes the sitter: family one's photos close to them at once, family two's stay.
  const removed = await one.parent.client
    .from("household_members")
    .delete()
    .eq("household_id", one.householdId)
    .eq("user_id", sitter.id)
    .select("user_id");
  assert.equal(removed.data?.length, 1);
  assert.deepEqual(
    (await membershipsOf(sitter.id)).map((m) => m.household_id),
    [two.householdId],
    "removal from one family leaves the other membership",
  );
  assert.ok((await sitter.client.storage.from("photos").download(pathOne)).error, "removed: no read");
  assert.ok((await upload(one.householdId, visitOne.data.id)).error, "removed: no upload");
  const notDeleted = await sitter.client.storage.from("photos").remove([pathOne]);
  assert.deepEqual(notDeleted.data ?? [], [], "removed: cannot delete their own upload there");
  assert.ifError((await sitter.client.storage.from("photos").download(pathTwo)).error, "still reads family two");
  const deleted = await sitter.client.storage.from("photos").remove([pathTwo]);
  assert.ifError(deleted.error);
  assert.equal(deleted.data?.length, 1, "still deletes their own unused upload in family two");
});

test("several families: a sitter in two families deletes their account; both families keep going", async () => {
  const { one, two, sitter } = await sharedSitter("multi-delete");
  const msg = await sitter.client.from("messages").insert({ household_id: two.householdId, kind: "chat", body: "Bye" }).select("id").single();
  assert.ifError(msg.error);
  // A sitter is the only parent of nothing, so there are no photos to remove first.
  const photos = await sitter.client.rpc("remove_all_photos");
  assert.ifError(photos.error);
  assert.deepEqual(photos.data, []);
  assert.ifError((await sitter.client.rpc("delete_my_account")).error);
  assert.deepEqual(await membershipsOf(sitter.id), []);
  for (const family of [one, two]) {
    const { count } = await admin.from("households").select("*", { count: "exact", head: true }).eq("id", family.householdId);
    assert.equal(count, 1, "the family survives");
  }
  const { data: kept } = await admin.from("messages").select("sender_id, body").eq("id", msg.data.id).single();
  assert.deepEqual(kept, { sender_id: null, body: "Bye" }, "the message stays without their name");
});

test("several families: a parent who sits elsewhere deletes their account; only their own family goes", async () => {
  const own = await newFamily("dual-delete-own", 1);
  const sits = await newFamily("dual-delete-sits", 1);
  const parent = own.parent;
  assert.ifError((await joinByInvite(sits.parent, sits.householdId, parent)).error);

  // A photo in each family, both uploaded by this parent (in `sits`, as its sitter).
  const visitOwn = await parent.client.from("visits").insert({ plan_id: own.planId }).select("id").single();
  const visitSits = await parent.client.from("visits").insert({ plan_id: sits.planId }).select("id").single();
  assert.ifError(visitOwn.error);
  assert.ifError(visitSits.error);
  assert.ifError((await completeTask(parent, own.householdId, visitOwn.data.id, own.taskIds[0])).error);
  assert.ifError((await completeTask(parent, sits.householdId, visitSits.data.id, sits.taskIds[0])).error);

  // The app's flow: remove_all_photos covers only the family where they are the only parent.
  assertRpcError(await parent.client.rpc("delete_my_account"), "photos_remaining");
  const photos = await parent.client.rpc("remove_all_photos");
  assert.ifError(photos.error);
  assert.ok(photos.data.length > 0);
  assert.ok(
    photos.data.every((path) => path.startsWith(`${own.householdId}/`)),
    "no photo of the family they sit for is touched",
  );
  assert.ifError((await parent.client.storage.from("photos").remove(photos.data)).error);
  assert.ifError((await parent.client.rpc("delete_my_account")).error);

  const count = async (table, column, value) =>
    (await admin.from(table).select("*", { count: "exact", head: true }).eq(column, value)).count;
  assert.equal(await count("households", "id", own.householdId), 0, "their own family is deleted");
  assert.equal(await count("households", "id", sits.householdId), 1, "the family they sat for stays");
  assert.equal(await count("visits", "id", visitSits.data.id), 1, "with the shift they worked");
  assert.equal(
    await count("messages", "visit_id", visitSits.data.id),
    1,
    "and their photo message, kept in that family's history",
  );
  const { data: sitsMembers } = await admin.from("household_members").select("user_id").eq("household_id", sits.householdId);
  assert.ok(!sitsMembers.some((m) => m.user_id === parent.id));
});

test("several families: Realtime passes every family the caller is in, so the client filters to one", async () => {
  const { one, two, sitter } = await sharedSitter("multi-realtime");
  const outsiderFamily = await newFamily("multi-realtime-3", 0);
  const seen = [];
  const channel = await listenForUpdates(sitter.client, "multi", "households", seen);
  try {
    const touch = (family, i) =>
      family.parent.client.from("households").update({ child_age_label: `tick ${i}` }).eq("id", family.householdId).select("id");
    for (let i = 0; i < 40 && !seen.some((e) => e.new.id === one.householdId); i += 1) {
      assert.ifError((await touch(one, i)).error);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    const marker = `last ${randomUUID().slice(0, 8)}`;
    assert.ifError((await outsiderFamily.parent.client.from("households").update({ child_age_label: marker }).eq("id", outsiderFamily.householdId)).error);
    assert.ifError((await two.parent.client.from("households").update({ child_age_label: marker }).eq("id", two.householdId)).error);
    await waitFor(() => seen.some((e) => e.new.id === two.householdId && e.new.child_age_label === marker), 10000);
    await realtimeSettled();
    assert.deepEqual(
      [...new Set(seen.map((e) => e.new.id))].sort(),
      [one.householdId, two.householdId].sort(),
      "both of the sitter's families, and not a third",
    );
  } finally {
    await sitter.client.removeChannel(channel);
    sitter.client.realtime.disconnect();
  }
});

test("several families: the app's narrowed saves and flags queries return only the shown family", async () => {
  // js/shift-data.js filters photo_saves and concept_flags through an inner join on the message.
  const own = await newFamily("narrow-own", 1);
  const sits = await newFamily("narrow-sits", 1);
  const parent = own.parent;
  assert.ifError((await joinByInvite(sits.parent, sits.householdId, parent)).error);
  const visit = await own.sitter.client.from("visits").insert({ plan_id: own.planId }).select("id").single();
  assert.ifError(visit.error);
  assert.ifError((await completeTask(own.sitter, own.householdId, visit.data.id, own.taskIds[0])).error);
  const { data: proof } = await admin.from("messages").select("id").eq("visit_id", visit.data.id).single();
  assert.ifError((await parent.client.from("photo_saves").insert({ message_id: proof.id })).error);
  assert.ifError((await parent.client.from("concept_flags").insert({ message_id: proof.id, text: "Concept" })).error);
  // A flag in the family they sit for, set by that family's parent, readable to them as a member.
  const sitsVisit = await sits.sitter.client.from("visits").insert({ plan_id: sits.planId }).select("id").single();
  assert.ifError(sitsVisit.error);
  assert.ifError((await completeTask(sits.sitter, sits.householdId, sitsVisit.data.id, sits.taskIds[0])).error);
  const { data: sitsProof } = await admin.from("messages").select("id").eq("visit_id", sitsVisit.data.id).single();
  assert.ifError((await sits.parent.client.from("concept_flags").insert({ message_id: sitsProof.id, text: "Other" })).error);

  const allFlags = await parent.client.from("concept_flags").select("message_id");
  assert.equal(allFlags.data.length, 2, "unfiltered, RLS returns both families' flags");
  for (const [householdId, expected] of [
    [own.householdId, [proof.id]],
    [sits.householdId, [sitsProof.id]],
  ]) {
    const flags = await parent.client
      .from("concept_flags")
      .select("message_id, text, message:messages!inner(household_id)")
      .eq("message.household_id", householdId);
    assert.ifError(flags.error);
    assert.deepEqual(flags.data.map((f) => f.message_id), expected);
  }
  const saves = await parent.client
    .from("photo_saves")
    .select("message_id, saved_at, message:messages!inner(id, household_id)")
    .eq("message.household_id", sits.householdId);
  assert.ifError(saves.error);
  assert.deepEqual(saves.data, [], "no save of their own family shows in the other one");
});
