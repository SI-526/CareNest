// Shared sign-in state, the auth guard, role routing, the account panel, and the data notice.
//
// Every app page loads, in order: the pinned supabase-js UMD build, js/config.js,
// js/supabase.js, js/page-cache.js, js/active-family.js, then this file, then its own scripts. Pages start hidden (class
// "auth-pending" on <html>); this file checks the session and the family space, redirects when
// the page is wrong for this person, fills in names, and only then reveals the page and resolves
// CareNestAuth.ready, which the page scripts wait on before rendering. A later page in the same
// tab decides from the stored session and the cached roster (js/page-cache.js) without waiting
// on the network, and confirms with the auth server in the background (confirmInBackground).
//
// The guard is a convenience, not the security boundary: Row Level Security in the database
// decides what each signed-in person can read and change.
(function () {
  const client = window.CareNestSupabase;
  const families = window.CareNestFamilies; // js/active-family.js, loaded before this file
  // js/page-cache.js, loaded before js/active-family.js. Optional: without it every page loads
  // the way it did before the cache existed.
  const pageCache = window.CareNestPageCache || null;
  const page = document.body.dataset.page;

  // Which roles may open which app page. Pages not listed here are not guarded.
  const PAGE_ROLES = {
    home: ["caretaker"],
    parent: ["parent"],
    people: ["parent"],
    account: ["parent"],
    manage: ["parent"],
    gallery: ["parent", "caretaker"],
    info: ["parent", "caretaker"],
    food: ["parent", "caretaker"],
    schedule: ["parent", "caretaker"],
    carelog: ["parent", "caretaker"],
    children: ["parent", "caretaker"],
    profile: ["parent", "caretaker"],
  };
  const HOME = { parent: "parent.html", caretaker: "index.html" };

  const ERRORS = {
    not_authenticated: "Please sign in again.",
    risk_not_acknowledged:
      "Please read the notice and tick the box before creating your family space.",
    // create_household: any membership blocks it. create_invite and accept_invite: that
    // person is already in this family.
    already_member: "Already a member of this family space.",
    not_parent: "Only a parent can do that.",
    // Schedule Details (SI-75): a picked child was deleted, or is not in this family space.
    child_not_found: "One of the children picked was removed. Reload the page and pick again.",
    // Before photos_remaining: friendlyError matches the first key the message contains.
    child_photos_remaining: "A child photo was added while your account was being deleted. Please try again.",
    photos_remaining: "A photo was added while your account was being deleted. Please try again.",
    // A child photo upload into a family space whose sole parent is deleting their account
    // (20261208000000_carenest_deletion_upload_freeze.sql; shift photos map it in js/shift-data.js).
    household_being_deleted: "A parent is deleting this family space, so photos can't be added.",
    invalid_email: "Please enter a valid email address.",
    invite_not_found: "We couldn't find this invite. Check that you opened the whole link.",
    invite_revoked: "This invite was cancelled. Ask the family to send you a new link.",
    invite_used: "This invite has already been used.",
    invite_expired: "This invite has expired. Ask the family to send you a new link.",
    invite_wrong_email:
      "This invite was sent to a different email address. Use a different account, then sign in with the Google account for the invited address.",
  };

  // Turns a Supabase/Postgres error into a sentence a parent or sitter can act on.
  function friendlyError(error) {
    const message = (error && error.message) || "";
    const code = Object.keys(ERRORS).find((key) => message.includes(key));
    if (code) return ERRORS[code];
    if (message.includes("check constraint")) return "One of the fields is too long or empty.";
    // A request that ran out of time (js/supabase.js, js/page-cache.js withTimeout) or was
    // aborted is a connection problem too.
    const name = (error && error.name) || "";
    if (/fetch|network|timed out|timeout|abort/i.test(message) || name === "AbortError" || name === "TimeoutError") {
      return "We couldn't reach CareNest. Check your connection and try again.";
    }
    return "Something went wrong. Please try again.";
  }

  // ---------- device data (js/store.js) ----------
  //
  // Photos, messages, check-offs and moments still live in this browser's localStorage until T3
  // moves them to the database. Each person gets their own key so demo mode, every account, and
  // signed-out visitors never see each other's data:
  //   carenest:demo:v1:<family> ?demo=1, in sessionStorage so it ends with the tab (js/data.js
  //                             seeds it with the demo family's care log and messages)
  //   carenest:v1:<user id>     a signed-in account
  // Nothing is readable until the guard picks a key (signed-out visitors get none). Signing out,
  // or the guard finding no family space, removes that account's key. Only one account can be
  // signed in per browser, so with no session at all every carenest:v1:* key is an orphan and
  // is removed (signed out elsewhere, or supabase-js dropped the session after a failed refresh).
  const DEMO_STORE_KEY = "carenest:demo:v1";
  const DEMO_FLAG = "carenest:demo";
  const USER_STORE_PREFIX = "carenest:v1:";
  let storeKey = null;
  // Set while this tab signs out or deletes the account itself, so the auth listener below
  // leaves the redirect to that flow.
  let endingSession = false;
  // Set when the background sign-in check gives up on this page (sign-in, reload or error screen)
  // and clears the cache, so a late roster load cannot write the cache back afterwards.
  let checkAbandoned = false;

  function userStoreKey(userId) {
    return `${USER_STORE_PREFIX}${userId}`;
  }

  // No session in this browser: every account's device data left behind is an orphan, and so is
  // every remembered family choice.
  function clearOrphanedUserData() {
    try {
      Object.keys(localStorage)
        .filter((key) => key.startsWith(USER_STORE_PREFIX))
        .forEach((key) => localStorage.removeItem(key));
    } catch (e) {
      /* storage unavailable: nothing to clear */
    }
    families.forgetAll();
  }

  function clearUserData(userId) {
    if (!userId) return;
    try {
      localStorage.removeItem(userStoreKey(userId));
    } catch (e) {
      /* storage unavailable: nothing to clear */
    }
    families.forgetAll();
  }

  // The pre-accounts key "carenest:v1" was shared by everyone on this device and can't be
  // attributed to one account, so it is discarded rather than migrated.
  try {
    localStorage.removeItem("carenest:v1");
  } catch (e) {
    /* storage unavailable */
  }

  // ?demo=1 (remembered for this tab) shows the sample family, as before accounts existed. It
  // reads only the bundled sample data in js/data.js and its own localStorage key; signed-out
  // requests can read nothing from the database (RLS).
  function demoMode() {
    try {
      if (new URLSearchParams(window.location.search).has("demo")) {
        sessionStorage.setItem(DEMO_FLAG, "1");
      }
      return sessionStorage.getItem(DEMO_FLAG) === "1";
    } catch (e) {
      return false;
    }
  }

  // Ends this tab's demo mode (sign-in, invite, onboarding, and "Exit demo" call this) and
  // removes the demo's device data so it doesn't carry over to the next demo visitor.
  function clearDemo() {
    try {
      sessionStorage.removeItem(DEMO_FLAG);
    } catch (e) {
      /* storage unavailable */
    }
    clearDemoData();
  }

  // This tab's demo data (care info edits, care logs, messages, profiles, the chosen family),
  // keeping the demo itself on. The Profile page's "Delete my account and data" calls this in
  // demo mode, so the sample family starts over. Older versions kept the data in localStorage
  // under DEMO_STORE_KEY.
  function clearDemoData() {
    try {
      Object.keys(sessionStorage)
        .filter((key) => key.startsWith("carenest:demo:"))
        .forEach((key) => sessionStorage.removeItem(key));
    } catch (e) {
      /* storage unavailable */
    }
    try {
      localStorage.removeItem(DEMO_STORE_KEY);
    } catch (e) {
      /* storage unavailable */
    }
  }

  function go(path) {
    window.location.replace(path);
    // Keep the page hidden and the guard pending while the browser navigates away.
    return new Promise(() => {});
  }

  function reveal() {
    document.documentElement.classList.remove("auth-pending");
  }

  function firstName(member) {
    if (!member) return "";
    const name = (member.display_name || "").trim();
    if (name) return name.split(/\s+/)[0];
    return (member.email || "").split("@")[0];
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  // Loads who is signed in and the family space they are looking at. Returns null when signed
  // out. getUser() asks the auth server (so a deleted or revoked account counts as signed out);
  // the roster query runs alongside it so the check costs one round trip, not two. The roster is
  // kept for this tab (js/page-cache.js) so the next page can route and fill in names without
  // waiting; guard() then runs this same check in the background.
  //
  // An account can be in several families (a parent in at most one, a sitter in any number), so
  // the roster holds every member of every one of them. js/active-family.js picks the active
  // family; household, role, membership, and members all describe that family only, and every
  // page reads and writes through ctx.household.id. memberships lists all of them for the
  // switcher.
  async function loadContext() {
    if (!client) throw new Error("sign-in unavailable");
    const { data: sessionData } = await client.auth.getSession();
    if (!sessionData.session) {
      clearOrphanedUserData();
      return null;
    }

    const [userResult, rosterResult] = await Promise.all([
      client.auth.getUser(),
      // RLS returns the rosters of every family space the caller belongs to.
      client
        .from("household_members")
        .select("household_id, user_id, role, email, display_name, households(id, name)")
        .order("created_at", { ascending: true }),
    ]);

    if (userResult.error || !userResult.data.user) {
      const status = userResult.error && userResult.error.status;
      if (!userResult.error || status === 401 || status === 403 || status === 404) {
        await client.auth.signOut({ scope: "local" });
        clearOrphanedUserData();
        return null;
      }
      throw userResult.error;
    }
    if (rosterResult.error) throw rosterResult.error;

    const user = userResult.data.user;
    const rows = rosterResult.data || [];
    // Not after this tab signed out or the background check gave up: forget() already ran.
    if (pageCache && !endingSession && !checkAbandoned) {
      pageCache.saveRoster(pageCache.tabStorage(), user.id, rows);
    }
    return contextFrom(user, rows);
  }

  // The context for one person from their roster rows, fresh or cached.
  function contextFrom(user, rows) {
    const { memberships, membership, members } = families.splitRoster(
      rows,
      user.id,
      families.remembered(user.id)
    );
    // Pin this tab to the family it shows, so its next page stays on the same family even if
    // another tab switches. The device's choice changes only on an explicit switch.
    if (membership) families.pinTab(user.id, membership.household_id);
    return {
      client,
      user,
      email: user.email || "",
      membership,
      role: membership ? membership.role : null,
      household: membership ? membership.households : null,
      members,
      memberships,
    };
  }

  // Shows another of the caller's families: remembered for this tab and device, then that
  // family's home page for the caller's role there. Never resolves (the page navigates away).
  function switchFamily(ctx, householdId) {
    const target = (ctx.memberships || []).find((m) => m.household_id === householdId);
    if (!target) return Promise.resolve();
    if (ctx.demo) {
      if (window.CareNestDemo) window.CareNestDemo.switchTo(householdId);
      return go(HOME[target.role]);
    }
    families.remember(ctx.user.id, householdId);
    return go(HOME[target.role]);
  }

  // "Smith family (Sitter)" for the switcher.
  function familyLabel(membership) {
    const name = (membership.households && membership.households.name) || "Family space";
    return `${name} (${membership.role === "parent" ? "Parent" : "Sitter"})`;
  }

  // Where a signed-in person belongs: their role's home, or onboarding with no family space.
  function homeFor(ctx) {
    return ctx.role ? HOME[ctx.role] : "onboarding.html";
  }

  // Replaces the sample people's names in js/data.js with real ones. The children (and
  // data.child) come from the children table, through js/family-data.js.
  function fillNames(ctx) {
    const data = window.CareNestData;
    if (!data || !ctx.household) return;
    const sitter =
      ctx.role === "caretaker" ? ctx.membership : ctx.members.find((m) => m.role === "caretaker");
    if (sitter) data.babysitter.name = firstName(sitter);
    data.viewerFirstName = firstName(ctx.membership);
    data.viewerName = ((ctx.membership && ctx.membership.display_name) || "").trim();
    const parent = ctx.members.find((m) => m.role === "parent");
    if (parent) data.parentName = (parent.display_name || "").trim() || firstName(parent);
  }

  function showFatal(message) {
    reveal();
    const box = document.createElement("div");
    box.className = "auth-fatal";
    box.setAttribute("role", "alert");
    box.innerHTML = `<p>${escapeHtml(message)}</p>
      <button type="button" class="primary-btn">Try again</button>`;
    box.querySelector("button").addEventListener("click", () => window.location.reload());
    document.body.replaceChildren(box);
  }

  // The auth guard for app pages (index, parent, people, messages, info, food).
  async function guard() {
    if (demoMode()) {
      // js/data.js (the demo family this page shows) loads after this file.
      if (document.readyState === "loading") {
        await new Promise((resolve) => document.addEventListener("DOMContentLoaded", resolve, { once: true }));
      }
      const demo = window.CareNestDemo;
      storeKey = demo ? demo.storeKey : DEMO_STORE_KEY;
      let session = null;
      try {
        if (client) session = (await client.auth.getSession()).data.session;
      } catch (e) {
        /* treat as signed out */
      }
      reveal();
      showDemoBanner(session);
      const params = new URLSearchParams(window.location.search);
      const roles = PAGE_ROLES[page] || [];
      const parentOnlyPage = roles.includes("parent") && !roles.includes("caretaker");
      const role = page === "parent" || params.get("as") === "parent" || parentOnlyPage ? "parent" : "caretaker";
      const ctx = { demo: true, role };
      if (demo) {
        ctx.household = { id: demo.familyId, name: demo.familyName };
        // The babysitter demo sits for two families and switches with the family bar.
        if (role === "caretaker") {
          ctx.memberships = demo.memberships;
          mountFamilyBar(ctx);
        }
      }
      return ctx;
    }
    // A later page in this tab: decide from the session supabase-js keeps on this device (no
    // network) and the roster the last page read, draw at once, and confirm in the background.
    // Otherwise (or when that has nothing) ask the server, as the first page in a tab does.
    // The whole step gets one time limit (CareNestPageCache.SIGN_IN_CHECK_TIMEOUT_MS, #116):
    // getSession() waits for supabase-js's own token refresh, which can stall or keep retrying a
    // failing server for half a minute, and the page stays hidden until this step is done.
    async function signInStep() {
      return (await cachedContext()) || loadContext();
    }
    let result;
    try {
      const step = signInStep();
      result = { context: await (pageCache ? pageCache.withTimeout(step, pageCache.SIGN_IN_CHECK_TIMEOUT_MS) : step) };
    } catch (e) {
      console.warn("CareNest: sign-in check failed", e);
      result = { failed: true };
    }
    const action = pageCache ? pageCache.guardAction(result) : result.failed ? "fatal" : "continue";
    if (action === "fatal") {
      // A late answer from the abandoned step must not write the roster cache back.
      checkAbandoned = true;
      showFatal("We couldn't reach CareNest. Check your connection and try again.");
      return new Promise(() => {});
    }
    const ctx = result.context;
    if (ctx && ctx.fromCache) confirmInBackground(ctx);
    if (!ctx) return go("signin.html");
    if (!ctx.role) {
      clearUserData(ctx.user.id);
      return go("onboarding.html");
    }
    storeKey = userStoreKey(ctx.user.id);
    watchSession(ctx.user.id);

    const allowed = PAGE_ROLES[page] || [];
    if (!allowed.includes(ctx.role)) return go(HOME[ctx.role]);

    // gallery.html and care-log.html are shared; ?as=parent selects the parent's side.
    if (page === "gallery" || page === "carelog") {
      const file = page === "carelog" ? "care-log.html" : `${page}.html`;
      const params = new URLSearchParams(window.location.search);
      const asParent = params.get("as") === "parent";
      if (ctx.role === "parent" && !asParent) return go(`${file}?as=parent`);
      if (ctx.role === "caretaker" && asParent) return go(file);
    }

    fillNames(ctx);
    mountChrome(ctx);
    mountFamilyBar(ctx);
    reveal();
    return ctx;
  }

  // The context from this device's session and this tab's cached roster, or null when either is
  // missing (the first page in a tab, or signed out: loadContext() then decides as before).
  // getSession() reads the stored session and only reaches the network to refresh an expired
  // access token; it is not proof the account still exists, which is why confirmInBackground()
  // follows.
  async function cachedContext() {
    if (!client || !pageCache) return null;
    try {
      const { data } = await client.auth.getSession();
      const user = data && data.session ? data.session.user : null;
      if (!user) return null;
      const rows = pageCache.readRoster(pageCache.tabStorage(), user.id);
      if (!rows) return null;
      const ctx = contextFrom(user, rows);
      ctx.fromCache = true;
      return ctx;
    } catch (e) {
      return null;
    }
  }

  // The check loadContext() makes before every page, run after a cached page is already showing.
  // A revoked or deleted account goes to sign-in, with this tab's cache cleared. A changed role,
  // active family, or a removal from the family clears the cache and reloads, and the reload
  // routes from the fresh roster the way the first page in a tab does. A server that cannot be
  // reached (network error, 5xx, 429, a roster error, or no answer within
  // CareNestPageCache.CONFIRM_TIMEOUT_MS) gets one retry after CONFIRM_RETRY_DELAY_MS; after that the cache is cleared and the
  // page shows "We couldn't reach CareNest", as the first page in a tab does. Cached family data
  // never stays up for someone the server has not confirmed. The decisions are pure functions in
  // js/page-cache.js (classifyConfirmation, confirmAction), unit-tested.
  async function confirmInBackground(cached) {
    let fresh = null;
    for (let attempt = 1; ; attempt += 1) {
      let result;
      try {
        result = { context: await pageCache.withTimeout(loadContext(), pageCache.CONFIRM_TIMEOUT_MS) };
      } catch (e) {
        console.warn(`CareNest: background sign-in check failed (attempt ${attempt})`, e);
        result = { failed: true };
      }
      if (endingSession) return; // this tab's own sign-out/delete redirects itself
      const action = pageCache.confirmAction(pageCache.classifyConfirmation(cached, result), attempt);
      if (action === "retry") {
        await new Promise((resolve) => setTimeout(resolve, pageCache.CONFIRM_RETRY_DELAY_MS));
        if (endingSession) return;
        continue;
      }
      if (action === "signin") {
        storeKey = null; // js/store.js now refuses writes
        checkAbandoned = true;
        pageCache.forget();
        window.location.replace("signin.html");
        return;
      }
      if (action === "reload") {
        checkAbandoned = true;
        pageCache.forget();
        window.location.reload();
        return;
      }
      if (action === "fatal") {
        storeKey = null;
        checkAbandoned = true;
        pageCache.forget();
        showFatal("We couldn't reach CareNest. Check your connection and try again.");
        return;
      }
      fresh = result.context; // "keep"
      break;
    }
    // Same person, role and family: keep the cached context's roster in step (names, members).
    cached.user = fresh.user;
    cached.members = fresh.members;
    cached.memberships = fresh.memberships;
    cached.membership = fresh.membership;
  }

  // storeKey is fixed for the life of the page, so follow sign-in changes (including those from
  // other tabs, which supabase-js relays) and stop writing the moment this account is no longer
  // the one signed in. INITIAL_SESSION and TOKEN_REFRESHED for the same user change nothing.
  function watchSession(loadedUserId) {
    client.auth.onAuthStateChange((event, session) => {
      const userId = session && session.user ? session.user.id : null;
      if (event !== "SIGNED_OUT" && userId === loadedUserId) return;
      storeKey = null; // js/store.js now refuses writes
      // Signed out (here or in another tab) or another account: this tab's cache is not theirs.
      if (pageCache) pageCache.forget();
      if (endingSession) return; // this tab's own sign-out/delete redirects itself
      // Navigate outside the auth callback so supabase-js finishes its own bookkeeping first.
      setTimeout(() => {
        if (event === "SIGNED_OUT" || !userId) window.location.replace("signin.html");
        else window.location.reload();
      }, 0);
    });
  }

  // Signed out: "Demo mode ... Sign in". Signed in: the account stays signed in underneath, so
  // say whose it is and offer "Exit demo" back to the real family space.
  function showDemoBanner(session) {
    const banner = document.createElement("p");
    banner.className = "demo-banner";
    if (session && session.user) {
      const meta = session.user.user_metadata || {};
      const name = (meta.full_name || meta.name || "").trim() || session.user.email || "your account";
      banner.innerHTML = `Demo mode: signed in as ${escapeHtml(name)}. <button type="button" class="text-btn demo-exit">Exit demo</button>`;
      banner.querySelector("button").addEventListener("click", () => {
        clearDemo();
        window.location.replace(window.location.pathname);
      });
    } else {
      banner.innerHTML =
        'Demo mode: sample family, not signed in. <a href="signin.html">Sign in</a>';
    }
    document.body.prepend(banner);
  }

  // ---------- footer ----------

  function mountChrome() {
    const app = document.querySelector(".app");
    if (app && !document.querySelector(".legal-footer")) {
      app.insertAdjacentHTML("beforeend", legalFooterHtml());
    }
  }

  // With more than one family, a bar at the top of every app page says which one is showing and
  // switches to another. With one family nothing changes.
  function mountFamilyBar(ctx) {
    const others = (ctx.memberships || []).filter((m) => m.household_id !== ctx.household.id);
    if (!others.length || document.querySelector(".family-bar")) return;
    const bar = document.createElement("div");
    bar.className = "family-bar";
    bar.innerHTML = `
      <label class="family-bar-label" for="family-bar-select">Family space</label>
      <select id="family-bar-select" class="family-bar-select">
        ${ctx.memberships
          .map(
            (m) =>
              `<option value="${escapeHtml(m.household_id)}"${m.household_id === ctx.household.id ? " selected" : ""}>${escapeHtml(familyLabel(m))}</option>`
          )
          .join("")}
      </select>`;
    bar.querySelector("select").addEventListener("change", (e) => {
      e.currentTarget.disabled = true;
      switchFamily(ctx, e.currentTarget.value);
    });
    document.body.prepend(bar);
  }

  function legalFooterHtml() {
    return `<footer class="legal-footer">
      <a href="privacy.html">Privacy</a><span aria-hidden="true">·</span><a href="terms.html">Terms</a>
    </footer>`;
  }

  // ---------- a parent's personal details (account.html, the Profile page) ----------

  // public.parent_profiles (20261112000000_carenest_parent_profiles.sql): the parent's own name,
  // phone, and whether their sitters see that phone. Only the owner reads the row. A parent with
  // no row yet starts from their roster name, with sharing on (the column default). Demo: the
  // sample parent, with this tab's edits (js/data.js).
  async function loadParentProfile(ctx) {
    const sample = window.CareNestData || {};
    const rosterName = ctx && ctx.membership ? (ctx.membership.display_name || "").trim() : "";
    const fallback = { name: rosterName || (ctx && ctx.demo ? sample.parentName || "" : ""), phone: "", sharePhone: true };
    if (!ctx) return { profile: fallback };
    if (ctx.demo) {
      const demo = window.CareNestDemo;
      return { profile: demo && demo.loadParentProfile ? demo.loadParentProfile() : fallback };
    }
    if (!ctx.client || !ctx.user) return { profile: fallback };
    const { data: row, error } = await ctx.client
      .from("parent_profiles")
      .select("display_name, phone, share_phone")
      .eq("user_id", ctx.user.id)
      .maybeSingle();
    if (error) return { profile: fallback, error };
    if (!row) return { profile: fallback };
    return { profile: { name: (row.display_name || "").trim() || fallback.name, phone: row.phone || "", sharePhone: Boolean(row.share_phone) } };
  }

  // Saves the parent's details; the database copies a non-blank name into their roster rows.
  async function saveParentProfile(ctx, profile) {
    const values = {
      name: String(profile.name || "").trim().slice(0, 80),
      phone: String(profile.phone || "").trim().slice(0, 40),
      sharePhone: Boolean(profile.sharePhone),
    };
    if (ctx.demo) {
      const demo = window.CareNestDemo;
      const error = demo && demo.saveParentProfile ? demo.saveParentProfile(values) : null;
      return { profile: values, error };
    }
    const { error } = await ctx.client
      .from("parent_profiles")
      .upsert({ display_name: values.name, phone: values.phone, share_phone: values.sharePhone }, { onConflict: "user_id" });
    if (!error && values.name) {
      // Keep this page's copy of the roster in step with the database trigger.
      if (ctx.membership) ctx.membership.display_name = values.name;
      (ctx.memberships || []).forEach((m) => {
        if (m.role === "parent") m.display_name = values.name;
      });
      (ctx.members || []).forEach((m) => {
        if (ctx.user && m.user_id === ctx.user.id) m.display_name = values.name;
      });
    }
    return { profile: values, error };
  }

  // ---------- account panel (Profile page) ----------

  // Renders "Your account" into `container` on the Profile page (Figma 316:2252, 316:2360), for
  // both roles: the family switcher (only with more than one family), then Log out and Delete my
  // account and data. The header already shows who is signed in, and parents reach People and
  // invites through the "Manage household" row in Account Settings (Family info, manage.html). In demo mode there is no account,
  // so the two buttons act on the demo only (bindDemoAccount) and never call the server.
  function mountAccountPanel(container, ctx) {
    if (!container || !ctx) return;
    const others = (ctx.memberships || []).filter((m) => m.household_id !== (ctx.household && ctx.household.id));
    const switcher = others.length
      ? `<section class="profile-section account-switcher" aria-labelledby="account-switch-title"><h3 class="profile-section-title" id="account-switch-title">Family spaces</h3><p class="account-meta">Switch to</p>${others
          .map(
            (m) =>
              `<button type="button" class="photo-source-btn" data-switch-family="${escapeHtml(m.household_id)}">${escapeHtml(familyLabel(m))}</button>`
          )
          .join("")}</section>`
      : "";
    container.innerHTML = `
      <article class="panel secondary-panel account-panel" aria-labelledby="account-title">
        <h2 class="section-title" id="account-title">Your account</h2>
        ${switcher}
        <button type="button" class="photo-source-btn" data-sign-out>Log out</button>
        <button type="button" class="danger-btn" data-delete-account>Delete my account and data</button>
        <p class="form-error" role="alert" hidden data-account-error></p>
        <p class="account-links"><a href="privacy.html">Privacy</a> · <a href="terms.html">Terms</a></p>
      </article>`;
    const panel = container.querySelector(".account-panel");
    panel.querySelectorAll("[data-switch-family]").forEach((button) => {
      button.addEventListener("click", () => {
        button.disabled = true;
        switchFamily(ctx, button.dataset.switchFamily);
      });
    });
    if (ctx.demo) {
      bindDemoAccount(panel);
      return;
    }
    panel.querySelector("[data-sign-out]").addEventListener("click", async (e) => {
      const button = e.currentTarget;
      const errorEl = panel.querySelector("[data-account-error]");
      button.disabled = true;
      errorEl.hidden = true;
      const { error } = await signOut();
      if (error) {
        errorEl.textContent = friendlyError(error);
        errorEl.hidden = false;
        button.disabled = false;
      }
    });
    panel.querySelector("[data-delete-account]").addEventListener("click", () => deleteAccount(ctx, panel));
  }

  // Demo mode (?demo=1): nobody is signed in to the sample family, and its data lives only in this
  // browser tab (sessionStorage), so neither button reaches the server. Log out ends the demo, the
  // same as the banner's "Exit demo": signed out that leads to sign-in, signed in it returns to
  // the real account. Delete resets this tab's sample data and stays in the demo.
  function bindDemoAccount(panel) {
    panel.querySelector("[data-sign-out]").addEventListener("click", async () => {
      const ok = await confirmDialog({
        title: "Leave the demo?",
        body: "The demo has no account to log out of. This ends the demo and clears the changes you made to the sample family in this tab.",
        confirmLabel: "Exit demo",
      });
      if (!ok) return;
      clearDemo();
      window.location.replace(window.location.pathname);
    });
    panel.querySelector("[data-delete-account]").addEventListener("click", async () => {
      const ok = await confirmDialog({
        title: "Reset the demo data?",
        body: "This is a demo, so there is no account or server data to delete. The changes you made to the sample family live only in this browser tab. Resetting clears them and starts the sample family over.",
        confirmLabel: "Reset demo data",
        danger: true,
      });
      if (!ok) return;
      clearDemoData();
      window.location.reload();
    });
  }

  // Signs out, then removes this account's device data (photos, messages, check-offs) from this
  // browser. The data is removed only once sign-out succeeded; on error it is kept and the
  // error is returned for the caller to show. Resolves { error }.
  async function endSession() {
    if (!client) return { error: null };
    let userId = null;
    try {
      const { data } = await client.auth.getSession();
      userId = data.session && data.session.user && data.session.user.id;
    } catch (e) {
      /* no session: nothing of ours to clear */
    }
    endingSession = true;
    let error = null;
    try {
      ({ error } = await client.auth.signOut());
    } catch (e) {
      error = e;
    }
    endingSession = false;
    if (error) return { error };
    storeKey = null;
    clearUserData(userId);
    return { error: null };
  }

  // Resolves { error } only on failure; on success the page navigates to sign-in.
  async function signOut() {
    const { error } = await endSession();
    if (error) return { error };
    return go("signin.html");
  }

  // While the account is being deleted, the page's links wait too (the Profile list's Manage
  // household and Profile management rows, the nav, Privacy and Terms): leaving mid-way stops the
  // deletion part done. Each link gets aria-disabled and leaves the tab order, CSS stops pointer
  // clicks (a[data-held]), and a capturing listener stops any click or Enter that still gets
  // through. Returns the function that puts every link back as it was.
  function holdLinks() {
    const links = Array.from(document.querySelectorAll("a[href]")).filter((link) => !link.hasAttribute("data-held"));
    const saved = links.map((link) => [link, link.getAttribute("aria-disabled"), link.getAttribute("tabindex")]);
    links.forEach((link) => {
      link.setAttribute("data-held", "");
      link.setAttribute("aria-disabled", "true");
      link.setAttribute("tabindex", "-1");
    });
    const block = (event) => {
      const link = event.target && event.target.closest ? event.target.closest("a[data-held]") : null;
      if (link) event.preventDefault();
    };
    document.addEventListener("click", block, true);
    const restore = (link, name, value) => (value === null ? link.removeAttribute(name) : link.setAttribute(name, value));
    return () => {
      document.removeEventListener("click", block, true);
      saved.forEach(([link, ariaDisabled, tabindex]) => {
        link.removeAttribute("data-held");
        restore(link, "aria-disabled", ariaDisabled);
        restore(link, "tabindex", tabindex);
      });
    };
  }

  async function deleteAccount(ctx, panel) {
    const memberships = ctx.memberships || [];
    const consequence = families.deleteConsequence(memberships);
    const ok = await confirmDialog({
      title: "Delete your account and data?",
      body: `${consequence} Your sign-in account is deleted too. This cannot be undone.`,
      confirmLabel: "Delete everything",
      danger: true,
    });
    if (!ok) return;
    const errorEl = panel && panel.querySelector("[data-account-error]");
    const button = panel && panel.querySelector("[data-delete-account]");
    const label = button ? button.textContent : "";
    // Sign out and family switching wait too, so they can't race the deletion: the panel's
    // buttons and the family bar at the top of the page (mountFamilyBar), whose change would
    // leave the page after the photos are removed but before the account is. Only controls that
    // were enabled are re-enabled afterwards.
    const others = Array.from(document.querySelectorAll("[data-sign-out], [data-switch-family], #family-bar-select")).filter((control) => !control.disabled);
    others.forEach((control) => (control.disabled = true));
    const releaseLinks = holdLinks();
    // Back, a reload, or a typed address would stop the deletion part done: the browser asks first.
    const stay = (event) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", stay);
    if (button) {
      button.disabled = true;
      button.textContent = "Deleting…";
    }
    if (errorEl) errorEl.hidden = true;
    endingSession = true;
    let deleted = false;
    try {
      // A sole parent's family space goes with the account, but Storage objects are not removed
      // by database cascades: remove_all_photos() detaches every photo of those households
      // (messages read "Photo removed by ...") and returns every object path, which are deleted
      // through the Storage API before the account. Any failure stops here with the account
      // kept, and a retry repeats both steps. For a caretaker, or a parent with a co-parent, the
      // list is empty. It runs whichever family is showing: a parent viewing a family where they
      // sit still owns their own family's photos.
      // The first remove_all_photos() also freezes uploads into those family spaces (issue #26),
      // so only an upload that was already on its way can land after it. delete_my_account()
      // then refuses with photos_remaining or child_photos_remaining (issue #34), and the steps
      // repeat by themselves for up to about 20 seconds (deleteRetryPause) before the parent is
      // asked to try again. Any other error stops at once, and a success is never repeated.
      let error = null;
      const startedAt = Date.now();
      for (let attempt = 1; ; attempt += 1) {
        error = families.isParentAnywhere(memberships) ? (await removeAllPhotos()) || (await removeChildPhotos()) : null;
        if (!error) ({ error } = await client.rpc("delete_my_account"));
        if (!error || !photosLeft(error)) break;
        const pause = deleteRetryPause(attempt, Date.now() - startedAt);
        if (pause === null) break;
        if (button) button.textContent = "Still deleting…";
        await new Promise((resolve) => setTimeout(resolve, pause));
      }
      if (error) {
        if (errorEl) {
          errorEl.textContent = typeof error === "string" ? error : friendlyError(error);
          errorEl.hidden = false;
        }
        return;
      }
      deleted = true;
      storeKey = null;
      if (pageCache) pageCache.forget();
      // This browser's own copies (every carenest:* key: photos, messages, demo data) go too.
      try {
        Object.keys(localStorage)
          .filter((key) => key.startsWith("carenest:"))
          .forEach((key) => localStorage.removeItem(key));
      } catch (e) {
        /* storage unavailable: nothing to clear */
      }
      // The account no longer exists, so only the local session needs clearing.
      await client.auth.signOut({ scope: "local" }).catch(() => {});
      window.removeEventListener("beforeunload", stay);
      window.location.replace("signin.html?deleted=1");
    } catch (e) {
      // A thrown network error (not an { error } result): the account is kept, say so.
      if (errorEl) {
        errorEl.textContent = friendlyError(e);
        errorEl.hidden = false;
      }
    } finally {
      if (!deleted) {
        endingSession = false;
        window.removeEventListener("beforeunload", stay);
        others.forEach((control) => (control.disabled = false));
        releaseLinks();
        if (button) {
          button.disabled = false;
          button.textContent = label;
          // Back on the button that failed, so a keyboard or screen reader user can retry.
          button.focus();
        }
      }
    }
  }

  // Account deletion repeats its photo steps while delete_my_account() reports a photo left in
  // Storage: an upload that was already on its way when the freeze started. How long such an
  // upload can take depends on the connection and on whether the gateway buffers the body, so the
  // retries run on time, not on a count: pauses of 1, 2, then 3 seconds, while the next attempt
  // still starts within DELETE_RETRY_WINDOW_MS. DELETE_MAX_ATTEMPTS is only a backstop.
  const DELETE_RETRY_WINDOW_MS = 20000;
  const DELETE_MAX_ATTEMPTS = 10;
  // The pause before attempt `attempt + 1`, or null when it is time to stop and show the error.
  function deleteRetryPause(attempt, elapsedMs) {
    if (attempt >= DELETE_MAX_ATTEMPTS) return null;
    const pause = Math.min(3000, 1000 * attempt);
    return elapsedMs + pause > DELETE_RETRY_WINDOW_MS ? null : pause;
  }
  function photosLeft(error) {
    // Matches child_photos_remaining too.
    return typeof error === "object" && /photos_remaining/.test(String(error.message || ""));
  }

  // Deletes every photo file of the family space before the account goes. Each
  // remove_all_photos() call detaches photos sent since the last one and returns every path
  // still in the family's folder, so rounds repeat until it returns none. remove() returns the
  // objects it actually deleted, so a file it skipped comes back in the next round: a path seen
  // twice is a file that can't be deleted, and stops here. Only new paths (someone still sending
  // photos) get more rounds. The first call freezes new uploads into those family spaces for 10
  // minutes (each call renews it), so the rounds converge in two or three; the 5-round cap stays
  // as a backstop. Resolves null when done, else an { error } object or the message to show.
  async function removeAllPhotos() {
    let requested = new Set();
    for (let round = 0; ; round += 1) {
      const { data: paths, error } = await client.rpc("remove_all_photos");
      if (error) return error;
      if (!paths || !paths.length) return null;
      if (paths.some((path) => requested.has(path))) {
        return "Some photos couldn't be deleted, so your account was kept. Please try again later.";
      }
      if (round === 5) return "Photos were still being shared while we deleted them. Please try again in a moment.";
      requested = new Set(paths);
      for (let i = 0; i < paths.length; i += 100) {
        const { error: removeError } = await client.storage.from("photos").remove(paths.slice(i, i + 100));
        if (removeError) return removeError;
      }
    }
  }

  // Deletes the child photos of every family space this parent is the only parent of (the ones
  // delete_my_account() deletes), since nobody could reach them afterwards. delete_my_account()
  // refuses with child_photos_remaining while one is left, and a retry repeats this step.
  // Resolves null when done, else an { error } object.
  async function removeChildPhotos() {
    const { data: paths, error } = await client.rpc("child_photos_to_delete");
    if (error) return error;
    for (let i = 0; i < (paths || []).length; i += 100) {
      const { error: removeError } = await client.storage.from("child-photos").remove(paths.slice(i, i + 100));
      if (removeError) return removeError;
    }
    return null;
  }

  // A native <dialog> confirmation. Resolves true when confirmed.
  function confirmDialog({ title, body, confirmLabel, danger }) {
    return new Promise((resolve) => {
      const dialog = document.createElement("dialog");
      // Same sheet as the other dialogs (css: .confirm-sheet): a bottom sheet on phones, a card on desktop.
      dialog.className = "confirm-dialog confirm-sheet";
      dialog.setAttribute("aria-labelledby", "confirm-title");
      dialog.setAttribute("aria-describedby", "confirm-desc");
      dialog.innerHTML = `
        <form method="dialog" class="confirm-dialog-body">
          <h2 class="panel-title" id="confirm-title">${escapeHtml(title)}</h2>
          <p class="confirm-desc" id="confirm-desc">${escapeHtml(body)}</p>
          <div class="moment-dialog-actions">
            <button class="${danger ? "danger-btn" : "primary-btn"}" value="confirm">${escapeHtml(confirmLabel)}</button>
            <button class="photo-source-btn" value="cancel" autofocus>Cancel</button>
          </div>
        </form>`;
      const returnFocus = document.activeElement;
      dialog.addEventListener("close", () => {
        resolve(dialog.returnValue === "confirm");
        dialog.remove();
        if (returnFocus && returnFocus.focus) returnFocus.focus();
      });
      document.body.appendChild(dialog);
      dialog.showModal();
    });
  }

  // ---------- data notice ----------

  function riskNoticeHtml() {
    return `<section class="card risk-notice" aria-labelledby="risk-notice-title">
      <h2 class="panel-title" id="risk-notice-title">How your information is handled</h2>
      <ul>
        <li>CareNest is a student class project. It is <strong>not HIPAA-compliant</strong> and <strong>not a medical service</strong>.</li>
        <li>Data is stored with Supabase on a free plan with <strong>no backups</strong>. It could be lost.</li>
        <li>It stores what your family enters, including <strong>photos of your child</strong> that sitters take during a shift.</li>
        <li>You enter real information at your own risk.</li>
        <li><strong>Only invite people you trust.</strong> Everyone in your family space can see its care info, schedule, and photos.</li>
        <li>You can delete your account and data at any time from your Profile page.</li>
        <li>The details are in our <a href="privacy.html">privacy policy</a> and <a href="terms.html">terms</a>.</li>
      </ul>
    </section>`;
  }

  // ---------- public API ----------

  const isGuardedPage = Object.prototype.hasOwnProperty.call(PAGE_ROLES, page);
  const ready = isGuardedPage ? guard() : Promise.resolve(null);

  window.CareNestAuth = {
    client,
    ready,
    whenReady(fn) {
      ready.then(fn);
    },
    loadContext,
    homeFor,
    switchFamily,
    friendlyError,
    confirmDialog,
    riskNoticeHtml,
    legalFooterHtml,
    escapeHtml,
    firstName,
    reveal,
    go,
    signOut,
    endSession,
    clearDemo,
    mountChrome,
    mountAccountPanel,
    loadParentProfile,
    saveParentProfile,
    // localStorage key for js/store.js; null until the guard has decided who this is.
    get storeKey() {
      return storeKey;
    },
  };
})();
