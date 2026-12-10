// Loads the signed-in family's care info from Supabase and reshapes it into
// window.CareNestData (the shape js/data.js defines), so the existing renderers in js/app.js,
// js/parent.js, and js/moment.js work unchanged.
//
// Load order: after js/auth.js and js/data.js, before js/app.js. Page scripts wait on
// CareNestFamily.ready instead of CareNestAuth.ready. In ?demo=1 mode nothing is fetched and the
// bundled sample data in js/data.js is used as is.
//
// What reads what (every query filters on the active family's id, ctx.household.id; RLS alone
// would return every family the caller belongs to):
//   households (name, home_address)           -> family card on the Children page
//   households (moment_prompts, photos_allowed) -> data.photoSettings (Photo check-in, Allow photos)
//   children                                  -> data.children (SI-45); the first is data.child
//   tasks of the household's plan            -> schedule
//   care_items                                -> each child's food, preferences, instructions
//                                                (js/children.js), where things are, emergency steps
//   contacts                                  -> Your Contacts, Who to contact; role "Hospital" -> hospital card;
//                                                is_primary -> the family card's primary contact
//   household_parent_phones()                -> stands in as the primary contact when none is
//                                                picked (a parent who shares their phone)
//   appointments                              -> schedule page sessions
//   schedule_requests (open only)             -> a sitter's "Request Schedule" reminders (SI-50)
//
// Instant pages: after each successful load the rows are kept for this tab (js/page-cache.js,
// sessionStorage, keyed by user and family). The next page in the tab draws from them at once and
// refreshes in the background; listeners re-render only if the rows changed. With nothing cached,
// the "Loading…" layer appears only if the load takes longer than about half a second.
//
// Live (issue #11): after the first load, Realtime changes to those tables refetch everything and
// call subscribe() listeners, so pages re-render a parent's edits without a reload.
(function () {
  const auth = window.CareNestAuth;
  const sample = window.CareNestData;
  const pageCache = window.CareNestPageCache || null;
  if (!auth || !sample) return;

  // Same rule as js/auth.js (which has already run and remembered ?demo=1 for this tab).
  function demoMode() {
    try {
      return (
        new URLSearchParams(window.location.search).has("demo") ||
        sessionStorage.getItem("carenest:demo") === "1"
      );
    } catch (e) {
      return false;
    }
  }

  // Outside demo mode, drop the bundled sample family before anything can render it: a
  // signed-in person must never see sample allergies, steps, contacts or phone numbers, nor
  // their real child's name next to them. Only static labels (tile names, headings, the Call 911
  // callout) are kept; everything else starts empty and is filled from the database.
  if (!demoMode()) {
    window.CareNestData = {
      babysitter: { name: "your sitter", avatar: null, address: "" },
      child: { name: "Child", age: "", avatar: null, dateLabel: "", shiftTime: "" },
      children: [],
      familyName: "",
      homeAddress: "",
      primaryContact: null,
      contacts: [],
      schedule: [],
      dayNotes: [],
      knowTiles: sample.knowTiles,
      categories: {
        preferences: { title: sample.categories.preferences.title, items: [] },
        where: { title: sample.categories.where.title, items: [] },
        instructions: { title: sample.categories.instructions.title, items: [] },
        emergency: {
          title: sample.categories.emergency.title,
          summary: sample.categories.emergency.summary,
          callout: {
            text: "If your child is in danger, not breathing, or having a severe allergic reaction, call 911 first.",
            label: "Call 911",
            href: "tel:911",
          },
          steps: [],
          hospital: null,
          contacts: [],
        },
      },
      allergies: {
        title: sample.allergies.title,
        sectionTitle: sample.allergies.sectionTitle,
        careNote: null,
        items: [],
      },
    };
  }
  const data = window.CareNestData;

  // js/children.js is required to show a family. If it failed to load, stop here: the sample
  // family is already gone, so pages show empty sections, never sample data as the family's own.
  const kids = window.CareNestChildren;
  if (!kids) {
    console.error("CareNest: js/children.js did not load, so family data was not loaded.");
    return;
  }

  // Which pages render the family's data (and so load it). people/manage only need the scrub.
  // Secondary parent tabs render the same household data as the home views. Include them
  // here so an inline save is followed by a reload from Supabase instead of an empty local
  // data object.
  const DATA_PAGES = ["home", "parent", "info", "food", "gallery", "schedule", "carelog", "children", "profile"];

  const HOSPITAL_ROLE = "hospital";

  // "13:30:00" -> "1:30pm". Null or malformed -> "".
  function formatTaskTime(value) {
    const match = /^(\d{1,2}):(\d{2})/.exec(value || "");
    if (!match) return "";
    const hours = Number(match[1]);
    const suffix = hours >= 12 ? "pm" : "am";
    const h12 = hours % 12 === 0 ? 12 : hours % 12;
    return `${h12}:${match[2]}${suffix}`;
  }

  // Digits (and a leading +) only, so a stored phone can never become a non-tel link.
  function phoneHref(phone) {
    const cleaned = String(phone || "").replace(/[^\d+]/g, "").replace(/(?!^)\+/g, "");
    return cleaned.replace(/\D/g, "").length >= 3 ? `tel:${cleaned}` : "";
  }

  function mapHref(address) {
    return address
      ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`
      : "";
  }

  function isHospital(contact) {
    return (contact.role || "").trim().toLowerCase() === HOSPITAL_ROLE;
  }

  // Tasks in the parent's order: position, then time of day (no time last), then creation.
  function sortTasks(tasks) {
    return tasks.slice().sort((a, b) => {
      if (a.position !== b.position) return a.position - b.position;
      const at = a.time_of_day || "99";
      const bt = b.time_of_day || "99";
      if (at !== bt) return at < bt ? -1 : 1;
      return String(a.created_at).localeCompare(String(b.created_at));
    });
  }

  function todayLabel() {
    return new Date().toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
  }

  // The local calendar date `offsetDays` from today as YYYY-MM-DD (the schedule page's dateKey).
  function localDateKey(offsetDays) {
    const now = new Date();
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offsetDays);
    return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
  }

  function toContact(row) {
    return {
      id: row.id,
      name: row.name,
      firstName: row.name.trim().split(/\s+/)[0],
      role: row.role || "",
      phone: row.phone || "",
      phoneHref: phoneHref(row.phone),
      address: row.address || "",
      isPrimary: Boolean(row.is_primary),
      avatar: null,
    };
  }

  // No contact picked as primary in Family info: the first parent who shares their phone
  // (account.html) stands in, so the sitter always has the family's number. contacts: toContact()ed.
  function primaryContactOf(contacts, parentPhones) {
    const sharingParent = (parentPhones || [])[0];
    return (
      contacts.find((c) => c.isPrimary) ||
      (sharingParent
        ? Object.assign(toContact({ id: `parent-${sharingParent.user_id}`, name: sharingParent.display_name || "Parent", role: "Parent", phone: sharingParent.phone }), { isParent: true })
        : null)
    );
  }

  function toAppointment(appointment) {
    return {
      id: appointment.id,
      date: appointment.appointment_date,
      start_time: formatTaskTime(appointment.start_time),
      end_time: formatTaskTime(appointment.end_time),
      note: appointment.note || "",
      activities: Array.isArray(appointment.activities) ? appointment.activities : [],
      // SI-75: which children the session is for (ids from data.children).
      childIds: Array.isArray(appointment.child_ids) ? appointment.child_ids : [],
    };
  }

  // Overwrites every sample field in window.CareNestData so no sample content survives in a
  // signed-in session. Fields with no data source are emptied (see the PR's Decisions).
  function apply(ctx, rows) {
    const household = ctx.household || {};
    const members = ctx.members || [];
    const sitter =
      ctx.role === "caretaker" ? ctx.membership : members.find((m) => m.role === "caretaker");
    const plan = rows.plan;

    // Several children (SI-45): each child's own food, preferences, and instructions. flatten()
    // below rebuilds the family-wide lists and data.child (the first child) from these.
    data.children = kids.fromRows(rows.children, rows.careItems);
    data.child = { dateLabel: todayLabel(), shiftTime: plan ? plan.schedule || "" : "" };
    data.familyName = (household.name || "").trim();
    data.homeAddress = (household.home_address || "").trim();
    // Photo check-in and Allow photos (Family info). Live: a parent's change arrives through the
    // households stream below, and js/shift-data.js passes it on to the pages.
    data.photoSettings = window.CareNestPhotoSettings
      ? window.CareNestPhotoSettings.fromRow(household)
      : { momentPrompts: household.moment_prompts !== false, photosAllowed: household.photos_allowed !== false };
    data.babysitter = {
      name: sitter ? auth.firstName(sitter) : "your sitter",
      userId: sitter ? sitter.user_id : null,
      avatar: null,
      address: "",
    };
    data.planId = plan ? plan.id : null;
    data.appointments = (rows.appointments || []).map(toAppointment);
    // Open "Request Schedule" reminders. Parents see the sitter by the display name on their
    // sitter profile (the name the sitter chose to show parents), else by the household roster's
    // name (js/request-name.js); with neither, the pages say "Your sitter".
    const names = window.CareNestRequestName;
    data.scheduleRequests = (rows.scheduleRequests || []).map((request) => ({
      id: request.id,
      date: request.request_date,
      requestedBy: request.requested_by,
      requesterName: names ? names.requesterName(request, members, rows.sitterProfiles, auth.firstName) : "",
      createdAt: request.created_at,
    }));
    // Set here too, not only by js/auth.js fillNames(): that may have run against the sample
    // object this file discarded.
    data.viewerFirstName = auth.firstName(ctx.membership);
    data.viewerName = ((ctx.membership && ctx.membership.display_name) || "").trim();
    const parent = members.find((m) => m.role === "parent");
    if (parent) data.parentName = (parent.display_name || "").trim() || auth.firstName(parent);

    const contacts = rows.contacts.map(toContact);
    const hospitalRow = contacts.find(isHospital);
    const people = contacts.filter((c) => !isHospital(c));
    data.contacts = people;
    data.primaryContact = primaryContactOf(contacts, rows.parentPhones);
    // Kept so the parent's Home can tell when the primary contact is the viewer (js/contact-self.js).
    data.parentPhones = rows.parentPhones || [];
    data.viewerUserId = (ctx.membership && ctx.membership.user_id) || null;

    // Only active tasks; archived ones live on in past shifts' check snapshots.
    data.schedule = sortTasks(plan ? (plan.tasks || []).filter((t) => !t.archived_at) : []).map((t) => ({
      id: t.id,
      time: formatTaskTime(t.time_of_day),
      title: t.title,
      detail: t.detail || null,
      location: t.location || null,
      map: null,
      careNote: t.care_note || null,
      completed: false,
    }));

    const byCategory = { preferences: [], where: [], instructions: [], emergency: [], food: [] };
    rows.careItems.forEach((item) => {
      if (byCategory[item.category]) byCategory[item.category].push(item);
    });
    const toItem = (item) => ({ id: item.id, title: item.title, detail: item.detail || "" });

    // Family-wide categories only; per-child ones come from data.children in flatten().
    data.categories.where.items = byCategory.where.map(toItem);

    const emergency = data.categories.emergency;
    emergency.steps = byCategory.emergency.map(toItem);
    emergency.hospital = hospitalRow
      ? {
          name: hospitalRow.name,
          system: "",
          address: hospitalRow.address,
          mapHref: mapHref(hospitalRow.address),
          phone: hospitalRow.phone,
          phoneHref: hospitalRow.phoneHref,
        }
      : null;
    emergency.contacts = people;
    // The "Call 911" callout stays (static); name the children in it.
    emergency.callout = Object.assign({}, emergency.callout, { text: kids.emergencyText(data.children) });

    data.viewerRole = ctx.role;
    data.isEmpty =
      !data.schedule.length && !rows.careItems.length && !rows.contacts.length;

    // Food, preferences, instructions, the care note (demo only), and data.child.
    kids.flatten(data);
  }

  // signal (optional, the first load's attempt): aborts every query, so a load that ran out of
  // time frees its connections (js/supabase.js also gives each request its own limit).
  async function fetchRows(ctx, signal) {
    const client = ctx.client;
    const householdId = ctx.household.id;
    const [household, children, contacts, careItems, plans, appointments, scheduleRequests, parentPhones, sitterProfiles] = await Promise.all([
      // Re-read so a renamed family space shows live (the auth context's copy is from sign-in).
      // moment_prompts / photos_allowed: the family's photo settings (js/photo-settings.js).
      client
        .from("households")
        .select("id, name, home_address, moment_prompts, photos_allowed")
        .eq("id", householdId)
        .abortSignal(signal)
        .maybeSingle(),
      client
        .from("children")
        .select("id, name, age_label, stage_label, pinned_note, position, created_at, photo_path")
        .eq("household_id", householdId)
        .order("position", { ascending: true })
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .abortSignal(signal),
      client
        .from("contacts")
        .select("id, name, role, phone, address, position, is_primary")
        .eq("household_id", householdId)
        .order("position", { ascending: true })
        .order("created_at", { ascending: true })
        .abortSignal(signal),
      client
        .from("care_items")
        .select("id, category, title, detail, severity, position, child_id")
        .eq("household_id", householdId)
        .order("position", { ascending: true })
        .order("created_at", { ascending: true })
        .abortSignal(signal),
      // One plan per household (the app creates it on first edit); take the first if more exist.
      client
        .from("plans")
        .select("id, title, schedule, tasks(id, title, time_of_day, detail, location, care_note, position, created_at, archived_at)")
        .eq("household_id", householdId)
        .order("position", { ascending: true })
        .order("created_at", { ascending: true })
        .limit(1)
        .abortSignal(signal),
      client
        .from("appointments")
        .select("id, appointment_date, start_time, end_time, note, activities, child_ids")
        .eq("household_id", householdId)
        .order("appointment_date", { ascending: true })
        .order("start_time", { ascending: true })
        .abortSignal(signal),
      client
        .from("schedule_requests")
        .select("id, request_date, requested_by, created_at")
        .eq("household_id", householdId)
        .is("resolved_at", null)
        .gte("request_date", localDateKey(-1))
        .order("request_date", { ascending: true })
        .abortSignal(signal),
      // Parents who share their phone (account.html); filtered in the database.
      client.rpc("household_parent_phones", { target_household_id: householdId }).abortSignal(signal),
      // The names on a parent's request notices: each sitter's shared profile fields, filtered in
      // the database. Read alongside the rest (no extra round trip); sitters get nothing from this
      // function, so they skip it. A sitter's rename shows on the parent's next family refresh:
      // sitter_profiles is not published to Realtime.
      ctx.role === "parent" ? client.rpc("household_sitter_profiles", { target_household_id: householdId }).abortSignal(signal) : Promise.resolve({ data: [], error: null }),
    ]);
    const error = household.error || children.error || contacts.error || careItems.error || plans.error || appointments.error;
    if (error) throw error;
    // Reminders are optional: if they cannot load (e.g. the table is not there yet), the family
    // pages still work, just without them.
    if (scheduleRequests.error) console.warn("Schedule requests unavailable", scheduleRequests.error);
    if (parentPhones.error) console.warn("Parent phone numbers unavailable", parentPhones.error);
    // Optional like the requests: without it the roster's name shows.
    if (sitterProfiles.error) console.warn("Sitter profiles unavailable", sitterProfiles.error);
    const openRequests = (!scheduleRequests.error && scheduleRequests.data) || [];
    return {
      household: household.data,
      children: children.data || [],
      contacts: contacts.data || [],
      careItems: careItems.data || [],
      plan: (plans.data && plans.data[0]) || null,
      appointments: appointments.data || [],
      scheduleRequests: openRequests,
      // Only the names, and only while a request is open, so a profile's other fields (bio,
      // phone, availability) changing never counts as new data here.
      sitterProfiles: openRequests.length && !sitterProfiles.error
        ? (sitterProfiles.data || []).map((row) => ({ user_id: row.user_id, display_name: row.display_name }))
        : [],
      parentPhones: (!parentPhones.error && parentPhones.data) || [],
    };
  }

  // The Children tab lists every family the caller belongs to (Figma 210:155), not only the
  // active one. For each other family it reads, read only and once per page, what its card shows:
  // the name, home address, primary contact, children with their food (for the Severe Allergies
  // tag), and sessions (for the Next Sit tag). The same queries as fetchRows, filtered to that
  // family's id; RLS lets a member read each family they belong to. Never touches
  // window.CareNestData, which stays the active family's. Rejects on a failed read.
  async function loadSummary(ctx, householdId) {
    const client = ctx.client;
    const [household, children, contacts, food, appointments, parentPhones] = await Promise.all([
      client.from("households").select("id, name, home_address").eq("id", householdId).maybeSingle(),
      client
        .from("children")
        .select("id, name, age_label, stage_label, pinned_note, position, created_at, photo_path")
        .eq("household_id", householdId)
        .order("position", { ascending: true })
        .order("created_at", { ascending: true })
        .order("id", { ascending: true }),
      client
        .from("contacts")
        .select("id, name, role, phone, address, position, is_primary")
        .eq("household_id", householdId)
        .order("position", { ascending: true })
        .order("created_at", { ascending: true }),
      client
        .from("care_items")
        .select("id, category, title, detail, severity, position, child_id")
        .eq("household_id", householdId)
        .eq("category", "food")
        .order("position", { ascending: true })
        .order("created_at", { ascending: true }),
      client
        .from("appointments")
        .select("id, appointment_date, start_time, end_time, note, activities, child_ids")
        .eq("household_id", householdId)
        .gte("appointment_date", localDateKey(-1))
        .order("appointment_date", { ascending: true })
        .order("start_time", { ascending: true }),
      client.rpc("household_parent_phones", { target_household_id: householdId }),
    ]);
    const error = household.error || children.error || contacts.error || food.error || appointments.error;
    if (error) throw error;
    if (!household.data) throw Object.assign(new Error("This family space could not be found."), { friendly: true });
    if (parentPhones.error) console.warn("Parent phone numbers unavailable", parentPhones.error);
    return {
      id: household.data.id,
      familyName: (household.data.name || "").trim(),
      homeAddress: (household.data.home_address || "").trim(),
      primaryContact: primaryContactOf((contacts.data || []).map(toContact), (!parentPhones.error && parentPhones.data) || []),
      children: kids.fromRows(children.data || [], food.data || []),
      appointments: (appointments.data || []).map(toAppointment),
    };
  }

  // Ids of every row the current data came from: a Realtime DELETE carries only the id, so a
  // delete matters only when its id is here.
  let shownIds = new Set();
  // Refreshes can overlap (a change, a tab return, a reconnect): each takes a number, and a
  // result older than the one already applied is dropped. Rows equal to what is on screen are not
  // re-applied, so a tab return or reconnect with no change does not re-render (or drop focus).
  let lastStarted = 0;
  let lastApplied = 0;
  let lastSnapshot = null;

  // Returns true when new rows were applied.
  // signal (the first load's attempt): once aborted, its rows are never applied, however late
  // they arrive, so nothing lands behind the error screen.
  async function refresh(ctx, signal) {
    const generation = ++lastStarted;
    const rows = await fetchRows(ctx, signal);
    if (signal && signal.aborted) {
      const error = new Error("family load abandoned");
      error.name = "AbortError";
      throw error;
    }
    if (generation < lastApplied) return false;
    lastApplied = generation;
    const snapshot = JSON.stringify(rows);
    if (snapshot === lastSnapshot) return false;
    showRows(ctx, rows, snapshot);
    if (pageCache && ctx.user) pageCache.saveSnapshot(pageCache.tabStorage(), ctx.user.id, ctx.household.id, rows);
    return true;
  }

  // Puts rows (fresh, or this tab's cached copy) on screen.
  function showRows(ctx, rows, snapshot) {
    lastSnapshot = snapshot;
    if (rows.household) Object.assign(ctx.household, rows.household);
    apply(ctx, rows);
    const plan = rows.plan ? [rows.plan].concat(rows.plan.tasks || []) : [];
    shownIds = new Set(rows.contacts.concat(rows.careItems, rows.children, plan, rows.appointments).map((r) => r.id));
  }

  // This tab's cached rows for the signed-in person's active family, put on screen. Returns true
  // when there were any. Rows that no longer fit what this code reads are dropped.
  function showCached(ctx) {
    if (!pageCache || !ctx.user) return false;
    const storage = pageCache.tabStorage();
    const rows = pageCache.readSnapshot(storage, ctx.user.id, ctx.household.id);
    if (!rows) return false;
    try {
      showRows(ctx, rows, JSON.stringify(rows));
      return true;
    } catch (error) {
      console.warn("CareNest: cached family data unusable", error);
      pageCache.forget();
      lastSnapshot = null;
      return false;
    }
  }

  // The family's data before the page draws. With this tab's cached copy: shown at once, and
  // resolves { cached: true } (watch() refreshes it in the background). Otherwise it loads, and a
  // full-screen loading layer appears only if that takes over pageCache.LOADING_DELAY_MS (until
  // then the page's own frame shows, marked aria-busy). On failure the layer shows the error with
  // "Try again" and keeps waiting.
  function loadWithStatus(ctx) {
    if (showCached(ctx)) return Promise.resolve({ cached: true });

    const busy = document.querySelector("main") || document.body;
    busy.setAttribute("aria-busy", "true");
    const loadingHtml = '<p class="data-status-text">Loading your family’s information…</p>';
    const started = Date.now();
    let settled = false;
    let layer = null;
    function showLayer() {
      if (!layer) {
        layer = document.createElement("div");
        layer.className = "data-status";
        layer.setAttribute("role", "status");
        layer.innerHTML = loadingHtml;
        document.body.appendChild(layer);
      }
      return layer;
    }
    const delay = pageCache ? pageCache.LOADING_DELAY_MS : 0;
    const shouldShow = () =>
      pageCache ? pageCache.shouldShowLoading({ cached: false, settled, elapsedMs: Date.now() - started }) : !settled;
    const timer = setTimeout(() => {
      if (shouldShow()) showLayer();
    }, delay);

    return new Promise((resolve) => {
      // Each attempt gets pageCache.FAMILY_LOAD_TIMEOUT_MS (#116). Running out aborts its
      // queries (a plain abort(): postgrest-js retries anything else) and shows the error.
      async function attempt() {
        if (layer) layer.innerHTML = loadingHtml;
        const controller = typeof AbortController === "function" ? new AbortController() : null;
        try {
          const loading = refresh(ctx, controller ? controller.signal : undefined);
          await (pageCache ? pageCache.withTimeout(loading, pageCache.FAMILY_LOAD_TIMEOUT_MS) : loading);
          settled = true;
          clearTimeout(timer);
          if (layer) layer.remove();
          busy.removeAttribute("aria-busy");
          resolve({ cached: false });
        } catch (error) {
          if (controller) controller.abort();
          clearTimeout(timer);
          busy.removeAttribute("aria-busy");
          // Out of time: this attempt's limit, or a query's own (js/supabase.js aborts it).
          const timedOut =
            error && (error.name === "TimeoutError" || error.name === "AbortError" || /AbortError/.test(error.message || ""));
          const message = timedOut
            ? "We couldn’t load your family’s information. Check your connection and try again."
            : auth.friendlyError(error);
          showLayer().innerHTML = `<div class="auth-fatal" role="alert">
              <p>${auth.escapeHtml(message)}</p>
              <button type="button" class="primary-btn" data-retry>Try again</button>
            </div>`;
          layer.querySelector("[data-retry]").addEventListener("click", attempt);
        }
      }
      attempt();
    });
  }

  const listeners = new Set();

  // Set just before this page reloads itself for stale rows (watch() below), and read and cleared
  // as the next load starts, so that load never reloads again. Outside the carenest:cache: prefix,
  // which js/page-cache.js prunes; it holds only a path.
  const STALE_RELOAD_KEY = "carenest:stale-reload";
  let staleReloaded = false;
  try {
    staleReloaded = sessionStorage.getItem(STALE_RELOAD_KEY) === window.location.pathname;
    sessionStorage.removeItem(STALE_RELOAD_KEY);
  } catch (e) {
    staleReloaded = true; // no storage, no guard: never reload
  }
  function subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  // Each stream is filtered to the active family (RLS alone would also pass the caller's other
  // families). Realtime cannot filter DELETE events by column, so
  // deletes arrive unfiltered: refetch only when a row on screen was deleted (as day notes do).
  // Tasks get no DELETE listener: clients cannot delete a task, and a task goes only by cascade
  // from a plan or family-space delete, which the plans DELETE or households event already shows.
  // Schedule requests likewise: clients never delete them (only cascades do). Parents delete
  // appointments (SI-79), so those get a DELETE listener like the care info tables.
  // fromCache: the page drew from this tab's cached rows, so refresh now rather than waiting for
  // the Realtime join below.
  // Someone is typing in a field or has a dialog open, so a reload now would lose their input.
  function userIsBusy() {
    const el = document.activeElement;
    if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return true;
    return Boolean(document.querySelector("dialog[open]"));
  }

  function watch(ctx, fromCache) {
    const client = ctx.client;
    const householdId = ctx.household.id;
    let channel = null;
    let channelPlanId;
    let timer = null;

    // initial: the first refresh after drawing from this tab's cache.
    async function reload(initial) {
      let changed;
      try {
        changed = await refresh(ctx);
      } catch (error) {
        // Keep what is on screen; the next change, focus or reconnect tries again.
        console.warn("CareNest: family data refresh failed", error);
        return;
      }
      if (!changed) return;
      // A page with no listeners (Profile, parts of Schedule) cannot redraw the changed rows, so
      // reload it once; the flag stops a reload loop if the rows keep coming back changed.
      if (
        pageCache &&
        pageCache.shouldReloadStale({
          changed,
          initial,
          listenerCount: listeners.size,
          alreadyReloaded: staleReloaded,
          busy: userIsBusy(),
        })
      ) {
        try {
          sessionStorage.setItem(STALE_RELOAD_KEY, window.location.pathname);
        } catch (e) {
          return; // without the flag a reload could loop: keep the page as it is
        }
        window.location.reload();
        return;
      }
      // Re-listens only when the plan changed, so the SUBSCRIBED reload below cannot loop.
      if (data.planId !== channelPlanId) listen();
      listeners.forEach((fn) => {
        try {
          fn(data);
        } catch (error) {
          console.warn("CareNest: family data listener failed", error);
        }
      });
    }

    function scheduleReload() {
      clearTimeout(timer);
      timer = setTimeout(() => reload(false), 250);
    }

    const onDelete = (payload) => {
      if (payload.old && shownIds.has(payload.old.id)) scheduleReload();
    };
    const changes = (table, filter) => ({ event: "*", schema: "public", table, filter });

    // tasks are filtered by plan, so a new (first) plan needs a new channel. The topic names the
    // plan because supabase-js hands back a still-closing channel of the same topic.
    async function listen() {
      channelPlanId = data.planId;
      if (channel) await client.removeChannel(channel);
      channel = client.channel(`carenest-family-${householdId}-${channelPlanId || "none"}`);
      ["contacts", "care_items", "plans", "children"].forEach((table) => {
        channel
          .on("postgres_changes", changes(table, `household_id=eq.${householdId}`), scheduleReload)
          .on("postgres_changes", { event: "DELETE", schema: "public", table }, onDelete);
      });
      channel.on("postgres_changes", changes("households", `id=eq.${householdId}`), scheduleReload);
      // A parent's new or edited session reaches the sitter, and a sitter's schedule request (or
      // its dismissal or auto-clear) reaches every member, without a reload.
      ["appointments", "schedule_requests"].forEach((table) => {
        channel.on("postgres_changes", changes(table, `household_id=eq.${householdId}`), scheduleReload);
      });
      channel.on("postgres_changes", { event: "DELETE", schema: "public", table: "appointments" }, onDelete);
      if (channelPlanId) {
        channel.on("postgres_changes", changes("tasks", `plan_id=eq.${channelPlanId}`), scheduleReload);
      }
      // SUBSCRIBED comes on the first join and on every rejoin; refetch then, since changes made
      // before the join (or while the socket was down) arrive with no event. This also catches the
      // first plan's tasks, inserted before the plan-filtered channel joined.
      channel.subscribe((status) => {
        if (status === "SUBSCRIBED") scheduleReload();
      });
    }

    listen();
    if (fromCache) reload(true);
    // Changes made while the tab slept or was offline arrive with no event.
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") scheduleReload();
    });
    window.addEventListener("online", scheduleReload);
  }

  const ready = auth.ready.then(async (ctx) => {
    if (!ctx || ctx.demo || !ctx.household) return ctx;
    if (!DATA_PAGES.includes(document.body.dataset.page)) return ctx;
    const { cached } = await loadWithStatus(ctx);
    watch(ctx, cached);
    return ctx;
  });

  window.CareNestFamily = { ready, subscribe, loadSummary, formatTaskTime, phoneHref, isHospital, HOSPITAL_ROLE };
})();
