// Unit tests for js/meal-allergies.js: the allergy tag, meal details, and Home quick view markup
// (SI-92 to SI-96). No browser: `npm run test:unit`.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
require("../js/children.js");
const meals = require("../js/meal-allergies.js");

const store = new Map();
globalThis.localStorage = {
  getItem: (key) => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => store.set(key, String(value)),
};
beforeEach(() => store.clear());

const jack = {
  id: "jack",
  name: "Jack Thomas",
  food: [{ name: "Dairy-free", severity: "Mild" }, { name: "Nut-free", severity: "Severe" }],
  preferences: [{ title: "Favorite foods", detail: "Apples & <pasta>" }],
};
const kylie = { id: "kylie", name: "Kylie Thomas", food: [], preferences: [] };

test("mealTagHtml: a severe tag says Severe in words; no allergies, no tag", () => {
  const html = meals.mealTagHtml([jack, kylie]);
  assert.match(html, /meal-allergy-tag--severe/);
  assert.match(html, />2 allergies, 1 Severe</);
  assert.equal(meals.mealTagHtml([kylie]), "");
  assert.equal(meals.mealTagText([jack]), "2 allergies, 1 Severe");
});

test("mealDetailHtml: allergies with severity, folded preferences, and the no-info line", () => {
  const html = meals.mealDetailHtml([jack, kylie], "row-1");
  assert.ok(html.indexOf("Nut-free") < html.indexOf("Dairy-free"), "most serious first");
  assert.match(html, /Severity: <\/span>Severe/);
  assert.match(html, /Severity: <\/span>Mild/);
  assert.match(html, />Allergies</);
  assert.match(html, />Preferences</);
  assert.match(html, /<div class="meal-prefs" id="row-1-prefs-0" data-meal-prefs hidden>/);
  assert.match(html, /aria-expanded="false" aria-controls="row-1-prefs-0">Show preferences</);
  assert.match(html, />No allergies or preferences</);
  assert.match(html, /href="children.html\?child=jack"/);
  assert.match(html, /Apples &amp; &lt;pasta&gt;/, "escaped");
  assert.doesNotMatch(html, /<pasta>/);
});

test("mealDetailHtml: the remembered choice opens preferences; no toggle without preferences", () => {
  meals.rememberPreferences(true);
  assert.equal(meals.preferencesShown(), true);
  const html = meals.mealDetailHtml([jack], "row-2");
  assert.match(html, /data-meal-prefs>/);
  assert.match(html, /aria-expanded="true"[^>]*>Hide preferences</);
  assert.doesNotMatch(meals.mealDetailHtml([kylie], "row-3"), /meal-prefs-toggle/);
});

test("preferences choice: folded by default and safe when storage throws", () => {
  assert.equal(meals.preferencesShown(), false);
  const saved = globalThis.localStorage;
  globalThis.localStorage = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } };
  try {
    assert.equal(meals.preferencesShown(), false);
    assert.doesNotThrow(() => meals.rememberPreferences(true));
  } finally {
    globalThis.localStorage = saved;
  }
});

test("quickViewHtml: each child with allergies, or the no-info lines", () => {
  const sofia = { id: "sofia", name: "Sofia", food: [], preferences: [{ title: "Reading", detail: "" }] };
  const html = meals.quickViewHtml([jack, kylie, sofia]);
  assert.match(html, /Jack Thomas/);
  assert.match(html, /Severity: <\/span>Severe/);
  assert.match(html, />No allergies or preferences</);
  assert.match(html, />No allergies</);
  assert.match(html, /href="children.html\?child=kylie"/);
  assert.match(meals.quickViewHtml([]), /No children added yet\./);
});
