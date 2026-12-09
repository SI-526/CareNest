// Unit tests for js/todo-edited.js: the tooltip and accessible text of the "Edited" label on a
// to-do. No database needed: `npm run test:unit`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

process.env.TZ = "America/New_York";

const require = createRequire(import.meta.url);
const { editedTitle } = require("../js/todo-edited.js");

// The same clock format as CareNestUI.formatTime in js/app.js.
const formatTime = (ms) => {
  const d = new Date(ms);
  const h = d.getHours();
  return `${h % 12 === 0 ? 12 : h % 12}:${String(d.getMinutes()).padStart(2, "0")} ${h >= 12 ? "PM" : "AM"}`;
};

const NOW = new Date(2026, 11, 3, 16, 0).getTime();

test("an edit today gives just the time", () => {
  assert.equal(editedTitle(new Date(2026, 11, 3, 15, 42).getTime(), NOW, formatTime), "Edited at 3:42 PM");
});

test("an edit on another day this year gives the day and time", () => {
  assert.equal(editedTitle(new Date(2026, 11, 2, 15, 42).getTime(), NOW, formatTime), "Edited Dec 2, 3:42 PM");
});

test("an edit in another year adds the year", () => {
  assert.equal(editedTitle(new Date(2025, 11, 2, 9, 5).getTime(), NOW, formatTime), "Edited Dec 2, 2025, 9:05 AM");
});

test("an ISO string from the database reads in local time", () => {
  // 00:30 UTC on Dec 4 is 7:30 PM Dec 3 in New York: still today, not tomorrow.
  const evening = new Date(2026, 11, 3, 21, 0).getTime();
  assert.equal(editedTitle("2026-12-04T00:30:00+00:00", evening, formatTime), "Edited at 7:30 PM");
});

test("no time, or a bad one, gives no text", () => {
  assert.equal(editedTitle(null, NOW, formatTime), "");
  assert.equal(editedTitle(undefined, NOW, formatTime), "");
  assert.equal(editedTitle("", NOW, formatTime), "");
  assert.equal(editedTitle("not a date", NOW, formatTime), "");
});
