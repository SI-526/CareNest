// Unit tests for the background sign-in check's decisions in js/page-cache.js: is the confirmed
// context the one the cached page drew, what the outcome was, and what to do about it (including
// the bound on a server that cannot be reached). No database needed: `npm run test:unit`.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const cache = require("../js/page-cache.js");

const ctx = (userId, role, householdId) => ({
  user: { id: userId },
  role,
  household: householdId ? { id: householdId, name: "Smith" } : null,
});

test("sameContext: same user, role and family is the same", () => {
  assert.equal(cache.sameContext(ctx("u1", "parent", "h1"), ctx("u1", "parent", "h1")), true);
});

test("sameContext: a different user, role or family is not", () => {
  const cached = ctx("u1", "parent", "h1");
  assert.equal(cache.sameContext(cached, ctx("u2", "parent", "h1")), false);
  assert.equal(cache.sameContext(cached, ctx("u1", "caretaker", "h1")), false);
  assert.equal(cache.sameContext(cached, ctx("u1", "parent", "h2")), false);
});

test("sameContext: removed from every family (no role, no household) is a change", () => {
  assert.equal(cache.sameContext(ctx("u1", "caretaker", "h1"), ctx("u1", null, null)), false);
});

test("sameContext: missing contexts are never the same", () => {
  assert.equal(cache.sameContext(null, ctx("u1", "parent", "h1")), false);
  assert.equal(cache.sameContext(ctx("u1", "parent", "h1"), null), false);
  assert.equal(cache.sameContext({ role: "parent" }, { role: "parent" }), false);
});

test("classifyConfirmation: same / changed / revoked / unreachable", () => {
  const cached = ctx("u1", "parent", "h1");
  assert.equal(cache.classifyConfirmation(cached, { context: ctx("u1", "parent", "h1") }), "same");
  assert.equal(cache.classifyConfirmation(cached, { context: ctx("u1", "parent", "h2") }), "changed");
  assert.equal(cache.classifyConfirmation(cached, { context: null }), "revoked");
  assert.equal(cache.classifyConfirmation(cached, { failed: true }), "unreachable");
  // A failure wins over any context that came with it.
  assert.equal(cache.classifyConfirmation(cached, { failed: true, context: cached }), "unreachable");
});

test("classifyConfirmation: no result at all is unreachable, never same", () => {
  assert.equal(cache.classifyConfirmation(ctx("u1", "parent", "h1"), undefined), "unreachable");
  assert.equal(cache.classifyConfirmation(ctx("u1", "parent", "h1"), {}), "unreachable");
});

test("confirmAction: same keeps, changed reloads, revoked signs in", () => {
  assert.equal(cache.confirmAction("same", 1), "keep");
  assert.equal(cache.confirmAction("changed", 1), "reload");
  assert.equal(cache.confirmAction("revoked", 1), "signin");
});

test("confirmAction: unreachable retries once, then shows the fatal screen", () => {
  assert.equal(cache.CONFIRM_ATTEMPTS, 2);
  assert.equal(cache.confirmAction("unreachable", 1), "retry");
  assert.equal(cache.confirmAction("unreachable", 2), "fatal");
  assert.equal(cache.confirmAction("unreachable", 3), "fatal");
});

test("confirmAction: an unknown outcome fails closed", () => {
  assert.equal(cache.confirmAction("bogus", 2), "fatal");
});

test("the background check is bounded at about 8 seconds an attempt", () => {
  assert.equal(cache.CONFIRM_TIMEOUT_MS, 8000);
});

test("withTimeout: resolves with the value when it arrives in time", async () => {
  assert.equal(await cache.withTimeout(Promise.resolve("ok"), 50), "ok");
});

test("withTimeout: passes a rejection through", async () => {
  await assert.rejects(cache.withTimeout(Promise.reject(new Error("503")), 50), /503/);
});

test("withTimeout: rejects when the promise never settles", async () => {
  await assert.rejects(cache.withTimeout(new Promise(() => {}), 10), /timed out/);
});

test("shouldReloadStale: only the first refresh after a cached draw, only with no listeners, once", () => {
  const base = { changed: true, initial: true, listenerCount: 0, alreadyReloaded: false };
  assert.equal(cache.shouldReloadStale(base), true);
  assert.equal(cache.shouldReloadStale({ ...base, changed: false }), false);
  assert.equal(cache.shouldReloadStale({ ...base, initial: false }), false);
  assert.equal(cache.shouldReloadStale({ ...base, listenerCount: 1 }), false);
  assert.equal(cache.shouldReloadStale({ ...base, alreadyReloaded: true }), false);
});

test("shouldReloadStale: never while someone is typing or has a dialog open", () => {
  const base = { changed: true, initial: true, listenerCount: 0, alreadyReloaded: false };
  assert.equal(cache.shouldReloadStale({ ...base, busy: true }), false);
  assert.equal(cache.shouldReloadStale({ ...base, busy: false }), true);
});

test("CONFIRM_RETRY_DELAY_MS: about a second, and the worst case stays bounded", () => {
  assert.equal(cache.CONFIRM_RETRY_DELAY_MS, 1000);
  // Two timed-out checks plus the pause before the retry: about 17s before the error screen.
  const worst = cache.CONFIRM_ATTEMPTS * cache.CONFIRM_TIMEOUT_MS + (cache.CONFIRM_ATTEMPTS - 1) * cache.CONFIRM_RETRY_DELAY_MS;
  assert.equal(worst, 17000);
});

// ---- the sign-in check before a page draws (js/auth.js guard(), #116) ----

test("guardAction: a settled step continues, signed in or signed out", () => {
  assert.equal(cache.guardAction({ context: ctx("u1", "parent", "h1") }), "continue");
  assert.equal(cache.guardAction({ context: null }), "continue"); // signed out: sign-in page
});

test("guardAction: an error or no answer in time is the error screen", () => {
  assert.equal(cache.guardAction({ failed: true }), "fatal");
  assert.equal(cache.guardAction(null), "fatal");
  assert.equal(cache.guardAction({}), "fatal");
});

test("sign-in check: one 15 s limit, longer than the per-request limit", () => {
  assert.equal(cache.SIGN_IN_CHECK_TIMEOUT_MS, 15000);
  assert.equal(cache.FAMILY_LOAD_TIMEOUT_MS, 15000);
});

test("sign-in check: a step that never settles is fatal at the limit, not before", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    let result = null;
    cache
      .withTimeout(new Promise(() => {}), cache.SIGN_IN_CHECK_TIMEOUT_MS)
      .then((context) => ({ context }), (error) => ({ failed: true, error }))
      .then((r) => (result = r));
    mock.timers.tick(cache.SIGN_IN_CHECK_TIMEOUT_MS - 1);
    for (let i = 0; i < 10; i++) await Promise.resolve();
    assert.equal(result, null, "still waiting");
    mock.timers.tick(1);
    for (let i = 0; i < 10; i++) await Promise.resolve();
    assert.equal(cache.guardAction(result), "fatal");
    assert.equal(result.error.name, "TimeoutError");
  } finally {
    mock.timers.reset();
  }
});
