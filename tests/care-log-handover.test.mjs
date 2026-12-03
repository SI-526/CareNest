// Unit tests for js/care-log.js, Shift Handover Readiness (Figma 303:634): the card at the end of
// a child's Shift Timeline shows the shift's handoff note (visits.handoff_note) and is hidden when
// there is no note. No database needed: `npm run test:unit`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const careLog = require("../js/care-log.js");

test("the note is shown as written, trimmed at the ends", () => {
  const note = "Dad pickup scheduled for 8:00pm. All mandatory health notes and meal milestones completed.";
  assert.equal(careLog.handoverText({ handoffNote: note }), note);
  assert.equal(careLog.handoverText({ handoffNote: "  Pickup at 8.\n" }), "Pickup at 8.");
});

test("line breaks inside the note are kept", () => {
  assert.equal(careLog.handoverText({ handoffNote: "Pickup at 8.\nBath done." }), "Pickup at 8.\nBath done.");
});

test("no note, a blank note, or no shift hides the card", () => {
  assert.equal(careLog.handoverText({ handoffNote: "" }), "");
  assert.equal(careLog.handoverText({ handoffNote: " \n\t " }), "");
  assert.equal(careLog.handoverText({}), "");
  assert.equal(careLog.handoverText(null), "");
  assert.equal(careLog.handoverText(undefined), "");
  assert.equal(careLog.handoverText({ handoffNote: null }), "");
});
