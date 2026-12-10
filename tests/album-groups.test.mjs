// Unit tests for js/album-groups.js: the album groups shift photos by shift and a parent's
// album photos (no shift) by the local day they were added, "Today" or a date.
// Run: cd tests && node --test album-groups.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { localDay, groupAlbum, groupLabel } = require("../js/album-groups.js");

const at = (y, m, d, h = 12) => new Date(y, m - 1, d, h).getTime();
const format = (date) => (date ? `date:${date}` : "Earlier shift");

test("shift photos group by shift, parent album photos by the day they were added", () => {
  const items = [
    { id: "a", visitId: "v1", shiftDate: "2026-12-08", createdAt: at(2026, 12, 8, 9) },
    { id: "b", visitId: null, createdAt: at(2026, 12, 8, 10) },
    { id: "c", visitId: "v1", shiftDate: "2026-12-08", createdAt: at(2026, 12, 8, 11) },
    { id: "d", visitId: null, createdAt: at(2026, 12, 8, 20) },
    { id: "e", visitId: null, createdAt: at(2026, 12, 9, 8) },
    { id: "f", visitId: "v2", shiftDate: "2026-12-09", createdAt: at(2026, 12, 9, 9) },
  ];
  const groups = groupAlbum(items);
  assert.deepEqual(
    groups.map((g) => [g.key, g.family, g.date, g.items.map((i) => i.id).join("")]),
    [
      ["v1", false, "2026-12-08", "ac"],
      ["family:2026-12-08", true, "2026-12-08", "bd"],
      ["family:2026-12-09", true, "2026-12-09", "e"],
      ["v2", false, "2026-12-09", "f"],
    ],
  );
});

test("the day is the device's local day, not UTC", () => {
  assert.equal(localDay(new Date(2026, 11, 9, 0, 30).getTime()), "2026-12-09");
  assert.equal(localDay(new Date(2026, 11, 9, 23, 59).getTime()), "2026-12-09");
});

test("today's album photos say Today; other days and shifts show their date", () => {
  const now = at(2026, 12, 9, 15);
  assert.equal(groupLabel({ family: true, date: "2026-12-09" }, now, format), "Today");
  assert.equal(groupLabel({ family: true, date: "2026-12-08" }, now, format), "date:2026-12-08");
  assert.equal(groupLabel({ family: false, date: "2026-12-09" }, now, format), "date:2026-12-09");
  assert.equal(groupLabel({ family: false, date: null }, now, format), "Earlier shift");
});

test("no photos, no groups", () => {
  assert.deepEqual(groupAlbum([]), []);
  assert.deepEqual(groupAlbum(undefined), []);
});
