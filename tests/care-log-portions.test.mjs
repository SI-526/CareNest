// Unit tests for js/care-log.js, Log Care form (Figma 421:1058, 20261203200000): the portion
// steppers' value format (stored as text in care_logs.offered_portion / eaten_portion), the
// Intake Type in validateEntry, the timeline line for an entry, and the photo de-duplication.
// No database needed: `npm run test:unit`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const careLog = require("../js/care-log.js");

test("the scale depends on the field and the Intake Type", () => {
  assert.equal(careLog.portionScale("offered", "bottle_formula").id, "oz");
  assert.equal(careLog.portionScale("eaten", "bottle_formula").id, "ozDrunk");
  for (const intake of ["snack", "full_meal", null, undefined]) {
    assert.equal(careLog.portionScale("offered", intake).id, "servings");
    assert.equal(careLog.portionScale("eaten", intake).id, "eaten");
  }
  const oz = careLog.PORTION_SCALES.oz.values;
  assert.equal(oz[0], "1 oz");
  assert.equal(oz[oz.length - 1], "16 oz");
  assert.equal(careLog.PORTION_SCALES.ozDrunk.values[0], "0 oz");
  assert.deepEqual(careLog.PORTION_SCALES.eaten.values, ["None", "Some", "Half", "Most", "All"]);
  // Every stored value fits the column (care_logs offered/eaten_portion: 40 characters).
  for (const scale of Object.values(careLog.PORTION_SCALES)) {
    for (const v of scale.values) assert.ok(v.length <= 40, v);
  }
});

test("portionIndex finds stored values, tolerates spelling, and flags old free text", () => {
  const oz = careLog.PORTION_SCALES.oz;
  const servings = careLog.PORTION_SCALES.servings;
  const eaten = careLog.PORTION_SCALES.eaten;
  assert.equal(careLog.portionIndex(oz, "6 oz"), 5);
  assert.equal(careLog.portionIndex(oz, "6oz"), 5);
  assert.equal(careLog.portionIndex(oz, " 6 Ounces "), 5);
  assert.equal(careLog.portionIndex(oz, "6 oz."), 5);
  assert.equal(careLog.portionIndex(servings, "1 serving"), 1);
  assert.equal(careLog.portionIndex(servings, "2 Servings"), 3);
  assert.equal(careLog.portionIndex(servings, "2 serving"), 3);
  assert.equal(careLog.portionIndex(servings, "½ serving"), 0);
  assert.equal(careLog.portionIndex(servings, "1½ servings"), 2);
  assert.equal(careLog.portionIndex(eaten, "all"), 4);
  assert.equal(careLog.portionIndex(eaten, "ALL"), 4);
  // Blank is "not set"; free text from before the steppers is not on the list.
  assert.equal(careLog.portionIndex(eaten, ""), -1);
  assert.equal(careLog.portionIndex(eaten, "   "), -1);
  assert.equal(careLog.portionIndex(eaten, null), -1);
  assert.equal(careLog.portionIndex(oz, "a small bowl"), null);
  assert.equal(careLog.portionIndex(oz, "5.5 oz"), null);
  assert.equal(careLog.portionIndex(servings, "6 oz"), null);
  // "oz" inside a word is not a unit.
  assert.equal(careLog.normalizePortion("2 ozzie"), "2 ozzie");
});

test("stepPortion: + from not set picks the start, - goes back to not set, the ends clamp", () => {
  const eaten = careLog.PORTION_SCALES.eaten;
  const servings = careLog.PORTION_SCALES.servings;
  const oz = careLog.PORTION_SCALES.oz;
  assert.equal(careLog.portionText(eaten, careLog.stepPortion(eaten, -1, 1)), "All");
  assert.equal(careLog.portionText(servings, careLog.stepPortion(servings, -1, 1)), "1 serving");
  assert.equal(careLog.portionText(oz, careLog.stepPortion(oz, -1, 1)), "4 oz");
  assert.equal(careLog.stepPortion(eaten, -1, -1), -1);
  assert.equal(careLog.stepPortion(eaten, 4, 1), 4, "stays at the top");
  assert.equal(careLog.stepPortion(eaten, 4, -1), 3);
  assert.equal(careLog.stepPortion(eaten, 0, -1), -1, "below the first value is not set");
  assert.equal(careLog.portionText(eaten, -1), "");
  // Old free text (null): + picks the start, - clears it.
  assert.equal(careLog.stepPortion(servings, null, 1), servings.start);
  assert.equal(careLog.stepPortion(servings, null, -1), -1);
  // Round trip: every value parses back to its own index.
  for (const scale of Object.values(careLog.PORTION_SCALES)) {
    scale.values.forEach((v, i) => assert.equal(careLog.portionIndex(scale, careLog.portionText(scale, i)), i, v));
  }
});

test("validateEntry keeps the Intake Type for Feeding only and refuses unknown ones", () => {
  const now = Date.now();
  const base = { childId: "a", activity: "feeding", title: "Snack", intakeType: "snack", offered: "1 serving", eaten: "All" };
  const ok = careLog.validateEntry(base, ["a"], now);
  assert.equal(ok.entry.intakeType, "snack");
  assert.equal(ok.entry.offered, "1 serving");
  const nap = careLog.validateEntry({ ...base, activity: "nap" }, ["a"], now);
  assert.equal(nap.entry.intakeType, null, "dropped for Nap & Rest");
  assert.equal(nap.entry.offered, "", "portions dropped too");
  assert.equal(careLog.validateEntry({ ...base, intakeType: null }, ["a"], now).entry.intakeType, null);
  const bad = careLog.validateEntry({ ...base, intakeType: "dessert" }, ["a"], now);
  assert.equal(bad.field, "intake");
  assert.equal(bad.error, careLog.MESSAGES.intakeType);
});

test("timeline: intake on the kind line, eaten wording, the entry's photo, and no duplicate Photo Update", () => {
  const photo = { id: "m1", source: "message", photoPath: "data:image/jpeg;base64,AA==", photoRemoved: false, createdAt: 2, visitId: "v" };
  const loose = { id: "m2", source: "message", photoPath: "data:image/jpeg;base64,BB==", photoRemoved: false, createdAt: 3, visitId: "v" };
  const state = {
    logs: [
      { id: "l1", taskId: null, childId: "a", category: "note", activity: "feeding", intakeType: "snack", title: "Apples", offered: "1 serving", eaten: "All", photoMessageId: "m1", createdAt: 1 },
      { id: "l2", taskId: null, childId: "a", category: "note", activity: "feeding", intakeType: null, title: "Milk", offered: "6 oz", eaten: "5 oz", photoMessageId: "gone", createdAt: 1 },
    ],
    gallery: [photo, loose],
  };
  const entries = careLog.sessionEntries(state, [{ id: "a", name: "Jack Thomas" }], []);
  assert.equal(entries[0].photoPath, photo.photoPath);
  assert.equal(entries[1].photoPath, null, "an unknown or removed photo shows nothing");
  assert.deepEqual(entries[0].facts, ["1 serving offered", "Ate all"]);
  assert.deepEqual(entries[1].facts, ["6 oz offered", "Finished 5 oz"], "old wording kept for amounts");
  const html = careLog.sessionLogHtml(entries, {});
  assert.match(html, /Feeding · Snack/);
  assert.match(html, /data-photo-path="data:image\/jpeg;base64,AA=="/);
  const linked = careLog.linkedPhotoIds(state);
  assert.deepEqual([...linked].sort(), ["gone", "m1"]);
  const photos = careLog.photoEntries([photo, loose], linked);
  assert.deepEqual(photos.map((p) => p.id), ["m2"], "only the unattached photo is a Photo Update");
  assert.equal(careLog.photoEntries([photo, loose]).length, 2, "without exclusions, both");
  assert.equal(careLog.intakeLabel("bottle_formula"), "Bottle / Formula");
  assert.equal(careLog.intakeLabel("nope"), "");
  assert.equal(careLog.eatenFact("most"), "Ate most");
  assert.equal(careLog.eatenFact("5 oz"), "Finished 5 oz");
});
