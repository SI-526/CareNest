// Unit tests for js/next-activity.js: the sitter Home's "What's next" (SI-70) shows the earliest
// remaining timed activity and moves on once its time has passed. No database: `npm run test:unit`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { minutesOf, nextActivity } = require("../js/next-activity.js");

const at = (hour, minute) => new Date(2026, 10, 8, hour, minute);
const day = [
  { id: "snack", time: "1:30pm" },
  { id: "playground", time: "3:00 PM" },
  { id: "free", time: "Any time" },
  { id: "dinner", time: "5:00pm" },
  { id: "wind-down", time: "7:00pm" },
];

test("minutesOf reads the app's time formats", () => {
  assert.equal(minutesOf("1:30pm"), 13 * 60 + 30);
  assert.equal(minutesOf("3:00 PM"), 15 * 60);
  assert.equal(minutesOf("12:00 AM"), 0);
  assert.equal(minutesOf("12:15pm"), 12 * 60 + 15);
  assert.equal(minutesOf("7 pm"), 19 * 60);
  assert.equal(minutesOf("15:45"), 15 * 60 + 45);
});

test("minutesOf rejects things that are not times", () => {
  for (const value of ["Any time", "", null, undefined, "13:00pm", "3", "9:75am"]) {
    assert.equal(minutesOf(value), null, String(value));
  }
});

test("the earliest activity still ahead is next", () => {
  assert.equal(nextActivity(day, at(9, 0)).id, "snack");
  assert.equal(nextActivity(day, at(14, 0)).id, "playground");
});

test("an activity stays next through its minute, then the following one is shown", () => {
  assert.equal(nextActivity(day, at(15, 0)).id, "playground");
  assert.equal(nextActivity(day, at(15, 1)).id, "dinner");
});

test("checked-off activities are skipped", () => {
  const done = day.map((item) => Object.assign({}, item, { completed: item.id === "snack" }));
  assert.equal(nextActivity(done, at(9, 0)).id, "playground");
});

test("nothing is next after the last activity, or with no timed activities", () => {
  assert.equal(nextActivity(day, at(19, 1)), null);
  assert.equal(nextActivity([{ id: "x", time: "Any time" }], at(9, 0)), null);
  assert.equal(nextActivity([], at(9, 0)), null);
});

test("order in the list does not matter, ties keep the list's order", () => {
  const shuffled = [{ id: "late", time: "6:00pm" }, { id: "a", time: "4:00pm" }, { id: "b", time: "4:00 PM" }];
  assert.equal(nextActivity(shuffled, at(12, 0)).id, "a");
});

// ---------- Home's "Today's Schedule" (SI-98): time order, past / next / upcoming / done ----------

const { sortByTime, scheduleTimeline } = require("../js/next-activity.js");
const states = (rows) => rows.map((row) => `${row.item.id}:${row.state}`);

test("the schedule is in time order with untimed tasks last, ties in list order", () => {
  const items = [
    { id: "free", time: "Any time" },
    { id: "dinner", time: "5:00pm" },
    { id: "snack", time: "1:30pm" },
    { id: "a", time: "4:00pm" },
    { id: "blank", time: "" },
    { id: "b", time: "16:00" },
  ];
  assert.deepEqual(sortByTime(items).map((item) => item.id), ["snack", "a", "b", "dinner", "free", "blank"]);
  assert.deepEqual(sortByTime(null), []);
});

test("sorting does not change the list it was given", () => {
  const items = [{ id: "late", time: "6:00pm" }, { id: "early", time: "9:00am" }];
  sortByTime(items);
  assert.deepEqual(items.map((item) => item.id), ["late", "early"]);
});

test("each activity is past, next or upcoming by the clock", () => {
  assert.deepEqual(states(scheduleTimeline(day, at(14, 0))), [
    "snack:past",
    "playground:next",
    "dinner:upcoming",
    "wind-down:upcoming",
    "free:upcoming",
  ]);
});

test("the list's next is the same pick as What's next, through its minute", () => {
  for (const [h, m] of [[9, 0], [15, 0], [15, 1], [19, 0], [19, 1]]) {
    const next = scheduleTimeline(day, at(h, m)).find((row) => row.state === "next");
    assert.equal(next ? next.item : null, nextActivity(day, at(h, m)), `${h}:${m}`);
  }
  assert.equal(scheduleTimeline(day, at(15, 1)).find((row) => row.item.id === "playground").state, "past");
});

test("done only when checked off, never because its time passed", () => {
  const checked = day.map((item) => Object.assign({}, item, { completed: item.id === "dinner" }));
  assert.deepEqual(states(scheduleTimeline(checked, at(14, 0))), [
    "snack:past",
    "playground:next",
    "dinner:done",
    "wind-down:upcoming",
    "free:upcoming",
  ]);
  // Late evening: everything unchecked is past, nothing is next, nothing is marked done.
  const late = scheduleTimeline(day, at(23, 0));
  assert.equal(late.filter((row) => row.state === "done").length, 0);
  assert.equal(late.filter((row) => row.state === "next").length, 0);
  assert.equal(late.find((row) => row.item.id === "free").state, "upcoming");
});

test("a checked-off activity that is up next hands Next to the following one", () => {
  const checked = day.map((item) => Object.assign({}, item, { completed: item.id === "playground" }));
  assert.deepEqual(states(scheduleTimeline(checked, at(14, 0))).slice(1, 3), ["playground:done", "dinner:next"]);
});

test("an empty schedule has no rows", () => {
  assert.deepEqual(scheduleTimeline([], at(9, 0)), []);
  assert.deepEqual(scheduleTimeline(undefined, at(9, 0)), []);
});
