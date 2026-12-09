// Unit tests for showAlbum and canAddPhotos in js/photo-settings.js: who sees the family photo
// album and who can add new photos, given the family's Allow photos setting (owner's call):
// with photos off, sitters don't see the album at all; parents keep it, view only. Photos are
// never deleted, so turning photos back on brings the album back for sitters as it was.
// Run: cd tests && node --test album-access.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { showAlbum, canAddPhotos } = require("../js/photo-settings.js");

test("with photos on, everyone sees the album", () => {
  assert.equal(showAlbum({ role: "caretaker", photosAllowed: true }), true);
  assert.equal(showAlbum({ role: "parent", photosAllowed: true }), true);
});

test("with photos off, sitters lose the album and parents keep it", () => {
  assert.equal(showAlbum({ role: "caretaker", photosAllowed: false }), false);
  assert.equal(showAlbum({ role: "parent", photosAllowed: false }), true);
});

test("before the setting is known, sitters don't see the album (no flash of a link that then disappears)", () => {
  assert.equal(showAlbum({ role: "caretaker" }), false);
  assert.equal(showAlbum({ role: "caretaker", photosAllowed: null }), false);
  assert.equal(showAlbum({ role: "parent" }), true);
  assert.equal(showAlbum(undefined), false);
});

test("new photos need Allow photos on, for parents and sitters alike", () => {
  assert.equal(canAddPhotos({ role: "caretaker", photosAllowed: true }), true);
  assert.equal(canAddPhotos({ role: "parent", photosAllowed: true }), true);
  assert.equal(canAddPhotos({ role: "caretaker", photosAllowed: false }), false);
  assert.equal(canAddPhotos({ role: "parent", photosAllowed: false }), false);
});

test("before the setting is known, nobody can add photos", () => {
  assert.equal(canAddPhotos({ role: "parent" }), false);
  assert.equal(canAddPhotos(undefined), false);
});
