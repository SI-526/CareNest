// Unit tests for js/emergency-fold.js: Home's "If something goes wrong" fold inside the Emergency
// Contacts card (sitter index.html and parent.html), and the callout and steps info.html shares.
// Run: cd tests && node --test emergency-fold.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { calloutHtml, stepsListHtml, foldHtml } = require("../js/emergency-fold.js");

const category = {
  title: "If something goes wrong",
  summary: "Emergency steps and who to call",
  callout: { text: "Call 911 first if Jack <is> hurt.", href: "tel:911", label: "Call 911" },
  steps: ["Stay calm & check breathing", { title: "Call Mary Ann", detail: "555-0100" }, { title: "Note the time" }],
};

test("the fold is a native details element, closed by default", () => {
  const html = foldHtml(category);
  assert.match(html, /^\s*<details class="emergency-fold" data-emergency-fold>/);
  assert.doesNotMatch(html, /<details[^>]*\sopen/);
  assert.match(html, /<summary class="emergency-fold-summary">[\s\S]*If something goes wrong[\s\S]*Emergency steps and who to call[\s\S]*<\/summary>/);
});

test("the fold shows the callout and the steps inline, then a link to the full page", () => {
  const html = foldHtml(category);
  const callout = html.indexOf('class="emergency-callout"');
  const steps = html.indexOf('<ol class="emergency-steps">');
  const link = html.indexOf('class="panel-link emergency-fold-link"');
  assert.ok(callout > 0 && steps > callout && link > steps, "callout, steps, link in that order");
  assert.match(html, /<h3 class="emergency-fold-subtitle">What to do<\/h3>/);
  assert.match(html, /href="info\.html\?category=emergency">Full emergency page<\/a>/);
});

test("the link keeps the parent role when asked", () => {
  assert.match(foldHtml(category, { href: "info.html?category=emergency&as=parent" }), /href="info\.html\?category=emergency&amp;as=parent"/);
});

test("the decorative icon has an empty alt", () => {
  assert.match(foldHtml(category), /<img src="assets\/emergency\.svg" alt=""/);
});

test("family text is escaped", () => {
  const html = foldHtml(category);
  assert.match(html, /Call 911 first if Jack &lt;is&gt; hurt\./);
  assert.match(html, /<li>Stay calm &amp; check breathing<\/li>/);
  assert.doesNotMatch(html, /<is>/);
});

test("steps: strings as text, care items as a bold title with optional detail", () => {
  assert.equal(
    stepsListHtml(category.steps),
    '<ol class="emergency-steps"><li>Stay calm &amp; check breathing</li><li><strong>Call Mary Ann</strong> 555-0100</li><li><strong>Note the time</strong></li></ol>'
  );
  assert.equal(stepsListHtml([]), "");
  assert.equal(stepsListHtml(undefined), "");
});

test("no steps: the fold still has the callout and says no steps were added", () => {
  const html = foldHtml({ title: "If something goes wrong", callout: category.callout, steps: [] });
  assert.match(html, /class="emergency-callout"/);
  assert.match(html, /No emergency steps added yet\./);
  assert.doesNotMatch(html, /emergency-steps/);
});

test("no category, no fold; no callout, no callout markup", () => {
  assert.equal(foldHtml(null), "");
  assert.equal(calloutHtml(null), "");
  assert.match(calloutHtml(category.callout), /<a class="emergency-call-btn" href="tel:911">Call 911<\/a>/);
});
