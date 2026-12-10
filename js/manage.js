// manage.html (parents only): the children (SI-45), the home address and primary contact, the
// schedule (the household's one plan and its tasks), care items per category, and contacts.
// Food, preferences, and instructions belong to one child, picked above those sections; where
// things are and emergency steps are family-wide. The database enforces who may write (RLS:
// parents only); this page is the convenience on top.
(function () {
  const auth = window.CareNestAuth;
  const esc = auth.escapeHtml;

  const CATEGORIES = [
    { key: "preferences", title: "Preferences", noun: "preference", perChild: true },
    { key: "where", title: "Where things are", noun: "item", hint: "Shared by the whole family." },
    { key: "instructions", title: "Instructions", noun: "instruction", perChild: true },
    { key: "emergency", title: "Emergency steps", noun: "step", hint: "Shared by the whole family. Shown in order under \"What to do\" on the emergency page. The Call 911 box always shows above them." },
    { key: "food", title: "Food & allergies", noun: "food or allergy", perChild: true, hint: "Add a severity for allergies and restrictions." },
  ];

  const SEVERITIES = ["Mild", "Moderate", "Severe"];

  // "Important today" notes (public.day_notes): one calendar date each, shown to the sitter at the
  // top of their page on that date. Listed in this category order, then oldest first.
  const DAY_NOTE_CATEGORIES = [
    { value: "routine", label: "Routine change" },
    { value: "instructions", label: "Special instruction" },
    { value: "schedule", label: "Schedule change" },
    { value: "food_meds", label: "Food or medication" },
    { value: "other", label: "Other" },
  ];
  const DAY_NOTE_FIELDS = [
    { name: "category", label: "Type", type: "select", options: DAY_NOTE_CATEGORIES, required: true },
    { name: "title", label: "Title", type: "text", max: 140, required: true },
    { name: "detail", label: "Details", type: "textarea", max: 2000, optional: true },
  ];

  // Today's date in the browser's time zone (YYYY-MM-DD), the sitter page's default too.
  function localToday() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function clockLabel(iso) {
    const d = new Date(iso);
    const h = d.getHours();
    return `${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })}, ${h % 12 === 0 ? 12 : h % 12}:${String(d.getMinutes()).padStart(2, "0")} ${h >= 12 ? "PM" : "AM"}`;
  }

  // Field definitions per list. type: text | textarea | time | tel | select.
  const TASK_FIELDS = [
    { name: "time_of_day", label: "Time", type: "time", optional: true },
    { name: "title", label: "Title", type: "text", max: 140, required: true },
    { name: "detail", label: "Details", type: "textarea", max: 1000, optional: true },
    { name: "location", label: "Location", type: "text", max: 200, optional: true },
    { name: "care_note", label: "Care note", type: "textarea", max: 1000, optional: true },
  ];
  const CARE_FIELDS = [
    { name: "title", label: "Title", type: "text", max: 140, required: true },
    { name: "detail", label: "Details", type: "textarea", max: 2000, optional: true },
  ];
  const FOOD_FIELDS = CARE_FIELDS.concat([
    { name: "severity", label: "Severity", type: "select", options: SEVERITIES, optional: true },
  ]);
  const CHILD_FIELDS = [
    { name: "name", label: "Name", type: "text", max: 80, required: true },
    { name: "age_label", label: "Age", type: "text", max: 40, optional: true, placeholder: "For example \"Age 3\" or \"11 months\"" },
    { name: "stage_label", label: "Stage", type: "text", max: 40, optional: true, placeholder: "For example \"Preschooler\" or \"1st Grader\"" },
    { name: "pinned_note", label: "Pinned note", type: "text", max: 200, optional: true, placeholder: "For example \"Recovering from a cold\"" },
  ];
  const CONTACT_FIELDS = [
    { name: "name", label: "Name", type: "text", max: 80, required: true },
    { name: "role", label: "Role", type: "text", max: 40, optional: true, list: "contact-roles" },
    { name: "phone", label: "Phone", type: "tel", max: 40, optional: true },
    { name: "address", label: "Address", type: "text", max: 200, optional: true },
  ];

  function formatTaskTime(value) {
    const match = /^(\d{1,2}):(\d{2})/.exec(value || "");
    if (!match) return "";
    const hours = Number(match[1]);
    const h12 = hours % 12 === 0 ? 12 : hours % 12;
    return `${h12}:${match[2]} ${hours >= 12 ? "PM" : "AM"}`;
  }

  function friendly(error) {
    if (error && error.friendly) return error.message;
    const message = (error && error.message) || "";
    if (/task_archived/.test(message)) {
      return "This task was removed from the schedule, so it can't be changed. Reload the page.";
    }
    if (/row-level security|permission denied/i.test(message)) {
      return "Only a parent can change this.";
    }
    return auth.friendlyError(error);
  }

  // RLS filters out a row this person can't change: no error, just no rows back. .select("id")
  // returns the rows written, so zero means nothing was saved or deleted.
  const NOT_WRITTEN = "It may have been changed or removed, or you may no longer have access. Reload the page and try again.";
  const NOT_SAVED = `This couldn't be saved. ${NOT_WRITTEN}`;
  const NOT_DELETED = `This couldn't be deleted. ${NOT_WRITTEN}`;

  // A write's { error }, or an Error with `message` when it touched no rows.
  function writeError(result, message) {
    if (result.error) return result.error;
    if (result.data && result.data.length) return null;
    return Object.assign(new Error(message), { friendly: true });
  }

  // ---------- Photos: Allow photos and Photo check-in (20261210000000_carenest_photo_settings.sql) ----------
  // Two switches that save as soon as they are flipped. Allow photos comes first: with it off,
  // sitters can't add photos at all, so Photo check-in has nothing to ask for and is disabled.
  // Turning Allow photos off turns both off; turning it back on leaves Photo check-in off until
  // the parent turns it on (owner's call).
  // save(values) resolves to the saved { momentPrompts, photosAllowed }.
  const PHOTO_SETTINGS_HTML = `
    <section class="card auth-card photo-settings" id="photo-settings" aria-labelledby="photo-settings-heading">
      <h2 class="panel-title" id="photo-settings-heading">Photos</h2>
      <label class="account-switch" for="setting-photos-allowed">
        <span class="account-switch-text">
          <span class="account-switch-title">Allow photos</span>
          <span class="signin-note" id="setting-photos-allowed-note">When this is off, no new photos can be added and sitters won't see the photo album. Photos already shared stay in your album.</span>
        </span>
        <input type="checkbox" role="switch" id="setting-photos-allowed" aria-describedby="setting-photos-allowed-note" />
      </label>
      <label class="account-switch" for="setting-moment-prompts">
        <span class="account-switch-text">
          <span class="account-switch-title">Photo check-in</span>
          <span class="signin-note" id="setting-moment-prompts-note">Once each shift, your sitter sees a friendly invitation to share a few photos of their day. There's no time limit, and they can always choose Not now.</span>
          <span class="signin-note" id="setting-moment-prompts-off" hidden>Turn on Allow photos to use this.</span>
        </span>
        <input type="checkbox" role="switch" id="setting-moment-prompts" aria-describedby="setting-moment-prompts-note setting-moment-prompts-off" />
      </label>
      <p class="profile-save-status" id="photo-settings-status" role="status" aria-live="polite"></p>
      <p class="form-error" id="photo-settings-error" role="alert" hidden></p>
    </section>`;

  const photoHelpers = window.CareNestPhotoSettings;
  const switchesFor = (values, saving) =>
    photoHelpers
      ? photoHelpers.photoSwitches(values, saving)
      : {
          photos: { checked: values.photosAllowed, disabled: false, busy: saving.has("photosAllowed") },
          moment: {
            checked: values.photosAllowed && values.momentPrompts,
            disabled: !values.photosAllowed,
            busy: saving.size > 0,
          },
        };
  const changeFor = (key, on) =>
    photoHelpers
      ? photoHelpers.photoSettingsChange(key, on)
      : key === "photosAllowed" ? { photosAllowed: on, momentPrompts: false } : { [key]: on };

  function mountPhotoSettings(container, initial, save) {
    container.insertAdjacentHTML("beforeend", PHOTO_SETTINGS_HTML);
    const photos = document.getElementById("setting-photos-allowed");
    const prompts = document.getElementById("setting-moment-prompts");
    const promptsOff = document.getElementById("setting-moment-prompts-off");
    const status = document.getElementById("photo-settings-status");
    const errorEl = document.getElementById("photo-settings-error");
    let current = initial; // what the switches show (a change on its way included)
    let confirmed = initial; // the last values the database returned
    const saving = new Set(); // keys whose save is on its way
    let queue = Promise.resolve(); // saves run one after another, so the last one wins

    // Sets one switch, touching only what differs, so a switch nobody flipped never repaints.
    function setSwitch(input, s) {
      if (input.checked !== s.checked) input.checked = s.checked;
      const disabled = s.disabled || s.busy;
      if (input.disabled !== disabled) input.disabled = disabled;
      if (s.busy) input.setAttribute("aria-busy", "true");
      else input.removeAttribute("aria-busy");
    }

    function render(values) {
      current = values;
      // Allow photos off: Photo check-in slides to off and greys out (also shown that way for an
      // older row that still has moment_prompts on). checked is set before disabled in the same
      // frame, so the knob uses the switch's normal slide. A switch that is saving is busy: it
      // can't be flipped again yet but keeps its look (css: only disabled, not busy, greys out).
      const s = switchesFor(values, saving);
      setSwitch(photos, s.photos);
      setSwitch(prompts, s.moment);
      promptsOff.hidden = s.photos.checked;
    }

    function said(key, on) {
      if (key === "photosAllowed") return on ? "Photos are allowed." : "Photos are turned off for this family.";
      return on ? "Photo check-in is on." : "Photo check-in is off.";
    }

    function bind(input, key) {
      input.addEventListener("change", () => {
        const on = input.checked;
        // Flipping Allow photos also saves Photo check-in off, in the same update.
        const change = changeFor(key, on);
        errorEl.hidden = true;
        status.textContent = "Saving…";
        saving.add(key);
        render(Object.assign({}, current, change));
        queue = queue.then(async () => {
          try {
            const saved = await save(change);
            confirmed = saved;
            saving.delete(key);
            // Another flip still saving keeps its own change on screen until it is saved too.
            render(saving.size ? Object.assign({}, saved, current) : saved);
            if (!saving.size) status.textContent = said(key, saved[key]);
          } catch (error) {
            saving.delete(key);
            // Put the switches back as the database last had them.
            render(saving.size ? current : confirmed);
            status.textContent = "";
            errorEl.textContent = friendly(error);
            errorEl.hidden = false;
          }
          // The switch was disabled while it saved, which drops focus: give it back.
          if (!input.disabled && (!document.activeElement || document.activeElement === document.body)) input.focus();
        });
      });
    }

    bind(photos, "photosAllowed");
    bind(prompts, "momentPrompts");
    render(initial);
    return {
      render: (values) => {
        if (saving.size) return;
        confirmed = values;
        render(values);
      },
    };
  }

  auth.whenReady((ctx) => {
    const main = document.querySelector(".manage-main");
    if (!ctx || ctx.demo) {
      if (ctx && ctx.demo) {
        if (window.CareNestUI) window.CareNestUI.renderParentNav("profile");
      }
      main.innerHTML = `
        <header class="detail-nav top-nav"><a class="back-btn" href="profile.html" aria-label="Back to your profile"><img src="assets/top-nav-back.svg" alt="" width="28" height="28" /></a><h1 id="manage-title">Family info</h1></header>
        <section class="card auth-card">
          <h2 class="panel-title">Sign in to edit family information</h2>
          <p class="signin-note">The local demo shows sample family information. Sign in as a parent to edit your family’s schedule, care details, and contacts.</p>
          <a class="primary-btn" href="signin.html">Sign in</a>
        </section>`;
      // The demo parent can try the photo switches; the demo sitter's pages follow them.
      const store = window.CareNestStore;
      if (ctx && ctx.demo && store && store.getPhotoSettings) {
        mountPhotoSettings(main, store.getPhotoSettings(), async (values) => store.setPhotoSettings(values));
      }
      return;
    }
    if (window.CareNestUI) window.CareNestUI.renderParentNav("profile");
    auth.mountChrome(ctx);

    const client = ctx.client;
    const householdId = ctx.household.id;
    const state = { plan: null, tasks: [], care: {}, contacts: [], children: [], careChildId: null, dayNotes: [], dayNotesError: null };
    CATEGORIES.forEach((c) => (state.care[c.key] = []));

    const sectionsEl = document.getElementById("manage-sections");
    const loadingEl = document.getElementById("manage-loading");
    const loadErrorEl = document.getElementById("manage-load-error");
    const pageError = document.getElementById("manage-error");

    function show(el, text) {
      el.textContent = text;
      el.hidden = !text;
    }

    function announce(text) {
      const status = document.getElementById("app-status");
      if (status) status.textContent = text;
    }

    // Photos card, after Family details. Parents only: the database refuses anyone else (RLS).
    const photoSettingsOf = (row) =>
      window.CareNestPhotoSettings
        ? window.CareNestPhotoSettings.fromRow(row)
        : { momentPrompts: row.moment_prompts !== false, photosAllowed: row.photos_allowed !== false };
    const photoSlot = document.createElement("div");
    photoSlot.className = "photo-settings-slot";
    const familySection = document.getElementById("family-form").closest("section");
    familySection.insertAdjacentElement("afterend", photoSlot);
    const COLUMNS = { momentPrompts: "moment_prompts", photosAllowed: "photos_allowed" };
    const photoSettingsCard = mountPhotoSettings(photoSlot, photoSettingsOf(ctx.household), async (values) => {
      const update = {};
      Object.keys(values).forEach((key) => (update[COLUMNS[key]] = values[key]));
      const result = await client
        .from("households")
        .update(update)
        .eq("id", householdId)
        .select("moment_prompts, photos_allowed");
      const error = writeError(result, NOT_SAVED);
      if (error) throw error;
      Object.assign(ctx.household, result.data[0]);
      return photoSettingsOf(result.data[0]);
    });

    // ---------- care sections markup ----------

    document.getElementById("care-sections").innerHTML = CATEGORIES.map(
      (c) => `<section class="card auth-card manage-care" aria-labelledby="care-${c.key}-heading">
        <h2 class="panel-title" id="care-${c.key}-heading">${esc(c.title)}${c.perChild ? ' <span class="manage-for-child" data-care-child-name></span>' : ""}</h2>
        ${c.hint ? `<p class="signin-note">${esc(c.hint)}</p>` : ""}
        <ul class="people-list" id="list-care-${c.key}"></ul>
        <button type="button" class="primary-btn" data-add="care-${c.key}">Add ${esc(c.noun)}</button>
      </section>`
    ).join("");

    const childName = (child) => (child && child.name.trim()) || "Unnamed child";
    const careChild = () => state.children.find((c) => c.id === state.careChildId) || null;

    // ---------- lists ----------

    // Each list knows its table, rows, fields, and how to describe a row.
    function listConfig(key) {
      if (key === "tasks") {
        return {
          table: "tasks",
          noun: "task",
          rows: state.tasks,
          fields: TASK_FIELDS,
          summary: (r) => [formatTaskTime(r.time_of_day), r.title].filter(Boolean).join(" · "),
          sub: (r) => r.location || r.detail || "",
        };
      }
      if (key === "day-notes") {
        return {
          table: "day_notes",
          noun: "note",
          rows: state.dayNotes,
          fields: DAY_NOTE_FIELDS,
          reorder: false,
          empty: state.dayNotesError || "No notes for this day.",
          summary: (r) => r.title,
          sub: (r) =>
            [
              (DAY_NOTE_CATEGORIES.find((c) => c.value === r.category) || {}).label,
              Date.parse(r.updated_at) > Date.parse(r.created_at) ? `Updated ${clockLabel(r.updated_at)}` : "",
              r.detail,
            ]
              .filter(Boolean)
              .join(" · "),
        };
      }
      if (key === "children") {
        return {
          table: "children",
          noun: "child",
          rows: state.children,
          fields: CHILD_FIELDS,
          empty: "No children added yet.",
          summary: (r) => childName(r),
          sub: (r) => [r.age_label, r.stage_label, r.pinned_note].filter(Boolean).join(" · "),
        };
      }
      if (key === "contacts") {
        return {
          table: "contacts",
          noun: "contact",
          rows: state.contacts,
          fields: CONTACT_FIELDS,
          summary: (r) => r.name,
          sub: (r) => [r.role, r.phone].filter(Boolean).join(" · "),
        };
      }
      const category = CATEGORIES.find((c) => `care-${c.key}` === key);
      return {
        table: "care_items",
        category: category.key,
        noun: category.noun,
        // Per-child categories list (and add to) the child picked above them.
        childId: category.perChild ? state.careChildId : null,
        rows: category.perChild ? state.care[category.key].filter((item) => item.child_id === state.careChildId) : state.care[category.key],
        fields: category.key === "food" ? FOOD_FIELDS : CARE_FIELDS,
        summary: (r) => r.title,
        sub: (r) => [r.severity, r.detail].filter(Boolean).join(" · "),
      };
    }

    function renderList(key) {
      const config = listConfig(key);
      const list = document.getElementById(`list-${key}`);
      const rows = config.rows;
      if (!rows.length) {
        list.innerHTML = `<li class="people-row"><p class="people-sub">${esc(config.empty || "No information provided")}</p></li>`;
        return;
      }
      list.innerHTML = rows
        .map((row, index) => {
          const name = config.summary(row);
          const sub = config.sub(row);
          return `<li class="people-row manage-row">
            <div class="people-meta">
              <p class="people-name">${esc(name)}</p>
              ${sub ? `<p class="people-sub manage-sub">${esc(sub)}</p>` : ""}
            </div>
            <div class="manage-actions">
              ${config.reorder === false ? "" : `<button type="button" class="photo-source-btn manage-icon-btn" data-move="-1" data-list="${key}" data-id="${esc(row.id)}" aria-label="Move ${esc(name)} up"${index === 0 ? " disabled" : ""}>↑</button>
              <button type="button" class="photo-source-btn manage-icon-btn" data-move="1" data-list="${key}" data-id="${esc(row.id)}" aria-label="Move ${esc(name)} down"${index === rows.length - 1 ? " disabled" : ""}>↓</button>`}
              <button type="button" class="photo-source-btn people-action" data-edit data-list="${key}" data-id="${esc(row.id)}" aria-label="Edit ${esc(name)}">Edit</button>
              ${key === "tasks"
                ? `<button type="button" class="danger-btn people-action" data-delete data-list="${key}" data-id="${esc(row.id)}" aria-label="Remove ${esc(name)} from schedule">Remove from schedule</button>`
                : `<button type="button" class="danger-btn people-action" data-delete data-list="${key}" data-id="${esc(row.id)}" aria-label="Delete ${esc(name)}">Delete</button>`}
            </div>
          </li>`;
        })
        .join("");
    }

    function allListKeys() {
      return ["day-notes", "children", "tasks", "contacts"].concat(CATEGORIES.map((c) => `care-${c.key}`));
    }

    // The child whose food, preferences, and instructions show: the one picked before, else the first.
    function renderChildPicker() {
      if (!state.children.some((c) => c.id === state.careChildId)) {
        state.careChildId = state.children.length ? state.children[0].id : null;
      }
      const select = document.getElementById("care-child");
      select.innerHTML = state.children.map((c) => `<option value="${esc(c.id)}"${c.id === state.careChildId ? " selected" : ""}>${esc(childName(c))}</option>`).join("");
      select.hidden = !state.children.length;
      document.getElementById("care-child-empty").hidden = Boolean(state.children.length);
      const label = state.careChildId ? `for ${childName(careChild()).split(/\s+/)[0]}` : "";
      document.querySelectorAll("[data-care-child-name]").forEach((el) => (el.textContent = label));
      CATEGORIES.filter((c) => c.perChild).forEach((c) => {
        document.querySelector(`[data-add="care-${c.key}"]`).disabled = !state.careChildId;
      });
    }

    // An address typed but not saved yet survives the reloads other edits trigger.
    let familyFormDirty = false;
    document.getElementById("family-form").addEventListener("input", () => (familyFormDirty = true));

    function renderFamilyForm() {
      if (familyFormDirty) return;
      document.getElementById("home-address").value = ctx.household.home_address || "";
      const primary = state.contacts.find((c) => c.is_primary);
      document.getElementById("primary-contact").innerHTML =
        '<option value="">None (a parent who shares their phone)</option>' +
        state.contacts
          .map((c) => `<option value="${esc(c.id)}"${primary && primary.id === c.id ? " selected" : ""}>${esc([c.name, c.role].filter(Boolean).join(" · "))}</option>`)
          .join("");
    }

    function renderAll() {
      document.getElementById("plan-hours").value = state.plan ? state.plan.schedule || "" : "";
      renderFamilyForm();
      renderChildPicker();
      allListKeys().forEach(renderList);
    }

    document.getElementById("care-child").addEventListener("change", (event) => {
      state.careChildId = event.target.value || null;
      renderChildPicker();
      CATEGORIES.filter((c) => c.perChild).forEach((c) => renderList(`care-${c.key}`));
    });

    // ---------- load ----------

    function sortTasks(tasks) {
      return tasks.slice().sort((a, b) => {
        if (a.position !== b.position) return a.position - b.position;
        const at = a.time_of_day || "99";
        const bt = b.time_of_day || "99";
        if (at !== bt) return at < bt ? -1 : 1;
        return String(a.created_at).localeCompare(String(b.created_at));
      });
    }

    // Day notes load on their own: a failure here (for example before the day_notes migration is
    // applied) shows in this list only and leaves the rest of the page editable.
    const dayNotesDateEl = document.getElementById("day-notes-date");
    dayNotesDateEl.value = localToday();

    // Only the latest request may fill the list: a slow answer for a date the parent has since
    // moved away from must never show under the newer date. Returns false for a stale answer.
    let dayNotesSeq = 0;
    async function loadDayNotes() {
      const seq = ++dayNotesSeq;
      const order = (r) => DAY_NOTE_CATEGORIES.findIndex((c) => c.value === r.category);
      const { data, error } = await client
        .from("day_notes")
        .select("id, category, title, detail, created_at, updated_at")
        .eq("household_id", householdId)
        .eq("note_date", dayNotesDateEl.value || localToday())
        .order("created_at", { ascending: true });
      if (seq !== dayNotesSeq) return false; // a newer load is on its way
      state.dayNotesError = error ? friendly(error) : null;
      state.dayNotes = error
        ? []
        : data.slice().sort((a, b) => order(a) - order(b) || String(a.created_at).localeCompare(String(b.created_at)));
      return true;
    }

    dayNotesDateEl.addEventListener("change", async () => {
      if (!dayNotesDateEl.value) dayNotesDateEl.value = localToday();
      if (await loadDayNotes()) renderList("day-notes");
    });

    async function load() {
      loadingEl.hidden = false;
      loadErrorEl.hidden = true;
      const [household, children, contacts, careItems, plans] = await Promise.all([
        client
          .from("households")
          .select("home_address, moment_prompts, photos_allowed")
          .eq("id", householdId)
          .single(),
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
          .order("position", { ascending: true })
          .order("created_at", { ascending: true }),
        client
          .from("plans")
          .select("id, title, schedule, tasks(id, title, time_of_day, detail, location, care_note, position, created_at, archived_at)")
          .eq("household_id", householdId)
          .order("position", { ascending: true })
          .order("created_at", { ascending: true })
          .limit(1),
        loadDayNotes(),
      ]);
      loadingEl.hidden = true;
      const error = household.error || children.error || contacts.error || careItems.error || plans.error;
      if (error) {
        document.getElementById("manage-load-error-text").textContent = friendly(error);
        loadErrorEl.hidden = false;
        sectionsEl.hidden = true;
        return;
      }
      Object.assign(ctx.household, household.data);
      photoSettingsCard.render(photoSettingsOf(ctx.household));
      state.children = children.data;
      state.contacts = contacts.data;
      CATEGORIES.forEach((c) => {
        state.care[c.key] = careItems.data.filter((item) => item.category === c.key);
      });
      state.plan = plans.data[0] || null;
      // Archived tasks are off the schedule and frozen (the database refuses edits); past
      // shifts keep them through their check snapshots.
      state.tasks = state.plan ? sortTasks((state.plan.tasks || []).filter((t) => !t.archived_at)) : [];
      sectionsEl.hidden = false;
      renderAll();
    }

    document.getElementById("manage-retry").addEventListener("click", load);

    // The household has one plan. Create it the first time a parent edits the schedule.
    async function ensurePlan() {
      if (state.plan) return state.plan;
      const { data, error } = await client
        .from("plans")
        .insert({ household_id: householdId, title: "Daily schedule" })
        .select("id, title, schedule")
        .single();
      if (error) throw error;
      state.plan = Object.assign(data, { tasks: [] });
      return state.plan;
    }

    // ---------- child and plan forms ----------

    function bindSimpleForm(formId, save) {
      const form = document.getElementById(formId);
      const errorEl = form.querySelector("[data-form-error]");
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        show(errorEl, "");
        const button = form.querySelector("button[type=submit]");
        button.disabled = true;
        try {
          await save(form);
        } catch (error) {
          show(errorEl, friendly(error));
        } finally {
          button.disabled = false;
        }
      });
    }

    bindSimpleForm("family-form", async (form) => {
      const address = form.home_address.value.trim();
      if ((ctx.household.home_address || "") !== address) {
        // Not null in the database: no address is ''.
        const error = writeError(
          await client.from("households").update({ home_address: address }).eq("id", householdId).select("id"),
          NOT_SAVED
        );
        if (error) throw error;
        ctx.household.home_address = address;
      }
      // One primary contact per family (an exclusion constraint): clear the old one, then set the new.
      const chosen = form.primary_contact.value || null;
      const current = state.contacts.find((c) => c.is_primary);
      if ((current ? current.id : null) !== chosen) {
        try {
          if (current) {
            const error = writeError(await client.from("contacts").update({ is_primary: false }).eq("id", current.id).select("id"), NOT_SAVED);
            if (error) throw error;
          }
          if (chosen) {
            const error = writeError(await client.from("contacts").update({ is_primary: true }).eq("id", chosen).select("id"), NOT_SAVED);
            if (error) throw error;
          }
        } finally {
          // Success or not, show what the database now holds (a failed second step leaves none).
          familyFormDirty = false;
          await load();
        }
      }
      familyFormDirty = false;
      announce("Family details saved.");
    });

    bindSimpleForm("plan-form", async (form) => {
      const plan = await ensurePlan();
      const schedule = form.schedule.value.trim();
      const error = writeError(await client.from("plans").update({ schedule }).eq("id", plan.id).select("id"), NOT_SAVED);
      if (error) throw error;
      plan.schedule = schedule;
      announce("Shift hours saved.");
    });

    // ---------- edit dialog ----------

    const dialog = document.getElementById("edit-dialog");
    const editForm = document.getElementById("edit-form");
    const editFields = document.getElementById("edit-fields");
    const editError = document.getElementById("edit-error");
    let editing = null; // { key, row|null, opener }

    function fieldHtml(field, value) {
      const id = `edit-${field.name}`;
      const label = `<label class="field-label" for="${id}">${esc(field.label)}${field.optional ? ' <span class="field-optional">Optional</span>' : ""}</label>`;
      const required = field.required ? " required" : "";
      const max = field.max ? ` maxlength="${field.max}"` : "";
      let control;
      if (field.type === "textarea") {
        control = `<textarea class="text-input manage-textarea" id="${id}" name="${field.name}" rows="3"${max}${required}>${esc(value || "")}</textarea>`;
      } else if (field.type === "select") {
        const options = field.options.map((o) => (typeof o === "string" ? { value: o, label: o } : o));
        control = `<select class="text-input" id="${id}" name="${field.name}"${required}>
          ${field.required ? "" : '<option value="">None</option>'}
          ${options.map((o) => `<option value="${esc(o.value)}"${o.value === value ? " selected" : ""}>${esc(o.label)}</option>`).join("")}
        </select>`;
      } else {
        const v = field.type === "time" ? (value || "").slice(0, 5) : value || "";
        const list = field.list ? ` list="${field.list}"` : "";
        const placeholder = field.placeholder ? ` placeholder="${esc(field.placeholder)}"` : "";
        control = `<input class="text-input" id="${id}" name="${field.name}" type="${field.type}" value="${esc(v)}" autocomplete="off"${max}${required}${list}${placeholder} />`;
      }
      return `<div class="manage-field child-form-field">${label}${control}</div>`;
    }

    function openEditor(key, row, opener) {
      const config = listConfig(key);
      editing = { key, row, opener };
      document.getElementById("edit-dialog-title").textContent = `${row ? "Edit" : "Add"} ${config.noun}`;
      editFields.innerHTML = config.fields.map((f) => fieldHtml(f, row ? row[f.name] : "")).join("");
      show(editError, "");
      dialog.showModal();
      const first = editFields.querySelector("input, textarea, select");
      if (first) first.focus();
    }

    function closeEditor() {
      dialog.close();
    }

    dialog.addEventListener("close", () => {
      const opener = editing && editing.opener;
      editing = null;
      if (opener && opener.isConnected) opener.focus();
    });
    document.getElementById("edit-cancel").addEventListener("click", closeEditor);

    editForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!editing) return;
      const config = listConfig(editing.key);
      const values = {};
      for (const field of config.fields) {
        const raw = editForm.elements[field.name].value;
        const value = field.type === "time" || field.type === "select" ? raw : raw.trim();
        if (field.required && !value) {
          show(editError, `Please enter a ${field.label.toLowerCase()}.`);
          editForm.elements[field.name].focus();
          return;
        }
        values[field.name] = (field.type === "time" || field.type === "select") && !value ? null : value;
      }
      const save = document.getElementById("edit-save");
      save.disabled = true;
      show(editError, "");
      try {
        if (editing.row) {
          const error = writeError(
            await client.from(config.table).update(values).eq("id", editing.row.id).select("id"),
            NOT_SAVED
          );
          if (error) throw error;
        } else {
          const insert = Object.assign({}, values);
          if (config.reorder !== false) {
            insert.position = config.rows.reduce((max, r) => Math.max(max, r.position), -1) + 1;
          }
          if (config.table === "tasks") insert.plan_id = (await ensurePlan()).id;
          else insert.household_id = householdId;
          if (config.table === "day_notes") insert.note_date = dayNotesDateEl.value || localToday();
          if (config.category) insert.category = config.category;
          if (config.childId) insert.child_id = config.childId;
          const { error } = await client.from(config.table).insert(insert);
          if (error) throw error;
        }
        const noun = config.noun;
        closeEditor();
        announce(`${noun.charAt(0).toUpperCase()}${noun.slice(1)} saved.`);
        await load();
      } catch (error) {
        show(editError, friendly(error));
      } finally {
        save.disabled = false;
      }
    });

    // ---------- list actions ----------

    sectionsEl.addEventListener("click", async (event) => {
      const add = event.target.closest("[data-add]");
      if (add) {
        openEditor(add.dataset.add, null, add);
        return;
      }
      const button = event.target.closest("[data-list]");
      if (!button) return;
      const key = button.dataset.list;
      const config = listConfig(key);
      const row = config.rows.find((r) => r.id === button.dataset.id);
      if (!row) return;
      show(pageError, "");

      if (button.hasAttribute("data-edit")) {
        openEditor(key, row, button);
      } else if (button.hasAttribute("data-delete")) {
        const name = config.summary(row);
        if (config.table === "tasks") {
          // Archive, never delete: past shifts keep the task and what was checked. The database
          // stamps archived_at itself; any non-null value asks for it.
          const ok = await auth.confirmDialog({
            title: `Remove ${name} from the schedule?`,
            body: "Your sitter won't see it on new shifts and it can't be edited anymore. Past shifts keep it, including whether it was checked off. To bring it back, add it again as a new task.",
            confirmLabel: "Remove from schedule",
            danger: true,
          });
          if (!ok) return;
          const error = writeError(
            await client.from("tasks").update({ archived_at: new Date().toISOString() }).eq("id", row.id).select("id"),
            NOT_DELETED
          );
          if (error) show(pageError, friendly(error));
          else announce(`${name} removed from the schedule.`);
          await load();
          return;
        }
        const ok = await auth.confirmDialog(
          config.table === "children"
            ? childDeleteConfirm(row)
            : {
                title: `Delete ${name}?`,
                body: `Your sitter will no longer see this ${config.noun}. This cannot be undone.`,
                confirmLabel: "Delete",
                danger: true,
              }
        );
        if (!ok) return;
        const error = writeError(await client.from(config.table).delete().eq("id", row.id).select("id"), NOT_DELETED);
        if (error) show(pageError, friendly(error));
        else announce(`${name} deleted.`);
        await load();
      } else if (button.dataset.move) {
        await move(config, row, Number(button.dataset.move));
      }
    });

    // Deleting a child deletes their own care info with them (the database cascades), so the
    // confirmation says exactly what goes.
    function childDeleteConfirm(child) {
      const name = childName(child);
      const first = name.split(/\s+/)[0];
      const words = { food: ["food or allergy entry", "food and allergy entries"], preferences: ["preference", "preferences"], instructions: ["instruction", "instructions"] };
      const parts = Object.keys(words)
        .map((key) => [key, state.care[key].filter((item) => item.child_id === child.id).length])
        .filter(([, n]) => n)
        .map(([key, n]) => `${n} ${words[key][n === 1 ? 0 : 1]}`);
      const list = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : parts[0];
      const lost = parts.length ? `This also deletes ${first}'s ${list}.` : `Nothing else is saved for ${first} yet.`;
      return {
        title: `Delete ${name}?`,
        body: `${lost} Your sitter will no longer see any of it. This cannot be undone.`,
        confirmLabel: "Delete child",
        danger: true,
      };
    }

    // Moves a row one place and renumbers the list's positions 0..n-1 (only changed rows are
    // written).
    async function move(config, row, delta) {
      const rows = config.rows.slice();
      const from = rows.indexOf(row);
      const to = from + delta;
      if (to < 0 || to >= rows.length) return;
      rows.splice(to, 0, rows.splice(from, 1)[0]);
      const changes = rows
        .map((r, index) => ({ id: r.id, position: index, changed: r.position !== index }))
        .filter((c) => c.changed);
      const results = await Promise.all(
        changes.map((c) => client.from(config.table).update({ position: c.position }).eq("id", c.id).select("id"))
      );
      const failed = results.map((r) => writeError(r, NOT_SAVED)).find(Boolean);
      if (failed) show(pageError, friendly(failed));
      else announce(`${config.summary(row)} moved ${delta < 0 ? "up" : "down"}.`);
      await load();
    }

    load();
  });
})();
