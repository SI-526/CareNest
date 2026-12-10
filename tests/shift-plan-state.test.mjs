// The sitter's shift state on the signed-in backend (js/shift-data.js) against a fake Supabase
// client: the family's photo settings (Photo check-in, Allow photos) must never change whether
// the family has a schedule (noPlan), whether the shift is open, or whether photos can be added.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const root = new URL("../", import.meta.url);
const src = (path) => readFileSync(new URL(path, root), "utf8");
const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
const utcDay = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);

// A thenable query builder: every filter returns itself; awaiting it yields the table's rows.
// failures: { table: n } makes the next n reads of that table fail.
function fakeClient(tables, failures = {}) {
  const calls = [];
  function builder(table) {
    const q = {
      then(resolve, reject) {
        calls.push(table);
        if (failures[table] > 0) {
          failures[table] -= 1;
          return Promise.resolve({ data: null, error: new Error("network down") }).then(resolve, reject);
        }
        return Promise.resolve({ data: (tables[table] || []).slice(), error: null }).then(resolve, reject);
      },
    };
    ["select", "eq", "neq", "in", "is", "not", "order", "limit", "gte", "insert", "update", "delete"].forEach((m) => {
      q[m] = () => q;
    });
    q.maybeSingle = () => q;
    q.single = () => q;
    return q;
  }
  const channel = { on: () => channel, subscribe: () => channel };
  return {
    calls,
    from: (table) => builder(table),
    rpc: () => Promise.resolve({ data: [], error: null }),
    channel: () => channel,
    storage: { from: () => ({ upload: async () => ({}), remove: async () => ({}), download: async () => ({}) }) },
  };
}

// Loads js/photo-settings.js and js/shift-data.js for a signed-in sitter on the given page.
// family stands in for js/family-data.js: data (window.CareNestData) and its listeners.
function loadShift({ page = "gallery", planId = "plan-1", photoSettings, visits, failures }) {
  const listeners = new Set();
  const failuresRef = failures || {};
  const data = { planId, photoSettings: photoSettings || { momentPrompts: true, photosAllowed: true } };
  const ctx = {
    role: "caretaker",
    client: fakeClient({
      visits: visits || [
        {
          id: "visit-1",
          visit_date: utcDay(0),
          started_at: new Date().toISOString(),
          started_by: "sitter-1",
          ended_at: null,
          ended_by: null,
          moment_at: new Date(Date.now() + 3600000).toISOString(),
          handoff_note: null,
        },
      ],
    }, failuresRef),
    household: { id: "household-1" },
    user: { id: "sitter-1" },
    members: [{ user_id: "sitter-1", role: "caretaker", display_name: "Ana" }],
  };
  const noop = () => {};
  const window = {
    location: { search: "", pathname: "/gallery" },
    addEventListener: noop,
    CareNestData: data,
    CareNestStore: {},
    CareNestAuth: { firstName: (m) => m.display_name || "", friendlyError: (e) => String(e && e.message) },
    CareNestFamily: {
      ready: Promise.resolve(ctx),
      subscribe(fn) {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
      formatTaskTime: () => "",
    },
  };
  const sandbox = {
    window,
    document: { body: { dataset: { page } }, addEventListener: noop, querySelectorAll: () => [], visibilityState: "visible" },
    sessionStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    URLSearchParams,
    console,
    setTimeout,
    clearTimeout,
    crypto: globalThis.crypto,
    URL,
  };
  sandbox.window.window = sandbox.window;
  vm.createContext(sandbox);
  vm.runInContext(src("js/photo-settings.js"), sandbox);
  window.CareNestPhotoSettings = sandbox.window.CareNestPhotoSettings;
  vm.runInContext(src("js/shift-data.js"), sandbox);
  return {
    data,
    failures: failuresRef,
    ready: window.CareNestShift.ready,
    // js/family-data.js after a refresh: new values applied, then every listener called.
    familyChanged(values) {
      Object.assign(data, values);
      listeners.forEach((fn) => fn(data));
    },
  };
}

test("an open shift with a plan: not noPlan, active", async () => {
  const shift = loadShift({});
  const backend = await shift.ready;
  assert.equal(backend.state.noPlan, false);
  assert.equal(backend.state.active, true);
});

test("Photo check-in off arriving live keeps the plan and the open shift", async () => {
  const shift = loadShift({});
  const backend = await shift.ready;
  shift.familyChanged({ photoSettings: { momentPrompts: false, photosAllowed: true } });
  await tick(400);
  assert.equal(backend.state.momentPrompts, false);
  assert.equal(backend.state.photosAllowed, true);
  assert.equal(backend.state.noPlan, false);
  assert.equal(backend.state.active, true);
});

test("a family that starts with Photo check-in off still has its plan and open shift", async () => {
  const shift = loadShift({ photoSettings: { momentPrompts: false, photosAllowed: true } });
  const backend = await shift.ready;
  assert.equal(backend.state.noPlan, false);
  assert.equal(backend.state.active, true);
});

// The tab's cached family rows were from before the family's first plan (js/page-cache.js), so
// the first shift load had no plan. The background refresh brings the plan, but the shift reload
// it starts fails once (a dropped connection on a phone). A parent then turns Photo check-in off:
// that households event must bring the shift state up to the family's plan, not keep "Your
// family hasn't set up a schedule yet." in the album while only the settings change.
test("a later family change reloads a shift state built without the family's plan", async () => {
  const shift = loadShift({ planId: null, failures: {} });
  const backend = await shift.ready;
  assert.equal(backend.state.noPlan, true);
  // The refresh brings the plan; the reload it schedules fails once.
  shift.failures.visits = 1;
  shift.familyChanged({ planId: "plan-1" });
  await tick(400);
  assert.equal(backend.state.noPlan, true, "the failed reload left the planless state");
  // Photo check-in off arrives (households Realtime -> family refresh -> listeners).
  shift.familyChanged({ photoSettings: { momentPrompts: false, photosAllowed: true } });
  await tick(400);
  assert.equal(backend.state.momentPrompts, false);
  assert.equal(backend.state.noPlan, false);
  assert.equal(backend.state.active, true);
});

test("Allow photos on with Photo check-in off: the plan's open shift takes photos", async () => {
  const shift = loadShift({ photoSettings: { momentPrompts: false, photosAllowed: true } });
  const backend = await shift.ready;
  const settings = (await import("../js/photo-settings.js")).default;
  assert.equal(settings.canAddPhotos({ role: "caretaker", photosAllowed: backend.state.photosAllowed }), true);
  assert.equal(settings.promptStatus(backend.state, Date.now() + 7200000).state, "off");
  assert.equal(backend.state.noPlan, false);
  assert.equal(backend.state.active, true);
});
