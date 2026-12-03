// The Care Log page (care-log.html).
//
//   * Home (no ?child, Figma 2065:977): the family in your care, one row per child that opens
//     their care log, and "View photo album" (gallery.html).
//   * One child's log (?child=<id>, Figma 303:634 / 2066:1064): the current session's entries
//     about that child, the shift's task details, and its shared photos (SI-99), filtered by
//     activity. The sitter logs new entries (#new) and edits their own (#edit=<id>, Figma
//     2139:1669 / 2139:1818) while the shift can still be changed.
//
// The session is the family's latest shift (js/shift-data.js state.visit). Entries are care_logs
// rows of that shift. Writes go through backend.addSessionEntry() / updateSessionEntry(), which
// check the same rules as the database (stamp_care_log, stamp_care_log_edit, RLS). Parents read
// the same pages (care-log.html?as=parent); only sitters add or edit.
//
// Load order: after js/care-log.js, js/store.js, js/shift-data.js, and js/app.js (CareNestUI).
(function () {
  const careLog = window.CareNestCareLog;
  const ui = window.CareNestUI;
  const shiftApi = window.CareNestShift;
  const auth = window.CareNestAuth;
  if (!careLog || !ui || !shiftApi || !document.getElementById("session-log-list")) return;

  const $ = (id) => document.getElementById(id);
  const els = {
    hubView: $("care-hub-view"),
    hubHeading: $("care-hub-heading"),
    hubCopy: $("care-hub-copy"),
    hubStatus: $("care-hub-status"),
    hubTag: $("care-hub-tag"),
    hubTagText: $("care-hub-tag-text"),
    hubWhen: $("care-hub-when"),
    hubFamily: $("care-hub-family"),
    hubCount: $("care-hub-count"),
    hubKids: $("care-hub-kids"),
    hubAlbum: $("care-hub-album"),
    hubNote: $("care-hub-note"),
    logView: $("session-log-view"),
    entryView: $("session-entry-view"),
    sub: $("session-log-sub-text"),
    family: $("session-log-family"),
    kids: $("session-log-kids"),
    filters: $("session-log-filters"),
    logCount: $("session-log-count"),
    emptyTitle: $("session-log-empty-title"),
    logBack: $("session-log-back"),
    status: $("session-log-status"),
    add: $("session-log-add"),
    list: $("session-log-list"),
    empty: $("session-log-empty"),
    emptyCopy: $("session-log-empty-copy"),
    form: $("session-entry-form"),
    activity: $("entry-activity"),
    name: $("entry-name"),
    time: $("entry-time"),
    day: $("entry-day"),
    portions: $("entry-portions"),
    offered: $("entry-offered"),
    eaten: $("entry-eaten"),
    locationField: $("entry-location-field"),
    location: $("entry-location"),
    detailField: $("entry-detail-field"),
    detail: $("entry-detail"),
    note: $("entry-note"),
    count: $("entry-count"),
    error: $("entry-error"),
    save: $("entry-save"),
    saveText: $("entry-save-text"),
    foot: $("entry-foot"),
    title: $("entry-title"),
    cancel: $("entry-cancel"),
    back: $("entry-back"),
  };

  const readySource = window.CareNestFamily || auth;
  Promise.all([readySource ? readySource.ready : Promise.resolve(null), shiftApi.ready]).then(([ctx, shift]) => {
    const isParent = Boolean(ctx && ctx.role === "parent");
    if (isParent) ui.renderParentNav("care-log");
    else ui.renderSitterNav("care-log");
    init(shift, isParent);
  });

  function init(shift, isParent) {
    const data = window.CareNestData;
    const kidsApi = window.CareNestChildren;
    const esc = ui.escapeHtml;
    let saving = false;
    let openedHere = false; // the form was opened from this page (so Back can use history.back())
    let formKey = null; // which form is filled in: "new" or "edit=<id>"
    let filter = "all"; // "all" or an activity id (chips under the child card)

    // Same page, other parameters kept (?demo=1, ?as=parent), with or without ?child.
    function pageHref(file, childId) {
      const params = new URLSearchParams(window.location.search);
      params.delete("child");
      if (childId) params.set("child", childId);
      const query = params.toString();
      return file + (query ? `?${query}` : "");
    }

    els.hubAlbum.href = pageHref("gallery.html");
    els.logBack.href = pageHref("care-log.html");

    const children = () => (data.children || []).filter((c) => c && c.id);
    const childId = () => new URLSearchParams(window.location.search).get("child");
    const currentChild = () => children().find((c) => c.id === childId()) || null;
    const canWrite = () => {
      const st = shift.state;
      return !isParent && st.loaded !== false && !st.loadError && Boolean(st.visit) && st.canLog;
    };
    const canAdd = () => canWrite() && Boolean(currentChild());
    const canEdit = (e) => canWrite() && e.kind === "entry" && e.mine;
    const firstName = (c) => (kidsApi ? kidsApi.firstName(c) : String(c.name || "").split(/\s+/)[0]) || "Child";
    const displayName = (c) => (kidsApi ? kidsApi.displayName(c) : c.name || "Child");
    const familyTitle = () =>
      data.familyName && kidsApi && kidsApi.familyBase ? `${kidsApi.familyBase(data.familyName)} Family` : "Your family";

    // Activity options for the form (once).
    els.activity.insertAdjacentHTML(
      "beforeend",
      careLog.ACTIVITIES.map((a) => `<option value="${esc(a.id)}">${esc(a.label)}</option>`).join("")
    );

    // ------------------------------------------------------------ text helpers

    // "Today, 3:00 PM - 7:00 PM" when today's schedule has a window, else "Today · Started 5:35 PM".
    function cardLine(st) {
      if (!st.visit) return "No session yet";
      const windowText = careLog.shiftWindowText(data.appointments);
      const day = dayLabel(st.visit.date);
      if (windowText && day === "Today") return `${day}, ${windowText}`;
      const parts = [day];
      if (st.visit.startedAt) parts.push(`Started ${ui.shortTime(st.visit.startedAt)}`);
      if (st.visit.endedAt) parts.push(`Ended ${ui.shortTime(st.visit.endedAt)}`);
      return parts.filter(Boolean).join(" · ");
    }

    // 'YYYY-MM-DD' -> "Today", "Yesterday", "Tomorrow", or "Mon, Nov 3". Demo shifts carry no date.
    function dayLabel(iso) {
      if (!iso) return "Today";
      const local = (offset) => localKey(Date.now() + offset * 86400000);
      if (iso === local(0)) return "Today";
      if (iso === local(-1)) return "Yesterday";
      if (iso === local(1)) return "Tomorrow";
      const d = new Date(`${iso}T12:00:00`);
      return d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
    }

    function localKey(ms) {
      const d = new Date(ms);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    }

    function statusText(st) {
      if (st.loadError) return st.loadError;
      if (isParent) return "";
      if (!st.visit) return "Your session hasn't started yet. Start your shift on Home, then add entries here.";
      if (!st.canLog) return "This session is over, so its log is read-only.";
      if (!children().length) return "This family space has no children yet, so there is no one to log about.";
      return "";
    }

    function kidDetails(c) {
      const parts = kidsApi ? kidsApi.displayParts(c) : [];
      return parts.length
        ? `<span class="session-log-kid-details">${parts.map(esc).join('<span class="session-log-dot-sep" aria-hidden="true"></span>')}</span>`
        : "";
    }

    function initials(c) {
      const name = displayName(c);
      return kidsApi ? kidsApi.initials(name) : careLog.initialsOf(name);
    }

    // ------------------------------------------------------------ home (Figma 2065:977)

    function renderHub() {
      const st = shift.state;
      const kids = children();
      els.hubHeading.textContent = isParent ? "Your family’s care log" : "Your current sit";
      els.hubCopy.textContent = "Choose a child to open their care log, or browse family photos.";
      els.hubNote.hidden = isParent;
      const status = st.loadError || (!isParent && !st.visit ? statusText(st) : "");
      els.hubStatus.textContent = status;
      els.hubStatus.hidden = !status;
      els.hubTag.hidden = !st.visit;
      els.hubTag.classList.toggle("is-ended", Boolean(st.visit && !st.active));
      els.hubTagText.textContent = st.active ? "Active sit" : "Sit ended";
      els.hubWhen.textContent = st.visit ? cardLine(st) : "";
      els.hubFamily.textContent = familyTitle();
      els.hubCount.textContent = kids.length ? `${kids.length} ${kids.length === 1 ? "child" : "children"}` : "";
      els.hubKids.innerHTML = kids.length
        ? kids
            .map(
              (c) => `<li><a class="care-hub-kid" href="${esc(pageHref("care-log.html", c.id))}">
              <span class="session-log-avatar care-hub-avatar" aria-hidden="true">${esc(initials(c))}</span>
              <span class="session-log-kid-text"><span class="care-hub-kid-name">${esc(displayName(c))}</span>${kidDetails(c)}</span>
              <svg class="care-hub-chevron" viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M8.59 16.59 13.17 12 8.59 7.41 10 6l6 6-6 6-1.41-1.41Z" /></svg>
            </a></li>`
            )
            .join("")
        : `<li class="care-hub-empty">No children have been added to this family space yet.</li>`;
    }

    // ------------------------------------------------------------ one child's log

    // The child's entries, the shift's task details, and its shared photos, by time.
    function childTimeline() {
      const st = shift.state;
      const kid = currentChild();
      const entries = careLog
        .sessionEntries(st, children(), data.schedule)
        .filter((e) => e.kind === "task" || (kid && e.childId === kid.id));
      const visitId = st.visit && st.visit.id;
      const photos = careLog.photoEntries((st.gallery || []).filter((p) => visitId && p.visitId === visitId));
      return entries.concat(photos).sort((a, b) => a.at - b.at);
    }

    // Filter chips: All, then each activity that has entries (Figma 303:634: Feeding, Naptimes…).
    function renderFilters(items) {
      const chips = [{ id: "all", label: "All", n: items.length }];
      careLog.ACTIVITIES.forEach((a) => {
        const n = items.filter((e) => e.activity === a.id).length;
        if (n) chips.push({ id: a.id, label: a.chip, n });
      });
      if (!chips.some((c) => c.id === filter)) filter = "all";
      els.filters.innerHTML = chips
        .map((c) => `<button type="button" class="session-log-chip" data-filter="${esc(c.id)}" aria-pressed="${c.id === filter}">${esc(c.label)} (${c.n})</button>`)
        .join("");
      els.filters.hidden = !items.length;
    }

    function renderChildLog() {
      const st = shift.state;
      const kid = currentChild();
      els.family.textContent = familyTitle();
      els.sub.textContent = cardLine(st);
      const status = statusText(st);
      els.status.textContent = status;
      els.status.hidden = !status;
      els.add.hidden = !canAdd();
      els.kids.innerHTML = kid
        ? `<li class="session-log-kid"><span class="session-log-avatar" aria-hidden="true">${esc(initials(kid))}</span><span class="session-log-kid-text"><span class="session-log-kid-name">${esc(displayName(kid))}</span>${kidDetails(kid)}</span></li>`
        : "";

      const items = childTimeline();
      renderFilters(items);
      const shown = items.filter((e) => filter === "all" || e.activity === filter);
      els.logCount.textContent = `${items.length} ${items.length === 1 ? "entry" : "entries"} logged`;
      els.list.innerHTML = careLog.sessionLogHtml(shown, { canEdit });
      els.list.hidden = !shown.length;
      hydratePhotos();
      els.empty.hidden = shown.length > 0 || Boolean(st.loadError);
      els.emptyTitle.textContent = "No Entries Logged Yet";
      els.emptyCopy.textContent = isParent
        ? `Notes your sitter adds about ${kid ? firstName(kid) : "your child"} will show up here.`
        : canAdd()
          ? "Tap Log Activity to note meals, naps, moods, or anything the parents should know."
          : "Entries added during a session will show up here.";
    }

    function hydratePhotos() {
      els.list.querySelectorAll("img[data-photo-path]").forEach((img) => {
        const path = img.dataset.photoPath;
        Promise.resolve(shift.photoUrl(path))
          .then((url) => {
            if (url && img.dataset.photoPath === path) img.src = url;
          })
          .catch(() => {
            img.replaceWith(Object.assign(document.createElement("p"), { className: "session-log-photo-missing", textContent: "This photo couldn't be loaded." }));
          });
      });
    }

    // ------------------------------------------------------------ the form

    function route() {
      const hash = window.location.hash;
      if (hash === "#new") return { mode: "new" };
      const m = /^#edit=(.+)$/.exec(hash);
      if (m) return { mode: "edit", id: decodeURIComponent(m[1]) };
      return null;
    }

    function editingLog(id) {
      return (shift.state.logs || []).find((l) => l.id === id && !l.taskId && l.mine) || null;
    }

    // Feeding shows the portions; Play & Learn the location; the others a Logged Detail line. A
    // field that already holds something stays visible, so editing never hides saved text.
    function showActivityFields() {
      const activity = els.activity.value;
      els.portions.hidden = activity !== "feeding" && !els.offered.value && !els.eaten.value;
      els.locationField.hidden = activity !== "play" && !els.location.value;
      els.detailField.hidden = activity === "feeding" && !els.detail.value;
    }

    function updateDay() {
      const base = formBase();
      const at = careLog.timeOnDay(els.time.value, base);
      const today = at !== null && localKey(at) === localKey(Date.now());
      els.day.textContent = at === null ? "" : today ? "Today (Current)" : dayLabel(localKey(at));
      els.day.hidden = at === null;
    }

    // The moment a time of day is read against: now for a new entry, when it was logged for an edit.
    function formBase() {
      const r = route();
      const log = r && r.mode === "edit" ? editingLog(r.id) : null;
      return log ? log.createdAt : Date.now();
    }

    function fillForm(r) {
      els.form.reset();
      setError("");
      const kid = currentChild();
      if (r.mode === "edit") {
        const log = editingLog(r.id);
        els.activity.value = log.activity || "";
        els.name.value = log.title || "";
        els.time.value = careLog.timeInputValue(log.activityAt || log.createdAt);
        els.offered.value = log.offered || "";
        els.eaten.value = log.eaten || "";
        els.location.value = log.location || "";
        els.detail.value = log.detail || "";
        els.note.value = log.note || "";
        els.title.textContent = `Edit Care for ${kid ? firstName(kid) : "your child"}`;
        els.saveText.textContent = "Save Changes";
        els.foot.hidden = true;
      } else {
        els.time.value = careLog.timeInputValue(Date.now());
        els.title.textContent = `Log Care for ${kid ? firstName(kid) : "your child"}`;
        els.saveText.textContent = "Log Activity";
        els.foot.hidden = false;
      }
      showActivityFields();
      updateDay();
      updateCount();
    }

    function showView() {
      const kid = currentChild();
      const r = route();
      const wantEntry =
        Boolean(r && kid) && (r.mode === "new" ? canAdd() : canWrite() && Boolean(editingLog(r.id)));
      const key = wantEntry ? (r.mode === "new" ? "new" : `edit=${r.id}`) : null;
      const wasEntry = !els.entryView.hidden;
      els.hubView.hidden = Boolean(kid);
      els.entryView.hidden = !wantEntry;
      els.logView.hidden = !kid || wantEntry;
      document.title = `CareNest · ${kid ? `${firstName(kid)}'s care log` : "Care log"}`;
      if (wantEntry && key !== formKey) {
        // A different form than last time: start it fresh (or from the entry being edited).
        // Reopening the same one after closing it with X keeps what was typed.
        fillForm(r);
        formKey = key;
        els.activity.focus();
      } else if (!wantEntry && wasEntry) {
        const target = r && r.mode === "edit" ? null : els.add;
        if (target && !target.hidden) target.focus();
      }
      if (!wantEntry && r) {
        // Nothing to show for this hash (shift over, entry gone, or a parent): drop it.
        window.history.replaceState(null, "", window.location.pathname + window.location.search);
      }
    }

    function render() {
      if (currentChild()) renderChildLog();
      else renderHub();
      showView();
    }

    function setError(text) {
      els.error.textContent = text || "";
      els.error.hidden = !text;
    }

    function updateCount() {
      els.count.textContent = `${els.note.value.length} / ${careLog.MAX_NOTE}`;
    }

    function openForm(hash) {
      setError("");
      openedHere = true;
      window.location.hash = hash;
    }

    // keep: X keeps the draft for next time; Cancel and a successful save start over.
    function closeForm(keep) {
      if (keep !== true) formKey = null;
      if (openedHere && route()) {
        openedHere = false;
        window.history.back();
        return;
      }
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
      showView();
    }

    els.add.addEventListener("click", () => {
      if (canAdd()) openForm("new");
    });
    els.list.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-edit-id]");
      if (btn) openForm(`edit=${encodeURIComponent(btn.dataset.editId)}`);
    });
    els.back.addEventListener("click", () => closeForm(true)); // keeps what was typed
    els.cancel.addEventListener("click", () => {
      els.form.reset();
      setError("");
      closeForm();
    });
    els.activity.addEventListener("change", () => {
      setError("");
      showActivityFields();
    });
    els.time.addEventListener("input", updateDay);
    els.form.addEventListener("input", (e) => {
      if (e.target === els.note) updateCount();
      setError("");
    });
    els.filters.addEventListener("click", (e) => {
      const chip = e.target.closest("[data-filter]");
      if (!chip) return;
      filter = chip.dataset.filter;
      render();
      const again = els.filters.querySelector(`[data-filter="${CSS.escape(filter)}"]`);
      if (again) again.focus();
    });
    window.addEventListener("hashchange", showView);
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !els.entryView.hidden && !saving) closeForm(true);
    });

    const FIELD_INPUTS = {
      title: els.name,
      note: els.note,
      offered: els.offered,
      eaten: els.eaten,
      location: els.location,
      detail: els.detail,
      time: els.time,
    };

    els.form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (saving) return;
      const r = route();
      const kid = currentChild();
      if (!r || !kid) return;
      const editing = r.mode === "edit";
      const base = formBase();
      const input = {
        childId: kid.id,
        activity: els.activity.value || null,
        title: els.name.value,
        activityAt: careLog.timeOnDay(els.time.value, base),
        offered: els.offered.value,
        eaten: els.eaten.value,
        location: els.location.value,
        detail: els.detail.value,
        note: els.note.value,
      };
      const ids = children().map((c) => c.id);
      const result = careLog.validateEntry(input, ids, base);
      if (result.error) {
        setError(result.error);
        const target = FIELD_INPUTS[result.field];
        if (target) target.focus();
        return;
      }
      saving = true;
      els.save.disabled = true;
      els.saveText.textContent = "Saving…";
      setError("");
      const write = editing ? shift.updateSessionEntry(r.id, input, ids) : shift.addSessionEntry(input, ids);
      write
        .then(() => {
          els.form.reset();
          closeForm();
          ui.announce(editing ? "Changes saved." : `Entry saved for ${displayName(kid)}.`);
        })
        .catch((err) => {
          // What was typed stays in the form so the sitter can try again.
          setError(`${editing ? "Your changes weren't saved." : "Your entry wasn't saved."} ${shift.errorMessage(err)}`);
          els.save.focus();
        })
        .finally(() => {
          saving = false;
          els.save.disabled = false;
          els.saveText.textContent = editing ? "Save Changes" : "Log Activity";
        });
    });

    shift.subscribe(render);
    if (window.CareNestFamily && window.CareNestFamily.subscribe) window.CareNestFamily.subscribe(render);
    render();
  }
})();
