// Unit tests for newSessionTimes in js/schedule-dates.js: the start and end times a new session
// opens with in Schedule Details (the family's most recent session, else 3:00 to 7:00 PM).
// No database needed: `npm run test:unit`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

process.env.TZ = "America/New_York";

const require = createRequire(import.meta.url);
const { newSessionTimes, NEW_SESSION_FALLBACK } = require("../js/schedule-dates.js");

// The schedule page's saved shape (js/family-data.js toAppointment), read the way
// js/secondary.js reads it.
const sessionTimes = (item) => ({ date: item.date, start: item.start_time, end: item.end_time });
const session = (date, start_time, end_time) => ({ id: `${date} ${start_time}`, date, start_time, end_time });

test("no sessions gives 3:00 to 7:00 PM", () => {
  assert.deepEqual(newSessionTimes([], sessionTimes), { start: "15:00", end: "19:00" });
  assert.deepEqual(newSessionTimes(null, sessionTimes), { start: "15:00", end: "19:00" });
  assert.deepEqual(newSessionTimes(undefined), NEW_SESSION_FALLBACK);
});

test("the fallback is a copy, so a caller cannot change it for the next call", () => {
  const first = newSessionTimes([], sessionTimes);
  first.start = "01:00";
  assert.equal(newSessionTimes([], sessionTimes).start, "15:00");
});

test("the latest date wins, whatever order the sessions come in", () => {
  const items = [
    session("2026-12-10", "9:00am", "1:00pm"),
    session("2026-12-14", "5:30pm", "9:45pm"),
    session("2026-12-02", "3:00pm", "7:00pm"),
  ];
  assert.deepEqual(newSessionTimes(items, sessionTimes), { start: "17:30", end: "21:45" });
});

test("on the latest date, the latest start wins", () => {
  const items = [
    session("2026-12-14", "4:00pm", "6:00pm"),
    session("2026-12-14", "8:00am", "11:00am"),
    session("2026-12-13", "11:00pm", "2:00am"),
  ];
  assert.deepEqual(newSessionTimes(items, sessionTimes), { start: "16:00", end: "18:00" });
});

test("a future session counts: it is the latest by date", () => {
  const items = [session("2026-12-09", "3:00pm", "7:00pm"), session("2027-01-05", "10:00am", "2:00pm")];
  assert.deepEqual(newSessionTimes(items, sessionTimes), { start: "10:00", end: "14:00" });
});

test("an overnight session keeps its hours: the end stays before the start", () => {
  const items = [session("2026-12-01", "3:00pm", "7:00pm"), session("2026-12-05", "9:00pm", "1:30am")];
  assert.deepEqual(newSessionTimes(items, sessionTimes), { start: "21:00", end: "01:30" });
});

test("midnight and noon read right", () => {
  assert.deepEqual(newSessionTimes([session("2026-12-05", "12:00pm", "12:00am")], sessionTimes), { start: "12:00", end: "00:00" });
});

test("the display format (3:00 PM) and 24-hour values read the same", () => {
  assert.deepEqual(newSessionTimes([session("2026-12-05", "6:00 PM", "10:00 PM")], sessionTimes), { start: "18:00", end: "22:00" });
  assert.deepEqual(newSessionTimes([{ date: "2026-12-05", start: "18:05", end: "22:10" }]), { start: "18:05", end: "22:10" });
});

test("sessions without a usable time or date are skipped", () => {
  const items = [
    session("2026-12-20", "", "7:00pm"),
    session("2026-12-19", "5:00pm", "5:00pm"),
    session("not a date", "1:00pm", "2:00pm"),
    null,
    session("2026-12-03", "2:00pm", "6:00pm"),
  ];
  assert.deepEqual(newSessionTimes(items, sessionTimes), { start: "14:00", end: "18:00" });
});

test("a custom fallback is used when nothing is usable", () => {
  assert.deepEqual(newSessionTimes([session("2026-12-19", "bad", "worse")], sessionTimes, { start: "08:00", end: "12:00" }), { start: "08:00", end: "12:00" });
});
