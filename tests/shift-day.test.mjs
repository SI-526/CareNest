// Unit tests for js/shift-day.js: a shift is labelled by the local day it started, not by the UTC
// day js/shift-data.js keys it under. An evening shift in US Eastern started after 7 PM is stored
// under the next UTC date, and used to read "Tomorrow · Started 7:04 PM" on the Care Log.
// No database needed: `npm run test:unit`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

// Set here rather than in the npm script so the test means the same thing on any machine or CI.
process.env.TZ = "America/New_York";

const require = createRequire(import.meta.url);
const { shiftDayKey, relativeDayLabel, shortDayLabel } = require("../js/shift-day.js");

// 7:30 PM on Thu Dec 3 2026 in New York (00:30 UTC on Dec 4).
const NOW = new Date(2026, 11, 3, 19, 30).getTime();
// Started 7:04 PM Dec 3 local; the database keys it by the UTC day, Dec 4.
const EVENING_SHIFT = { date: "2026-12-04", startedAt: Date.parse("2026-12-04T00:04:00Z") };

test("the test runs where 7:30 PM Dec 3 local is already Dec 4 in UTC", () => {
  assert.equal(new Date(NOW).toISOString().slice(0, 10), "2026-12-04");
});

test("an evening shift reads as today, not tomorrow", () => {
  assert.equal(shiftDayKey(EVENING_SHIFT), "2026-12-03");
  assert.equal(relativeDayLabel(shiftDayKey(EVENING_SHIFT), NOW), "Today");
});

test("the start time wins over the stored date, as an ISO string too", () => {
  const visit = { date: "2026-12-04", startedAt: "2026-12-04T00:04:00Z" };
  assert.equal(shiftDayKey(visit), "2026-12-03");
});

test("the same shift reads as yesterday the next evening", () => {
  const nextEvening = new Date(2026, 11, 4, 19, 30).getTime();
  assert.equal(relativeDayLabel(shiftDayKey(EVENING_SHIFT), nextEvening), "Yesterday");
});

test("a shift with no start time falls back to its stored date", () => {
  assert.equal(shiftDayKey({ date: "2026-12-03" }), "2026-12-03");
  assert.equal(shiftDayKey({ date: "2026-12-03", startedAt: null }), "2026-12-03");
  assert.equal(shiftDayKey({ date: "2026-12-03", startedAt: NaN }), "2026-12-03");
  assert.equal(relativeDayLabel(shiftDayKey({ date: "2026-12-03" }), NOW), "Today");
  assert.equal(relativeDayLabel(shiftDayKey({ date: "2026-12-02" }), NOW), "Yesterday");
  assert.equal(relativeDayLabel(shiftDayKey({ date: "2026-12-04" }), NOW), "Tomorrow");
});

test("no shift or no date reads as today, as before", () => {
  assert.equal(shiftDayKey(null), "");
  assert.equal(relativeDayLabel(shiftDayKey(null), NOW), "Today");
  assert.equal(relativeDayLabel("", NOW), "Today");
});

test("older and later days get a short date", () => {
  assert.equal(relativeDayLabel("2026-11-30", NOW), "Mon, Nov 30");
  assert.equal(relativeDayLabel("2026-12-06", NOW), "Sun, Dec 6");
  assert.equal(shortDayLabel(shiftDayKey(EVENING_SHIFT)), "Thu, Dec 3");
});

test("yesterday and tomorrow step calendar days across the fall-back day", () => {
  // Nov 1 2026 is 25 hours long in New York, so the neighbouring days are found on the calendar.
  const lateNov1 = new Date(2026, 10, 1, 23, 30).getTime();
  assert.equal(relativeDayLabel("2026-11-02", lateNov1), "Tomorrow");
  assert.equal(relativeDayLabel("2026-10-31", lateNov1), "Yesterday");
  const earlyNov1 = new Date(2026, 10, 1, 0, 30).getTime();
  assert.equal(relativeDayLabel("2026-10-31", earlyNov1), "Yesterday");
  assert.equal(relativeDayLabel("2026-11-02", earlyNov1), "Tomorrow");
});
