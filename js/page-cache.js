// CareNestPageCache: what the last page in this tab already fetched, so the next page can draw at
// once and refresh in the background (stale-while-revalidate).
//
// Two kinds of entry, both in sessionStorage only (this tab; never localStorage), and neither
// holds a token (supabase-js keeps its own session). Closing the tab drops them, but the
// browser's tab restore and tab duplication carry them over; they stay keyed to the signed-in
// user and are dropped on read when another account is signed in:
//   carenest:cache:v1:roster:<user id>              the household_members rows js/auth.js read
//   carenest:cache:v1:<user id>:<household id>      the family rows js/family-data.js read
// There is one roster and one family snapshot per tab: saving a family snapshot drops any other.
// Reading for one user removes every entry of any other user, and reading a family's snapshot
// removes another family's. Sign-out, account deletion, a family switch, accepting an invite and
// creating a family clear everything (js/active-family.js forgetAll/remember, js/auth.js).
//
// A cached entry only decides what is drawn first. js/auth.js still asks the auth server and
// re-reads the roster on every page, and Row Level Security decides what the database returns.
(function (root) {
  const PREFIX = "carenest:cache:";
  const VERSION = "v1";
  const BASE = `${PREFIX}${VERSION}:`;
  const ROSTER = "roster";
  // Nielsen's 0.1s / 1s response-time limits: under about half a second a page that fills in
  // reads as a quick load, so no "Loading…" layer flashes up and away.
  const LOADING_DELAY_MS = 500;
  // The background sign-in check: each attempt gets this long (a stalled server counts as
  // unreachable), and an unreachable server gets this many attempts before the error screen.
  const CONFIRM_TIMEOUT_MS = 8000;
  const CONFIRM_ATTEMPTS = 2;
  // Pause before the retry, so a brief network blip has a moment to clear instead of failing twice.
  const CONFIRM_RETRY_DELAY_MS = 1000;
  // The waits before a page draws (#116). The sign-in check (js/auth.js guard(), cached or not)
  // and the first family load (js/family-data.js loadWithStatus(), and each "Try again") each get
  // this long before the error screen with "Try again". Generous, so a slow but working
  // connection still loads; each database request gives up sooner (js/supabase.js, 10 s), so an
  // optional query that stalls is dropped and the page still draws.
  const SIGN_IN_CHECK_TIMEOUT_MS = 15000;
  const FAMILY_LOAD_TIMEOUT_MS = 15000;

  function rosterKey(userId) {
    return `${BASE}${ROSTER}:${userId}`;
  }

  function dataKey(userId, householdId) {
    return `${BASE}${userId}:${householdId}`;
  }

  function keysOf(storage) {
    try {
      return Object.keys(storage).filter((key) => key.startsWith(PREFIX));
    } catch (e) {
      return [];
    }
  }

  function remove(storage, key) {
    try {
      storage.removeItem(key);
    } catch (e) {
      /* storage unavailable */
    }
  }

  // Whose entry a key is: { userId, householdId } (householdId null for the roster), or null for
  // a key this version did not write (an older version's entry).
  function parseKey(key) {
    if (!key.startsWith(BASE)) return null;
    const parts = key.slice(BASE.length).split(":");
    if (parts.length !== 2) return null;
    if (parts[0] === ROSTER) return { userId: parts[1], householdId: null };
    return { userId: parts[0], householdId: parts[1] };
  }

  // Drops every entry that is not this user's (another account, or an older format).
  function clearOtherUsers(storage, userId) {
    keysOf(storage).forEach((key) => {
      const owner = parseKey(key);
      if (!owner || owner.userId !== userId) remove(storage, key);
    });
  }

  function clearAll(storage) {
    keysOf(storage).forEach((key) => remove(storage, key));
  }

  function read(storage, key) {
    try {
      const raw = storage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      remove(storage, key); // unreadable: start over
      return null;
    }
  }

  function write(storage, key, value) {
    try {
      storage.setItem(key, JSON.stringify(value));
      return true;
    } catch (e) {
      remove(storage, key); // full or unavailable: never leave a half-written entry
      return false;
    }
  }

  // ---- the roster (js/auth.js) ----

  function saveRoster(storage, userId, rows) {
    if (!storage || !userId) return false;
    clearOtherUsers(storage, userId);
    return write(storage, rosterKey(userId), { userId, rows: rows || [] });
  }

  // The cached roster rows for this user, or null. Another user's entries are removed first.
  function readRoster(storage, userId) {
    if (!storage || !userId) return null;
    clearOtherUsers(storage, userId);
    const entry = read(storage, rosterKey(userId));
    if (!entry || entry.userId !== userId || !Array.isArray(entry.rows)) {
      remove(storage, rosterKey(userId));
      return null;
    }
    return entry.rows;
  }

  // ---- the family data (js/family-data.js) ----

  function saveSnapshot(storage, userId, householdId, rows) {
    if (!storage || !userId || !householdId) return false;
    clearOtherUsers(storage, userId);
    const key = dataKey(userId, householdId);
    // One family snapshot per tab: overwrite, never accumulate.
    keysOf(storage).forEach((other) => {
      const owner = parseKey(other);
      if (owner && owner.householdId && other !== key) remove(storage, other);
    });
    return write(storage, key, { userId, householdId, rows });
  }

  // The cached rows only when they were saved for this same user and family, else null. A
  // mismatch (another user, another family) is removed, not kept for later.
  function readSnapshot(storage, userId, householdId) {
    if (!storage || !userId || !householdId) return null;
    clearOtherUsers(storage, userId);
    const key = dataKey(userId, householdId);
    keysOf(storage).forEach((other) => {
      const owner = parseKey(other);
      if (owner && owner.householdId && other !== key) remove(storage, other);
    });
    const entry = read(storage, key);
    if (!entry || entry.userId !== userId || entry.householdId !== householdId || !entry.rows) {
      remove(storage, key);
      return null;
    }
    return entry.rows;
  }

  // Whether the full-screen "Loading…" layer should be up: never over cached data, never once
  // loading has finished, and only after LOADING_DELAY_MS.
  function shouldShowLoading({ cached, settled, elapsedMs }) {
    if (cached || settled) return false;
    return elapsedMs >= LOADING_DELAY_MS;
  }

  // ---- the background sign-in check (js/auth.js confirmInBackground) ----

  // Whether the context the server confirmed is the one the cached page drew: same person, same
  // role, same active family. Anything missing is a change, never a match.
  function sameContext(cached, fresh) {
    if (!cached || !fresh || !cached.user || !fresh.user || !cached.user.id) return false;
    const familyOf = (ctx) => (ctx.household && ctx.household.id) || null;
    return (
      fresh.user.id === cached.user.id &&
      (fresh.role || null) === (cached.role || null) &&
      familyOf(fresh) === familyOf(cached)
    );
  }

  // One attempt's outcome. result is { context } when loadContext() settled (null context: signed
  // out, revoked or deleted, 401/403/404) or { failed: true } for a network error, 5xx, 429, a
  // roster error or a timeout.
  //   "same"         the cached page is right
  //   "changed"      another role or family, or removed from the family
  //   "revoked"      no longer signed in
  //   "unreachable"  the server could not say
  function classifyConfirmation(cached, result) {
    if (!result || result.failed || !("context" in result)) return "unreachable";
    if (!result.context) return "revoked";
    return sameContext(cached, result.context) ? "same" : "changed";
  }

  // What to do with an outcome on the given attempt (1-based). An unreachable server gets one
  // retry, then the "We couldn't reach CareNest" screen, as a page without a cache shows: cached
  // family data is never kept on screen for someone the server has not confirmed.
  function confirmAction(outcome, attempt) {
    if (outcome === "same") return "keep";
    if (outcome === "changed") return "reload";
    if (outcome === "revoked") return "signin";
    if (outcome === "unreachable" && attempt < CONFIRM_ATTEMPTS) return "retry";
    return "fatal";
  }

  // What guard() does with its sign-in step (js/auth.js). result is { context } when the step
  // settled in time (a null context: signed out, which goes to sign-in as before) or
  // { failed: true } for an error or no answer within SIGN_IN_CHECK_TIMEOUT_MS.
  //   "continue"  route and draw from the context
  //   "fatal"     the "We couldn't reach CareNest" screen with "Try again"
  function guardAction(result) {
    if (result && !result.failed && "context" in result) return "continue";
    return "fatal";
  }

  // promise, or a rejection (name "TimeoutError") once ms pass without it settling.
  function withTimeout(promise, ms) {
    let timer;
    const timeout = new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        const error = new Error(`timed out after ${ms} ms`);
        error.name = "TimeoutError";
        reject(error);
      }, ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
  }

  // A page with no update listeners (Profile, parts of Schedule) cannot redraw itself, so when the
  // first refresh after drawing from the cache finds changed rows, it reloads: once per page load.
  // Not while busy (someone is typing in a field or has a dialog open): a reload would lose it.
  function shouldReloadStale({ changed, initial, listenerCount, alreadyReloaded, busy = false }) {
    return Boolean(changed && initial && listenerCount === 0 && !alreadyReloaded && !busy);
  }

  // Browser storage for this tab, or null where it is unavailable (private mode, blocked).
  function tabStorage() {
    try {
      return root && root.sessionStorage ? root.sessionStorage : null;
    } catch (e) {
      return null;
    }
  }

  const api = {
    PREFIX,
    LOADING_DELAY_MS,
    rosterKey,
    dataKey,
    parseKey,
    saveRoster,
    readRoster,
    saveSnapshot,
    readSnapshot,
    clearAll,
    shouldShowLoading,
    CONFIRM_TIMEOUT_MS,
    CONFIRM_ATTEMPTS,
    CONFIRM_RETRY_DELAY_MS,
    SIGN_IN_CHECK_TIMEOUT_MS,
    FAMILY_LOAD_TIMEOUT_MS,
    guardAction,
    sameContext,
    classifyConfirmation,
    confirmAction,
    withTimeout,
    shouldReloadStale,
    tabStorage,
    // Clears this tab's cache (sign-out, account deletion, family change). Safe without storage.
    forget() {
      const storage = tabStorage();
      if (storage) clearAll(storage);
    },
  };

  if (root) root.CareNestPageCache = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : null);
