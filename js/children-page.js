// children.html: every family's children (SI-46, Figma 210:155), one child's care info (SI-47),
// and the empty states (SI-48, SI-49).
//
//   children.html            one card per family the signed-in person belongs to: the family the
//                            family bar has picked (js/active-family.js) first, then the others by
//                            their next sit. Only that first family is live and editable; the
//                            others are read once, read only (CareNestFamily.loadSummary).
//   children.html?child=ID   one child of the family the bar has picked (a child of another
//                            family is linked with &family=ID, which switches to that family) (Figma 2117:1549): their food and allergies (one row each,
//                            details folded), preferences, the family-wide contacts, and Good to
//                            Know tiles for where things are and instructions
//
// Everyone in the family space sees the same information. Parents also get Add, Edit, and Delete,
// which write through RLS (or, in the demo, to this tab: js/data.js). Data comes from
// window.CareNestData (js/family-data.js signed in, js/data.js in the demo); helpers from
// js/children.js.
(function () {
  const auth = window.CareNestAuth;
  const ui = window.CareNestUI;
  const kids = window.CareNestChildren;
  const root = document.getElementById("children-content");
  if (!auth || !ui || !kids || !root) return;

  const esc = auth.escapeHtml;
  const demo = window.CareNestDemo;
  const ready = (window.CareNestFamily || auth).ready;
  const NO_INFO = "No information provided";

  const SECTIONS = [
    { key: "food", title: "Food & Allergies", icon: "assets/grocery.svg", noun: "food or allergy" },
    { key: "preferences", title: "Preferences", icon: "assets/favorite.svg", noun: "preference" },
    { key: "instructions", title: "Instructions", icon: "assets/assignment.svg", noun: "instruction" },
  ];
  const SEVERITIES = ["Mild", "Moderate", "Severe"];

  let ctx = null;
  // Allergy rows the reader has unfolded, by item id, so a live re-render keeps them open.
  const openAllergies = new Set();

  ready.then((context) => {
    ctx = context;
    if (ctx && ctx.role === "parent") ui.renderParentNav("children");
    else ui.renderSitterNav("children");
    render();
    // A parent's edit on another device, or a switch of child in this tab.
    if (window.CareNestFamily && window.CareNestFamily.subscribe) window.CareNestFamily.subscribe(render);
    window.addEventListener("popstate", render);
    initSitTagClock();
  });

  // The next-sit tag follows the clock (SI-80): "Now until 1:00 AM" gives way to the next sit once
  // last night's session ends, and "Tomorrow" becomes "Today" at midnight. Checked each minute and
  // on return to the tab, and redrawn only when the tag would change, as js/app.js's What's next.
  function initSitTagClock() {
    const recheck = () => {
      if (switching || !ctx || !ctx.household) return;
      root.querySelectorAll(".family-card[data-household]").forEach((card) => {
        const tag = card.querySelector(".household-pin .sit-tag");
        const family = familyFor(card.dataset.household);
        if (!tag || !family) return;
        // Compared as parsed, so escaping differences never count as a change.
        const next = document.createElement("template");
        next.innerHTML = sitTagHtml(family.appointments);
        const fresh = next.content.firstElementChild;
        if (fresh && !fresh.isEqualNode(tag)) tag.replaceWith(fresh);
      });
    };
    const untilNextMinute = () => 60000 - (Date.now() % 60000) + 50;
    const tick = () => { recheck(); setTimeout(tick, untilNextMinute()); };
    setTimeout(tick, untilNextMinute());
    document.addEventListener("visibilitychange", () => { if (!document.hidden) recheck(); });
  }

  const data = () => window.CareNestData;
  const isParent = () => Boolean(ctx && ctx.role === "parent");
  // Parents can edit when there is somewhere to save to: the database, or the demo tab.
  const editable = () => Boolean(isParent() && (ctx.demo ? demo : ctx.client && ctx.household));
  const client = () => (ctx.demo ? demo.client : ctx.client);

  // Links keep the page's other parameters (?as=parent, ?demo=1).
  // familyId: a child of another of the caller's families (see openOtherFamily).
  function hrefFor(childId, familyId) {
    const url = new URL(window.location.href);
    if (childId) url.searchParams.set("child", childId);
    else url.searchParams.delete("child");
    if (childId && familyId) url.searchParams.set("family", familyId);
    else url.searchParams.delete("family");
    return `${url.pathname.split("/").pop()}${url.search}`;
  }

  function infoHref(category) {
    const asParent = new URLSearchParams(window.location.search).get("as") === "parent";
    return `info.html?category=${category}${asParent ? "&as=parent" : ""}`;
  }

  // Initials, with the child's photo laid over them once it loads (js/child-photo.js).
  function avatar(name, size, child) {
    return `<span class="child-avatar child-avatar--${size}"${window.CareNestChildPhoto.attr(child)} aria-hidden="true">${esc(kids.initials(name))}</span>`;
  }

  // Material icons (assets/icon-*.svg), decorative: the text beside each says what it means.
  function icon(name, size) {
    return `<img class="cn-icon" src="assets/icon-${name}.svg" alt="" width="${size}" height="${size}" />`;
  }

  // Stored family names may already end in "family" (the demo's is "Thomas family").
  function listFamilyTitle(name) {
    return `The ${kids.familyBase(name)} Family`;
  }

  function detailFamilyTitle(name) {
    return `${kids.familyBase(name)} Family`;
  }

  function details(child) {
    const parts = kids.displayParts(child);
    return parts.length ? `<p class="child-details">${parts.map(esc).join('<span class="child-dot" aria-hidden="true"></span>')}</p>` : "";
  }

  function render() {
    // A live update arriving mid-switch must not bring the previous family's children back.
    if (switching) return;
    if (!ctx || !ctx.household) {
      // Already showing it: keep the node so the chick isn't recreated on every update.
      const shown = root.querySelector(".children-empty");
      if (!(window.CareNestEmptyState && window.CareNestEmptyState.isShowing(shown, "no-family"))) {
        root.innerHTML = noFamilyHtml();
      }
      return;
    }
    const params = new URLSearchParams(window.location.search);
    const id = params.get("child");
    if (!id) {
      loadOtherFamilies();
      root.innerHTML = listHtml();
      document.title = "CareNest · Children";
      // A child's Good to Know "View all" (parents) lands on #family-wide-title, which exists only
      // once the list is drawn, so the browser's own jump on load misses it. Once per visit: the
      // other families' cards arriving later redraw the list but must not move the reader.
      if (!jumped) {
        jumped = true;
        const target = window.location.hash && document.getElementById(window.location.hash.slice(1));
        if (target) target.scrollIntoView();
      }
      return;
    }
    if (openOtherFamily(params.get("family"))) return;
    const child = kids.findChild(data(), id);
    root.innerHTML = child ? detailHtml(child) : goneHtml();
    document.title = `CareNest · ${child ? kids.displayName(child) : "Children"}`;
    window.scrollTo(0, 0);
  }

  // ---------------------------------------------------------------- empty states

  // SI-48. A signed-in account with no family space normally lands on onboarding or an invite
  // first; this is what the tab shows if it gets here anyway.
  function noFamilyHtml() {
    return `<header class="children-header"><h1>Children</h1></header>
      <section class="children-empty" aria-live="polite" data-empty-key="no-family">
        <img class="empty-mascot" src="assets/mascot-chick.png" alt="" aria-hidden="true" width="64" height="64">
        <h2>No Families Added Yet</h2>
        <p>Get an invitation from your client</p>
      </section>`;
  }

  function goneHtml() {
    return `<header class="children-header"><h1>Children</h1></header>
      <section class="children-empty">
        <h2>This child isn’t in this family space</h2>
        <p>They may have been removed, or the family bar is showing a different family.</p>
        <a class="primary-btn children-empty-action" href="${esc(hrefFor(null))}" data-route>Back to children</a>
      </section>`;
  }

  // ---------------------------------------------------------------- list (SI-46)

  // "Next Sit" tag (Figma 210:155): Teal when the sit is under way, today, or tomorrow
  // (js/children.js nextSit), grey when it is further out, and "No Scheduled Sits" with none.
  function sitTagHtml(appointments) {
    const sit = kids.nextSit(appointments || []);
    return sit
      ? `<p class="sit-tag${sit.soon ? " sit-tag--soon" : ""}">Next Sit: ${esc(sit.text)}</p>`
      : '<p class="sit-tag">No Scheduled Sits</p>';
  }

  // ---------------------------------------------------------------- every family (210:155)
  //
  // One card per family the caller belongs to. The family the family bar has picked is the
  // app's current family: its card comes first, live (js/family-data.js), and editable by its
  // parents. Each other family is read once for its card, in parallel; one that fails shows its
  // own error and Try again, never blanks the page. A sitter's Care Log and every other tab stay on
  // the current family; opening a child of another family switches to it.

  // household id -> { status: "loading" | "ready" | "error", family }
  const others = new Map();
  let jumped = false;

  function otherMemberships() {
    const list = (ctx && ctx.memberships) || [];
    return ctx && ctx.household ? list.filter((m) => m.household_id !== ctx.household.id) : [];
  }

  function loadOtherFamilies() {
    otherMemberships().forEach((m) => {
      if (!others.has(m.household_id)) loadOtherFamily(m.household_id);
    });
  }

  function loadOtherFamily(householdId) {
    if (ctx.demo) {
      const family = demo && demo.familyData ? demo.familyData(householdId) : null;
      others.set(householdId, family ? { status: "ready", family } : { status: "error" });
      return;
    }
    others.set(householdId, { status: "loading" });
    const loader = window.CareNestFamily && window.CareNestFamily.loadSummary;
    const settle = (entry) => {
      others.set(householdId, entry);
      if (!new URLSearchParams(window.location.search).get("child")) render();
    };
    if (!loader) {
      settle({ status: "error" });
      return;
    }
    loader(ctx, householdId).then(
      (family) => settle({ status: "ready", family }),
      (error) => {
        console.warn("CareNest: could not load a family's card", error);
        settle({ status: "error" });
      }
    );
  }

  // The data a card shows, for the current family or a loaded other one; null while loading.
  function familyFor(householdId) {
    if (ctx && ctx.household && householdId === ctx.household.id) return data();
    const entry = others.get(householdId);
    return entry && entry.status === "ready" ? entry.family : null;
  }

  function membershipName(membership) {
    return (membership && membership.households && membership.households.name) || "";
  }

  function listHtml() {
    const current = data();
    const currentId = ctx.household.id;
    const cards = [
      {
        id: currentId,
        name: current.familyName || (ctx.household && ctx.household.name) || "",
        appointments: current.appointments,
        role: ctx.role,
        current: true,
      },
    ].concat(
      otherMemberships().map((m) => {
        const family = familyFor(m.household_id);
        return {
          id: m.household_id,
          name: (family && family.familyName) || membershipName(m),
          appointments: family ? family.appointments : [],
          role: m.role,
          current: false,
        };
      })
    );
    const ordered = kids.orderFamilies(cards, currentId);
    return `<header class="children-header"><h1>Children</h1></header>
      ${editable() ? familyInfoLinkHtml() : ""}
      ${ordered
        .map((card, index) => {
          const html = familyCardHtml(card, index);
          return card.current && editable() ? html + familyWideHtml(current) : html;
        })
        .join("")}`;
  }

  // SI-84: Family info (manage.html) is not a tab, so a parent of the current family gets it as the
  // first thing on the Children list. Sitters never see it (editable() is parents only).
  function familyInfoLinkHtml() {
    return `<a class="profile-settings-row children-family-info" href="manage.html">
        <span class="profile-settings-icon" aria-hidden="true"><img src="assets/icon-family-info.svg" alt=""></span>
        <span class="profile-settings-text"><span class="profile-settings-title">Family info</span><span class="profile-settings-sub">Address, contacts, tasks and care details</span></span>
        <img class="profile-settings-chevron" src="assets/icon-chevron-right.svg" alt="" aria-hidden="true">
      </a>`;
  }

  // One family's card. Only the current family's has a parent's controls.
  function familyCardHtml(card, index) {
    const family = familyFor(card.id);
    const titleId = `family-card-name-${index}`;
    const title = card.name ? listFamilyTitle(card.name) : "Your family";
    const parentHere = card.role === "parent";
    const label = card.current ? (parentHere ? "Your household" : "Current household") : parentHere ? "Your household" : "Another family you sit for";
    const entry = card.current ? null : others.get(card.id);
    const pin = (tag) => `<div class="household-pin" data-household="${esc(card.id)}">
        <div class="household-pin-text">
          <p class="household-pin-label visually-hidden">${label}</p>
          <h2 id="${titleId}">${esc(title)}</h2>
          ${tag}
        </div>
      </div>`;
    const open = (extra) => `<section class="family-card${card.current ? " family-card--current" : ""}" aria-labelledby="${titleId}" data-household="${esc(card.id)}"${extra || ""}>`;
    if (!family) {
      if (entry && entry.status === "error") {
        return `${open()}
            ${pin('<p class="sit-tag">Not loaded</p>')}
            <div class="family-card-status" role="alert">
              <p class="family-details-empty">${esc(title)} couldn’t be loaded. Check your connection and try again.</p>
              <button type="button" class="child-text-btn" data-retry-family="${esc(card.id)}">Try again<span class="visually-hidden"> loading ${esc(title)}</span></button>
            </div>
          </section>`;
      }
      return `${open(' aria-busy="true"')}
          ${pin('<p class="sit-tag">Loading…</p>')}
          <p class="family-details-empty">Loading ${esc(title)}’s children…</p>
        </section>`;
    }
    const children = family.children || [];
    const own = card.current && editable();
    const rows = children.map((child) => childRowHtml(child, card.current ? null : card.id)).join("");
    const empty = parentHere
      ? `<div class="children-none"><p>No children added yet.</p><p>Add each child so your sitter sees their own food, preferences, and instructions.</p></div>`
      : '<div class="children-none"><p>No children added yet.</p><p>The family hasn’t added their children.</p></div>';
    return `${open()}
        ${pin(sitTagHtml(family.appointments))}
        ${familyDetailsHtml(family, own)}
        <h3 class="children-count">Children (${children.length})</h3>
        ${children.length ? `<ul class="children-list">${rows}</ul>` : empty}
        ${own ? '<button type="button" class="primary-btn children-add" data-add-child>Add a child</button>' : ""}
      </section>`;
  }

  // A link to a child of another family carries &family=ID. Opening it makes that family the
  // current one (as the family bar does, js/auth.js switchFamily) and reloads, so the child's page,
  // Care Log, and every other tab show that family. Returns true while that switch is under way.
  function openOtherFamily(familyId) {
    if (!familyId || familyId === ctx.household.id) return false;
    const target = (ctx.memberships || []).find((m) => m.household_id === familyId);
    if (!target) return false;
    switching = target;
    root.innerHTML = `<header class="children-header"><h1>Children</h1></header>
      <p class="family-details-empty" aria-live="polite">Opening ${esc(listFamilyTitle(membershipName(target) || "Family"))}…</p>`;
    if (ctx.demo) {
      if (demo && demo.switchTo) demo.switchTo(familyId);
    } else if (window.CareNestFamilies && ctx.user) {
      window.CareNestFamilies.remember(ctx.user.id, familyId);
    }
    // Without &family, so a switch that could not be remembered never loops.
    window.location.replace(hrefFor(new URLSearchParams(window.location.search).get("child")));
    return true;
  }

  function familyName(membership) {
    const name = membershipName(membership);
    return name ? listFamilyTitle(name) : "Family space";
  }

  // While the family bar switches family: the new family's name, and no children until its data
  // loads, so a child from the previous family is never shown under the new family's name.
  function switchingHtml(membership) {
    return `<header class="children-header"><h1>Children</h1></header>
      <section class="family-card children-switching" aria-labelledby="family-card-name-0" aria-busy="true" aria-live="polite" data-household="${esc(membership.household_id)}">
        <div class="household-pin">
          <div class="household-pin-text">
            <p class="household-pin-label visually-hidden">${membership.role === "parent" ? "Your household" : "Current household"}</p>
            <h2 id="family-card-name-0">${esc(familyName(membership))}</h2>
            <p class="sit-tag">Loading…</p>
          </div>
        </div>
        <p class="family-details-empty">Loading ${esc(familyName(membership))}’s children…</p>
      </section>`;
  }

  let switching = null;

  // Same choice js/auth.js's switchFamily records, but stays on the Children list.
  function switchHousehold(householdId) {
    if (!ctx || !ctx.household || householdId === ctx.household.id || switching) return;
    const target = (ctx.memberships || []).find((m) => m.household_id === householdId);
    if (!target) return;
    switching = target;
    const select = document.getElementById("family-bar-select");
    if (select) {
      select.value = householdId;
      select.disabled = true;
    }
    root.innerHTML = switchingHtml(target);
    if (ctx.demo) {
      if (demo && demo.switchTo) demo.switchTo(householdId);
    } else if (window.CareNestFamilies && ctx.user) {
      window.CareNestFamilies.remember(ctx.user.id, householdId);
    }
    window.location.replace(hrefFor(null));
  }

  // The family bar (js/auth.js) sends every other page to that family's home; on the Children
  // page it switches in place instead, so the sitter keeps their place on this tab. Capture runs
  // before the bar's own listener.
  document.addEventListener(
    "change",
    (event) => {
      const select = event.target;
      if (!(select instanceof HTMLSelectElement) || select.id !== "family-bar-select") return;
      if (!ctx || !ctx.household) return;
      event.stopImmediatePropagation();
      switchHousehold(select.value);
    },
    true
  );

  // Parents only: the family-wide info, editable where it is listed (a child's Good to Know "View
  // all" links here). Sitters reach it through Good to Know (where things are), Home (emergency
  // steps), and each child's Contacts card.
  const FAMILY_WIDE = [
    { key: "where", title: "Where things are", noun: "item" },
    { key: "emergency", title: "Emergency steps", noun: "step" },
    { key: "contacts", title: "Contacts", noun: "contact" },
  ];

  function familyRows(family, key) {
    if (key === "contacts") return (family.contacts || []).map((c) => ({ id: c.id, title: c.name, detail: [c.role, c.phone].filter(Boolean).join(" · ") }));
    const source = key === "emergency" ? family.categories.emergency.steps : family.categories.where.items;
    return (source || []).map((item) => ({ id: item.id, title: item.title, detail: item.detail }));
  }

  function familyWideHtml(family) {
    return `<section class="family-wide" aria-labelledby="family-wide-title">
        <h2 class="child-section-title" id="family-wide-title">Shared by the whole family</h2>
        ${FAMILY_WIDE.map((section) => {
          const rows = familyRows(family, section.key);
          return `<section class="child-card-section" aria-labelledby="family-${section.key}">
            <div class="child-section-head">
              <h3 class="child-section-title" id="family-${section.key}">${section.title}</h3>
              <button type="button" class="child-text-btn child-add-item" data-add-family="${section.key}">Add</button>
            </div>
            ${rows.length
              ? `<ul class="child-notes">${rows
                  .map((row) => `<li class="child-note"><p class="child-note-title">${esc(row.title)}</p>${row.detail ? `<p class="child-note-detail">${esc(row.detail)}</p>` : ""}<button type="button" class="child-item-edit" data-edit-family="${section.key}" data-id="${esc(row.id)}" aria-label="Edit ${esc(row.title)}">Edit</button></li>`)
                  .join("")}</ul>`
              : `<p class="child-no-info">${NO_INFO}</p>`}
          </section>`;
        }).join("")}
      </section>`;
  }

  // Primary contact on the left; their phone and the home address on the right (Figma 210:155).
  // own: the current family, and the caller is its parent (the hint names where to add them).
  function familyDetailsHtml(family, own) {
    const primary = family.primaryContact;
    const address = family.homeAddress;
    if (!primary && !address) {
      return own && !ctx.demo
        ? '<p class="family-details-empty">No primary contact or home address yet. <a href="manage.html">Add them in Family info</a></p>'
        : "";
    }
    const person = primary
      ? `<div class="family-detail">
          ${ui.avatarHtml(primary.avatar, primary.name, "contact-avatar", 32)}
          <div><p class="family-detail-name">${esc(primary.name)}</p>${primary.role ? `<p class="family-detail-sub">${esc(primary.role)}</p>` : ""}</div>
        </div>`
      : "";
    const phone = primary && primary.phone
      ? `<p class="family-detail-line">${icon("call", 15)}${primary.phoneHref ? `<a href="${esc(primary.phoneHref)}">${esc(primary.phone)}</a>` : esc(primary.phone)}</p>`
      : "";
    const home = address
      ? `<p class="family-detail-line">${icon("home-pin", 18)}<span><span class="visually-hidden">Home address: </span>${esc(address)}</span></p>`
      : "";
    return `<div class="family-details">${person}${phone || home ? `<div class="family-detail family-detail--lines">${phone}${home}</div>` : ""}</div>`;
  }

  // familyId: set for a child of another family (a full page load that switches family).
  function childRowHtml(child, familyId) {
    const severe = kids.severeAllergies(child);
    const name = kids.displayName(child);
    return `<li class="child-card">
        <a class="child-row" href="${esc(hrefFor(child.id, familyId))}"${familyId ? "" : " data-route"}>
          ${avatar(name, "large", child)}
          <span class="child-row-text"><span class="child-name">${esc(name)}</span>${details(child)}</span>
          <span class="child-chevron" aria-hidden="true">${icon("chevron-right", 24)}</span>
        </a>
        ${severe.length ? `<p class="child-tag child-tag--severe">${icon("error", 20)}<span><strong>Severe Allergies:</strong> ${esc(severe.join(", "))}</span></p>` : ""}
        ${child.pinnedNote ? `<p class="child-tag">${icon("keep", 20)}<span><span class="visually-hidden">Note: </span>${esc(child.pinnedNote)}</span></p>` : ""}
      </li>`;
  }

  // ---------------------------------------------------------------- detail (SI-47, SI-49)

  function detailHtml(child) {
    const family = data();
    const name = kids.displayName(child);
    const can = editable();
    return `<header class="children-header children-header--detail">
        <a class="children-back" href="${esc(hrefFor(null))}" data-route aria-label="Back to all children"><img src="assets/back.svg" alt="" width="28" height="28" /></a>
        <p class="children-header-family">${esc(family.familyName ? detailFamilyTitle(family.familyName) : "Children")}</p>
      </header>
      <section class="child-hero" aria-labelledby="child-name">
        ${avatar(name, "large", child)}
        <div class="child-hero-text"><h1 id="child-name">${esc(name)}</h1>${details(child)}</div>
        ${can ? `<button type="button" class="child-text-btn child-edit" data-edit-child="${esc(child.id)}">Edit</button>` : ""}
      </section>
      ${child.pinnedNote ? `<p class="child-tag child-tag--pinned">${icon("keep", 20)}<span><span class="visually-hidden">Note: </span>${esc(child.pinnedNote)}</span></p>` : ""}
      ${sectionHtml(child, SECTIONS[0], can)}
      ${sectionHtml(child, SECTIONS[1], can)}
      ${contactsHtml(family)}
      ${knowHtml()}
      ${can ? manageInstructionsHtml(child) : ""}
      ${can ? `<button type="button" class="schedule-delete child-delete" data-delete-child="${esc(child.id)}">Delete ${esc(kids.firstName(child))}</button>` : ""}`;
  }

  // Good to Know (2117:1549): two tiles and "View all". Instructions live here now, not in their
  // own section. View all (parents): the shared info (where things are, emergency steps,
  // contacts) edited on the Children list. Sitters get no View all: Home no longer has a Good to
  // Know card, and this page already shows the rest (food and allergies, preferences).
  function knowHtml() {
    const viewAll = isParent()
      ? `<a class="child-view-all" href="${esc(`${hrefFor(null)}#family-wide-title`)}">View all<span class="visually-hidden"> care information</span></a>`
      : "";
    return `<section class="child-card-section child-card-section--compact child-know" aria-labelledby="child-know">
        <div class="child-section-head">
          <h2 class="child-section-title" id="child-know">Good to Know</h2>
          ${viewAll}
        </div>
        <div class="child-know-tiles">
          <a class="know-tile" href="${esc(infoHref("where"))}"><img src="assets/orders.svg" alt="" width="24" height="24" /><span>Where things are</span></a>
          <a class="know-tile" href="${esc(infoHref("instructions"))}"><img src="assets/assignment.svg" alt="" width="24" height="24" /><span>Instructions</span></a>
        </div>
      </section>`;
  }

  // Parents only. Instructions are no longer a section of the child's page (sitters open them
  // from Good to Know), so a parent adds and edits this child's here, by title.
  function manageInstructionsHtml(child) {
    const items = child.instructions || [];
    const first = kids.firstName(child);
    return `<section class="child-card-section child-manage" aria-labelledby="child-instructions">
        <div class="child-section-head">
          <h2 class="child-section-title" id="child-instructions"><img src="assets/assignment.svg" alt="" width="24" height="24" />${esc(first)}’s instructions</h2>
          <button type="button" class="child-text-btn child-add-item" data-add-item="instructions">Add</button>
        </div>
        <p class="child-manage-hint">Your sitter sees these under Good to Know, Instructions.</p>
        ${items.length
          ? `<ul class="child-manage-list">${items
              .map((item) => `<li class="child-manage-row"><span>${esc(item.title)}</span>${editButton("instructions", item.id, item.title)}</li>`)
              .join("")}</ul>`
          : `<p class="child-no-info">${NO_INFO}</p>`}
      </section>`;
  }

  function sectionHtml(child, section, can) {
    const items = child[section.key] || [];
    const body = items.length || (section.key === "food" && child.careNote)
      ? section.key === "food"
        ? foodHtml(child, can)
        : `<ul class="child-notes">${items.map((item) => noteHtml(item, section, can)).join("")}</ul>`
      : `<p class="child-no-info">${NO_INFO}</p>`;
    return `<section class="child-card-section" aria-labelledby="child-${section.key}">
        <div class="child-section-head">
          <h2 class="child-section-title" id="child-${section.key}"><img src="${section.icon}" alt="" width="24" height="24" />${section.title}</h2>
          ${can ? `<button type="button" class="child-text-btn child-add-item" data-add-item="${section.key}">Add</button>` : ""}
        </div>
        ${body}
      </section>`;
  }

  // One row per allergy (2117:1549, 2119:1572, 2119:1681): name, severity tag, and a "Show
  // details" button that unfolds the row. Folded by default (255:790). The button names its row
  // for screen readers and points at the details with aria-controls. A row with no details has no
  // button for a sitter; a parent's row always has one, since its Edit sits in the details.
  function allergyHtml(item, index, can) {
    const tag = kids.allergyTag(item.severity);
    const tagHtml = tag
      ? `<span class="allergy-tag allergy-tag--${tag.tone}">${tag.icon ? icon("error", 20) : ""}<span><span class="visually-hidden">Severity: </span>${esc(tag.label)}</span></span>`
      : "";
    const foldable = Boolean(item.description || can);
    const open = foldable && openAllergies.has(item.id);
    const detailsId = `allergy-${index}-details`;
    const toggle = foldable
      ? `<button type="button" class="allergy-toggle" data-allergy-toggle="${esc(item.id)}" aria-expanded="${open}" aria-controls="${detailsId}">${toggleLabel(open)}<span class="visually-hidden"> for ${esc(item.name)}</span></button>`
      : "";
    const details = foldable
      ? `<div class="allergy-details" id="${detailsId}"${open ? "" : " hidden"}>
          ${item.description ? `<p>${esc(item.description)}</p>` : '<p class="allergy-details-none">No details added.</p>'}
          ${can ? editButton("food", item.id, item.name) : ""}
        </div>`
      : "";
    return `<li class="allergy${open ? " is-open" : ""}">
        <div class="allergy-head">
          <div class="allergy-label"><h3 class="allergy-name">${esc(item.name)}</h3>${tagHtml}</div>
          ${toggle}
        </div>
        ${details}
      </li>`;
  }

  function toggleLabel(open) {
    return `<span data-toggle-text>${open ? "Hide details" : "Show details"}</span><span class="allergy-toggle-arrow" aria-hidden="true" data-toggle-arrow>${open ? "↑" : "↓"}</span>`;
  }

  function toggleAllergy(button) {
    const details = document.getElementById(button.getAttribute("aria-controls"));
    if (!details) return;
    const open = button.getAttribute("aria-expanded") !== "true";
    button.setAttribute("aria-expanded", String(open));
    button.querySelector("[data-toggle-text]").textContent = open ? "Hide details" : "Show details";
    button.querySelector("[data-toggle-arrow]").textContent = open ? "↑" : "↓";
    details.hidden = !open;
    button.closest(".allergy").classList.toggle("is-open", open);
    if (open) openAllergies.add(button.dataset.allergyToggle);
    else openAllergies.delete(button.dataset.allergyToggle);
  }

  // The care note (an EpiPen, say) is for the child, not one allergy, so it stays in view under
  // the rows rather than inside one row's details as in 2119:1681.
  function foodHtml(child, can) {
    const rows = child.food.map((item, index) => allergyHtml(item, index, can)).join("");
    const note = child.careNote ? `<div class="child-care-note"><p class="child-care-note-title">Care note</p><p>${esc(child.careNote)}</p></div>` : "";
    return `<div class="child-food">${rows ? `<ul class="allergy-list">${rows}</ul>` : ""}${note}</div>`;
  }

  function noteHtml(item, section, can) {
    return `<li class="child-note"><p class="child-note-title">${esc(item.title)}</p>${item.detail ? `<p class="child-note-detail">${esc(item.detail)}</p>` : ""}${can ? editButton(section.key, item.id, item.title) : ""}</li>`;
  }

  function editButton(category, id, name) {
    return `<button type="button" class="child-item-edit" data-edit-item="${esc(category)}" data-id="${esc(id)}" aria-label="Edit ${esc(name)}">Edit</button>`;
  }

  function contactsHtml(family) {
    const contacts = family.contacts || [];
    const rows = contacts.length
      ? contacts
          .map(
            (contact) => `<li class="child-contact">
              ${ui.avatarHtml(contact.avatar, contact.name, "contact-avatar", 32)}
              <div class="child-contact-text"><p><strong>${esc(contact.name)}</strong>${contact.role ? ` (${esc(contact.role)})` : ""}</p>${contact.phone ? `<p>${esc(contact.phone)}</p>` : ""}</div>
              ${contact.phoneHref ? `<a class="call-btn" href="${esc(contact.phoneHref)}" aria-label="Call ${esc(contact.name)}"><img src="assets/call.svg" alt="" width="23" height="22" /></a>` : ""}
            </li>`
          )
          .join("")
      : "";
    return `<section class="child-card-section child-card-section--compact" aria-labelledby="child-contacts">
        <h2 class="child-section-title" id="child-contacts">Contacts</h2>
        ${contacts.length ? `<ul class="child-contacts">${rows}</ul>` : `<p class="child-no-info">${NO_INFO}</p>`}
      </section>`;
  }

  // ---------------------------------------------------------------- parent editing

  // fields: [{ name, label, type?, options?, required?, value }]. Resolves to the values, null on
  // cancel, or "remove" when `removable` and the parent chose Remove.
  function formDialog(title, fields, removable) {
    return new Promise((resolve) => {
      const dialog = document.createElement("dialog");
      dialog.className = "confirm-dialog manage-dialog schedule-sheet child-sheet";
      dialog.setAttribute("aria-labelledby", "child-dialog-title");
      dialog.innerHTML = `<form class="confirm-dialog-body schedule-details-form child-form" method="dialog" novalidate>
          <div class="schedule-details-header">
            <button class="schedule-close" type="button" data-cancel aria-label="Close without saving"><img src="assets/icon-cancel.svg" alt="" width="28" height="28" /></button>
            <h2 class="panel-title" id="child-dialog-title">${esc(title)}</h2>
            <button class="schedule-save" value="save">Save</button>
          </div>
          ${fields
            .map((field) => {
              const id = `child-field-${field.name}`;
              if (field.type === "photo") return photoFieldHtml(field);
              const label = `<label class="field-label" for="${id}">${esc(field.label)}${field.required ? "" : ' <span class="field-optional">Optional</span>'}</label>`;
              if (field.type === "textarea") return `<div class="child-form-field">${label}<textarea class="text-input manage-textarea" id="${id}" name="${field.name}" rows="3" maxlength="${field.max || 2000}">${esc(field.value || "")}</textarea></div>`;
              if (field.type === "select") return `<div class="child-form-field">${label}<select class="text-input" id="${id}" name="${field.name}"><option value="">None</option>${field.options.map((o) => `<option${o === field.value ? " selected" : ""}>${esc(o)}</option>`).join("")}</select></div>`;
              return `<div class="child-form-field">${label}<input class="text-input" id="${id}" name="${field.name}" maxlength="${field.max || 140}" value="${esc(field.value || "")}"${field.placeholder ? ` placeholder="${esc(field.placeholder)}"` : ""} autocomplete="off" /></div>`;
            })
            .join("")}
          <p class="form-error" role="alert" hidden></p>
          ${removable ? '<button class="schedule-delete" type="button" data-remove>Remove</button>' : ""}
        </form>`;
      document.body.appendChild(dialog);
      const form = dialog.querySelector("form");
      const errorEl = dialog.querySelector(".form-error");
      dialog.querySelector("[data-cancel]").addEventListener("click", () => dialog.close("cancel"));
      const remove = dialog.querySelector("[data-remove]");
      if (remove) remove.addEventListener("click", () => dialog.close("remove"));
      const photo = wirePhotoField(dialog);
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        const values = Object.fromEntries(fields.filter((field) => field.type !== "photo").map((field) => [field.name, form.elements[field.name].value.trim()]));
        // The photo choice, only when changed: a File, or "remove" (js/child-photo.js save()).
        if (photo && photo.change() !== undefined) values.photo = photo.change();
        const missing = fields.find((field) => field.required && !values[field.name]);
        if (missing) {
          errorEl.textContent = `Please enter a ${missing.label.toLowerCase()}.`;
          errorEl.hidden = false;
          form.elements[missing.name].focus();
          return;
        }
        dialog.close("save");
        resolve(values);
      });
      dialog.addEventListener("close", () => {
        if (dialog.returnValue === "remove") resolve("remove");
        else if (dialog.returnValue !== "save") resolve(null);
        dialog.remove();
      });
      dialog.showModal();
    });
  }

  // "Photo (optional)" on the child form: a preview (initials until a photo loads), Add/Change
  // photo (a real button that opens the file picker), and Remove photo. field.value: the child.
  function photoFieldHtml(field) {
    const photos = window.CareNestChildPhoto;
    const child = field.value || null;
    const has = Boolean(photos.photoOf(child));
    return `<div class="child-form-field child-photo-field" data-photo-field>
        <span class="field-label" id="child-field-photo-label">${esc(field.label)} <span class="field-optional">Optional</span></span>
        <div class="child-photo-control">
          <span class="child-avatar child-avatar--large"${photos.attr(child)} aria-hidden="true">${esc(kids.initials(child ? kids.displayName(child) : ""))}</span>
          <button type="button" class="child-text-btn" data-photo-pick aria-describedby="child-field-photo-label">${has ? "Change photo" : "Add photo"}</button>
          <button type="button" class="child-text-btn" data-photo-remove${has ? "" : " hidden"}>Remove photo</button>
          <input type="file" accept="image/*" hidden data-photo-input />
        </div>
      </div>`;
  }

  // Returns { change() } for the dialog's photo field, or null when it has none. Nothing is
  // uploaded until Save.
  function wirePhotoField(dialog) {
    const field = dialog.querySelector("[data-photo-field]");
    if (!field) return null;
    const input = field.querySelector("[data-photo-input]");
    const preview = field.querySelector(".child-avatar");
    const pick = field.querySelector("[data-photo-pick]");
    const removeBtn = field.querySelector("[data-photo-remove]");
    let change;
    let previewUrl = null;
    const setPreview = (url) => {
      preview.removeAttribute("data-photo");
      preview.classList.remove("has-photo");
      preview.querySelectorAll("img.avatar-photo").forEach((img) => img.remove());
      if (url) window.CareNestChildPhoto.show(preview, url);
      removeBtn.hidden = !url;
      pick.textContent = url ? "Change photo" : "Add photo";
    };
    pick.addEventListener("click", () => input.click());
    input.addEventListener("change", () => {
      const file = input.files && input.files[0];
      if (!file) return;
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      previewUrl = URL.createObjectURL(file);
      change = file;
      setPreview(previewUrl);
    });
    removeBtn.addEventListener("click", () => {
      change = "remove";
      input.value = "";
      setPreview(null);
      pick.focus();
    });
    dialog.addEventListener("close", () => previewUrl && URL.revokeObjectURL(previewUrl));
    return { change: () => change };
  }

  function savePhoto(child, change) {
    return window.CareNestChildPhoto.save({ client: client(), demo: Boolean(ctx.demo), householdId: ctx.household.id, child, change });
  }

  // A saved child whose photo failed: say so instead of reloading (which would hide the error).
  function photoFailed(error) {
    const text = error && error.friendly ? error.message : auth.friendlyError(error);
    return Object.assign(new Error(`Saved, but the photo wasn't: ${text} Reload the page to try the photo again.`), { friendly: true });
  }

  // RLS turns a refused write into zero rows, not an error.
  async function written(promise, message) {
    const result = await promise;
    if (result.error) throw result.error;
    if (!result.data || !(Array.isArray(result.data) ? result.data.length : result.data.id)) {
      throw Object.assign(new Error(message || "This couldn't be saved. It may have been changed or removed. Reload the page and try again."), { friendly: true });
    }
    return result.data;
  }

  function showError(error) {
    const text = error && error.friendly ? error.message : auth.friendlyError(error);
    const status = document.createElement("p");
    status.className = "form-error children-error";
    status.setAttribute("role", "alert");
    status.textContent = text;
    root.querySelectorAll(".children-error").forEach((el) => el.remove());
    root.prepend(status);
    window.scrollTo(0, 0);
  }

  // After a save: the demo keeps this tab's copy (js/data.js), so render it; signed in, reload
  // so js/family-data.js reads what the database now holds.
  function done() {
    if (ctx.demo) render();
    else window.location.reload();
  }

  const childFields = (child) => [
    { name: "name", label: "Name", required: true, max: 80, value: child && child.name },
    { name: "age_label", label: "Age", max: 40, value: child && child.age, placeholder: 'For example "Age 3" or "11 months"' },
    { name: "stage_label", label: "Stage", max: 40, value: child && child.stage, placeholder: 'For example "Preschooler" or "1st Grader"' },
    { name: "pinned_note", label: "Pinned note", max: 200, value: child && child.pinnedNote, placeholder: 'For example "Recovering from a cold"' },
    { name: "photo", label: "Photo", type: "photo", value: child },
  ];

  async function addChild() {
    const values = await formDialog("Add a child", childFields(null));
    if (!values) return;
    const photo = values.photo;
    delete values.photo;
    const children = data().children || [];
    const position = children.reduce((max, c) => Math.max(max, c.position || 0), -1) + 1;
    try {
      const rows = await written(
        client().from("children").insert(Object.assign(values, { household_id: ctx.household.id, position })).select("id")
      );
      const id = Array.isArray(rows) ? rows[0].id : rows.id;
      if (id) window.history.pushState(null, "", hrefFor(id));
      // The photo's path needs the new child's id, so it uploads after the insert.
      if (id && photo && photo !== "remove") {
        try {
          await savePhoto({ id }, photo);
        } catch (error) {
          throw photoFailed(error);
        }
      }
      done();
    } catch (error) {
      showError(error);
    }
  }

  async function editChild(child) {
    const values = await formDialog(`Edit ${kids.displayName(child)}`, childFields(child));
    if (!values) return;
    const photo = values.photo;
    delete values.photo;
    try {
      await written(client().from("children").update(values).eq("id", child.id).select("id"));
      try {
        await savePhoto(child, photo);
      } catch (error) {
        throw photoFailed(error);
      }
      done();
    } catch (error) {
      showError(error);
    }
  }

  // Deleting a child deletes their own care info with them (the database cascades). The
  // confirmation names what goes (product question for Kelvin, recommended in the PR).
  async function deleteChild(child) {
    const first = kids.firstName(child);
    const counts = [
      [child.food.length, "food or allergy entry", "food and allergy entries"],
      [child.preferences.length, "preference", "preferences"],
      [child.instructions.length, "instruction", "instructions"],
    ]
      .filter(([n]) => n)
      .map(([n, one, many]) => `${n} ${n === 1 ? one : many}`);
    const list = counts.length > 1 ? `${counts.slice(0, -1).join(", ")} and ${counts[counts.length - 1]}` : counts[0];
    const ok = await auth.confirmDialog({
      title: `Delete ${kids.displayName(child)}?`,
      body: `${counts.length ? `This also deletes ${first}'s ${list}.` : `Nothing else is saved for ${first} yet.`} Your sitter will no longer see any of it. This cannot be undone.`,
      confirmLabel: "Delete child",
      danger: true,
    });
    if (!ok) return;
    try {
      // Best effort, before the row: once the child is gone the folder can no longer be listed
      // (the read policy needs the child), so older photos would be left behind.
      const photosRemoved = ctx.demo ? 0 : await window.CareNestChildPhoto.removeChildFolder(client(), ctx.household.id, child);
      try {
        await written(client().from("children").delete().eq("id", child.id).select("id"), "This couldn't be deleted. Reload the page and try again.");
      } catch (error) {
        if (!photosRemoved) throw error;
        // The photo went first, so say so: otherwise the child just shows initials with no reason.
        throw Object.assign(new Error(`${first} was not deleted, but their photo was removed. Reload the page and try again, or add the photo again with Edit.`), { friendly: true, cause: error });
      }
      window.history.pushState(null, "", hrefFor(null));
      done();
    } catch (error) {
      showError(error);
    }
  }

  function itemFields(category, item) {
    const fields = [
      { name: "title", label: category === "food" ? "Food or allergy" : "Title", required: true, max: 140, value: item && (item.title || item.name) },
      { name: "detail", label: "Details", type: "textarea", max: 2000, value: item && (item.detail || item.description) },
    ];
    if (category === "food") fields.push({ name: "severity", label: "Severity", type: "select", options: SEVERITIES, value: item && item.severity });
    return fields;
  }

  async function saveItem(child, category, item) {
    const section = SECTIONS.find((s) => s.key === category);
    const values = await formDialog(`${item ? "Edit" : "Add"} ${section.noun} for ${kids.firstName(child)}`, itemFields(category, item), Boolean(item));
    if (!values) return;
    if (values === "remove") {
      const ok = await auth.confirmDialog({
        title: `Remove ${item.title || item.name}?`,
        body: "Your sitter will no longer see this. This can't be undone.",
        confirmLabel: "Remove",
        danger: true,
      });
      if (!ok) return;
      try {
        await written(client().from("care_items").delete().eq("id", item.id).select("id"), "This couldn't be removed. Reload the page and try again.");
        done();
      } catch (error) {
        showError(error);
      }
      return;
    }
    if (category === "food") values.severity = values.severity || null;
    try {
      if (item) {
        await written(client().from("care_items").update(values).eq("id", item.id).select("id"));
      } else {
        const position = (child[category] || []).length;
        await written(
          client()
            .from("care_items")
            .insert(Object.assign(values, { household_id: ctx.household.id, child_id: child.id, category, position }))
            .select("id")
        );
      }
      done();
    } catch (error) {
      showError(error);
    }
  }

  async function saveFamilyItem(key, id) {
    const family = data();
    const section = FAMILY_WIDE.find((s) => s.key === key);
    const isContact = key === "contacts";
    const existing = id
      ? isContact
        ? (family.contacts || []).find((c) => c.id === id)
        : (key === "emergency" ? family.categories.emergency.steps : family.categories.where.items).find((item) => item.id === id)
      : null;
    if (id && !existing) return;
    const fields = isContact
      ? [
          { name: "name", label: "Name", required: true, max: 80, value: existing && existing.name },
          { name: "role", label: "Role", max: 40, value: existing && existing.role },
          { name: "phone", label: "Phone", max: 40, value: existing && existing.phone },
          { name: "address", label: "Address", max: 200, value: existing && existing.address },
        ]
      : [
          { name: "title", label: "Title", required: true, max: 140, value: existing && existing.title },
          { name: "detail", label: "Details", type: "textarea", max: 2000, value: existing && existing.detail },
        ];
    const values = await formDialog(`${existing ? "Edit" : "Add"} ${section.noun}`, fields, Boolean(existing));
    if (!values) return;
    const table = isContact ? "contacts" : "care_items";
    try {
      if (values === "remove") {
        const ok = await auth.confirmDialog({
          title: `Remove ${existing.name || existing.title}?`,
          body: "Your sitter will no longer see this. This can't be undone.",
          confirmLabel: "Remove",
          danger: true,
        });
        if (!ok) return;
        await written(client().from(table).delete().eq("id", existing.id).select("id"), "This couldn't be removed. Reload the page and try again.");
      } else if (existing) {
        await written(client().from(table).update(values).eq("id", existing.id).select("id"));
      } else {
        const position = familyRows(family, key).length;
        const row = Object.assign(values, { household_id: ctx.household.id, position }, isContact ? {} : { category: key });
        await written(client().from(table).insert(row).select("id"));
      }
      done();
    } catch (error) {
      showError(error);
    }
  }

  root.addEventListener("click", (event) => {
    // Anyone can unfold an allergy row; only parents get past the editable() check below.
    const toggle = event.target.closest("button[data-allergy-toggle]");
    if (toggle) {
      toggleAllergy(toggle);
      return;
    }
    const retry = event.target.closest("button[data-retry-family]");
    if (retry) {
      loadOtherFamily(retry.dataset.retryFamily);
      render();
      return;
    }
    const link = event.target.closest("a[data-route]");
    if (link && !event.metaKey && !event.ctrlKey && !event.shiftKey && event.button === 0) {
      event.preventDefault();
      window.history.pushState(null, "", link.getAttribute("href"));
      render();
      return;
    }
    if (!editable()) return;
    const button = event.target.closest("button");
    if (!button) return;
    const child = kids.findChild(data(), new URLSearchParams(window.location.search).get("child"));
    if (button.matches("[data-add-child]")) addChild();
    else if (button.dataset.addFamily) saveFamilyItem(button.dataset.addFamily, null);
    else if (button.dataset.editFamily) saveFamilyItem(button.dataset.editFamily, button.dataset.id);
    else if (button.dataset.editChild && child) editChild(child);
    else if (button.dataset.deleteChild && child) deleteChild(child);
    else if (button.dataset.addItem && child) saveItem(child, button.dataset.addItem, null);
    else if (button.dataset.editItem && child) {
      const item = (child[button.dataset.editItem] || []).find((i) => i.id === button.dataset.id);
      if (item) saveItem(child, button.dataset.editItem, item);
    }
  });
})();
