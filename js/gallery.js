// Family photo album (gallery.html, Figma 2065:978): every photo of the family's shifts (task
// updates, shared moments, moments), oldest first and grouped by shift, with a source filter.
// The sitter shares a moment (SI-99): Add Photo opens the photo/file picker, then a preview
// screen with an optional caption (Figma 2143:1836); a failed upload keeps the photo and caption
// for another try (2143:1891). A shared moment is a photo message of the current shift, so it
// also shows in that shift's Care Log. A parent can remove any photo; removed photos (tombstones)
// are not shown. A parent adds photos too, at any time (20261213000000): the same picker, preview
// and caption, saved to the album with no shift and grouped by the day they were added
// (js/album-groups.js). Nobody adds photos while Allow photos is off (canAddPhotos). All text
// goes in through textContent, never as HTML.
(function () {
  const ui = window.CareNestUI;
  const emptyStates = window.CareNestEmptyState;
  if (document.body.dataset.page !== "gallery" || !ui || !window.CareNestShift || !emptyStates || !window.CareNestAlbumGroups) return;

  const SOURCE_LABELS = { task: "Task update", message: "Shared moment", moment: "Photo check-in", family: "From a parent" };
  const groupsApi = window.CareNestAlbumGroups;
  const SHARE_FAILED = "Your photo couldn’t be shared. Please try again.";
  const EMPTY_FILTER_TEXT = "No photos in this category yet.";
  const SHIFT_LOCKED_TEXT = "This shift has ended. Photos can't be added after a shift.";
  const PHOTOS_OFF_TEXT = window.CareNestPhotoSettings
    ? window.CareNestPhotoSettings.PHOTOS_OFF_TEXT
    : "Photos are turned off for this family.";

  const list = document.getElementById("gallery-list");
  const filter = document.querySelector(".gallery-filter");
  const status = document.getElementById("gallery-status");
  const locked = document.getElementById("gallery-locked");
  const addBox = document.getElementById("gallery-add");
  const fab = document.getElementById("gallery-fab");
  const fileInput = document.getElementById("gallery-file");
  const albumView = document.getElementById("album-view");
  const form = document.getElementById("share-view");
  const preview = document.getElementById("gallery-preview");
  const caption = document.getElementById("gallery-caption");
  const shareAlert = document.getElementById("share-alert");
  const shareError = document.getElementById("share-error");
  const sendBtn = document.getElementById("gallery-send");
  const changeBtn = document.getElementById("share-change");
  const clearBtn = document.getElementById("share-clear");
  const back = document.getElementById("gallery-back");
  const familyHeading = document.getElementById("album-family");

  let backend = null;
  let pendingFile = null;
  let previewUrl = null;
  let sending = false;
  let newestShownId = null;
  let photoObserver = null;
  // After a removal: where focus goes once the list re-renders without the removed card.
  let pendingFocus = null;

  window.CareNestShift.ready.then((b) => {
    backend = b;
    const isParent = backend.role === "parent";
    if (isParent) ui.renderParentNav("care-log");
    else ui.renderSitterNav("care-log");
    // Back to the Care Log home, keeping ?demo=1 / ?as=parent.
    const params = new URLSearchParams(window.location.search);
    params.delete("child");
    back.href = `care-log.html${params.toString() ? `?${params}` : ""}`;
    const data = window.CareNestData || {};
    const kidsApi = window.CareNestChildren;
    if (data.familyName) {
      familyHeading.textContent = kidsApi && kidsApi.familyBase ? `${kidsApi.familyBase(data.familyName)} Family` : data.familyName;
    }
    if (isParent) {
      // The parent nav has no Album tab (Figma: five tabs); saved photos are reached from here.
      const saved = document.getElementById("gallery-saved");
      if (saved) saved.hidden = false;
      // Parents add album photos at any time, no shift needed.
      document.getElementById("share-card-title").textContent = "Add to the album";
      document.getElementById("share-card-copy").textContent =
        "Add your own photos of the children. Everyone in the family, your sitters too, can see them here.";
      document.getElementById("share-sub").textContent = "Your photo will be added to the family photo album.";
      addBox.hidden = false;
      initAdd();
    }
    else {
      addBox.hidden = false;
      initAdd();
      // Allow photos off: sitters have no album. Send them Home, now or the moment a parent turns
      // photos off while this page is open. Nothing is deleted; the album is back when it's on.
      backend.subscribe(leaveIfNoAlbum);
      if (leaveIfNoAlbum()) return;
    }
    filter.addEventListener("change", render);
    list.addEventListener("click", onListClick);
    backend.subscribe(render);
    render();
  });

  // Sitter only: replace this page with Home (keeping ?demo=1) once the loaded settings say the
  // album is hidden (js/photo-settings.js showAlbum). Returns true when it left.
  function leaveIfNoAlbum() {
    const st = backend.state;
    if (!st.loaded || st.loadError) return false;
    const settings = window.CareNestPhotoSettings;
    const show = settings ? settings.showAlbum({ role: backend.role, photosAllowed: st.photosAllowed }) : st.photosAllowed !== false;
    if (show) return false;
    const params = new URLSearchParams(window.location.search);
    ["child", "as"].forEach((k) => params.delete(k));
    const query = params.toString();
    window.location.replace(`index.html${query ? `?${query}` : ""}`);
    return true;
  }

  function setStatus(text) {
    status.textContent = text || "";
  }

  // "Wed, Oct 15" from 'YYYY-MM-DD'.
  function dayLabel(isoDate) {
    if (!isoDate) return "Earlier shift";
    const [y, m, d] = String(isoDate).split("-").map(Number);
    return new Date(y, m - 1, d).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
  }

  function altText(item) {
    if (item.source === "family") return item.body ? `Photo from ${item.senderName}: ${item.body}` : `Photo from ${item.senderName}`;
    if (item.source === "task") return `Task update: ${item.title}`;
    if (item.source === "message") return item.body ? `Shared moment: ${item.body}` : `Shared moment from ${item.senderName}`;
    return item.body ? `Photo check-in: ${item.body}` : "Photo check-in";
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // The empty album names the family's children (CareNestChildren.albumEmptyText).
  function emptyText() {
    const data = window.CareNestData || {};
    const kidsApi = window.CareNestChildren;
    if (kidsApi && kidsApi.albumEmptyText) return kidsApi.albumEmptyText(data.children);
    return "No photos yet. Capture a moment with your children!";
  }

  // mascot: the empty album shows the chick (decorative) above the copy instead of the icon.
  function emptyState(text, mascot) {
    const box = el("div", "empty-state gallery-empty");
    if (mascot) {
      box.classList.add("gallery-empty--mascot");
      const chick = el("img", "empty-mascot");
      chick.src = "assets/mascot-chick.png";
      chick.alt = "";
      chick.width = 64;
      chick.height = 64;
      chick.setAttribute("aria-hidden", "true");
      box.appendChild(chick);
    }
    box.appendChild(el("p", "", text));
    return box;
  }

  // position: { index, count, day } within the item's shift, for a unique Remove button name.
  function photoCard(item, isParent, position) {
    const li = el("li", "gallery-item");
    const figure = el("figure", "gallery-card");
    const img = el("img", "msg-photo gallery-photo");
    img.alt = altText(item);
    img.dataset.photoPath = item.photoPath;
    img.dataset.order = String(position.order);
    figure.appendChild(img);

    const cap = el("figcaption", "gallery-caption");
    cap.appendChild(el("span", `tag-chip gallery-source is-${item.source}`, SOURCE_LABELS[item.source]));
    if (item.source === "task") cap.appendChild(el("p", "gallery-title", item.title));
    if (item.body) cap.appendChild(el("p", "msg-card-note", item.body));
    const meta = el("p", "msg-meta");
    const time = el("time", "", ui.formatTime(item.createdAt));
    time.dateTime = new Date(item.createdAt).toISOString();
    meta.append(`${item.senderName} · `, time);
    cap.appendChild(meta);
    figure.appendChild(cap);

    if (isParent) {
      const remove = el("button", "photo-source-btn gallery-remove", "Remove photo");
      remove.type = "button";
      remove.dataset.removeId = item.id;
      remove.setAttribute(
        "aria-label",
        `Remove photo ${position.index} of ${position.day}: ${altText(item)}, ${ui.formatTime(item.createdAt)}`
      );
      figure.appendChild(remove);
    }
    li.appendChild(figure);
    return li;
  }

  // Object URLs from the private bucket (demo: data URLs); a failed photo gets a text fallback.
  function loadPhoto(img) {
    const fail = () => {
      if (img.isConnected) img.replaceWith(el("p", "photo-removed", "This photo couldn't load."));
    };
    backend
      .photoUrl(img.dataset.photoPath)
      .then((url) => {
        if (url) img.src = url;
        else fail();
      })
      .catch(fail);
  }

  // Pixels between an element and the viewport (0 when on screen).
  function viewportDistance(rect) {
    if (rect.bottom < 0) return -rect.bottom;
    if (rect.top > window.innerHeight) return rect.top - window.innerHeight;
    return 0;
  }

  // Photos load only as they near the viewport: the closest first, and among equally close
  // ones the newest first (the list runs oldest to newest, so a higher order is newer).
  function hydrate(root) {
    const imgs = Array.from(root.querySelectorAll("img[data-photo-path]"));
    if (!("IntersectionObserver" in window)) {
      imgs.reverse().forEach(loadPhoto);
      return;
    }
    const observer = new IntersectionObserver(
      (records) => {
        records
          .filter((r) => r.isIntersecting)
          .sort(
            (a, b) =>
              viewportDistance(a.boundingClientRect) - viewportDistance(b.boundingClientRect) ||
              Number(b.target.dataset.order) - Number(a.target.dataset.order)
          )
          .forEach((r) => {
            observer.unobserve(r.target);
            loadPhoto(r.target);
          });
      },
      { rootMargin: "600px 0px" }
    );
    imgs.forEach((img) => observer.observe(img));
    photoObserver = observer;
  }

  function render() {
    const st = backend.state;
    const isParent = backend.role === "parent";
    const all = (st.gallery || []).filter((p) => p.photoPath);
    const chosen = (filter.querySelector("input:checked") || {}).value || "all";
    const items = chosen === "all" ? all : all.filter((p) => p.source === chosen);

    if (photoObserver) photoObserver.disconnect();
    photoObserver = null;
    // Nothing until the first load is done; an empty state that is already showing stays put
    // (js/empty-state.js), so the chick isn't recreated on every realtime reload.
    const kind = emptyStates.galleryEmptyKind(st, all.length, items.length);
    if (kind === "wait") list.replaceChildren();
    else if (kind) {
      const text = kind === "error" ? st.loadError : kind === "empty" ? emptyText() : EMPTY_FILTER_TEXT;
      emptyStates.show(
        list,
        kind,
        () => emptyState(text, kind === "empty"),
        (node) => {
          const line = node.querySelector("p");
          if (line && line.textContent !== text) line.textContent = text;
        }
      );
    } else {
      list.replaceChildren();
      // One section per shift, and one per day for parents' album photos (no shift), in order
      // of each section's first photo.
      const now = Date.now();
      let n = 0;
      let order = 0;
      groupsApi.groupAlbum(items).forEach((group) => {
        const id = `gallery-shift-${++n}`;
        const day = groupsApi.groupLabel(group, now, dayLabel);
        const section = el("section", "gallery-shift");
        section.setAttribute("aria-labelledby", id);
        const heading = el("h2", "gallery-shift-title", day);
        heading.id = id;
        const grid = el("ul", "gallery-grid");
        group.items.forEach((item, i) =>
          grid.appendChild(photoCard(item, isParent, { index: i + 1, day, order: order++ }))
        );
        section.append(heading, grid);
        list.appendChild(section);
      });
      hydrate(list);
    }

    renderAdd(st);

    // Newest photo at the bottom: scroll to it on first load and whenever a newer one shows up.
    const newest = items.length ? items[items.length - 1].id : null;
    if (newest && newest !== newestShownId) {
      const cards = list.querySelectorAll(".gallery-item");
      cards[cards.length - 1].scrollIntoView({ block: "end" });
    }
    newestShownId = newest;
    applyPendingFocus();
  }

  // ---------- add a photo: a sitter's photo message, or a parent's album photo ----------

  function canAdd(st) {
    const settings = window.CareNestPhotoSettings;
    if (settings) return settings.canAddPhotos({ role: backend.role, photosAllowed: st.photosAllowed });
    return st.photosAllowed !== false;
  }

  function lockText(st) {
    if (st.loaded && st.photosAllowed === false) return PHOTOS_OFF_TEXT;
    // Parents need no shift; only Allow photos (and the first load) gates them.
    if (backend.role === "parent") return st.loaded && !st.loadError && !canAdd(st) ? PHOTOS_OFF_TEXT : "";
    if (st.loadError || st.active) return "";
    if (st.noPlan) return "Your family hasn't set up a schedule yet.";
    if (!st.visit || st.canStart) return "Start your shift to add photos.";
    if (st.tooOld) return "This shift is too old to change. Shifts before yesterday are read-only.";
    if (st.ended) return SHIFT_LOCKED_TEXT;
    return "";
  }

  function renderAdd(st) {
    const reason = st.loaded ? lockText(st) : "";
    // Allow photos off (Family info): no Add Photo at all, just the note where it would be.
    const off = st.loaded && st.photosAllowed === false;
    locked.textContent = reason;
    locked.hidden = !reason;
    locked.classList.toggle("photos-off-note", off);
    fab.hidden = off;
    // aria-disabled (not disabled) keeps the button focusable, so its reason is still read out.
    fab.setAttribute("aria-disabled", String(Boolean(reason) || !st.loaded));
    // A parent changed the setting while a photo was waiting on the share screen.
    if (!form.hidden && !sending && pendingFile) {
      if (off) {
        showShareError(PHOTOS_OFF_TEXT);
        sendBtn.disabled = true;
      } else if (sendBtn.disabled) {
        showShareError("");
        sendBtn.disabled = false;
      }
    }
  }

  function initAdd() {
    fab.addEventListener("click", () => {
      if (fab.getAttribute("aria-disabled") === "true") {
        setStatus(lockText(backend.state));
        return;
      }
      setStatus("");
      fileInput.click();
    });

    fileInput.addEventListener("change", () => {
      const file = fileInput.files && fileInput.files[0];
      fileInput.value = ""; // choosing the same photo again still fires change
      if (!file) return;
      if (!/^image\//.test(file.type || "")) {
        setStatus("That file isn't a photo. Choose a JPEG, PNG, or WebP image.");
        return;
      }
      const fresh = !pendingFile; // Change photo keeps the caption that was typed
      pendingFile = file;
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      previewUrl = URL.createObjectURL(file);
      preview.src = previewUrl;
      if (fresh) caption.value = "";
      showShareError("");
      sendBtn.disabled = false;
      sendBtn.textContent = "Share";
      if (form.hidden) {
        openedShare = true;
        window.location.hash = "share";
      }
      showShare();
      caption.focus();
    });

    changeBtn.addEventListener("click", () => fileInput.click());
    clearBtn.addEventListener("click", () => {
      caption.value = "";
      caption.focus();
    });
    window.addEventListener("hashchange", showShare);
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !form.hidden && !sending) closeShare();
    });
    // The top bar's back arrow leaves the preview first, then the album.
    back.addEventListener("click", (e) => {
      if (form.hidden) return;
      e.preventDefault();
      if (!sending) closeShare();
    });

    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (!pendingFile || sending) return;
      sending = true;
      sendBtn.disabled = true;
      changeBtn.disabled = true;
      sendBtn.textContent = "Sharing…";
      showShareError("");
      const isParent = backend.role === "parent";
      const post = isParent ? backend.postFamilyPhoto : backend.postPhoto;
      post
        .call(backend, { file: pendingFile, body: caption.value })
        .then(() => {
          closeShare();
          setStatus(isParent ? "Photo added to the album." : "Photo shared. It's in today's Care Log for the parents.");
        })
        .catch((err) => {
          // Keep the photo and caption; the button becomes "Try again".
          const detail = backend.errorMessage(err);
          showShareError(detail && !/try again/i.test(detail) ? `${SHARE_FAILED} ${detail}` : SHARE_FAILED);
          sendBtn.textContent = "Try again";
          sendBtn.disabled = false;
          window.scrollTo(0, 0);
        })
        .finally(() => {
          sending = false;
          changeBtn.disabled = false;
        });
    });
  }

  let openedShare = false;

  function showShareError(text) {
    shareError.textContent = text || SHARE_FAILED;
    shareAlert.hidden = !text;
  }

  // #share shows the preview while a photo is chosen; anything else shows the album.
  function showShare() {
    const want = window.location.hash === "#share" && Boolean(pendingFile);
    form.hidden = !want;
    albumView.hidden = want;
    const shareTitle = backend && backend.role === "parent" ? "Add a photo" : "Share a moment";
    document.getElementById("gallery-title").textContent = want ? shareTitle : "Family photo album";
    if (!want && window.location.hash === "#share") {
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
    }
  }

  function closeShare() {
    pendingFile = null;
    preview.removeAttribute("src");
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = null;
    showShareError("");
    if (openedShare && window.location.hash === "#share") {
      openedShare = false;
      window.history.back();
    } else {
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
      showShare();
    }
    fab.focus();
  }

  // ---------- parent: remove a photo ----------

  function removeButton(id) {
    return Array.from(list.querySelectorAll("[data-remove-id]")).find((b) => b.dataset.removeId === id) || null;
  }

  // Once the removed card is gone: the next card's Remove button, else the previous one's, else
  // the page heading (so focus never falls back to the top of the list or the body).
  function applyPendingFocus() {
    if (!pendingFocus || removeButton(pendingFocus.removedId)) return;
    const { next, prev } = pendingFocus;
    pendingFocus = null;
    const target = next.map(removeButton).find(Boolean) || prev.map(removeButton).find(Boolean);
    if (target) {
      target.focus();
      return;
    }
    const heading = document.getElementById("gallery-title");
    heading.tabIndex = -1;
    heading.focus();
  }

  function onListClick(e) {
    const button = e.target.closest("[data-remove-id]");
    if (!button || backend.role !== "parent") return;
    if (!window.confirm("Remove this photo for everyone in the family? This can't be undone.")) return;
    const removedId = button.dataset.removeId;
    const ids = Array.from(list.querySelectorAll("[data-remove-id]")).map((b) => b.dataset.removeId);
    const at = ids.indexOf(removedId);
    button.disabled = true;
    setStatus("");
    backend
      .removePhoto(removedId)
      .then(() => {
        setStatus("Photo removed.");
        pendingFocus = { removedId, next: ids.slice(at + 1), prev: ids.slice(0, at).reverse() };
        applyPendingFocus(); // the list may already have re-rendered; otherwise render() does it
      })
      .catch((err) => {
        button.disabled = false;
        setStatus(backend.errorMessage(err));
        if (err.retry) offerRetry(err.retry);
      });
  }

  // The photo is gone for everyone but its stored file isn't: "Try again" deletes only the file.
  function offerRetry(retry) {
    const again = el("button", "text-btn", "Try again");
    again.type = "button";
    again.addEventListener("click", () => {
      again.disabled = true;
      retry()
        .then(() => {
          setStatus("Photo removed.");
          const heading = document.getElementById("gallery-title"); // the button is gone with the old status
          heading.tabIndex = -1;
          heading.focus();
        })
        .catch((err) => {
          setStatus(backend.errorMessage(err));
          if (err.retry) offerRetry(err.retry);
        });
    });
    status.append(" ", again);
    again.focus();
  }
})();
