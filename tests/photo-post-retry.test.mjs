// A photo post whose connection drops (#118), on the signed-in backend (js/shift-data.js) against
// a fake Supabase client. The person who posts must end with exactly one message with its photo,
// or a clear error with nothing posted: a lost reply must not delete the upload (the insert may
// still commit), and Try again with the same photo must not post it twice.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const root = new URL("../", import.meta.url);
const src = (path) => readFileSync(new URL(path, root), "utf8");
const utcDay = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);

const NETWORK = () => ({ message: "TypeError: Failed to fetch", details: "", hint: "", code: "" });

// The database and Storage as the tests need them. insertPlan scripts each messages insert:
//   "ok"     commits and answers
//   "lost"   commits, but the reply is lost (a network error reaches the client)
//   "late"   the reply is lost while the insert is still running; it commits just before the
//            next insert reaches the database (that one then waits on photo_path's unique index)
//   "down"   never reaches the database (a network error, nothing committed)
//   "abort"  the request throws an AbortError (nothing committed)
//   "gateway" a proxy answers 502 (nothing committed)
//   "refuse" the database refuses it (P0001, HTTP 400)
//   "gone"   the database answers photo_not_found (the upload was swept)
function fakeDb({ insertPlan = [], role = "caretaker" } = {}) {
  const messages = [];
  const objects = new Set();
  const uploads = [];
  const removed = [];
  const inserts = [];
  const lookups = [];
  let late = null;
  let seq = 0;

  function commit(values) {
    if (messages.some((m) => m.photo_path === values.photo_path)) {
      return { data: null, status: 409, error: { message: 'duplicate key value violates unique constraint "messages_photo_path_key"', code: "23505", details: "", hint: "" } };
    }
    const row = Object.assign({ id: `msg-${++seq}`, sender_id: role === "parent" ? "parent-1" : "sitter-1" }, values);
    messages.push(row);
    return { data: { id: row.id }, status: 201, error: null };
  }

  function builder(table) {
    let op = "select";
    let values = null;
    const filters = {};
    const q = {
      then(resolve, reject) {
        return Promise.resolve(run()).then(resolve, reject);
      },
    };
    ["select", "neq", "in", "is", "not", "order", "limit", "gte", "update", "delete", "filter", "or"].forEach((m) => {
      q[m] = () => q;
    });
    q.eq = (col, val) => {
      filters[col] = val;
      return q;
    };
    q.insert = (v) => {
      op = "insert";
      values = v;
      return q;
    };
    q.single = () => q;
    q.maybeSingle = () => q;
    function run() {
      if (table === "visits") return { data: visits(), error: null, status: 200 };
      if (table !== "messages") return { data: [], error: null, status: 200 };
      if (op === "insert") {
        inserts.push(values);
        if (late) {
          const pending = late;
          late = null;
          commit(pending);
        }
        const how = insertPlan.shift() || "ok";
        if (how === "down") return { data: null, error: NETWORK(), status: 0 };
        if (how === "abort") throw new DOMException("The operation was aborted.", "AbortError");
        if (how === "gateway") return { data: null, error: { message: "<html>502 Bad Gateway</html>" }, status: 502 };
        if (how === "refuse") return { data: null, error: { message: "visit_ended", code: "P0001", details: "", hint: "" }, status: 400 };
        if (how === "gone") return { data: null, error: { message: "photo_not_found", code: "P0001", details: "", hint: "" }, status: 400 };
        if (how === "late") {
          late = values;
          return { data: null, error: NETWORK(), status: 0 };
        }
        const result = commit(values);
        if (how === "lost" && !result.error) return { data: null, error: NETWORK(), status: 0 };
        return result;
      }
      if (filters.photo_path) {
        lookups.push(filters.photo_path);
        const row = messages.find((m) => m.photo_path === filters.photo_path) || null;
        return { data: row ? { id: row.id } : null, error: null, status: 200 };
      }
      return { data: [], error: null, status: 200 };
    }
    return q;
  }

  function visits() {
    return [
      {
        id: "visit-1",
        visit_date: utcDay(0),
        started_at: new Date().toISOString(),
        started_by: "sitter-1",
        ended_at: null,
        ended_by: null,
        moment_at: new Date(Date.now() - 60000).toISOString(),
        handoff_note: null,
      },
    ];
  }

  const channel = { on: () => channel, subscribe: () => channel };
  const bucket = {
    async upload(path) {
      uploads.push(path);
      objects.add(path);
      return { data: { path }, error: null };
    },
    async remove(paths) {
      // The delete policy: only a photo no message uses.
      paths.forEach((p) => {
        removed.push(p);
        if (!messages.some((m) => m.photo_path === p)) objects.delete(p);
      });
      return { data: [], error: null };
    },
    async download() {
      return { data: null, error: null };
    },
  };
  return {
    messages,
    objects,
    uploads,
    removed,
    inserts,
    lookups,
    client: {
      from: (table) => builder(table),
      rpc: () => Promise.resolve({ data: [], error: null }),
      channel: () => channel,
      storage: { from: () => bucket },
    },
  };
}

class FakeURL extends URL {
  static createObjectURL() {
    return "blob:fake";
  }
  static revokeObjectURL() {}
}

// Loads js/photo-settings.js and js/shift-data.js signed in as a sitter (or a parent).
async function signedIn(db, { role = "caretaker", page = "gallery" } = {}) {
  const noop = () => {};
  const userId = role === "parent" ? "parent-1" : "sitter-1";
  const ctx = {
    role,
    client: db.client,
    household: { id: "household-1" },
    user: { id: userId },
    members: [
      { user_id: "sitter-1", role: "caretaker", display_name: "Ana" },
      { user_id: "parent-1", role: "parent", display_name: "Mary" },
    ],
  };
  const window = {
    location: { search: "", pathname: `/${page}` },
    addEventListener: noop,
    CareNestData: { planId: "plan-1", photoSettings: { momentPrompts: true, photosAllowed: true } },
    CareNestStore: { StoreError: class StoreError extends Error {}, downscaleImageBlob: async (file) => ({ blobOf: file }) },
    CareNestAuth: { firstName: (m) => m.display_name || "", friendlyError: (e) => String(e && e.message) },
    CareNestFamily: {
      ready: Promise.resolve(ctx),
      subscribe: () => noop,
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
    URL: FakeURL,
    Blob,
    atob,
  };
  sandbox.window.window = sandbox.window;
  vm.createContext(sandbox);
  vm.runInContext(src("js/photo-settings.js"), sandbox);
  window.CareNestPhotoSettings = sandbox.window.CareNestPhotoSettings;
  vm.runInContext(src("js/shift-data.js"), sandbox);
  return window.CareNestShift.ready;
}

const photo = (name = "IMG_0001.jpg", size = 1234, lastModified = 1700000000000) => ({
  name,
  size,
  lastModified,
  type: "image/jpeg",
});

const CONNECTION = /couldn't reach CareNest/;

async function fails(promise) {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  assert.fail("expected the post to fail");
}

for (const [label, role, post] of [
  ["sitter's photo message", "caretaker", "postPhoto"],
  ["parent's album photo", "parent", "postFamilyPhoto"],
]) {
  test(`${label}: the insert committed but its reply was lost; Try again finds it, posts nothing more`, async () => {
    const db = fakeDb({ insertPlan: ["lost"], role });
    const backend = await signedIn(db, { role });
    const file = photo();
    const err = await fails(backend[post]({ file, body: "Park" }));
    assert.match(backend.errorMessage(err), CONNECTION);
    assert.deepEqual(db.removed, [], "the upload is kept: the insert may have committed");
    const result = await backend[post]({ file, body: "Park" });
    assert.equal(db.uploads.length, 1, "no second upload");
    assert.equal(db.inserts.length, 1, "exactly one insert overall");
    assert.equal(db.messages.length, 1);
    assert.equal(result.id, db.messages[0].id);
    assert.ok(db.objects.has(db.messages[0].photo_path), "the message's photo is there");
    assert.deepEqual(db.lookups, [db.uploads[0]]);
  });

  test(`${label}: the insert never reached the database; Try again posts once with the same upload`, async () => {
    const db = fakeDb({ insertPlan: ["down", "ok"], role });
    const backend = await signedIn(db, { role });
    const file = photo();
    const err = await fails(backend[post]({ file, body: "" }));
    assert.match(backend.errorMessage(err), CONNECTION);
    assert.deepEqual(db.removed, []);
    const result = await backend[post]({ file, body: "" });
    assert.equal(db.uploads.length, 1, "no second upload");
    assert.equal(db.inserts.length, 2);
    assert.equal(db.inserts[1].photo_path, db.uploads[0]);
    assert.equal(db.messages.length, 1);
    assert.equal(result.id, db.messages[0].id);
  });

  test(`${label}: the first insert commits while Try again is on its way; still one message`, async () => {
    const db = fakeDb({ insertPlan: ["late", "ok"], role });
    const backend = await signedIn(db, { role });
    const file = photo();
    await fails(backend[post]({ file, body: "" }));
    const result = await backend[post]({ file, body: "" });
    assert.equal(db.uploads.length, 1);
    assert.equal(db.messages.length, 1);
    assert.equal(result.id, db.messages[0].id);
    assert.deepEqual(db.removed, []);
  });

  for (const how of ["abort", "gateway"]) {
    test(`${label}: an unknown outcome (${how}) keeps the upload for Try again`, async () => {
      const db = fakeDb({ insertPlan: [how, "ok"], role });
      const backend = await signedIn(db, { role });
      const file = photo();
      const err = await fails(backend[post]({ file, body: "" }));
      assert.match(backend.errorMessage(err), CONNECTION);
      assert.deepEqual(db.removed, []);
      await backend[post]({ file, body: "" });
      assert.equal(db.uploads.length, 1);
      assert.equal(db.messages.length, 1);
    });
  }

  test(`${label}: a database refusal deletes the upload and throws, as before`, async () => {
    const db = fakeDb({ insertPlan: ["refuse"], role });
    const backend = await signedIn(db, { role });
    const err = await fails(backend[post]({ file: photo(), body: "" }));
    assert.doesNotMatch(backend.errorMessage(err), CONNECTION);
    assert.equal(db.uploads.length, 1);
    assert.deepEqual(db.removed, db.uploads);
    assert.equal(db.messages.length, 0);
    assert.equal(db.objects.size, 0);
  });

  test(`${label}: a different photo after a failed post is uploaded fresh`, async () => {
    const db = fakeDb({ insertPlan: ["down", "ok"], role });
    const backend = await signedIn(db, { role });
    await fails(backend[post]({ file: photo("a.jpg"), body: "" }));
    await backend[post]({ file: photo("b.jpg", 999), body: "" });
    assert.equal(db.uploads.length, 2);
    assert.equal(db.messages.length, 1);
    assert.equal(db.messages[0].photo_path, db.uploads[1]);
    assert.deepEqual(db.lookups, [], "the other photo's upload is not looked up");
  });

  test(`${label}: a kept upload that was swept falls back to a fresh upload`, async () => {
    const db = fakeDb({ insertPlan: ["down", "gone", "ok"], role });
    const backend = await signedIn(db, { role });
    const file = photo();
    await fails(backend[post]({ file, body: "" }));
    const result = await backend[post]({ file, body: "" });
    assert.equal(db.uploads.length, 2);
    assert.equal(db.messages.length, 1);
    assert.equal(db.messages[0].photo_path, db.uploads[1]);
    assert.equal(result.id, db.messages[0].id);
  });
}

test("the Home photo check-in: a lost reply, then Try again with the same photo, posts it once", async () => {
  const db = fakeDb({ insertPlan: ["lost"] });
  const backend = await signedIn(db, { page: "home" });
  const dataUrl = "data:image/jpeg;base64,/9j/AAAA";
  await fails(backend.postMoment({ dataUrl, body: "" }));
  assert.deepEqual(db.removed, []);
  await backend.postMoment({ dataUrl, body: "" });
  assert.equal(db.uploads.length, 1);
  assert.equal(db.inserts.length, 1);
  assert.equal(db.messages.length, 1);
});
