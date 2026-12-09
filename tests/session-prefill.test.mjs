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
  assert.deepEqual(newSessionTimes([session("2026-12-19", "bad", "worse")], sessionTimes, { fallback: { start: "08:00", end: "12:00" } }), { start: "08:00", end: "12:00" });
});

test("hours that would clash with a session on the new session's day give the fallback", () => {
  // Today's 9:00 AM to 1:00 PM is the latest; a new session today would overlap it exactly.
  const items = [session("2026-12-01", "3:00pm", "7:00pm"), session("2026-12-09", "9:00am", "1:00pm")];
  assert.deepEqual(newSessionTimes(items, sessionTimes, { date: "2026-12-09" }), { start: "15:00", end: "19:00" });
  // On another day the same hours are free, so they are kept.
  assert.deepEqual(newSessionTimes(items, sessionTimes, { date: "2026-12-10" }), { start: "09:00", end: "13:00" });
});

test("a partial overlap counts, but touching ends do not", () => {
  const items = [session("2026-12-09", "9:00am", "1:00pm"), session("2026-12-09", "12:00pm", "2:00pm")];
  // Latest start is 12:00 to 2:00 PM, which overlaps the 9:00 to 1:00 session on that day.
  assert.deepEqual(newSessionTimes(items, sessionTimes, { date: "2026-12-09" }), { start: "15:00", end: "19:00" });
  const touching = [session("2026-12-09", "1:00pm", "3:00pm"), session("2026-12-08", "3:00pm", "5:00pm")];
  // The latest is 1:00 to 3:00 PM on the 9th; on the 8th it only touches the 3:00 PM start.
  assert.deepEqual(newSessionTimes(touching, sessionTimes, { date: "2026-12-08" }), { start: "13:00", end: "15:00" });
});

test("a clash across midnight counts: last night's overnight session runs into the new one", () => {
  // The latest is Saturday 12:30 to 2:00 AM. On Friday's date those hours are Friday 12:30 to
  // 2:00 AM, inside Thursday's 9:00 PM to 1:00 AM session, so the fallback is used.
  const items = [session("2026-12-10", "9:00pm", "1:00am"), session("2026-12-12", "12:30am", "2:00am")];
  assert.deepEqual(newSessionTimes(items, sessionTimes, { date: "2026-12-11" }), { start: "15:00", end: "19:00" });
  // An overnight session's own hours on the next free day are kept.
  assert.deepEqual(newSessionTimes([session("2026-12-11", "9:00pm", "1:30am")], sessionTimes, { date: "2026-12-12" }), { start: "21:00", end: "01:30" });
});

test("when the fallback clashes too, it is still used (Save explains the clash)", () => {
  const items = [session("2026-12-09", "2:00pm", "8:00pm")];
  assert.deepEqual(newSessionTimes(items, sessionTimes, { date: "2026-12-09" }), { start: "15:00", end: "19:00" });
});
