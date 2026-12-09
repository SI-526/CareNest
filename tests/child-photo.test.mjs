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
