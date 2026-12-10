// Unit tests for js/page-cache.js: the per-tab cache that lets the next page draw at once
// (stale-while-revalidate). No database needed: `npm run test:unit`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const cache = require("../js/page-cache.js");

// A sessionStorage stand-in whose Object.keys() lists stored keys, as a browser's does.
function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  const target = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
  const proxy = new Proxy(target, {
    ownKeys: () => [...map.keys()],
    getOwnPropertyDescriptor: (t, k) => (map.has(k) ? { enumerable: true, configurable: true, value: map.get(k) } : undefined),
  });
  return { storage: proxy, keys: () => [...map.keys()] };
}

const ROWS = { household: { id: "h1", name: "Smith" }, children: [{ id: "c1", name: "Ava" }] };

test("keys are versioned and scoped to the user and the family", () => {
  assert.equal(cache.dataKey("u1", "h1"), "carenest:cache:v1:u1:h1");
  assert.equal(cache.rosterKey("u1"), "carenest:cache:v1:roster:u1");
  assert.deepEqual(cache.parseKey("carenest:cache:v1:u1:h1"), { userId: "u1", householdId: "h1" });
  assert.deepEqual(cache.parseKey("carenest:cache:v1:roster:u1"), { userId: "u1", householdId: null });
  assert.equal(cache.parseKey("carenest:cache:v0:u1:h1"), null);
});

test("a snapshot is used only for the same user and family", () => {
  const { storage } = fakeStorage();
  assert.equal(cache.saveSnapshot(storage, "u1", "h1", ROWS), true);
  assert.deepEqual(cache.readSnapshot(storage, "u1", "h1"), ROWS);
  assert.equal(cache.readSnapshot(storage, "u1", "h2"), null, "another family");
});

test("another user's entries are cleared, not just skipped", () => {
  const { storage, keys } = fakeStorage();
  cache.saveSnapshot(storage, "u1", "h1", ROWS);
  cache.saveRoster(storage, "u1", [{ user_id: "u1", household_id: "h1", role: "parent" }]);
  assert.equal(cache.readSnapshot(storage, "u2", "h1"), null);
  assert.deepEqual(keys(), [], "u1's snapshot and roster are gone once u2 reads");
});

test("a family mismatch clears the other family's snapshot", () => {
  const { storage, keys } = fakeStorage();
  cache.saveSnapshot(storage, "u1", "h1", ROWS);
  cache.saveRoster(storage, "u1", []);
  assert.equal(cache.readSnapshot(storage, "u1", "h2"), null);
  assert.deepEqual(keys(), ["carenest:cache:v1:roster:u1"], "h1's snapshot removed, the roster kept");
});

test("one family snapshot per tab: saving overwrites, never accumulates", () => {
  const { storage, keys } = fakeStorage();
  cache.saveSnapshot(storage, "u1", "h1", ROWS);
  cache.saveSnapshot(storage, "u1", "h1", { ...ROWS, children: [] });
  cache.saveSnapshot(storage, "u1", "h2", ROWS);
  assert.deepEqual(keys(), ["carenest:cache:v1:u1:h2"]);
});

test("an entry whose content names another user or family is not used", () => {
  const { storage, keys } = fakeStorage({
    "carenest:cache:v1:u1:h1": JSON.stringify({ userId: "u2", householdId: "h1", rows: ROWS }),
    "carenest:cache:v1:roster:u1": JSON.stringify({ userId: "u2", rows: [] }),
  });
  assert.equal(cache.readSnapshot(storage, "u1", "h1"), null);
  assert.equal(cache.readRoster(storage, "u1"), null);
  assert.deepEqual(keys(), []);
});

test("unreadable or older-format entries are dropped", () => {
  const { storage, keys } = fakeStorage({
    "carenest:cache:v1:u1:h1": "{not json",
    "carenest:cache:v0:u1:h1": "{}",
  });
  assert.equal(cache.readSnapshot(storage, "u1", "h1"), null);
  assert.deepEqual(keys(), []);
});

test("the roster round-trips for its user only", () => {
  const { storage } = fakeStorage();
  const rows = [{ user_id: "u1", household_id: "h1", role: "caretaker" }];
  cache.saveRoster(storage, "u1", rows);
  assert.deepEqual(cache.readRoster(storage, "u1"), rows);
  assert.equal(cache.readRoster(storage, "u2"), null);
  assert.equal(cache.readRoster(storage, "u1"), null, "u2's read cleared u1's roster");
});

test("clearAll removes every cache entry and nothing else", () => {
  const { storage, keys } = fakeStorage({ "carenest:demo": "1", "carenest:family:u1": "h1" });
  cache.saveSnapshot(storage, "u1", "h1", ROWS);
  cache.saveRoster(storage, "u1", []);
  cache.clearAll(storage);
  assert.deepEqual(keys().sort(), ["carenest:demo", "carenest:family:u1"]);
});

test("a full storage leaves no half-written entry and reports failure", () => {
  const { storage, keys } = fakeStorage();
  storage.setItem = () => {
    throw new Error("QuotaExceededError");
  };
  assert.equal(cache.saveSnapshot(storage, "u1", "h1", ROWS), false);
  assert.deepEqual(keys(), []);
});

test("no storage: nothing is cached and nothing throws", () => {
  assert.equal(cache.saveSnapshot(null, "u1", "h1", ROWS), false);
  assert.equal(cache.readSnapshot(null, "u1", "h1"), null);
  assert.equal(cache.readRoster(null, "u1"), null);
});

test("the loading layer waits about half a second, and never covers cached data", () => {
  assert.equal(cache.LOADING_DELAY_MS, 500);
  assert.equal(cache.shouldShowLoading({ cached: false, settled: false, elapsedMs: 499 }), false);
  assert.equal(cache.shouldShowLoading({ cached: false, settled: false, elapsedMs: 500 }), true);
  assert.equal(cache.shouldShowLoading({ cached: false, settled: true, elapsedMs: 2000 }), false);
  assert.equal(cache.shouldShowLoading({ cached: true, settled: false, elapsedMs: 2000 }), false);
});
