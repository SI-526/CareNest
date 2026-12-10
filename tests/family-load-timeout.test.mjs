// Issue #116: no wait on the page-load path may hang forever.
//  - js/family-data.js loadWithStatus(): a family query that never answers ends in the error
//    layer with "Try again" after CareNestPageCache.FAMILY_LOAD_TIMEOUT_MS; Try again recovers;
//    a timed-out attempt's late answer is never applied; a slow optional query still lets the
//    page draw once the per-request limit gives up on it.
//  - js/supabase.js timedFetch: aborts a request after its limit (AbortError, so postgrest-js
//    does not retry), never times auth or storage requests, and passes the caller's abort on.
// Runs the real files from ../js in a node:vm with a minimal fake DOM and Supabase client, under
// node:test mock timers. No database or browser needed: `npm run test:unit`.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const JS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../js");
const LIMIT_MS = 15000;

function el(tag) {
  const node = {
    tag,
    innerHTML: "",
    className: "",
    attrs: {},
    listeners: {},
    removed: false,
    setAttribute(k, v) { this.attrs[k] = v; },
    removeAttribute(k) { delete this.attrs[k]; },
    remove() { this.removed = true; },
    addEventListener(type, fn) { this.listeners[type] = fn; },
    querySelector(sel) {
      if (sel === "[data-retry]" && this.innerHTML.includes("data-retry")) {
        this.retry = this.retry || el("button");
        return this.retry;
      }
      return null;
    },
    get textContent() { return this.innerHTML.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(); },
  };
  return node;
}

// A PostgREST-like builder: chain methods return itself, .abortSignal() records the signal, and
// awaiting it gives `answer()`. While `stall()` is true it never answers on its own; when
// `honorAbort` it answers { error: AbortError } once its signal aborts (as postgrest-js does).
function builder({ answer, stall, honorAbort = true, aborted }) {
  let signal = null;
  const b = new Proxy({}, {
    get(_t, prop) {
      if (prop === "then") {
        return (res, rej) => {
          let p;
          if (!stall()) p = Promise.resolve(answer());
          else
            p = new Promise((resolve) => {
              if (honorAbort && signal) {
                signal.addEventListener("abort", () => {
                  aborted.count += 1;
                  resolve({ data: null, error: { name: "AbortError", message: "AbortError: The operation was aborted." } });
                });
              }
            });
          return p.then(res, rej);
        };
      }
      if (prop === "abortSignal") return (s) => { signal = s; return b; };
      return () => b;
    },
  });
  return b;
}

// A query whose answer is rpcAnswer's promise; it ignores aborts.
function thenable(rpcAnswer) {
  const q = { abortSignal: () => q, then: (res, rej) => rpcAnswer().then(res, rej) };
  return q;
}

function load({ stallTable = null, honorAbort = true, rpcAnswer = null, abortedTable = null } = {}) {
  const body = el("body");
  body.dataset = { page: "children" };
  body.children = [];
  body.appendChild = (n) => body.children.push(n);
  const main = el("main");
  const storage = new Map();
  const sessionStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  };
  const state = { stalled: true, householdName: "Smith" };
  const aborted = { count: 0 };
  const client = {
    from: (table) =>
      builder({
        answer: () =>
          table === abortedTable
            ? { data: null, error: { message: "AbortError: signal is aborted without reason", code: "" } }
            : { data: table === "households" ? { id: "h1", name: state.householdName } : [], error: null },
        stall: () => table === stallTable && state.stalled,
        honorAbort,
        aborted,
      }),
    rpc: () => (rpcAnswer ? thenable(rpcAnswer) : builder({ answer: () => ({ data: [], error: null }), stall: () => false, aborted })),
    channel: () => ({ on() { return this; }, subscribe() { return this; } }),
    removeChannel: async () => {},
  };
  const ctx = { client, user: { id: "u1" }, role: "caretaker", household: { id: "h1", name: "Smith" } };
  const sample = {
    knowTiles: [],
    categories: { preferences: { title: "" }, where: { title: "" }, instructions: { title: "" }, emergency: { title: "", summary: "" } },
    allergies: { title: "", sectionTitle: "" },
  };
  const window = {
    location: { search: "", pathname: "/children.html", reload() {} },
    CareNestData: sample,
    CareNestAuth: {
      ready: Promise.resolve(ctx),
      escapeHtml: (s) => String(s),
      friendlyError: (e) => (e && e.message) || "error",
      firstName: (m) => (m && m.display_name) || "",
    },
    addEventListener() {},
  };
  window.window = window;
  window.sessionStorage = sessionStorage;
  const document = {
    body,
    querySelector: (sel) => (sel === "main" ? main : null),
    createElement: el,
    addEventListener() {},
    activeElement: null,
  };
  const sandbox = { window, document, sessionStorage, console, URLSearchParams, setTimeout, clearTimeout, Promise, Date, JSON, AbortController };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  for (const file of ["page-cache.js", "children.js", "family-data.js"]) {
    vm.runInContext(fs.readFileSync(path.join(JS_DIR, file), "utf8"), sandbox, { filename: file });
  }
  return { window, body, ctx, storage, aborted, state };
}

const visibleLayer = (body) => body.children.find((n) => !n.removed) || null;
const layerText = (body) => body.children.filter((n) => !n.removed).map((n) => n.textContent).join(" | ");

async function flush(n = 20) {
  for (let i = 0; i < n; i++) await Promise.resolve();
}

// Advances mock time in 1 s steps, letting promises settle between steps.
async function advance(ms) {
  for (let t = 0; t < ms; t += 1000) {
    mock.timers.tick(Math.min(1000, ms - t));
    await flush();
  }
}

function withMockTimers(fn) {
  return async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"] });
    try {
      await fn();
    } finally {
      mock.timers.reset();
    }
  };
}

test("a family query that never answers ends in 'Try again' by the time limit, not an endless Loading layer", withMockTimers(async () => {
  const { body, window, aborted } = load({ stallTable: "children" });
  assert.ok(window.CareNestFamily, "family-data.js loaded");
  await flush();
  await advance(600);
  assert.match(layerText(body), /Loading your family/);
  await advance(LIMIT_MS);
  const layer = visibleLayer(body);
  assert.ok(layer && layer.querySelector("[data-retry]"), `expected a Try again button after ${LIMIT_MS} ms, page shows: "${layerText(body)}"`);
  assert.match(layerText(body), /We couldn.t load your family.s information\. Check your connection and try again\./);
  assert.ok(aborted.count >= 1, "the stalled request was aborted, freeing its connection");
}));

test("a family query aborted at its own request limit shows the same family error", withMockTimers(async () => {
  // As js/supabase.js timedFetch aborting the children query: postgrest-js answers { error }.
  const { body } = load({ abortedTable: "children" });
  await flush(50);
  const layer = visibleLayer(body);
  assert.ok(layer && layer.querySelector("[data-retry]"), "Try again shown");
  assert.match(layerText(body), /We couldn.t load your family.s information\. Check your connection and try again\./);
}));

test("Try again after the stall clears loads the family and removes the layer", withMockTimers(async () => {
  const { body, state, ctx } = load({ stallTable: "children" });
  await flush();
  await advance(LIMIT_MS + 1000);
  const layer = visibleLayer(body);
  assert.ok(layer && layer.querySelector("[data-retry]"), "Try again shown");
  state.stalled = false;
  state.householdName = "Smith-Jones";
  layer.querySelector("[data-retry]").listeners.click();
  await flush(50);
  assert.equal(visibleLayer(body), null, `layer removed, page shows: "${layerText(body)}"`);
  assert.equal(ctx.household.name, "Smith-Jones", "fresh rows applied");
}));

test("a timed-out attempt's late answer is never applied behind the error", withMockTimers(async () => {
  // One query ignores the abort and answers after the time limit; the attempt is already over.
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { body, ctx, storage, state } = load({
    rpcAnswer: () => gate.then(() => ({ data: [], error: null })),
  });
  state.householdName = "Late";
  await flush();
  await advance(LIMIT_MS + 1000);
  assert.ok(visibleLayer(body) && visibleLayer(body).querySelector("[data-retry]"), "Try again shown");
  release();
  await flush(50);
  assert.equal(ctx.household.name, "Smith", "late rows not applied");
  assert.ok(visibleLayer(body) && visibleLayer(body).querySelector("[data-retry]"), "still the error, not a late draw");
  assert.equal([...storage.keys()].some((k) => k.startsWith("carenest:cache:v1:u1:")), false, "late rows not cached");
}));

test("a slow optional query gives up at the request limit and the page still draws", withMockTimers(async () => {
  // Stands in for js/supabase.js timedFetch: the RPC answers with an AbortError after 10 s.
  const { body } = load({
    rpcAnswer: () =>
      new Promise((resolve) => setTimeout(() => resolve({ data: null, error: { name: "AbortError", message: "AbortError" } }), 10000)),
  });
  await flush();
  await advance(11000);
  assert.equal(visibleLayer(body), null, `page drew without the optional rows, page shows: "${layerText(body)}"`);
}));

// ---- js/supabase.js timedFetch ----

function loadSupabase() {
  let options = null;
  const calls = [];
  function fetch(input, init) {
    calls.push({ input, init });
    return new Promise((resolve, reject) => {
      const signal = init && init.signal;
      const abortError = () => {
        const err = new Error("This operation was aborted");
        err.name = "AbortError";
        return err;
      };
      if (signal && signal.aborted) return reject(abortError());
      if (signal) {
        signal.addEventListener("abort", () => reject(abortError()));
      }
    });
  }
  const window = {
    CareNestConfig: { supabaseUrl: "https://x.supabase.co", supabasePublishableKey: "pk" },
    supabase: { createClient: (_url, _key, opts) => { options = opts; return {}; } },
  };
  const sandbox = { window, fetch, AbortController, setTimeout, clearTimeout, Promise, Object };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(JS_DIR, "supabase.js"), "utf8"), sandbox, { filename: "supabase.js" });
  assert.ok(options && options.global && typeof options.global.fetch === "function", "client gets a timed fetch");
  return { timedFetch: options.global.fetch, calls };
}

test("timedFetch aborts a stalled database request after 10 s with an AbortError", withMockTimers(async () => {
  const { timedFetch } = loadSupabase();
  let outcome = null;
  timedFetch("https://x.supabase.co/rest/v1/children?select=id", { method: "GET" }).then(
    () => (outcome = "resolved"),
    (e) => (outcome = e)
  );
  mock.timers.tick(9999);
  await flush();
  assert.equal(outcome, null, "still waiting before the limit");
  mock.timers.tick(1);
  await flush();
  assert.ok(outcome instanceof Error, "rejected at the limit");
  assert.equal(outcome.name, "AbortError", "AbortError, so postgrest-js does not retry");
}));

test("timedFetch never times auth or storage requests", withMockTimers(async () => {
  const { timedFetch, calls } = loadSupabase();
  const urls = [
    "https://x.supabase.co/auth/v1/token?grant_type=refresh_token",
    "https://x.supabase.co/auth/v1/user",
    "https://x.supabase.co/storage/v1/object/child-photos/a.jpg",
    "https://x.supabase.co/storage/v1/object/list/photos",
  ];
  const outcomes = urls.map(() => null);
  urls.forEach((url, i) => timedFetch(url, { method: "POST" }).then(() => (outcomes[i] = "resolved"), (e) => (outcomes[i] = e)));
  mock.timers.tick(60000);
  await flush();
  assert.deepEqual(outcomes, [null, null, null, null], "none aborted");
  calls.forEach((c) => assert.equal(c.init.signal, undefined, `${c.input} passed through untouched`));
}));

test("timedFetch passes the caller's abort through", withMockTimers(async () => {
  const { timedFetch } = loadSupabase();
  const controller = new AbortController();
  let outcome = null;
  timedFetch("https://x.supabase.co/rest/v1/rpc/household_parent_phones", { method: "POST", signal: controller.signal }).then(
    () => (outcome = "resolved"),
    (e) => (outcome = e)
  );
  controller.abort();
  await flush();
  assert.ok(outcome instanceof Error && outcome.name === "AbortError", "caller's abort reaches the request");
}));

test("timedFetch accepts a Request-like input and an already-aborted signal", withMockTimers(async () => {
  const { timedFetch } = loadSupabase();
  const controller = new AbortController();
  controller.abort();
  let outcome = null;
  timedFetch({ url: "https://x.supabase.co/rest/v1/contacts" }, { signal: controller.signal }).then(
    () => (outcome = "resolved"),
    (e) => (outcome = e)
  );
  await flush();
  assert.ok(outcome instanceof Error && outcome.name === "AbortError");
}));
