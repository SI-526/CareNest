// Allergies on meals and the Home quick view (SI-92 to SI-96): the HTML that Home (js/app.js) and
// the Schedule tab (js/secondary.js) share, and the "Show preferences" choice.
//
// What counts as a meal, which children an activity is for, and the allergy count live in
// js/children.js (pure, unit tested). This file builds markup from them: a tag on a meal row, the
// allergies and preferences block a meal row opens to, and the Home quick view card. Allergies
// always show; preferences fold behind "Show preferences", and that choice is kept on this device
// (localStorage, one key). Every interpolated value is escaped.
(function (root) {
  const PREFS_KEY = "carenest.showPreferences";

  function esc(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  const kids = () => root.CareNestChildren;
  const firstName = (child) => String((child && child.name) || "").trim().split(/\s+/)[0] || "Child";
  const severeIcon = '<img class="cn-icon" src="assets/icon-error.svg" alt="" width="16" height="16" />';

  // Storage can be missing or throw (private mode, blocked cookies): fall back to folded.
  function preferencesShown() {
    try {
      return root.localStorage ? root.localStorage.getItem(PREFS_KEY) === "1" : false;
    } catch (e) {
      return false;
    }
  }
  function rememberPreferences(open) {
    try {
      if (root.localStorage) root.localStorage.setItem(PREFS_KEY, open ? "1" : "0");
    } catch (e) {
      /* not remembered; the page still toggles */
    }
  }

  // A severity tag with its word (never color alone): Severe, Moderate, Mild, or the stored text.
  function severityTagHtml(severity) {
    const tag = kids() && kids().allergyTag(severity);
    if (!tag) return "";
    return `<span class="meal-allergy-tag meal-allergy-tag--${esc(tag.tone)}">${tag.icon ? severeIcon : ""}<span><span class="visually-hidden">Severity: </span>${esc(tag.label)}</span></span>`;
  }

  // The tag on a meal row, seen without tapping: "3 allergies, 2 Severe". "" when the children
  // the meal is for have no allergies.
  function mealTagHtml(children) {
    const summary = kids() && kids().allergySummary(children);
    if (!summary) return "";
    return `<span class="meal-allergy-tag meal-allergy-tag--${esc(summary.tone)} meal-allergy-summary">${summary.icon ? severeIcon : ""}<span>${esc(summary.label)}</span></span>`;
  }

  // The plain-text version of the tag, for a row button's aria-label.
  function mealTagText(children) {
    const summary = kids() && kids().allergySummary(children);
    return summary ? summary.label : "";
  }

  function allergyItemHtml(item) {
    return `<li class="meal-allergy-item"><span class="meal-allergy-name">${esc(item.name)}</span>${severityTagHtml(item.severity)}</li>`;
  }

  function preferenceItemHtml(item) {
    return `<li class="meal-pref-item"><span class="meal-pref-title">${esc(item.title)}</span>${item.detail ? `<span class="meal-pref-detail">${esc(item.detail)}</span>` : ""}</li>`;
  }

  // What a meal row opens to: per child, "Allergies" (always shown) and "Preferences" (folded
  // behind one toggle), with a link to the child's page. idPrefix makes the ids unique on the page.
  function mealDetailHtml(children, idPrefix) {
    const list = (children || []).filter(Boolean);
    if (!list.length || !kids()) return "";
    const open = preferencesShown();
    const prefIds = [];
    const blocks = list.map((child, index) => {
      const info = kids().childAllergyInfo(child);
      const name = firstName(child);
      const link = child.id
        ? `<a class="meal-allergies-link" href="children.html?child=${encodeURIComponent(child.id)}">${esc(name)}’s details</a>`
        : "";
      if (info.none) {
        return `<section class="meal-allergies-child"><div class="meal-allergies-child-head"><p class="meal-allergies-name">${esc(name)}</p>${link}</div><p class="meal-allergies-none">No allergies or preferences</p></section>`;
      }
      const allergies = info.allergies.length
        ? `<ul class="meal-allergy-list">${info.allergies.map(allergyItemHtml).join("")}</ul>`
        : '<p class="meal-allergies-empty">No allergies</p>';
      let prefs = "";
      if (info.preferences.length) {
        const id = `${idPrefix}-prefs-${index}`;
        prefIds.push(id);
        prefs = `<div class="meal-prefs" id="${esc(id)}" data-meal-prefs${open ? "" : " hidden"}><p class="meal-allergies-category">Preferences</p><ul class="meal-pref-list">${info.preferences.map(preferenceItemHtml).join("")}</ul></div>`;
      }
      return `<section class="meal-allergies-child"><div class="meal-allergies-child-head"><p class="meal-allergies-name">${esc(name)}</p>${link}</div><p class="meal-allergies-category">Allergies</p>${allergies}${prefs}</section>`;
    });
    const toggle = prefIds.length
      ? `<button type="button" class="meal-prefs-toggle" data-meal-prefs-toggle aria-expanded="${open}" aria-controls="${esc(prefIds.join(" "))}">${open ? "Hide preferences" : "Show preferences"}</button>`
      : "";
    return `<div class="meal-allergies"><h3 class="meal-allergies-title">Allergies and preferences</h3>${blocks.join("")}${toggle}</div>`;
  }

  // Home quick view (SI-96): each child's name with their allergies and severity tags, or
  // "No allergies or preferences" / "No allergies"; each child links to their page.
  function quickViewHtml(children) {
    const list = (children || []).filter(Boolean);
    if (!kids()) return "";
    if (!list.length) return '<p class="allergy-quick-empty">No children added yet.</p>';
    const rows = list.map((child) => {
      const info = kids().childAllergyInfo(child);
      const name = kids().displayName(child);
      const body = info.allergies.length
        ? `<ul class="meal-allergy-list">${info.allergies.map(allergyItemHtml).join("")}</ul>`
        : `<p class="meal-allergies-none">${info.none ? "No allergies or preferences" : "No allergies"}</p>`;
      const href = child.id ? `children.html?child=${encodeURIComponent(child.id)}` : "children.html";
      return `<li class="allergy-quick-child"><div class="allergy-quick-head"><p class="allergy-quick-name">${esc(name)}</p><a class="meal-allergies-link" href="${esc(href)}">Details<span class="visually-hidden"> for ${esc(name)}</span></a></div>${body}</li>`;
    });
    return `<ul class="allergy-quick-list">${rows.join("")}</ul>`;
  }

  // One handler for every "Show preferences" button on the page: the choice applies to all of
  // them and is remembered on this device.
  function applyPreferences(doc, open) {
    doc.querySelectorAll("[data-meal-prefs-toggle]").forEach((button) => {
      button.setAttribute("aria-expanded", String(open));
      button.textContent = open ? "Hide preferences" : "Show preferences";
    });
    doc.querySelectorAll("[data-meal-prefs]").forEach((panel) => {
      panel.hidden = !open;
    });
  }
  if (root.document && root.document.addEventListener) {
    root.document.addEventListener("click", (event) => {
      const button = event.target && event.target.closest && event.target.closest("[data-meal-prefs-toggle]");
      if (!button) return;
      const open = button.getAttribute("aria-expanded") !== "true";
      rememberPreferences(open);
      applyPreferences(root.document, open);
    });
  }

  const api = {
    PREFS_KEY,
    preferencesShown,
    rememberPreferences,
    severityTagHtml,
    mealTagHtml,
    mealTagText,
    mealDetailHtml,
    quickViewHtml,
  };
  root.CareNestMealAllergies = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
