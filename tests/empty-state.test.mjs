// Unit tests for js/empty-state.js: the empty album waits for the first load, and a re-render that
// would draw the same empty state keeps the node already on screen (so the chick <img> is not
// destroyed and recreated, which made it flash on a phone).
// Run: cd tests && node --test empty-state.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { galleryEmptyKind, isShowing, show } = require("../js/empty-state.js");

// Just enough of an element for show(): dataset, children and replaceChildren().
function fakeContainer() {
  const box = {
    children: [],
    get childElementCount() {
      return this.children.length;
    },
    get firstElementChild() {
      return this.children[0] || null;
    },
    replaceChildren(...nodes) {
      this.children = nodes;
    },
  };
  return box;
}

function fakeNode(text) {
  return { dataset: {}, text };
}

test("the album shows nothing until its first load has finished", () => {
  assert.equal(galleryEmptyKind({ loaded: false }, 0, 0), "wait");
  assert.equal(galleryEmptyKind(undefined, 0, 0), "wait");
  assert.equal(galleryEmptyKind(null, 0, 0), "wait");
});

test("a failed first load says why instead of waiting forever", () => {
  assert.equal(galleryEmptyKind({ loaded: false, loadError: "Couldn't load." }, 0, 0), "error");
  assert.equal(galleryEmptyKind({ loaded: true, loadError: "Couldn't load." }, 3, 3), "error");
});

test("once loaded: no photos, none in this category, or photos", () => {
  assert.equal(galleryEmptyKind({ loaded: true }, 0, 0), "empty");
  assert.equal(galleryEmptyKind({ loaded: true }, 4, 0), "filtered");
  assert.equal(galleryEmptyKind({ loaded: true }, 4, 2), null);
});

test("isShowing matches only the node drawn for that key", () => {
  assert.equal(isShowing(null, "empty"), false);
  assert.equal(isShowing({}, "empty"), false, "no dataset");
  assert.equal(isShowing({ dataset: {} }, "empty"), false);
  assert.equal(isShowing({ dataset: { emptyKey: "empty" } }, "empty"), true);
  assert.equal(isShowing({ dataset: { emptyKey: "filtered" } }, "empty"), false);
});

test("the first render builds the empty state and marks it", () => {
  const list = fakeContainer();
  let builds = 0;
  const built = show(list, "empty", () => (builds++, fakeNode("No photos yet.")));
  assert.equal(built, true);
  assert.equal(builds, 1);
  assert.equal(list.childElementCount, 1);
  assert.equal(list.firstElementChild.dataset.emptyKey, "empty");
});

test("re-rendering the same empty state keeps the node (no new chick image)", () => {
  const list = fakeContainer();
  let builds = 0;
  const build = () => (builds++, fakeNode("No photos yet."));
  show(list, "empty", build);
  const first = list.firstElementChild;
  // Realtime join, a tab coming back into view, a filter click: each used to rebuild it.
  for (let i = 0; i < 5; i++) assert.equal(show(list, "empty", build), false);
  assert.equal(builds, 1, "built once");
  assert.equal(list.firstElementChild, first, "same node stays on screen");
});

test("a kept node still gets the latest text through update()", () => {
  const list = fakeContainer();
  show(list, "empty", () => fakeNode("No photos yet."));
  const kept = list.firstElementChild;
  show(list, "empty", () => fakeNode("unused"), (node) => {
    node.text = "No photos of Jack yet.";
  });
  assert.equal(list.firstElementChild, kept);
  assert.equal(kept.text, "No photos of Jack yet.");
});

test("a different empty state replaces the old one", () => {
  const list = fakeContainer();
  show(list, "empty", () => fakeNode("No photos yet."));
  const before = list.firstElementChild;
  assert.equal(show(list, "filtered", () => fakeNode("No photos in this category yet.")), true);
  assert.notEqual(list.firstElementChild, before);
  assert.equal(list.firstElementChild.dataset.emptyKey, "filtered");
});

test("an empty state is rebuilt when the list holds anything else", () => {
  const list = fakeContainer();
  const stray = { dataset: { emptyKey: "empty" } };
  list.replaceChildren(stray, fakeNode("a shift section"));
  assert.equal(show(list, "empty", () => fakeNode("No photos yet.")), true, "two children: not just the empty state");
  assert.equal(list.childElementCount, 1);
});
