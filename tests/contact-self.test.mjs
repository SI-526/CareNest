// Unit tests for js/contact-self.js: on the parent's Home, is the primary contact the signed-in
// parent (the Emergency Contacts card then reads "You" with no Call button)?
// Run: cd tests && node --test contact-self.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { phoneDigits, isViewerContact } = require("../js/contact-self.js");

const parentPhones = [
  { user_id: "u-mary", display_name: "Mary Ann Thomas", phone: "+1 (588) 909-3489" },
  { user_id: "u-david", display_name: "David Thomas", phone: "734 555 0142" },
];
const asMary = { role: "parent", userId: "u-mary", parentPhones };

test("phoneDigits keeps digits and drops a leading US country code", () => {
  assert.equal(phoneDigits("+1 (588) 909-3489"), "5889093489");
  assert.equal(phoneDigits("588 - 909 - 3489"), "5889093489");
  assert.equal(phoneDigits("1-588-909-3489"), "5889093489");
  assert.equal(phoneDigits(""), "");
  assert.equal(phoneDigits(null), "");
});

test("the parent phone stand-in for this user is the viewer", () => {
  const standIn = { id: "parent-u-mary", name: "Mary Ann Thomas", phone: "+1 (588) 909-3489", isParent: true };
  assert.equal(isViewerContact(standIn, asMary), true);
  // Even if the phone rows did not load.
  assert.equal(isViewerContact(standIn, { role: "parent", userId: "u-mary", parentPhones: [] }), true);
});

test("a contact with the viewer's own number in a different format is the viewer", () => {
  const contact = { id: "c1", name: "Mom", phone: "588 - 909 - 3489" };
  assert.equal(isViewerContact(contact, asMary), true);
});

test("someone else is not the viewer", () => {
  assert.equal(isViewerContact({ id: "c2", name: "David Thomas", phone: "734-555-0142" }, asMary), false);
  assert.equal(isViewerContact({ id: "parent-u-david", name: "David Thomas", phone: "734 555 0142", isParent: true }, asMary), false);
  assert.equal(isViewerContact({ id: "c3", name: "Linda Thomas", phone: "616 555 0187" }, asMary), false);
});

test("no phone on either side is never a phone match", () => {
  assert.equal(isViewerContact({ id: "c4", name: "Linda Thomas", phone: "" }, asMary), false);
  const noOwnPhone = { role: "parent", userId: "u-other", parentPhones };
  assert.equal(isViewerContact({ id: "c5", name: "Someone", phone: "" }, noOwnPhone), false);
  assert.equal(isViewerContact({ id: "c6", name: "Someone", phone: "588 909 3489" }, noOwnPhone), false);
});

test("the sitter's Home never reads You", () => {
  const standIn = { id: "parent-u-mary", name: "Mary Ann Thomas", phone: "588 909 3489", isParent: true };
  assert.equal(isViewerContact(standIn, { role: "sitter", userId: "u-mary", parentPhones }), false);
  assert.equal(isViewerContact({ id: "c1", name: "Mom", phone: "588 909 3489" }, { role: "sitter", userId: "u-mary", parentPhones }), false);
});

test("no contact or no viewer id is not a match", () => {
  assert.equal(isViewerContact(null, asMary), false);
  assert.equal(isViewerContact({ id: "parent-u-mary", phone: "588 909 3489" }, { role: "parent", userId: null, parentPhones }), false);
});
