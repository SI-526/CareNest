// Unit tests for momentSwitchState and photoSettingsChange in js/photo-settings.js: the Photo
// check-in switch on Family info. Turning Allow photos off turns both off (and saves both off);
// turning it back on leaves Photo check-in off but usable, until the parent turns it on.
// Run: cd tests && node --test moment-switch.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { momentSwitchState, photoSettingsChange } = require("../js/photo-settings.js");

test("with Allow photos on, Photo check-in shows its saved value and can be changed", () => {
  assert.deepEqual(momentSwitchState({ photosAllowed: true, momentPrompts: true }), { checked: true, disabled: false });
  assert.deepEqual(momentSwitchState({ photosAllowed: true, momentPrompts: false }), { checked: false, disabled: false });
});

test("with Allow photos off, Photo check-in shows off and disabled, even if an old row says on", () => {
  assert.deepEqual(momentSwitchState({ photosAllowed: false, momentPrompts: true }), { checked: false, disabled: true });
  assert.deepEqual(momentSwitchState({ photosAllowed: false, momentPrompts: false }), { checked: false, disabled: true });
});

test("missing values count as on, like fromRow", () => {
  assert.deepEqual(momentSwitchState({}), { checked: true, disabled: false });
  assert.deepEqual(momentSwitchState(undefined), { checked: true, disabled: false });
  assert.deepEqual(momentSwitchState({ photosAllowed: false }), { checked: false, disabled: true });
});

test("turning Allow photos off saves both off in one change", () => {
  assert.deepEqual(photoSettingsChange("photosAllowed", false), { photosAllowed: false, momentPrompts: false });
});

test("turning Allow photos back on leaves Photo check-in off but enabled until the parent changes it", () => {
  const change = photoSettingsChange("photosAllowed", true);
  assert.deepEqual(change, { photosAllowed: true, momentPrompts: false });
  const after = { photosAllowed: false, momentPrompts: true, ...change };
  assert.deepEqual(momentSwitchState(after), { checked: false, disabled: false });
  const turnedOn = { ...after, ...photoSettingsChange("momentPrompts", true) };
  assert.deepEqual(momentSwitchState(turnedOn), { checked: true, disabled: false });
});

test("Photo check-in on its own saves only itself", () => {
  assert.deepEqual(photoSettingsChange("momentPrompts", true), { momentPrompts: true });
  assert.deepEqual(photoSettingsChange("momentPrompts", false), { momentPrompts: false });
});

// photoSwitches(values, saving): what both switches show while a change saves. saving is the
// set of keys whose save is on its way. Linkage is one way: flipping Allow photos may change
// Photo check-in, but flipping Photo check-in never touches Allow photos (owner's phone check,
// Dec 10: Allow photos flashed grey while Photo check-in saved).
const { photoSwitches } = require("../js/photo-settings.js");

test("saving Photo check-in leaves Allow photos exactly as it was", () => {
  const before = photoSwitches({ photosAllowed: true, momentPrompts: true }, new Set());
  const during = photoSwitches({ photosAllowed: true, momentPrompts: false }, new Set(["momentPrompts"]));
  const after = photoSwitches({ photosAllowed: true, momentPrompts: false }, new Set());
  assert.deepEqual(before.photos, { checked: true, disabled: false, busy: false });
  assert.deepEqual(during.photos, before.photos);
  assert.deepEqual(after.photos, before.photos);
  // Only the flipped switch is busy: it can't be flipped again until saved, but keeps its look.
  assert.deepEqual(during.moment, { checked: false, disabled: false, busy: true });
  assert.deepEqual(after.moment, { checked: false, disabled: false, busy: false });
});

test("saving Allow photos also holds Photo check-in, which it changes", () => {
  const off = photoSwitches({ photosAllowed: false, momentPrompts: false }, new Set(["photosAllowed"]));
  assert.deepEqual(off.photos, { checked: false, disabled: false, busy: true });
  assert.deepEqual(off.moment, { checked: false, disabled: true, busy: true });
  const on = photoSwitches({ photosAllowed: true, momentPrompts: false }, new Set(["photosAllowed"]));
  assert.deepEqual(on.moment, { checked: false, disabled: false, busy: true });
});

test("with nothing saving and Allow photos off, only Photo check-in is disabled", () => {
  const s = photoSwitches({ photosAllowed: false, momentPrompts: true });
  assert.deepEqual(s.photos, { checked: false, disabled: false, busy: false });
  assert.deepEqual(s.moment, { checked: false, disabled: true, busy: false });
});
