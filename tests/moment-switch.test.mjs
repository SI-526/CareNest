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
