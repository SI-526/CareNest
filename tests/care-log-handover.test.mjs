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

// The sitter's writer: offered while the shift's date is within today UTC plus or minus one day
// (the database policy "Members can write handoff notes"), saved trimmed, at most 3000 characters.
const NOON = Date.parse("2026-12-03T12:00:00Z");

test("the note can be written for yesterday, today, and tomorrow (UTC)", () => {
  assert.equal(careLog.handoverEditable({ date: "2026-12-02" }, NOON), true);
  assert.equal(careLog.handoverEditable({ date: "2026-12-03" }, NOON), true);
  assert.equal(careLog.handoverEditable({ date: "2026-12-04" }, NOON), true);
});

test("older or later shifts are read-only", () => {
  assert.equal(careLog.handoverEditable({ date: "2026-12-01" }, NOON), false);
  assert.equal(careLog.handoverEditable({ date: "2026-12-05" }, NOON), false);
});

test("the window follows the UTC day, not the local one", () => {
  const lateUtc = Date.parse("2026-12-03T23:59:59Z");
  const earlyUtc = Date.parse("2026-12-04T00:00:00Z");
  assert.equal(careLog.handoverEditable({ date: "2026-12-02" }, lateUtc), true);
  assert.equal(careLog.handoverEditable({ date: "2026-12-02" }, earlyUtc), false);
  assert.equal(careLog.handoverEditable({ date: "2026-12-05" }, earlyUtc), true);
});

test("no shift or no usable date is not editable", () => {
  assert.equal(careLog.handoverEditable(null, NOON), false);
  assert.equal(careLog.handoverEditable({}, NOON), false);
  assert.equal(careLog.handoverEditable({ date: "" }, NOON), false);
  assert.equal(careLog.handoverEditable({ date: "Dec 3" }, NOON), false);
});

test("a saved note is trimmed at the ends and keeps its line breaks", () => {
  assert.deepEqual(careLog.checkHandover("  Pickup at 8.\nBath done.\n\n"), { note: "Pickup at 8.\nBath done.", error: "" });
});

test("an empty or blank note clears it", () => {
  assert.deepEqual(careLog.checkHandover(""), { note: "", error: "" });
  assert.deepEqual(careLog.checkHandover(" \n\t "), { note: "", error: "" });
  assert.deepEqual(careLog.checkHandover(null), { note: "", error: "" });
});

test("up to 3000 characters, counted like the database (not UTF-16 units)", () => {
  assert.equal(careLog.MAX_HANDOVER, 3000);
  assert.equal(careLog.checkHandover("a".repeat(3000)).error, "");
  assert.match(careLog.checkHandover("a".repeat(3001)).error, /up to 3000 characters/);
  // 3000 emoji are 6000 UTF-16 units but 3000 characters for char_length().
  assert.equal(careLog.checkHandover("\u{1F600}".repeat(3000)).error, "");
  // Spaces at the ends don't count against the limit.
  assert.equal(careLog.checkHandover(` ${"a".repeat(3000)} `).error, "");
});
