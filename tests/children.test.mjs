// Unit tests for js/children.js: the helpers the Children pages and the data loaders share
// (SI-45 slice C). No database needed: `npm run test:unit`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const kids = require("../js/children.js");

// 2026-11-06 is a Friday; 14:00 local.
const NOW = new Date(2026, 10, 6, 14, 0);
const sit = (date, start, end) => ({ date, start_time: start, end_time: end });

test("nextSit: today, tomorrow, later, and none", () => {
  assert.deepEqual(kids.nextSit([sit("2026-11-06", "3:00 PM", "7:00 PM")], NOW), { text: "Today 3:00 PM", soon: true });
  assert.deepEqual(kids.nextSit([sit("2026-11-07", "3:00pm", "7:00pm")], NOW), { text: "Tomorrow 3:00 PM", soon: true });
  assert.deepEqual(kids.nextSit([sit("2026-11-13", "11:00 AM", "5:00 PM")], NOW), { text: "Friday, Nov 13 at 11:00 AM", soon: false });
  assert.equal(kids.nextSit([], NOW), null);
  assert.equal(kids.nextSit(undefined, NOW), null);
});

test("nextSit: a sit under way still counts, a finished one does not, and the earliest wins", () => {
  assert.equal(kids.nextSit([sit("2026-11-06", "1:00 PM", "3:00 PM")], NOW).text, "Today 1:00 PM", "under way");
  assert.equal(kids.nextSit([sit("2026-11-06", "9:00 AM", "11:00 AM")], NOW), null, "already over");
  assert.equal(kids.nextSit([sit("2026-11-05", "3:00 PM", "7:00 PM")], NOW), null, "yesterday");
  const many = [sit("2026-11-20", "3:00 PM", "4:00 PM"), sit("2026-11-07", "6:00 PM", "9:00 PM"), sit("2026-11-07", "8:00 AM", "9:00 AM")];
  assert.equal(kids.nextSit(many, NOW).text, "Tomorrow 8:00 AM");
  // 12-hour edge cases, and a row with no usable time is skipped.
  assert.equal(kids.nextSit([sit("2026-11-07", "12:00 AM", "1:00 AM")], NOW).text, "Tomorrow 12:00 AM");
  assert.equal(kids.nextSit([sit("2026-11-07", "12:30pm", "")], NOW).text, "Tomorrow 12:30 PM");
  assert.equal(kids.nextSit([sit("2026-11-07", "", "")], NOW), null);
});

test("initials and names", () => {
  assert.equal(kids.initials("Jack Thomas"), "JT");
  assert.equal(kids.initials("  kylie  "), "K");
  assert.equal(kids.initials("Ana María de la Cruz"), "AM");
  assert.equal(kids.initials(""), "?");
  assert.equal(kids.displayName({ name: "  " }), "Child");
  assert.equal(kids.firstName({ name: "Jack Thomas" }), "Jack");
  assert.equal(kids.namesList([{ name: "Jack" }]), "Jack");
  assert.equal(kids.namesList([{ name: "Jack T" }, { name: "Kylie T" }]), "Jack and Kylie");
  assert.equal(kids.namesList([{ name: "A" }, { name: "B" }, { name: "C" }]), "A, B, and C");
  assert.equal(kids.namesList([{ name: "A" }, { name: "B" }], "or"), "A or B");
  assert.equal(kids.emergencyText([{ name: "Jack T" }, { name: "Kylie" }]), "If Jack or Kylie is in danger, not breathing, or having a severe allergic reaction, call 911 first.");
  assert.equal(kids.emergencyText([{ name: "Jack" }, { name: "" }]), "If a child is in danger, not breathing, or having a severe allergic reaction, call 911 first.");
  assert.equal(kids.emergencyText([]), "If a child is in danger, not breathing, or having a severe allergic reaction, call 911 first.");
  assert.deepEqual(kids.detailParts({ age: "Age 3", stage: " " }), ["Age 3"]);
  assert.deepEqual(kids.detailParts({ age: "Age 3", stage: "Preschooler" }), ["Age 3", "Preschooler"]);
});

test("ageText, displayParts, familyBase: Children tab display only (Figma hi-fi)", () => {
  assert.equal(kids.ageText("Age 3"), "3 years old");
  assert.equal(kids.ageText("Age 1"), "1 year old");
  assert.equal(kids.ageText("11 months"), "11 months old");
  assert.equal(kids.ageText("18 mo"), "18 months old");
  assert.equal(kids.ageText("2 years 6 months"), "2 years old");
  assert.equal(kids.ageText("Toddler"), "Toddler");
  assert.equal(kids.ageText(""), "");
  assert.deepEqual(kids.displayParts({ age: "Age 6", stage: "1st Grader" }), ["6 years old", "1st Grader"]);
  assert.deepEqual(kids.displayParts({ age: "", stage: "Infant" }), ["Infant"]);
  assert.equal(kids.familyBase("Thomas family"), "Thomas");
  assert.equal(kids.familyBase("The Kim Family"), "Kim");
  assert.equal(kids.familyBase("McDonald"), "McDonald");
  assert.equal(kids.familyBase("Family"), "Family");
});

test("sortChildren: position, then oldest, then id, like the database's first child", () => {
  const sorted = kids.sortChildren([
    { id: "b", position: 0, createdAt: "2026-01-02" },
    { id: "c", position: -1, createdAt: "2026-01-03" },
    { id: "a", position: 0, createdAt: "2026-01-02" },
    { id: "d", position: 0, createdAt: "2026-01-01" },
  ]);
  assert.deepEqual(sorted.map((c) => c.id), ["c", "d", "a", "b"]);
});

const rows = {
  children: [
    { id: "k2", name: "Kylie", age_label: "Age 6", stage_label: "1st Grader", pinned_note: "Cold", position: 1, created_at: "2" },
    { id: "k1", name: "Jack", age_label: "Age 3", stage_label: "", pinned_note: "", position: 0, created_at: "1" },
  ],
  care: [
    { id: "f1", category: "food", title: "Nut-free", detail: "No nuts", severity: "Severe", child_id: "k1" },
    { id: "f2", category: "food", title: "Dairy", detail: "", severity: "Mild", child_id: "k1" },
    { id: "p1", category: "preferences", title: "Reading", detail: "Books", severity: null, child_id: "k2" },
    { id: "w1", category: "where", title: "EpiPen", detail: "Cabinet", severity: null, child_id: null },
    { id: "x1", category: "food", title: "Orphan", detail: "", severity: null, child_id: "gone" },
  ],
};

test("fromRows: each child gets only its own per-child items, in the database's order", () => {
  const children = kids.fromRows(rows.children, rows.care);
  assert.deepEqual(children.map((c) => c.id), ["k1", "k2"]);
  const [jack, kylie] = children;
  assert.deepEqual(jack.food.map((f) => [f.name, f.severity, f.severityClass]), [["Nut-free", "Severe", "badge--severe"], ["Dairy", "Mild", "badge--mild"]]);
  assert.deepEqual(kylie.preferences, [{ id: "p1", title: "Reading", detail: "Books" }]);
  assert.deepEqual([kylie.stage, kylie.pinnedNote], ["1st Grader", "Cold"]);
  assert.equal(children.flatMap((c) => c.food).some((f) => f.id === "x1"), false, "an item whose child is gone is dropped");
  assert.equal(children.some((c) => c.where), false, "where things are stays family-wide");
  assert.deepEqual(kids.severeAllergies(jack), ["Nut-free"]);
  assert.equal(kids.hasAnyInfo(kylie), true);
  assert.equal(kids.hasAnyInfo({ food: [], preferences: [], instructions: [] }), false);
});

function emptyData() {
  return {
    child: { name: "x", dateLabel: "Fri, Nov 6", shiftTime: "3:00pm - 7:00pm" },
    allergies: { items: [], careNote: null },
    categories: { preferences: { items: [] }, instructions: { items: [] } },
  };
}

test("flatten: family-wide lists name the child only when there are several, and data.child is the first", () => {
  const data = emptyData();
  data.children = kids.fromRows(rows.children, rows.care);
  kids.flatten(data);
  assert.deepEqual(data.allergies.items.map((i) => [i.name, i.childName]), [["Nut-free", "Jack"], ["Dairy", "Jack"]]);
  assert.deepEqual(data.categories.preferences.items.map((i) => [i.title, i.childId, i.childName]), [["Reading", "k2", "Kylie"]]);
  assert.deepEqual(data.child, { name: "Jack", age: "Age 3", avatar: null, dateLabel: "Fri, Nov 6", shiftTime: "3:00pm - 7:00pm" });
  assert.equal(data.allergies.careNote, null);

  const one = emptyData();
  one.children = kids.fromRows([rows.children[1]], rows.care);
  kids.flatten(one);
  assert.equal(one.allergies.items[0].childName, "", "one child: no label");
  // A child's own list is not changed by tagging the family-wide copy.
  assert.equal("childName" in one.children[0].food[0], false);
});

test("flatten: care notes and a family with no children", () => {
  const data = emptyData();
  data.children = [
    { id: "a", name: "Jack T", position: 0, careNote: "EpiPen in the cabinet", food: [], preferences: [], instructions: [] },
    { id: "b", name: "Kylie T", position: 1, careNote: "", food: [], preferences: [], instructions: [] },
  ];
  kids.flatten(data);
  assert.equal(data.allergies.careNote, "Jack: EpiPen in the cabinet");

  const none = emptyData();
  none.children = [];
  kids.flatten(none);
  assert.equal(none.child.name, "Child");
  assert.deepEqual(none.allergies.items, []);
  assert.equal(kids.findChild(none, "a"), null);
});

test("nextSit: an overnight sit (end before start) counts until it ends the next day (SI-80)", () => {
  const night = sit("2026-11-06", "7:00 PM", "1:00 AM");
  const saturday = sit("2026-11-07", "3:00 PM", "5:00 PM");
  // 21:00 on Friday: the sit is under way although its end time reads earlier.
  assert.equal(kids.nextSit([night], new Date(2026, 10, 6, 21, 0)).text, "Today 7:00 PM");
  // 00:30 on Saturday: Friday's sit is still under way.
  assert.deepEqual(kids.nextSit([night, saturday], new Date(2026, 10, 7, 0, 30)), { text: "Now until 1:00 AM", soon: true });
  // 01:00 on Saturday: it is over, so the next one shows.
  assert.equal(kids.nextSit([night, saturday], new Date(2026, 10, 7, 1, 0)).text, "Today 3:00 PM");
  // Yesterday's same-day sit never carries over.
  assert.equal(kids.nextSit([sit("2026-11-06", "3:00 PM", "7:00 PM")], new Date(2026, 10, 7, 0, 30)), null);
});

test("allergyTag: Severe and Mild as in Figma 2117:1549; Moderate keeps its own word", () => {
  assert.deepEqual(kids.allergyTag("Severe"), { label: "Severe", tone: "severe", icon: true });
  assert.deepEqual(kids.allergyTag("Mild"), { label: "Mild", tone: "mild", icon: false });
  // The database also allows Moderate; it is neither shown as Mild nor as Severe.
  assert.deepEqual(kids.allergyTag("Moderate"), { label: "Moderate", tone: "moderate", icon: false });
  assert.deepEqual(kids.allergyTag(" severe "), { label: "Severe", tone: "severe", icon: true });
  assert.deepEqual(kids.allergyTag("Life-threatening"), { label: "Life-threatening", tone: "neutral", icon: false });
  assert.equal(kids.allergyTag(""), null);
  assert.equal(kids.allergyTag(null), null);
  assert.equal(kids.allergyTag(undefined), null);
});

test("orderFamilies: the current family first, then the others by next sit, none last (Figma 210:155)", () => {
  const fam = (id, name, appointments) => ({ id, name, appointments });
  const thomas = fam("t", "Thomas family", [sit("2026-11-13", "3:00 PM", "7:00 PM")]);
  const rivera = fam("r", "Rivera family", [sit("2026-11-07", "3:15 PM", "6:00 PM")]);
  const kim = fam("k", "Kim family", []);
  const adams = fam("a", "Adams family", [sit("2026-11-01", "3:00 PM", "4:00 PM")]); // only past sits
  const mcd = fam("m", "McDonald family", [sit("2026-11-07", "9:00 AM", "10:00 AM")]);
  const order = (list, active, now) => kids.orderFamilies(list, active, now || NOW).map((f) => f.id);
  // The current family leads even with no sit; the rest by their next sit, then by name.
  assert.deepEqual(order([kim, thomas, rivera, mcd, adams], "k"), ["k", "m", "r", "t", "a"]);
  assert.deepEqual(order([kim, thomas, rivera, mcd, adams], "t"), ["t", "m", "r", "a", "k"]);
  // A sit under way overnight (yesterday's date) counts as the soonest.
  const night = fam("n", "Night family", [sit("2026-11-06", "7:00 PM", "1:00 AM")]);
  assert.deepEqual(order([rivera, night], "x", new Date(2026, 10, 7, 0, 30)), ["n", "r"]);
  // An unknown current id, an empty list, and no list at all.
  assert.deepEqual(order([kim, rivera], "nope"), ["r", "k"]);
  assert.deepEqual(kids.orderFamilies([], "t"), []);
  assert.deepEqual(kids.orderFamilies(undefined, "t"), []);
  // A copy: the input order is untouched.
  const input = [kim, rivera];
  kids.orderFamilies(input, "r", NOW);
  assert.deepEqual(input.map((f) => f.id), ["k", "r"]);
});

// SI-92 to SI-96: meals in the schedule show the children's allergies.
const jack = {
  id: "jack",
  name: "Jack Thomas",
  food: [
    { name: "Dairy-free", severity: "Mild" },
    { name: "Gluten-free", severity: "Severe" },
    { name: "Sesame", severity: "" },
    { name: "Egg", severity: "Moderate" },
  ],
  preferences: [{ title: "Favorite foods", detail: "Apples" }],
};
const kylie = { id: "kylie", name: "Kylie Thomas", food: [], preferences: [] };
const sofia = { id: "sofia", name: "Sofia", food: [], preferences: [{ title: "Reading", detail: "" }] };

test("isMealTitle: the meal words as whole words, any case, plurals included", () => {
  for (const title of ["Breakfast", "brunch", "LUNCH", "Dinner", "Supper", "After-school snack", "Snack time", "Pack snacks", "Meal prep", "Bottle", "Feeding", "Feed the baby", "Lunch/nap"]) {
    assert.equal(kids.isMealTitle(title), true, title);
  }
  for (const title of ["Snackbar visit", "Feedback call", "Playground", "Wind down", "Bottleneck", "", null, undefined, "Lunchbox"]) {
    assert.equal(kids.isMealTitle(title), false, String(title));
  }
  assert.ok(kids.MEAL_WORDS.includes("supper"));
});

test("childrenForActivity: the named children, else the whole family", () => {
  const all = [jack, kylie];
  assert.deepEqual(kids.childrenForActivity({ childIds: ["kylie"] }, all), [kylie]);
  assert.deepEqual(kids.childrenForActivity({ childIds: [] }, all), all);
  assert.deepEqual(kids.childrenForActivity({}, all), all, "home tasks have no child scope");
  assert.deepEqual(kids.childrenForActivity({ childIds: ["gone"] }, all), all, "an unknown id falls back to everyone");
  assert.deepEqual(kids.childrenForActivity({ childIds: ["jack"] }, undefined), []);
});

test("childAllergyInfo: allergies most serious first, preferences, and none", () => {
  const info = kids.childAllergyInfo(jack);
  assert.deepEqual(info.allergies.map((item) => item.name), ["Gluten-free", "Egg", "Dairy-free", "Sesame"]);
  assert.equal(info.preferences.length, 1);
  assert.equal(info.none, false);
  assert.equal(kids.childAllergyInfo(kylie).none, true);
  assert.equal(kids.childAllergyInfo(sofia).none, false, "preferences only is not none");
  assert.equal(kids.childAllergyInfo(undefined).none, true);
  assert.equal(jack.food[0].name, "Dairy-free", "the child's own list is not reordered");
});

test("allergySummary: the meal tag's words and tone", () => {
  assert.equal(kids.allergySummary([kylie]), null, "no allergies, no tag");
  assert.equal(kids.allergySummary([]), null);
  const mixed = kids.allergySummary([jack, kylie]);
  assert.deepEqual(mixed, { total: 4, severe: 1, label: "4 allergies, 1 Severe", tone: "severe", icon: true });
  const mild = kids.allergySummary([{ food: [{ name: "Dairy", severity: "Mild" }] }]);
  assert.deepEqual(mild, { total: 1, severe: 0, label: "1 allergy", tone: "mild", icon: false });
  assert.equal(kids.allergySummary([{ food: [{ name: "Nuts", severity: "Severe" }, { name: "Gluten", severity: "Severe" }] }]).label, "2 Severe allergies");
  assert.equal(kids.allergySummary([{ food: [{ name: "Corn", severity: "" }] }]).tone, "neutral");
});

test("childrenPhrase: one child as before, several named together, else the children", () => {
  const kid = (name) => ({ name });
  assert.deepEqual(kids.childrenPhrase([kid("Maya Lopez")]), { text: "Maya", plural: false });
  assert.deepEqual(kids.childrenPhrase([kid("")]), { text: "Child", plural: false }, "one unnamed child keeps today's wording");
  assert.deepEqual(kids.childrenPhrase([kid("Maya Lopez"), kid("Leo Lopez")]), { text: "Maya and Leo", plural: true });
  assert.deepEqual(kids.childrenPhrase([kid("Maya"), kid("Leo"), kid("Sam")]), { text: "Maya, Leo, and Sam", plural: true });
  const fallback = { text: "the children", plural: true };
  assert.deepEqual(kids.childrenPhrase([]), fallback, "no children yet");
  assert.deepEqual(kids.childrenPhrase(undefined), fallback);
  assert.deepEqual(kids.childrenPhrase([kid("Maya"), kid("  ")]), fallback, "a child with no name yet");
  assert.deepEqual(kids.childrenPhrase([kid("Sam A"), kid("sam B")]), fallback, "two first names the same");
  assert.deepEqual(kids.childrenPhrase([kid("Maximiliana"), kid("Bartholomew"), kid("Constantine")]), fallback, "too long");
  assert.deepEqual(kids.childrenPhrase([kid("Maximiliana"), kid("Bartholomew")], 40), { text: "Maximiliana and Bartholomew", plural: true });
});

test("dayHeading: the parent's Today heading names every child", () => {
  assert.equal(kids.dayHeading([{ name: "Jack Thomas" }]), "Jack's day");
  assert.equal(kids.dayHeading([{ name: "Jack Thomas" }, { name: "Kylie Thomas" }]), "Jack and Kylie's day");
  assert.equal(kids.dayHeading([{ name: "Maya" }, { name: "Leo" }, { name: "Sam" }]), "Maya, Leo, and Sam's day");
  assert.equal(kids.dayHeading([{ name: "Maya" }, { name: "" }]), "The children's day");
  assert.equal(kids.dayHeading([]), "Today", "no children yet: a neutral heading");
});

test("photoFileLabel: short and safe for a file name", () => {
  assert.equal(kids.photoFileLabel([{ name: "Jack Thomas" }], "Thomas family"), "jack", "one child: the first name, as before");
  assert.equal(kids.photoFileLabel([{ name: "Zoë" }], ""), "zoe", "accents folded");
  assert.equal(kids.photoFileLabel([{ name: "Søren" }], ""), "soren", "letters NFD does not split are folded by hand");
  assert.equal(kids.photoFileLabel([{ name: "Łukasz" }], ""), "lukasz");
  assert.equal(kids.photoFileLabel([{ name: "Strauß" }], ""), "strauss");
  assert.equal(
    kids.photoFileLabel([{ name: "Maya" }, { name: "" }], "李家"),
    "family",
    "several children, one unnamed, family name unusable: never one child's name",
  );
  assert.equal(kids.photoFileLabel([{ name: "Jack" }, { name: "Kylie" }], "Thomas family"), "thomas");
  assert.equal(kids.photoFileLabel([{ name: "Jack" }, { name: "Kylie" }], "The O'Brien-Smith Family"), "o-brien-smith");
  assert.equal(kids.photoFileLabel([{ name: "Maya" }, { name: "Leo" }], ""), "maya-leo", "no family name: every first name");
  assert.equal(kids.photoFileLabel([{ name: "Maya" }, { name: "" }], "  "), "family", "one of two unnamed: not one child's name");
  assert.equal(kids.photoFileLabel([{ name: "Wolfeschlegelsteinhausenbergerdorff" }], ""), "wolfeschlegelsteinhausen");
  assert.equal(kids.photoFileLabel([{ name: "Ana" }, { name: "Bo" }], "A very long family name that goes on"), "a-very-long-family-name");
  assert.equal(kids.photoFileLabel([{ name: "小明" }], ""), "family", "nothing usable left");
  assert.equal(kids.photoFileLabel([], ""), "family");
});

test("childrenPhrase: the 32-character limit and is/are", () => {
  const atLimit = [{ name: "Alexandria" }, { name: "Bartholomew" }]; // "Alexandria and Bartholomew" (26)
  assert.deepEqual(kids.childrenPhrase(atLimit, 26), { text: "Alexandria and Bartholomew", plural: true });
  assert.deepEqual(kids.childrenPhrase(atLimit, 25), { text: "the children", plural: true });
  assert.equal(kids.childrenPhrase([{ name: "Maya" }]).plural, false, "one child takes \"seems\"");
  assert.equal(kids.childrenPhrase([{ name: "Maya" }, { name: "Leo" }]).plural, true, "several take \"seem\"");
  assert.deepEqual(kids.childrenPhrase([{ name: "Maya" }, null]), { text: "the children", plural: true }, "a missing entry");
});

test("albumEmptyText: the empty photo album names the children, else your child or your children", () => {
  const kid = (name) => ({ name });
  const text = (who) => `No photos yet. Capture a moment with ${who}!`;
  assert.equal(kids.albumEmptyText([kid("Jack Thomas"), kid("Kylie Thomas")]), text("Jack and Kylie"));
  assert.equal(kids.albumEmptyText([kid("Maya")]), text("Maya"));
  assert.equal(kids.albumEmptyText([kid("A"), kid("B"), kid("C")]), text("A, B, and C"));
  assert.equal(kids.albumEmptyText([kid("")]), text("your child"), "one child with no name yet");
  assert.equal(kids.albumEmptyText([kid("Jack"), kid("")]), text("your children"), "a child with no name yet");
  assert.equal(kids.albumEmptyText([kid("Sam A"), kid("Sam B")]), text("your children"), "same first name");
  assert.equal(kids.albumEmptyText([kid("Bartholomew"), kid("Maximiliana"), kid("Constantine")]), text("your children"), "too long");
  assert.equal(kids.albumEmptyText([]), text("your children"), "no children yet");
  assert.equal(kids.albumEmptyText(undefined), text("your children"));
  assert.doesNotMatch(kids.albumEmptyText([kid("Jack"), kid("Kylie")]), /—/, "no em dash");
});
