// Unit tests for js/request-name.js: the name on a sitter's "Request Schedule" notice (profile
// display name, then the family's display name, then the email's first part, then "").
// No database needed: `npm run test:unit`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { requesterName } = require("../js/request-name.js");

// The same rule as js/auth.js firstName(): the display name's first word, else the email's local part.
const firstName = (member) => {
  if (!member) return "";
  const name = (member.display_name || "").trim();
  if (name) return name.split(/\s+/)[0];
  return (member.email || "").split("@")[0];
};

const members = [
  { user_id: "u-beth", role: "caretaker", display_name: "bethany.account", email: "beth@example.test" },
  { user_id: "u-nameless", role: "caretaker", display_name: "  ", email: "sam.sitter@example.test" },
  { user_id: "u-parent", role: "parent", display_name: "Mary", email: "mary@example.test" },
];
const profiles = [
  { user_id: "u-beth", display_name: "Beth B." },
  { user_id: "u-nameless", display_name: null },
];

test("the sitter's profile name comes first", () => {
  assert.equal(requesterName({ requested_by: "u-beth" }, members, profiles, firstName), "Beth B.");
});

test("a profile name is trimmed", () => {
  assert.equal(requesterName({ requested_by: "u-beth" }, members, [{ user_id: "u-beth", display_name: "  Beth  " }], firstName), "Beth");
});

test("a blank or missing profile name falls back to the family's display name", () => {
  assert.equal(requesterName({ requested_by: "u-beth" }, members, [{ user_id: "u-beth", display_name: "   " }], firstName), "bethany.account");
  assert.equal(requesterName({ requested_by: "u-beth" }, members, [], firstName), "bethany.account");
  assert.equal(requesterName({ requested_by: "u-beth" }, members, null, firstName), "bethany.account");
});

test("with no display name anywhere, the email's first part (firstName)", () => {
  assert.equal(requesterName({ requested_by: "u-nameless" }, members, profiles, firstName), "sam.sitter");
});

test("without firstName, a member with no display name gives an empty name", () => {
  assert.equal(requesterName({ requested_by: "u-nameless" }, members, profiles), "");
});

test("a profile name is used even when the roster does not know the sitter yet", () => {
  assert.equal(requesterName({ requested_by: "u-late" }, members, [{ user_id: "u-late", display_name: "Lena" }], firstName), "Lena");
});

test("an unknown requester, or a request with no requester (account deleted), is empty", () => {
  assert.equal(requesterName({ requested_by: "u-gone" }, members, profiles, firstName), "");
  assert.equal(requesterName({ requested_by: null }, members, profiles, firstName), "");
  assert.equal(requesterName(null, members, profiles, firstName), "");
  assert.equal(requesterName({ requested_by: "u-beth" }, null, null, firstName), "");
});

test("another user's profile is never used", () => {
  assert.equal(requesterName({ requested_by: "u-parent" }, members, profiles, firstName), "Mary");
});
