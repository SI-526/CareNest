// Unit tests for js/care-log.js saveErrorText (SI-85): the message shown when a Care Log entry
// fails to save. No database needed: `npm run test:unit`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const careLog = require("../js/care-log.js");

const GENERIC = "Something went wrong. Please try again.";

test("a new entry that fails to save", () => {
  assert.equal(careLog.saveErrorText({ editing: false }, GENERIC), "Your entry couldn't be saved. Please try again.");
});

test("changes to an entry that fail to save", () => {
  assert.equal(careLog.saveErrorText({ editing: true }, GENERIC), "Your changes couldn't be saved. Please try again.");
});

test("a photo that fails to upload, new entry or edit", () => {
  const text = "Your photo couldn't be uploaded. Please try again.";
  assert.equal(careLog.saveErrorText({ photoFailed: true }, GENERIC), text);
  assert.equal(careLog.saveErrorText({ editing: true, photoFailed: true }, GENERIC), text);
});

test("a specific reason follows the sentence", () => {
  assert.equal(
    careLog.saveErrorText({ editing: false }, "This shift has ended."),
    "Your entry couldn't be saved. Please try again. This shift has ended."
  );
  assert.equal(
    careLog.saveErrorText({ photoFailed: true }, "This photo is too large (5 MB at most). Try a smaller one."),
    "Your photo couldn't be uploaded. Please try again. This photo is too large (5 MB at most). Try a smaller one."
  );
});

test("no reason or a blank one shows the sentence alone", () => {
  assert.equal(careLog.saveErrorText({}, ""), "Your entry couldn't be saved. Please try again.");
  assert.equal(careLog.saveErrorText({}, undefined), "Your entry couldn't be saved. Please try again.");
  assert.equal(careLog.saveErrorText(null, "  "), "Your entry couldn't be saved. Please try again.");
});
