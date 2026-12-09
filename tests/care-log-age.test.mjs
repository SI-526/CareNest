// Unit tests for js/care-log.js: the child-age parser that decides which care-log categories the
// sitter is offered (SI-37), and the client-side validation that mirrors the database's CHECK
// constraints (SI-28 "No information provided"). No database needed: `npm run test:unit`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const careLog = require("../js/care-log.js");

test("parseAgeMonths reads common age labels", () => {
  const cases = [
    ["Age 3", 36],
    ["3", 36],
    ["8 months", 8],
    ["18 mo", 18],
    ["18mo", 18],
    ["1 year", 12],
    ["1 year 6 months", 18],
    ["2.5 yrs", 30],
    ["2 years old", 24],
    ["3 y/o", 36],
    ["newborn", 0],
    ["Newborn baby", 0],
    ["6 weeks", 1.4],
    ["  11 Months ", 11],
  ];
  for (const [label, months] of cases) {
    assert.equal(careLog.parseAgeMonths(label), months, label);
  }
});

test("parseAgeMonths returns null for empty or unreadable labels", () => {
  for (const label of ["", "   ", null, undefined, "toddler", "abc", "age unknown", "??"]) {
    assert.equal(careLog.parseAgeMonths(label), null, String(label));
  }
});

test("categoriesFor puts Bottle first for babies and hides it from age 2", () => {
  assert.deepEqual(careLog.categoriesFor("8 months"), ["bottle", "meal", "care"]);
  assert.deepEqual(careLog.categoriesFor("newborn"), ["bottle", "meal", "care"]);
  assert.deepEqual(careLog.categoriesFor("23 months"), ["bottle", "meal", "care"]);
  assert.deepEqual(careLog.categoriesFor("24 months"), ["meal", "care"]);
  assert.deepEqual(careLog.categoriesFor("Age 3"), ["meal", "care"]);
  assert.deepEqual(careLog.categoriesFor("2.5 yrs"), ["meal", "care"]);
  // Unknown age: offer everything.
  assert.deepEqual(careLog.categoriesFor(""), ["meal", "bottle", "care"]);
  assert.deepEqual(careLog.categoriesFor("toddler"), ["meal", "bottle", "care"]);
});

test("validate refuses empty entries with the product copy", () => {
  const empty = careLog.MESSAGES.empty;
  assert.equal(empty, "No information provided");
  assert.equal(careLog.validate({ category: "meal", note: "  " }).error, empty);
  assert.equal(careLog.validate({ category: "care", note: "" }).error, empty);
  assert.equal(careLog.validate({ category: "bottle", bottleOz: "" }).error, empty);
  assert.equal(careLog.validate({ category: "nope", note: "x" }).error, empty);
});

test("validate checks bottle ounces and keeps only the category's fields", () => {
  const range = careLog.MESSAGES.bottleRange;
  assert.equal(careLog.validate({ category: "bottle", bottleOz: "0.2" }).error, range);
  assert.equal(careLog.validate({ category: "bottle", bottleOz: "17" }).error, range);
  assert.equal(careLog.validate({ category: "bottle", bottleOz: "abc" }).error, range);
  assert.equal(careLog.validate({ category: "bottle", bottleOz: "", note: "fussy" }).error, range);
  assert.deepEqual(careLog.validate({ category: "bottle", bottleOz: "4.5", mealAmount: "all" }).entry, {
    category: "bottle",
    note: "",
    mealAmount: null,
    bottleOz: 4.5,
  });
  assert.deepEqual(careLog.validate({ category: "meal", mealAmount: "most", bottleOz: 3 }).entry, {
    category: "meal",
    note: "",
    mealAmount: "most",
    bottleOz: null,
  });
  assert.deepEqual(careLog.validate({ category: "care", note: " Nap 1-2pm ", mealAmount: "all" }).entry, {
    category: "care",
    note: "Nap 1-2pm",
    mealAmount: null,
    bottleOz: null,
  });
  assert.equal(careLog.validate({ category: "care", note: "x".repeat(1001) }).error, careLog.MESSAGES.noteTooLong);
});

test("timeline orders completed tasks by check time and nests logs oldest first", () => {
  const state = {
    checks: {
      b: { checkedAt: 200, checkedByName: "Ana", snapshot: { title: "Lunch" } },
      a: { checkedAt: 100, checkedByName: "Ana", snapshot: { title: "Bottle" } },
    },
    logs: [
      { id: "2", taskId: "a", createdAt: 150, category: "bottle", bottleOz: 4 },
      { id: "1", taskId: "a", createdAt: 120, category: "bottle", bottleOz: 3 },
      { id: "3", taskId: "gone", createdAt: 300, category: "care", note: "x" },
    ],
  };
  const rows = careLog.timeline(state, [{ id: "gone", title: "Bath" }]);
  assert.deepEqual(rows.map((r) => r.taskId), ["a", "b", "gone"]);
  assert.deepEqual(rows[0].logs.map((l) => l.id), ["1", "2"]);
  assert.equal(rows[1].logs.length, 0);
  assert.equal(rows[2].title, "Bath");
  assert.equal(rows[2].check, null);
});

test("timelineHtml escapes user text and shows the neutral states", () => {
  assert.match(careLog.timelineHtml({ checks: {}, logs: [] }), /No Entries Logged Yet/);
  const html = careLog.timelineHtml({
    checks: { a: { checkedAt: 100, checkedByName: "<b>Ana</b>", snapshot: { title: "<img src=x onerror=1>" } } },
    logs: [{ id: "1", taskId: "a", createdAt: 120, category: "care", note: "<script>x</script>", authorName: "Ana" }],
  });
  assert.doesNotMatch(html, /<script>|<img|<b>/);
  assert.match(html, /&lt;script&gt;/);
  // A completed task with no logs shows only its line: no placeholder, no entry list.
  const quiet = careLog.timelineHtml({
    checks: { a: { checkedAt: 100, checkedByName: "Ana", snapshot: { title: "Snack" } } },
    logs: [],
  });
  assert.doesNotMatch(quiet, /care-log-entries|No information/);
});

// ---------------------------------------------------------------- Care Log page (SI-63/64/65)

test("validateEntry needs a child of the family (skipped with one child) and a title or note", () => {
  const two = ["jack", "kylie"];
  assert.deepEqual(careLog.validateEntry({ childId: "kylie", note: "  Fort  " }, two), {
    entry: {
      childId: "kylie",
      category: "note",
      activity: null,
      title: "",
      activityAt: null,
      offered: "",
      eaten: "",
      intakeType: null,
      location: "",
      detail: "",
      note: "Fort",
    },
  });
  assert.equal(careLog.validateEntry({ note: "x" }, two).field, "child");
  assert.equal(careLog.validateEntry({ childId: "sofia", note: "x" }, two).field, "child");
  assert.equal(careLog.validateEntry({ childId: "jack", note: " \n " }, two).error, careLog.MESSAGES.entryNote);
  assert.equal(careLog.validateEntry({ childId: "jack", note: "x".repeat(1001) }, two).error, careLog.MESSAGES.noteTooLong);
  // One child: the picker is skipped, so no child id is needed.
  assert.equal(careLog.validateEntry({ note: "Nap" }, ["jack"]).entry.childId, "jack");
  assert.equal(careLog.validateEntry({ note: "Nap" }, []).error, careLog.MESSAGES.entryNoChildren);
});

test("sessionEntries lists entries and task details oldest first, each with its child or task and time", () => {
  const state = {
    checks: { snack: { checkedAt: 50, snapshot: { title: "Snack" } } },
    logs: [
      { id: "b", taskId: null, childId: "kylie", category: "note", note: "Fort", createdAt: 300, authorName: "Bethany" },
      { id: "a", taskId: "snack", category: "meal", mealAmount: "most", note: "", createdAt: 100 },
      { id: "c", taskId: null, childId: "gone", childName: "Baby Thomas", category: "note", note: "Bottle", createdAt: 200 },
    ],
  };
  const children = [{ id: "jack", name: "Jack Thomas" }, { id: "kylie", name: "Kylie Thomas" }];
  const entries = careLog.sessionEntries(state, children, []);
  assert.deepEqual(entries.map((e) => e.id), ["a", "c", "b"]);
  assert.equal(entries[0].kind, "task");
  assert.equal(entries[0].taskTitle, "Snack");
  assert.deepEqual(entries[0].facts, ["Ate most"]);
  assert.equal(entries[1].childName, "Baby Thomas", "a removed child keeps the stored name");
  assert.equal(entries[2].childFirst, "Kylie");
  const html = careLog.sessionLogHtml(entries);
  assert.match(html, /Kylie/);
  assert.match(html, /<time class="session-log-time" datetime="1970-01-01T00:00:00.300Z">/);
  // The task timeline (Home, parent page) leaves task-less entries out.
  assert.deepEqual(careLog.timeline(state, []).flatMap((r) => r.logs.map((l) => l.id)), ["a"]);
});

test("sessionEntries tells a child with a blank name apart from a removed child", () => {
  const state = {
    logs: [
      { id: "blank", taskId: null, childId: "first", childName: "", category: "note", note: "Nap", createdAt: 1 },
      { id: "gone", taskId: null, childId: null, childName: "", category: "note", note: "Snack", createdAt: 2 },
      { id: "kept", taskId: null, childId: null, childName: "Baby Thomas", category: "note", note: "Bath", createdAt: 3 },
      { id: "renamed", taskId: null, childId: "kid", childName: "Old name", category: "note", note: "Park", createdAt: 4 },
    ],
  };
  const children = [{ id: "first", name: "  " }, { id: "kid", name: "Jack Thomas" }];
  const entries = careLog.sessionEntries(state, children, []);
  assert.deepEqual(entries.map((e) => e.childLabel), ["Child", "A removed child", "Baby", "Jack"]);
  assert.deepEqual(entries.map((e) => e.childRemoved), [false, true, true, false]);
  const html = careLog.sessionLogHtml(entries);
  assert.match(html, /aria-label="Child, entry about your child"/);
  assert.match(html, /aria-label="A removed child, entry about a removed child"/);
  assert.equal((html.match(/session-log-subject">A removed child</g) || []).length, 1, "only the entry whose child is gone");
});

test("sessionLogHtml escapes user text", () => {
  const html = careLog.sessionLogHtml(
    careLog.sessionEntries(
      { logs: [{ id: "x", taskId: null, childId: "k", category: "note", note: "<script>x</script>", authorName: "<b>A</b>", createdAt: 1 }] },
      [{ id: "k", name: "<img src=x onerror=1>" }],
      [],
    ),
  );
  assert.doesNotMatch(html, /<script>|<img|<b>/);
});

// ---------------------------------------------------------------- Care Log edits (Figma 2139:1669)

test("validateEntry: a title alone is enough, portions only for Feeding, known activities only", () => {
  const now = Date.UTC(2026, 11, 3, 20, 0);
  const ok = careLog.validateEntry(
    { childId: "jack", activity: "feeding", title: " Whole Milk ", offered: "6 oz", eaten: "5 oz", activityAt: now - 3600e3 },
    ["jack", "kylie"],
    now,
  );
  assert.equal(ok.entry.title, "Whole Milk");
  assert.equal(ok.entry.offered, "6 oz");
  assert.equal(ok.entry.activityAt, now - 3600e3);
  const play = careLog.validateEntry({ activity: "play", title: "Park", offered: "6 oz", location: " Gallup Park " }, ["jack"], now);
  assert.equal(play.entry.offered, "", "portions are dropped outside Feeding");
  assert.equal(play.entry.location, "Gallup Park");
  assert.equal(careLog.validateEntry({ activity: "dance", title: "x" }, ["jack"]).entry.activity, null);
  assert.equal(careLog.validateEntry({ title: " ", note: "" }, ["jack"]).error, careLog.MESSAGES.entryNote);
  assert.equal(careLog.validateEntry({ title: "x".repeat(121) }, ["jack"]).field, "title");
  assert.equal(careLog.validateEntry({ title: "x", location: "x".repeat(201) }, ["jack"]).field, "location");
  assert.equal(careLog.validateEntry({ title: "x", activityAt: now + 2 * 86400e3 }, ["jack"], now).field, "time");
});

test("timeOnDay picks the closest day, so a late-evening time logged after midnight means last night", () => {
  const base = new Date(2026, 11, 4, 0, 10).getTime();
  const at = careLog.timeOnDay("23:50", base);
  assert.equal(new Date(at).getDate(), 3);
  assert.equal(new Date(careLog.timeOnDay("00:05", base)).getDate(), 4);
  assert.equal(careLog.timeOnDay("", base), null);
  assert.equal(careLog.timeInputValue(new Date(2026, 0, 1, 9, 5).getTime()), "09:05");
});

test("sessionLogHtml shows the edit pencil only where allowed, plus location, facts, and Edited", () => {
  const state = {
    logs: [
      { id: "m", taskId: null, childId: "jack", category: "note", note: "", title: "Whole Milk", activity: "feeding", offered: "6 oz", eaten: "5 oz", mine: true, createdAt: 10, editedAt: 20 },
      { id: "o", taskId: null, childId: "jack", category: "note", note: "Park", title: "Playground <Visit>", activity: "play", location: "Gallup Park", mine: false, createdAt: 5, activityAt: 30 },
    ],
  };
  const entries = careLog.sessionEntries(state, [{ id: "jack", name: "Jack Thomas" }], []);
  assert.deepEqual(entries.map((e) => e.id), ["m", "o"], "ordered by time of activity");
  const html = careLog.sessionLogHtml(entries, { canEdit: (e) => e.mine });
  assert.equal((html.match(/data-edit-id=/g) || []).length, 1);
  assert.match(html, /data-edit-id="m" aria-label="Edit Whole Milk"/);
  assert.match(html, /6 oz offered • Finished 5 oz/);
  assert.match(html, /Gallup Park/);
  assert.match(html, /Edited/);
  assert.match(html, /Playground &lt;Visit&gt;/);
  assert.equal((careLog.sessionLogHtml(entries).match(/data-edit-id=/g) || []).length, 0, "no pencils by default");
});

test("photoEntries keeps shared moments and moments with a photo, as Photo Updates", () => {
  const photos = careLog.photoEntries([
    { id: "1", source: "message", body: "Slide!", photoPath: "p1", senderName: "Bethany", createdAt: 5 },
    { id: "2", source: "task", photoPath: "p2", createdAt: 6 },
    { id: "3", source: "moment", photoPath: "p3", photoRemoved: true, createdAt: 7 },
  ]);
  assert.deepEqual(photos.map((p) => p.id), ["1"]);
  const html = careLog.sessionLogHtml(photos);
  assert.match(html, /Photo Update/);
  assert.match(html, /data-photo-path="p1"/);
  assert.match(html, /Slide!/);
});

test("entryAgeLabel: the child the entry is about, else the youngest child", () => {
  const maya = { id: "m", name: "Maya", age: "Age 4" };
  const leo = { id: "l", name: "Leo", age: "10 months" };
  const sam = { id: "s", name: "Sam", age: "" };
  const family = [maya, leo, sam];
  assert.equal(careLog.entryAgeLabel(leo, family), "10 months", "the younger sibling's own age, not the first child's");
  assert.equal(careLog.entryAgeLabel(maya, family), "Age 4");
  assert.equal(careLog.entryAgeLabel(sam, family), "", "a known child with no age: no sibling stands in");
  assert.equal(careLog.entryAgeLabel(null, family), "10 months", "no child given: the youngest whose age reads");
  assert.equal(careLog.entryAgeLabel(undefined, [sam, { age: "toddler" }]), "", "no readable age at all");
  assert.equal(careLog.entryAgeLabel(null, []), "");
  assert.equal(careLog.entryAgeLabel(null, undefined), "");
});

test("intakeTypesFor: Bottle / Formula first for a baby, last from age 2, Figma's order when unknown", () => {
  const ids = (label) => careLog.intakeTypesFor(label).map((t) => t.id);
  const figma = ["bottle_formula", "snack", "full_meal"];
  assert.deepEqual(careLog.INTAKE_TYPES.map((t) => t.id), figma);
  assert.deepEqual(ids("10 months"), figma);
  assert.deepEqual(ids("newborn"), figma);
  assert.deepEqual(ids("23 months"), figma);
  assert.deepEqual(ids("24 months"), ["full_meal", "snack", "bottle_formula"]);
  assert.deepEqual(ids("Age 4"), ["full_meal", "snack", "bottle_formula"]);
  assert.deepEqual(ids(""), figma);
  assert.deepEqual(ids("toddler"), figma);
  // Every choice is always offered, so a saved Bottle / Formula entry stays editable.
  for (const label of ["Age 4", "8 months", ""]) assert.equal(ids(label).length, 3, label);
  // The first child is 4 and the entry is about the baby: the baby's order, not the first child's.
  const family = [{ age: "Age 4" }, { age: "10 months" }];
  assert.deepEqual(careLog.intakeTypesFor(careLog.entryAgeLabel(family[1], family)).map((t) => t.id), figma);
  assert.equal(careLog.intakeTypesFor(careLog.entryAgeLabel(family[0], family))[0].id, "full_meal");
});
