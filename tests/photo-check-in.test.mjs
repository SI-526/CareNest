// Unit tests for js/photo-settings.js: the photo check-in card's words (names joined naturally)
// and whether the card is due (no deadline; never while Photo check-in or Allow photos is off).
// Run: cd tests && node --test photo-check-in.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { PHOTOS_OFF_TEXT, fromRow, joinNames, checkInText, promptStatus } = require("../js/photo-settings.js");

test("children's names are joined the way people say them", () => {
  assert.equal(joinNames([]), "");
  assert.equal(joinNames(["Jack"]), "Jack");
  assert.equal(joinNames(["Jack", "Kylie"]), "Jack and Kylie");
  assert.equal(joinNames(["A", "B", "C"]), "A, B and C");
  assert.equal(joinNames(["Ava", "Ben", "Cal", "Dee"]), "Ava, Ben, Cal and Dee");
  assert.equal(joinNames(["Jack", "", "  ", null, "Kylie"]), "Jack and Kylie", "blank names are skipped");
  assert.equal(joinNames(undefined), "");
});

test("the check-in card uses the parent's and children's first names", () => {
  assert.equal(
    checkInText("Mary Ann Thomas", ["Jack Thomas", "Kylie Thomas"]),
    "Mary would be grateful to receive a few photos of your day with Jack and Kylie and welcomes you to share them here.",
  );
  assert.equal(
    checkInText("Ana Rivera", ["Sofia Rivera"]),
    "Ana would be grateful to receive a few photos of your day with Sofia and welcomes you to share them here.",
  );
  assert.equal(
    checkInText("Sam", ["A", "B", "C"]),
    "Sam would be grateful to receive a few photos of your day with A, B and C and welcomes you to share them here.",
  );
});

test("the card still reads naturally without names", () => {
  assert.equal(
    checkInText("", ["Jack"]),
    "The family would be grateful to receive a few photos of your day with Jack and welcomes you to share them here.",
  );
  assert.equal(
    checkInText("Mary", []),
    "Mary would be grateful to receive a few photos of your day and welcomes you to share them here.",
  );
  assert.equal(
    checkInText(null, [""]),
    "The family would be grateful to receive a few photos of your day and welcomes you to share them here.",
  );
});

test("no countdown or deadline words, and no em dashes, in the copy", () => {
  const text = checkInText("Mary", ["Jack", "Kylie"]) + PHOTOS_OFF_TEXT;
  assert.doesNotMatch(text, /minute|second|left|late|hurry|now!/i);
  assert.doesNotMatch(text, /\u2014/);
  assert.equal(PHOTOS_OFF_TEXT, "Photos are turned off for this family.");
});

test("settings default to on; only an explicit false turns one off", () => {
  assert.deepEqual(fromRow(null), { momentPrompts: true, photosAllowed: true });
  assert.deepEqual(fromRow({}), { momentPrompts: true, photosAllowed: true }, "a row read before the migration");
  assert.deepEqual(fromRow({ moment_prompts: false, photos_allowed: true }), { momentPrompts: false, photosAllowed: true });
  assert.deepEqual(fromRow({ moment_prompts: true, photos_allowed: false }), { momentPrompts: true, photosAllowed: false });
  assert.deepEqual(fromRow({ momentPrompts: false, photosAllowed: false }), { momentPrompts: false, photosAllowed: false }, "the demo store's shape");
});

const MOMENT_AT = Date.UTC(2026, 11, 9, 16, 0, 0);
const shift = (extra = {}) => ({
  active: true,
  visit: { id: "v1", momentAt: MOMENT_AT },
  moment: null,
  momentPrompts: true,
  photosAllowed: true,
  ...extra,
});

test("the card is due from the prompt time on, with no deadline", () => {
  assert.deepEqual(promptStatus(shift(), MOMENT_AT - 1), { state: "waiting", momentAt: MOMENT_AT });
  assert.deepEqual(promptStatus(shift(), MOMENT_AT), { state: "due", momentAt: MOMENT_AT });
  const hoursLater = promptStatus(shift(), MOMENT_AT + 5 * 3600 * 1000);
  assert.deepEqual(hoursLater, { state: "due", momentAt: MOMENT_AT }, "still due hours later");
  assert.ok(!("late" in hoursLater) && !("deadline" in hoursLater), "no late state, no deadline");
});

test("Photo check-in off, or Allow photos off, means no card", () => {
  const later = MOMENT_AT + 60000;
  assert.equal(promptStatus(shift({ momentPrompts: false }), later).state, "off");
  assert.equal(promptStatus(shift({ photosAllowed: false }), later).state, "off");
  assert.equal(promptStatus(shift({ momentPrompts: false, photosAllowed: false }), later).state, "off");
  assert.equal(promptStatus(shift({ momentPrompts: false }), MOMENT_AT - 1).state, "off", "not even waiting");
  // Turning it back on mid-shift brings the card back at the shift's own time.
  assert.equal(promptStatus(shift({ momentPrompts: true }), later).state, "due");
});

test("no card once shared, without an open shift, or without a prompt time yet", () => {
  const later = MOMENT_AT + 60000;
  assert.equal(promptStatus(shift({ moment: { id: "m1" } }), later).state, "posted");
  assert.equal(promptStatus(shift({ active: false }), later).state, "none");
  assert.equal(promptStatus(shift({ visit: null }), later).state, "none");
  assert.equal(promptStatus(null, later).state, "none");
  assert.equal(promptStatus(shift({ visit: { id: "v1", momentAt: NaN } }), later).state, "waiting");
});
