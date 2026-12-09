// Guard for 20261212000000_carenest_drop_legacy_child_columns.sql (SI-526/CareNest#48): the app
// must never name households.child_name or households.child_age_label again. Those columns are
// dropped, so a read or write of them fails with 400 (42703) and leaves the page stale.
// care_logs.child_name is a different, live column (the child's name kept with a Care Log entry),
// so child_name is only flagged when it is read or written through households.
// No database needed: `npm run test:unit`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

const jsDir = new URL("../js/", import.meta.url);

// What a household child column use looks like in this codebase:
//   households(id, name, child_name, child_age_label)          an embedded select
//   .from("households").select("id, name, child_name, ...")      a direct select
//   .from("households").update({ child_name: ... })              a write
const PATTERNS = [
  { name: "child_age_label (no other table has it)", re: /\bchild_age_label\b/ },
  { name: "households(... child_name ...)", re: /\bhouseholds\s*\([^)]*\bchild_name\b/ },
  { name: '.from("households") ... child_name in the same statement', re: /\.from\(\s*["'`]households["'`]\s*\)[^;]*?\bchild_name\b/ },
];

function offences(source) {
  return PATTERNS.filter((p) => p.re.test(source)).map((p) => p.name);
}

test("no file in js/ reads or writes the dropped household child columns", () => {
  const files = readdirSync(jsDir).filter((f) => f.endsWith(".js"));
  assert.ok(files.length > 10, "found the app's scripts");
  const found = [];
  for (const file of files) {
    const hits = offences(readFileSync(new URL(file, jsDir), "utf8"));
    if (hits.length) found.push(`js/${file}: ${hits.join(", ")}`);
  }
  assert.deepEqual(found, [], "households.child_name / child_age_label are dropped (20261212000000)");
});

test("the guard catches the old reads and writes, and leaves care_logs.child_name alone", () => {
  // The exact shapes the client used before #103.
  assert.ok(offences('.select("household_id, role, households(id, name, child_name, child_age_label)")').length);
  assert.ok(offences('.select("household_id, role, households(id, name, child_name)")').length);
  assert.ok(offences('client.from("households").select("child_name, home_address").eq("id", id).single();').length);
  assert.ok(offences('client\n  .from("households")\n  .update({ child_name: name })\n  .eq("id", id);').length);
  // Legitimate: the Care Log entry's own child_name, and other tables' selects.
  assert.deepEqual(offences('.select("id, task_id, child_id, child_name, category, note")'), []);
  assert.deepEqual(offences('childName: r.child_name || "",'), []);
  assert.deepEqual(offences('client.from("households").select("id, name, home_address").eq("id", id); const x = log.child_name;'), []);
  assert.deepEqual(offences('.select("household_id, role, households(id, name)")'), []);
});
