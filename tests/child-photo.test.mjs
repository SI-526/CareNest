// Unit tests for js/child-photo.js: the path rules (mirroring the database CHECK in
// supabase/migrations/20261206000000_carenest_child_photos.sql) and which photos an avatar shows.
// No database needed: `npm run test:unit`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const photos = require("../js/child-photo.js");

const HH = "11111111-2222-4333-8444-555555555555";
const KID = "66666666-7777-4888-9999-aaaaaaaaaaaa";
const OTHER = "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff";
const FILE = "01234567-89ab-4cde-8f01-23456789abcd";

test("newPath builds '<household>/<child>/<uuid>.jpg' and refuses anything else", () => {
  assert.equal(photos.newPath(HH, KID, FILE), `${HH}/${KID}/${FILE}.jpg`);
  assert.throws(() => photos.newPath(HH, "jack", FILE));
  assert.throws(() => photos.newPath("../x", KID, FILE));
  assert.throws(() => photos.newPath(HH, KID, "photo"));
});

test("isStoragePath matches the database CHECK, optionally for a given family and child", () => {
  const path = `${HH}/${KID}/${FILE}.jpg`;
  assert.equal(photos.isStoragePath(path), true);
  assert.equal(photos.isStoragePath(path, HH, KID), true);
  assert.equal(photos.isStoragePath(path, OTHER, KID), false, "another family");
  assert.equal(photos.isStoragePath(path, HH, OTHER), false, "another child");
  for (const bad of [`${HH}/${KID}/${FILE}.png`, `${HH}/${KID}/${FILE}.jpg/x`, `x${path}`, `${HH}/${FILE}.jpg`, "", null, undefined]) {
    assert.equal(photos.isStoragePath(bad), false, String(bad));
  }
});

test("photoOf: a Storage path or a demo source, else nothing (initials)", () => {
  const path = `${HH}/${KID}/${FILE}.jpg`;
  assert.equal(photos.photoOf({ photoPath: path }), path);
  assert.equal(photos.photoOf({ photo: "assets/demo/demo-jack.jpg" }), "assets/demo/demo-jack.jpg");
  assert.equal(photos.photoOf({ photo: "data:image/jpeg;base64,/9j/4AAQ" }), "data:image/jpeg;base64,/9j/4AAQ");
  for (const person of [null, {}, { photoPath: "x/y.jpg" }, { photo: "https://example.com/a.jpg" }, { photo: "assets/demo/../secret.jpg" },
    { photo: "javascript:alert(1)" }, { photo: "data:image/svg+xml;base64,PHN2Zz4=" }, { photo: 'assets/demo/a".jpg' }]) {
    assert.equal(photos.photoOf(person), "", JSON.stringify(person));
  }
});

test("attr: the avatar's data-photo attribute, or nothing", () => {
  assert.equal(photos.attr({ photo: "assets/demo/demo-kylie.jpg" }), ' data-photo="assets/demo/demo-kylie.jpg"');
  assert.equal(photos.attr({ name: "Jack" }), "");
  assert.equal(photos.attr(null), "");
});

test("demoSrc and nameAttr: only what the demo data names, and nothing outside the demo", () => {
  assert.equal(photos.demoSrc("Mary Ann Thomas"), "", "no demo loaded");
  globalThis.CareNestDemo = { photoFor: (name) => ({ "Mary Ann Thomas": "assets/demo/demo-mary-ann.jpg", Evil: "https://x.test/a.jpg" })[name] || "" };
  try {
    assert.equal(photos.demoSrc("Mary Ann Thomas"), "assets/demo/demo-mary-ann.jpg");
    assert.equal(photos.nameAttr("Mary Ann Thomas"), ' data-photo="assets/demo/demo-mary-ann.jpg"');
    assert.equal(photos.demoSrc("Evil"), "", "a non-demo source is refused");
    assert.equal(photos.nameAttr("Someone"), "");
  } finally {
    delete globalThis.CareNestDemo;
  }
});

test("removeChildFolder: removes the listed folder plus the row's path, and says how many", async () => {
  const removed = [];
  const fake = (listed, listThrows) => ({
    storage: {
      from: () => ({
        list: async () => {
          if (listThrows) throw new Error("offline");
          return { data: listed.map((name) => ({ name })) };
        },
        remove: async (paths) => {
          removed.push(...paths);
          return { data: paths };
        },
      }),
    },
  });
  const own = `${HH}/${KID}/${FILE}.jpg`;
  const older = "fedcba98-7654-4321-8fed-cba987654321.jpg";
  assert.equal(await photos.removeChildFolder(fake([`${FILE}.jpg`, older]), HH, { id: KID, photoPath: own }), 2);
  assert.deepEqual(removed.sort(), [own, `${HH}/${KID}/${older}`].sort());
  // No photo and an empty folder: nothing to remove, so 0 (the page then keeps its plain error).
  assert.equal(await photos.removeChildFolder(fake([]), HH, { id: KID, photoPath: null }), 0);
  // Listing fails: the row's own path still goes.
  removed.length = 0;
  assert.equal(await photos.removeChildFolder(fake([], true), HH, { id: KID, photoPath: own }), 1);
  assert.deepEqual(removed, [own]);
});

// Issue #93: after a replace or remove, save() deletes every stale object in the child's folder,
// except the new photo and another parent's in-flight upload (created in the last 10 minutes).
const NOW = Date.parse("2026-12-03T12:00:00Z");
const ago = (minutes) => new Date(NOW - minutes * 60_000).toISOString();
const name = (n) => `0000000${n}-89ab-4cde-8f01-23456789abcd.jpg`;

test("staleObjects: everything but the new photo, minus young objects; the old path always goes", () => {
  const folder = `${HH}/${KID}`;
  const keep = `${folder}/${name(1)}`;
  const old = `${folder}/${name(2)}`;
  const files = [
    { name: name(1), created_at: ago(0) }, // the new photo: kept
    { name: name(2), created_at: ago(1) }, // the explicit old path: removed even though young
    { name: name(3), created_at: ago(60) }, // an earlier leftover: removed
    { name: name(4), created_at: ago(11) }, // just past the 10 minute guard: removed
    { name: name(5), created_at: ago(9) }, // another parent's in-flight upload: kept
    { name: name(6) }, // no created_at: kept (the server sweep decides)
    { name: name(7), created_at: "not a date" }, // unreadable: kept
    { name: "notes.txt", created_at: ago(120) }, // never a well-formed photo path: skipped
    null,
  ];
  assert.deepEqual(
    photos.staleObjects(files, folder, keep, old, NOW).sort(),
    [old, `${folder}/${name(3)}`, `${folder}/${name(4)}`].sort(),
  );
  // Remove (no keep path): the old photo and old leftovers go.
  assert.deepEqual(
    photos.staleObjects([{ name: name(2), created_at: ago(1) }, { name: name(3), created_at: ago(30) }], folder, null, old, NOW).sort(),
    [old, `${folder}/${name(3)}`].sort(),
  );
  // Nothing listed (listing failed) still removes the old path; no old path, nothing listed: nothing.
  assert.deepEqual(photos.staleObjects([], folder, keep, old, NOW), [old]);
  assert.deepEqual(photos.staleObjects(null, folder, null, null, NOW), []);
  // The old path is never the kept one, and a malformed old path is ignored.
  assert.deepEqual(photos.staleObjects([], folder, keep, keep, NOW), []);
  assert.deepEqual(photos.staleObjects([], folder, null, "x/y.jpg", NOW), []);
});

// A fake Supabase client for save(): records Storage calls; list/remove can fail.
function saveClient({ listed = [], listFails = false, removeFails = false } = {}) {
  const calls = { uploads: [], removed: [], rows: [] };
  const client = {
    calls,
    from: () => ({
      update: (values) => ({
        eq: (_col, id) => ({
          select: async () => {
            calls.rows.push(values);
            return { data: [{ id }], error: null };
          },
        }),
      }),
    }),
    storage: {
      from: () => ({
        upload: async (path) => {
          calls.uploads.push(path);
          return { data: { path }, error: null };
        },
        list: async () => {
          if (listFails) throw new Error("offline");
          return { data: listed, error: null };
        },
        remove: async (paths) => {
          calls.removed.push(...paths);
          if (removeFails) throw new Error("offline");
          return { data: paths, error: null };
        },
      }),
    },
  };
  return client;
}

test("save: replace and remove clean the child's folder, best effort, never throwing", async () => {
  const folder = `${HH}/${KID}`;
  const old = `${folder}/${name(2)}`;
  globalThis.CareNestStore = { downscaleImageBlob: async () => new Blob([Uint8Array.from([0xff, 0xd8])], { type: "image/jpeg" }) };
  try {
    // Replace: the new upload is kept, the old path and an old leftover go, a young upload stays.
    const listed = [
      { name: name(2), created_at: new Date().toISOString() },
      { name: name(3), created_at: new Date(Date.now() - 3600e3).toISOString() },
      { name: name(5), created_at: new Date(Date.now() - 60e3).toISOString() },
    ];
    const client = saveClient({ listed });
    await photos.save({ client, householdId: HH, child: { id: KID, photoPath: old }, change: new Blob([]) });
    const [uploaded] = client.calls.uploads;
    assert.ok(photos.isStoragePath(uploaded, HH, KID));
    assert.deepEqual(client.calls.rows, [{ photo_path: uploaded }]);
    assert.deepEqual(client.calls.removed.sort(), [old, `${folder}/${name(3)}`].sort());
    assert.ok(!client.calls.removed.includes(uploaded), "the new photo is kept");

    // Remove: the row is cleared first, then the folder's old objects go.
    const removeClient = saveClient({ listed: [{ name: name(2), created_at: new Date().toISOString() }] });
    await photos.save({ client: removeClient, householdId: HH, child: { id: KID, photoPath: old }, change: "remove" });
    assert.deepEqual(removeClient.calls.rows, [{ photo_path: null }]);
    assert.deepEqual(removeClient.calls.removed, [old]);

    // Listing fails: the old path still goes. Removing fails: save still resolves.
    const offlineList = saveClient({ listFails: true });
    await photos.save({ client: offlineList, householdId: HH, child: { id: KID, photoPath: old }, change: "remove" });
    assert.deepEqual(offlineList.calls.removed, [old]);
    const offlineRemove = saveClient({ removeFails: true, listed: [{ name: name(3), created_at: new Date(0).toISOString() }] });
    await photos.save({ client: offlineRemove, householdId: HH, child: { id: KID, photoPath: old }, change: "remove" });
    assert.deepEqual(offlineRemove.calls.removed.sort(), [old, `${folder}/${name(3)}`].sort());

    // Demo mode: the row only, no Storage at all.
    const demo = saveClient();
    await photos.save({ client: demo, demo: true, householdId: HH, child: { id: KID }, change: "remove" });
    assert.deepEqual(demo.calls.rows, [{ photo: null }]);
    assert.deepEqual([demo.calls.uploads, demo.calls.removed], [[], []]);
  } finally {
    delete globalThis.CareNestStore;
  }
});

// Review follow-up: the 10 minute guard must not be beaten by the device clock. save() with a
// fake client whose list() sees the uploaded file (and can move a fake clock); Date.now is
// replaced for the duration and restored after.
async function saveWithClock({ clock, onList, listed }) {
  const folder = `${HH}/${KID}`;
  const calls = { removed: [], uploaded: null };
  const client = {
    from: () => ({ update: () => ({ eq: (_c, id) => ({ select: async () => ({ data: [{ id }], error: null }) }) }) }),
    storage: {
      from: () => ({
        upload: async (path) => {
          calls.uploaded = path;
          return { data: { path }, error: null };
        },
        list: async () => {
          if (onList) onList();
          return { data: listed(calls.uploaded.slice(folder.length + 1)), error: null };
        },
        remove: async (paths) => {
          calls.removed.push(...paths);
          return { data: paths, error: null };
        },
      }),
    },
  };
  const realNow = Date.now;
  Date.now = () => clock.now;
  globalThis.CareNestStore = { downscaleImageBlob: async () => new Blob([Uint8Array.from([0xff, 0xd8])], { type: "image/jpeg" }) };
  try {
    await photos.save({ client, householdId: HH, child: { id: KID, photoPath: null }, change: new Blob([]) });
  } finally {
    Date.now = realNow;
    delete globalThis.CareNestStore;
  }
  return calls;
}

test("save: a device clock 30 minutes fast does not delete a file made 2 minutes before the new photo", async () => {
  const server = NOW;
  const clock = { now: server + 30 * 60_000 };
  const calls = await saveWithClock({
    clock,
    listed: (keepName) => [
      { name: keepName, created_at: new Date(server).toISOString() },
      { name: name(5), created_at: new Date(server - 2 * 60_000).toISOString() },
      { name: name(3), created_at: new Date(server - 60 * 60_000).toISOString() },
    ],
  });
  assert.deepEqual(calls.removed, [`${HH}/${KID}/${name(3)}`], "only the hour-old leftover goes");
});

test("save: the clock is read before listing, so a slow or frozen list() does not age a young file", async () => {
  const clock = { now: NOW };
  const calls = await saveWithClock({
    clock,
    onList: () => {
      clock.now += 20 * 60_000;
    },
    // The new photo is not in this listing, so only the clock read before list() protects name(5).
    listed: () => [{ name: name(5), created_at: new Date(NOW - 60_000).toISOString() }],
  });
  assert.deepEqual(calls.removed, []);
});

test("capByKeepFile: caps now by the new photo's server time plus a minute, only when readable", () => {
  const folder = `${HH}/${KID}`;
  const keep = `${folder}/${name(1)}`;
  const ahead = NOW + 30 * 60_000;
  assert.equal(photos.capByKeepFile([{ name: name(1), created_at: new Date(NOW).toISOString() }], folder, keep, ahead), NOW + 60_000);
  assert.equal(photos.capByKeepFile([{ name: name(1), created_at: new Date(NOW).toISOString() }], folder, keep, NOW), NOW);
  assert.equal(photos.capByKeepFile([{ name: name(1), created_at: "bad" }], folder, keep, ahead), ahead);
  assert.equal(photos.capByKeepFile([{ name: name(2), created_at: new Date(NOW).toISOString() }], folder, keep, ahead), ahead);
  assert.equal(photos.capByKeepFile(null, folder, null, ahead), ahead);
});
