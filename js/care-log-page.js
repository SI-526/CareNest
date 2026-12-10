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
// Load order: after js/care-log.js, js/store.js, js/shift-data.js, js/shift-day.js, and js/app.js
// (CareNestUI).
(function () {
  const careLog = window.CareNestCareLog;
  const ui = window.CareNestUI;
  const shiftApi = window.CareNestShift;
  const shiftDays = window.CareNestShiftDay;
  const auth = window.CareNestAuth;
  const PHOTOS_OFF_TEXT = window.CareNestPhotoSettings
    ? window.CareNestPhotoSettings.PHOTOS_OFF_TEXT
    : "Photos are turned off for this family.";
  const showAlbum = window.CareNestPhotoSettings
    ? window.CareNestPhotoSettings.showAlbum
    : (o) => o.role === "parent" || o.photosAllowed === true;
  if (!careLog || !ui || !shiftApi || !shiftDays || !document.getElementById("session-log-list")) return;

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
    handover: $("session-log-handover"),
    handoverText: $("session-log-handover-text"),
    handoverTitle: $("session-log-handover-title"),
    handoverEdit: $("session-log-handover-edit"),
    handoverEmpty: $("session-log-handover-empty"),
    handoverAdd: $("session-log-handover-add"),
    handoverForm: $("session-log-handover-form"),
    handoverInput: $("session-log-handover-input"),
    handoverCount: $("session-log-handover-count"),
    handoverError: $("session-log-handover-error"),
    handoverSave: $("session-log-handover-save"),
    handoverCancel: $("session-log-handover-cancel"),
    form: $("session-entry-form"),
    activity: $("entry-activity"),
    name: $("entry-name"),
    time: $("entry-time"),
    day: $("entry-day"),
    portions: $("entry-portions"),
    offered: $("entry-offered"),
    eaten: $("entry-eaten"),
    stepperLive: $("entry-stepper-live"),
    intakeField: $("entry-intake-field"),
    intake: $("entry-intake"),
    photoAdd: $("entry-photo-add"),
    photoFile: $("entry-photo-file"),
    photoChosen: $("entry-photo-chosen"),
    photoPreview: $("entry-photo-preview"),
    photoChange: $("entry-photo-change"),
    photoRemove: $("entry-photo-remove"),
    photoShared: $("entry-photo-shared"),
    photoNote: $("entry-photo-note"),
    photoTitle: $("entry-photo-title"),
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

    // Activity Category tiles (Figma 421:1292) and Intake Type chips (303:1267), once. Native
    // radios: the group is one tab stop, arrow keys move and select, and the form reset clears them.
    els.activity.innerHTML = careLog.ACTIVITIES.map(
      (a) => `<label class="tag-option care-log-tile entry-tile"><input type="radio" name="activity" value="${esc(a.id)}" /><span><span class="care-log-tile-icon entry-tile-icon" aria-hidden="true"><img src="assets/category-${esc(a.id)}.svg" alt="" width="20" height="20" /></span>${esc(a.label)}</span></label>`
    ).join("");
    els.intake.innerHTML = careLog.INTAKE_TYPES.map(
      (t) => `<label class="tag-option entry-chip"><input type="radio" name="intake" value="${esc(t.id)}" /><span>${esc(t.label)}</span></label>`
    ).join("");
    const activityValue = () => (els.form.querySelector('input[name="activity"]:checked') || {}).value || "";
    const intakeValue = () => (els.form.querySelector('input[name="intake"]:checked') || {}).value || "";
    function setRadio(name, value) {
      els.form.querySelectorAll(`input[name="${name}"]`).forEach((input) => {
        input.checked = input.value === value;
      });
    }

    // Offered Portion / Portion Eaten steppers: the stored text is the truth; its place on the
    // list (js/care-log.js portionScale) depends on the Intake Type.
    const portions = { offered: "", eaten: "" };
    const PORTION_NAMES = { offered: "Offered Portion", eaten: "Portion Eaten" };
    function renderStepper(field) {
      const box = els[field];
      const scale = careLog.portionScale(field, intakeValue() || null);
      const text = portions[field];
      const index = careLog.portionIndex(scale, text);
      box.querySelector(".entry-stepper-text").textContent = text || "Not set";
      box.classList.toggle("is-empty", !text);
      // 0 is "not set"; a saved value that is not on the list reads as itself.
      box.setAttribute("aria-valuemin", "0");
      box.setAttribute("aria-valuemax", String(scale.values.length));
      box.setAttribute("aria-valuenow", String(index === null ? 0 : index + 1));
      box.setAttribute("aria-valuetext", text || "Not set");
      const row = box.parentElement;
      row.querySelector('[data-step="-1"]').disabled = !text;
      row.querySelector('[data-step="1"]').disabled = index !== null && index === scale.values.length - 1;
    }
    function renderSteppers() {
      renderStepper("offered");
      renderStepper("eaten");
    }
    function stepTo(field, nextIndex, announce) {
      const scale = careLog.portionScale(field, intakeValue() || null);
      portions[field] = careLog.portionText(scale, nextIndex);
      renderStepper(field);
      setError("");
      if (announce) els.stepperLive.textContent = `${PORTION_NAMES[field]}: ${portions[field] || "Not set"}`;
    }
    function step(field, delta, announce) {
      const scale = careLog.portionScale(field, intakeValue() || null);
      stepTo(field, careLog.stepPortion(scale, careLog.portionIndex(scale, portions[field]), delta), announce);
    }

    // The optional photo: a new file (posted on save), or the photo message already attached.
    // postedId: a photo posted by a save that then failed, sent again instead of a second upload.
    const photo = { file: null, messageId: null, url: null, postedId: null };
    function photoPathOf(messageId) {
      const item = (shift.state.gallery || []).find((g) => g.id === messageId);
      return item && item.photoPath && !item.photoRemoved ? item.photoPath : null;
    }
    function clearPhotoUrl() {
      if (photo.url && photo.url.startsWith("blob:") && photo.file) URL.revokeObjectURL(photo.url);
      photo.url = null;
    }
    function renderPhoto() {
      const has = Boolean(photo.file || photo.messageId);
      const st = shift.state;
      // A new photo is a photo message, which needs an open shift (stamp_message) and the family's
      // Allow photos on (Family info). With it off, a photo already on the entry stays.
      const off = st.photosAllowed === false;
      const canAddPhoto = Boolean(st.active) && !off;
      const unsaved = Boolean(photo.file || photo.postedId);
      els.photoChosen.hidden = !has;
      els.photoAdd.hidden = has || !canAddPhoto;
      els.photoChange.hidden = !canAddPhoto;
      // A photo already posted is shared in the family album; taking it off the entry doesn't
      // unshare it, so say so (a parent can remove it from the album).
      const posted = Boolean(photo.postedId || (photo.messageId && !photo.file));
      els.photoRemove.textContent = posted ? "Remove from entry" : "Remove photo";
      els.photoShared.hidden = !posted;
      let note = "";
      if (off && (!has || unsaved)) note = unsaved ? `${PHOTOS_OFF_TEXT} Remove this photo to save the entry.` : PHOTOS_OFF_TEXT;
      else if (!canAddPhoto && !has) note = "Photos can be added while the shift is open.";
      els.photoNote.textContent = note;
      els.photoNote.hidden = !note;
      if (!has) {
        els.photoPreview.removeAttribute("src");
        return;
      }
      els.photoPreview.hidden = false;
      if (photo.url) {
        els.photoPreview.src = photo.url;
        return;
      }
      const path = photoPathOf(photo.messageId);
      els.photoPreview.removeAttribute("src");
      els.photoPreview.hidden = !path;
      if (!path) {
        // A parent removed it (or it is past the album's limit): say so instead of a broken image.
        els.photoNote.textContent = "The attached photo is no longer available.";
        els.photoNote.hidden = false;
        return;
      }
      els.photoPreview.alt = "The photo attached to this entry";
      const wanted = photo.messageId;
      Promise.resolve(shift.photoUrl(path))
        .then((url) => {
          if (url && photo.messageId === wanted && !photo.file) {
            photo.url = url;
            els.photoPreview.src = url;
          }
        })
        .catch(() => {});
    }
    function resetPhoto(messageId) {
      clearPhotoUrl();
      photo.file = null;
      photo.messageId = messageId || null;
      photo.postedId = null;
      renderPhoto();
    }

    // ------------------------------------------------------------ text helpers

    // "Today, 3:00 PM - 7:00 PM" when today's schedule has a window, else "Today · Started 5:35 PM".
    function cardLine(st) {
      if (!st.visit) return "No session yet";
      const windowText = careLog.shiftWindowText(data.appointments);
      // The local day the shift started (js/shift-day.js), not visit.date: that is the UTC day, so
      // an evening shift in the US would read as "Tomorrow".
      const day = dayLabel(shiftDays.shiftDayKey(st.visit));
      if (windowText && day === "Today") return `${day}, ${windowText}`;
      const parts = [day];
      if (st.visit.startedAt) parts.push(`Started ${ui.shortTime(st.visit.startedAt)}`);
      if (st.visit.endedAt) parts.push(`Ended ${ui.shortTime(st.visit.endedAt)}`);
      return parts.filter(Boolean).join(" · ");
    }

    // 'YYYY-MM-DD' -> "Today", "Yesterday", "Tomorrow", or "Mon, Nov 3" (js/shift-day.js).
    function dayLabel(iso) {
      return shiftDays.relativeDayLabel(iso);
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
      // The album link starts hidden (care-log.html) and shows for sitters only once the family's
      // Allow photos is known to be on, so it never appears and then vanishes. Parents always
      // have it. The shift state's photosAllowed is a placeholder true until it has loaded.
      const album = showAlbum({ role: isParent ? "parent" : "caretaker", photosAllowed: st.loaded ? st.photosAllowed : undefined });
      els.hubAlbum.hidden = !album;
      els.hubHeading.textContent = isParent ? "Your family’s care log" : "Your current sit";
      els.hubCopy.textContent = album
        ? "Choose a child to open their log, or browse family photos."
        : "Choose a child to open their log.";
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
              <span class="session-log-avatar care-hub-avatar"${window.CareNestChildPhoto.attr(c)} aria-hidden="true">${esc(initials(c))}</span>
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
      // A photo attached to an entry shows on that entry, not again as a Photo Update.
      const photos = careLog.photoEntries(
        (st.gallery || []).filter((p) => visitId && p.visitId === visitId),
        careLog.linkedPhotoIds(st)
      );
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
        ? `<li class="session-log-kid"><span class="session-log-avatar"${window.CareNestChildPhoto.attr(kid)} aria-hidden="true">${esc(initials(kid))}</span><span class="session-log-kid-text"><span class="session-log-kid-name">${esc(displayName(kid))}</span>${kidDetails(kid)}</span></li>`
        : "";

      const items = childTimeline();
      renderFilters(items);
      const shown = items.filter((e) => filter === "all" || e.activity === filter);
      els.logCount.textContent = `${items.length} ${items.length === 1 ? "entry" : "entries"} logged`;
      els.list.innerHTML = careLog.sessionLogHtml(shown, { canEdit });
      els.list.hidden = !shown.length;
      hydratePhotos();
      els.empty.hidden = shown.length > 0 || Boolean(st.loadError);
      // The note is about the whole shift, so it shows under every filter.
      renderHandover();
      els.emptyTitle.textContent = "No Entries Logged Yet";
      els.emptyCopy.textContent = isParent
        ? `Notes your sitter adds about ${kid ? firstName(kid) : "your child"} will show up here.`
        : canAdd()
          ? "Tap Log Activity to note meals, naps, moods, or anything the parents should know."
          : "Entries added during a session will show up here.";
    }

    // ------------------------------------------------------------ the handover note

    // Shift Handover Readiness: everyone reads the note; the sitter adds, edits, or clears it
    // while the shift's date is in the window (today UTC plus or minus one day, as the database
    // checks). Parents stay read-only (a product choice; the database would let them write it).
    let handoverEditing = false;
    let handoverSaving = false;
    const canWriteHandover = () => {
      const st = shift.state;
      return (
        !isParent &&
        typeof shift.saveHandoverNote === "function" &&
        st.loaded !== false &&
        !st.loadError &&
        Boolean(st.visit) &&
        Boolean(st.canLog) &&
        careLog.handoverEditable(st.visit)
      );
    };

    // Re-run on every shift update; an open draft is never overwritten.
    function renderHandover() {
      const st = shift.state;
      const note = careLog.handoverText(st.visit);
      const writer = canWriteHandover();
      if (!writer && !handoverSaving) handoverEditing = false;
      const editing = handoverEditing;
      els.handover.hidden = Boolean(st.loadError) || (!note && !writer);
      els.handoverText.textContent = note;
      els.handoverText.hidden = !note || editing;
      els.handoverEmpty.hidden = Boolean(note) || !writer || editing;
      els.handoverAdd.hidden = Boolean(note) || !writer || editing;
      els.handoverEdit.hidden = !note || !writer || editing;
      els.handoverForm.hidden = !editing;
    }

    function setHandoverError(text) {
      els.handoverError.textContent = text || "";
      els.handoverError.hidden = !text;
    }

    function updateHandoverCount() {
      els.handoverCount.textContent = `${els.handoverInput.value.length} / ${careLog.MAX_HANDOVER}`;
    }

    // After the form closes: Edit (a note), Add (no note), or the card's title.
    function focusHandover() {
      if (!els.handoverEdit.hidden) els.handoverEdit.focus();
      else if (!els.handoverAdd.hidden) els.handoverAdd.focus();
      else if (!els.handover.hidden) els.handoverTitle.focus();
    }

    function openHandover() {
      if (!canWriteHandover()) return;
      handoverEditing = true;
      els.handoverInput.value = careLog.handoverText(shift.state.visit);
      setHandoverError("");
      updateHandoverCount();
      renderHandover();
      els.handoverInput.focus();
    }

    function closeHandover() {
      handoverEditing = false;
      setHandoverError("");
      renderHandover();
      focusHandover();
    }

    els.handoverAdd.addEventListener("click", openHandover);
    els.handoverEdit.addEventListener("click", openHandover);
    els.handoverCancel.addEventListener("click", () => {
      if (!handoverSaving) closeHandover();
    });
    els.handoverInput.addEventListener("input", () => {
      updateHandoverCount();
      setHandoverError("");
    });
    els.handoverForm.addEventListener("submit", (e) => {
      e.preventDefault();
      if (handoverSaving) return;
      const checked = careLog.checkHandover(els.handoverInput.value);
      if (checked.error) {
        setHandoverError(checked.error);
        els.handoverInput.focus();
        return;
      }
      handoverSaving = true;
      els.handoverSave.disabled = true;
      els.handoverSave.textContent = "Saving…";
      setHandoverError("");
      Promise.resolve()
        .then(() => shift.saveHandoverNote(checked.note))
        .then((res) => {
          handoverSaving = false;
          closeHandover();
          const done = checked.note ? "Handover note saved." : "Handover note cleared.";
          ui.announce(res && res.refreshed === false ? `${done} Reload the page to see it.` : done);
        })
        .catch((err) => {
          // The draft stays in the box so the sitter can try again.
          handoverSaving = false;
          setHandoverError(`Your handover note wasn't saved. ${shift.errorMessage(err)}`);
          els.handoverInput.focus();
        })
        .finally(() => {
          handoverSaving = false;
          els.handoverSave.disabled = false;
          els.handoverSave.textContent = "Save";
        });
    });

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

    // Feeding shows the Intake Type and the portions; Play & Learn the location; the others a
    // Logged Detail line. A field that already holds something stays visible, so editing never
    // hides saved text (portions and the Intake Type are saved only for Feeding).
    function showActivityFields() {
      const activity = activityValue();
      els.intakeField.hidden = activity !== "feeding";
      els.portions.hidden = activity !== "feeding" && !portions.offered && !portions.eaten;
      els.locationField.hidden = activity !== "play" && !els.location.value;
      els.detailField.hidden = activity === "feeding" && !els.detail.value;
      renderSteppers();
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
        setRadio("activity", log.activity || "");
        setRadio("intake", log.intakeType || "");
        els.name.value = log.title || "";
        els.time.value = careLog.timeInputValue(log.activityAt || log.createdAt);
        portions.offered = log.offered || "";
        portions.eaten = log.eaten || "";
        resetPhoto(log.photoMessageId);
        els.location.value = log.location || "";
        els.detail.value = log.detail || "";
        els.note.value = log.note || "";
        els.title.textContent = `Edit Care for ${kid ? firstName(kid) : "your child"}`;
        els.saveText.textContent = "Save Changes";
        els.foot.hidden = true;
      } else {
        portions.offered = "";
        portions.eaten = "";
        resetPhoto(null);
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
        const firstTile = els.form.querySelector('input[name="activity"]:checked') || els.form.querySelector('input[name="activity"]');
        if (firstTile) firstTile.focus();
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
      // The shift opening or closing, or a parent turning Allow photos on or off, changes the
      // open form's photo field.
      if (!els.entryView.hidden) renderPhoto();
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
      resetPhoto(null);
      setError("");
      closeForm();
    });
    els.form.addEventListener("change", (e) => {
      if (e.target.name !== "activity" && e.target.name !== "intake") return;
      setError("");
      showActivityFields();
    });
    // Steppers: - / + buttons, and the spinbutton's keys (Up/Down, Home = not set, End = most).
    els.portions.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-step]");
      if (!btn || btn.disabled) return;
      step(btn.closest("[data-portion]").dataset.portion, Number(btn.dataset.step), true);
    });
    els.portions.addEventListener("keydown", (e) => {
      const box = e.target.closest('[role="spinbutton"]');
      if (!box) return;
      const field = box.closest("[data-portion]").dataset.portion;
      const scale = careLog.portionScale(field, intakeValue() || null);
      if (e.key === "ArrowUp" || e.key === "ArrowRight") step(field, 1, false);
      else if (e.key === "ArrowDown" || e.key === "ArrowLeft") step(field, -1, false);
      else if (e.key === "Home") stepTo(field, -1, false);
      else if (e.key === "End") stepTo(field, scale.values.length - 1, false);
      else return;
      e.preventDefault();
    });
    els.photoAdd.addEventListener("click", () => els.photoFile.click());
    els.photoChange.addEventListener("click", () => els.photoFile.click());
    els.photoRemove.addEventListener("click", () => {
      resetPhoto(null);
      setError("");
      // Focus goes back to "Add Photo" when it shows. When it doesn't (the shift is closed to new
      // photos), the note saying why takes focus (tabindex -1), or the section heading if empty.
      if (!els.photoAdd.hidden) els.photoAdd.focus();
      else (els.photoNote.hidden || !els.photoNote.textContent ? els.photoTitle : els.photoNote).focus();
    });
    els.photoFile.addEventListener("change", () => {
      const file = els.photoFile.files && els.photoFile.files[0];
      els.photoFile.value = ""; // choosing the same photo again still fires change
      if (!file) return;
      if (!/^image\//.test(file.type || "")) {
        setError("That file isn't a photo. Choose a JPEG, PNG, or WebP image.");
        return;
      }
      clearPhotoUrl();
      photo.file = file;
      photo.messageId = null;
      photo.postedId = null;
      photo.url = URL.createObjectURL(file);
      els.photoPreview.alt = "The photo you chose for this entry";
      setError("");
      renderPhoto();
      els.photoRemove.focus();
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
      intake: els.intake.querySelector("input"),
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
        activity: activityValue() || null,
        title: els.name.value,
        activityAt: careLog.timeOnDay(els.time.value, base),
        offered: portions.offered,
        eaten: portions.eaten,
        intakeType: intakeValue() || null,
        // A photo already posted by a failed save is sent by id, not uploaded again.
        photoFile: photo.postedId ? null : photo.file,
        photoMessageId: photo.postedId || (photo.file ? null : photo.messageId),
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
        .then((res) => {
          els.form.reset();
          resetPhoto(null);
          closeForm();
          const saved = editing ? "Changes saved." : `Entry saved for ${displayName(kid)}.`;
          ui.announce(res && res.refreshed === false ? `${saved} Reload the page to see it.` : saved);
        })
        .catch((err) => {
          if (err && err.postedPhotoId) {
            photo.postedId = err.postedPhotoId;
            renderPhoto(); // the photo is shared now, so the form says it stays in the album
          }
          // What was typed stays in the form so the sitter can try again.
          setError(careLog.saveErrorText({ editing, photoFailed: Boolean(err && err.photoUploadFailed) }, shift.errorMessage(err)));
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
