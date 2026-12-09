// CareNestStore — the ?demo=1 backend (completions, messages, shift) in sessionStorage.
// Signed-in people use Supabase through js/shift-data.js; parent.js still reads this store until
// the parent side moves (T3b-2). The image helpers at the bottom are shared by both backends.
(function () {
  // The key is per person and chosen by the auth guard (js/auth.js): "carenest:v1:<user id>" or
  // "carenest:demo:v1:<demo family>". Until it is set (or when signed out) reads are empty and writes fail.
  // Pages without the guard (none ship today) fall back to the demo key.
  function storageKey() {
    const auth = window.CareNestAuth;
    return auth ? auth.storeKey : "carenest:demo:v1";
  }
  const listeners = new Set();
  const PHOTOS_OFF_TEXT = "Photos are turned off for this family.";

  class StoreError extends Error {
    constructor(code, message) {
      super(message);
      this.code = code; // "quota" | "shift_ended" | "task_not_completed"
    }
  }

  function emptyState() {
    // reads/saves/insights are keyed by message id; each value is shaped like a future row
    // (message_reads, saved_photos, photo_insights).
    // logs mirror care_logs rows (append-only; SI-28).
    // settings mirror households.moment_prompts / photos_allowed (Family info; both on).
    return {
      completions: {},
      messages: [],
      shift: null,
      reads: {},
      saves: {},
      insights: {},
      logs: [],
      settings: { momentPrompts: true, photosAllowed: true },
    };
  }

  // Demo data ("carenest:demo:*") lives in sessionStorage: it lasts while the tab is open and is
  // gone when the tab closes, so each tester starts from the same demo family.
  function isDemoKey(key) {
    return String(key).startsWith("carenest:demo:");
  }

  function storageFor(key) {
    return isDemoKey(key) ? sessionStorage : localStorage;
  }

  function read() {
    const key = storageKey();
    if (!key) return emptyState();
    try {
      const parsed = JSON.parse(storageFor(key).getItem(key));
      if (parsed && typeof parsed === "object") {
        return Object.assign(emptyState(), parsed);
      }
      // First read in this tab: start from the demo family's care log, check-offs, and messages.
      const demo = window.CareNestDemo;
      const seed = isDemoKey(key) && demo && demo.shiftSeed ? demo.shiftSeed() : null;
      if (seed) {
        const state = Object.assign(emptyState(), seed);
        storageFor(key).setItem(key, JSON.stringify(state));
        return state;
      }
    } catch (e) {
      /* corrupt or unavailable storage: fall through to a fresh state */
    }
    return emptyState();
  }

  function editableFields(entry) {
    return {
      note: entry.note || "",
      activity: entry.activity || null,
      title: entry.title || "",
      activityAt: entry.activityAt || null,
      offered: entry.offered || "",
      eaten: entry.eaten || "",
      // 20261203200000: the Feeding Intake Type, and the attached photo message (its id).
      intakeType: entry.activity === "feeding" ? entry.intakeType || null : null,
      photoMessageId: entry.photoMessageId || null,
      location: entry.location || "",
      detail: entry.detail || "",
    };
  }

  function write(state) {
    const key = storageKey();
    if (!key) throw new Error("Please sign in again.");
    try {
      storageFor(key).setItem(key, JSON.stringify(state));
    } catch (e) {
      if (e && (e.name === "QuotaExceededError" || e.code === 22)) {
        throw new StoreError(
          "quota",
          "This device is out of storage space for CareNest, so this wasn't saved."
        );
      }
      throw e;
    }
    notify();
  }

  function notify() {
    listeners.forEach((fn) => fn());
  }

  // Fires for writes from other tabs (sitter tab + parent tab in one browser).
  window.addEventListener("storage", (e) => {
    if (e.key === null || e.key === storageKey()) notify();
  });

  function newId() {
    return (crypto.randomUUID && crypto.randomUUID()) ||
      `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  }

  function newShift(now) {
    // The photo check-in prompt lands at a random 1–5 minutes after the shift starts (demo timing).
    const delay = (60 + Math.floor(Math.random() * 241)) * 1000;
    return { id: newId(), startedAt: now, endedAt: null, momentAt: now + delay, events: [] };
  }

  function requireActiveShift(state) {
    if (!state.shift || state.shift.endedAt) {
      throw new StoreError(
        "shift_ended",
        "This shift has ended. Photos can't be added after a shift."
      );
    }
  }

  // Demo mirror of the database's photos_off refusal (Allow photos off in Family info).
  function requirePhotosAllowed(state) {
    if (state.settings && state.settings.photosAllowed === false) {
      throw new StoreError("photos_off", PHOTOS_OFF_TEXT);
    }
  }

  function isPhotoDataUrl(value) {
    return typeof value === "string" && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(value);
  }

  function isPhotoMessage(state, id) {
    return state.messages.some(
      (m) => m.id === id && (m.kind === "task_proof" || m.kind === "moment")
    );
  }

  const api = {
    StoreError,
    isPhotoDataUrl,

    // The family's photo settings (demo mirror of households.moment_prompts / photos_allowed):
    // { momentPrompts, photosAllowed }, both on unless the demo parent turned one off.
    getPhotoSettings() {
      const settings = read().settings || {};
      return { momentPrompts: settings.momentPrompts !== false, photosAllowed: settings.photosAllowed !== false };
    },

    setPhotoSettings(values) {
      const state = read();
      const next = Object.assign({}, api.getPhotoSettings(), state.settings);
      if (values && typeof values.momentPrompts === "boolean") next.momentPrompts = values.momentPrompts;
      if (values && typeof values.photosAllowed === "boolean") next.photosAllowed = values.photosAllowed;
      state.settings = next;
      write(state);
      return api.getPhotoSettings();
    },

    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },

    // Starts a shift on first visit so the demo always has one in progress.
    getShift() {
      const state = read();
      if (!state.shift) {
        state.shift = newShift(Date.now());
        try {
          if (storageKey()) storageFor(storageKey()).setItem(storageKey(), JSON.stringify(state));
        } catch (e) {
          /* still return the in-memory shift */
        }
      }
      return state.shift;
    },

    isShiftActive() {
      return !api.getShift().endedAt;
    },

    endShift() {
      const state = read();
      if (!state.shift) state.shift = newShift(Date.now());
      if (!state.shift.endedAt) {
        state.shift.endedAt = Date.now();
        state.shift.events = (state.shift.events || []).concat({ kind: "ended", at: state.shift.endedAt });
      }
      write(state);
      return state.shift;
    },

    // Demo mirror of reopen_visit(): history is kept, the end is cleared.
    reopenShift() {
      const state = read();
      if (!state.shift || !state.shift.endedAt) return;
      state.shift.events = (state.shift.events || []).concat({ kind: "reopened", at: Date.now() });
      state.shift.endedAt = null;
      write(state);
    },

    // Demo mirror of the handover note (visits.handoff_note). "" clears it.
    setHandoffNote(note) {
      const state = read();
      if (!state.shift) state.shift = newShift(Date.now());
      state.shift.handoffNote = String(note || "");
      write(state);
    },

    // Demo mirror of an uncheck; logged when it removes an original-shift check after a reopen.
    uncheckTask(taskId, taskTitle) {
      const state = read();
      requireActiveShift(state);
      const completion = state.completions[taskId];
      if (!completion) return;
      const events = state.shift.events || [];
      const ends = events.filter((e) => e.kind === "ended").map((e) => e.at);
      if (ends.length && events.some((e) => e.kind === "reopened") && completion.sentAt <= Math.min.apply(null, ends)) {
        state.shift.events = events.concat({ kind: "unchecked", at: Date.now(), taskTitle });
      }
      delete state.completions[taskId];
      write(state);
    },

    getCompletions() {
      return read().completions;
    },

    getCompletion(taskId) {
      return read().completions[taskId] || null;
    },

    completeTask({ taskId, photoDataUrl, note, tag }) {
      const state = read();
      requireActiveShift(state);
      requirePhotosAllowed(state);
      if (!isPhotoDataUrl(photoDataUrl)) throw new Error("A photo is required.");
      const sentAt = Date.now();
      const completion = {
        taskId,
        photoDataUrl,
        note: note || "",
        tag: tag || "",
        sentAt,
        sender: "sitter",
      };
      state.completions[taskId] = completion;
      // The proof message points at the completion row (like a task_id FK) so the
      // photo is stored once.
      state.messages.push({ id: newId(), kind: "task_proof", taskId, sender: "sitter", sentAt });
      write(state);
      return completion;
    },

    getMessages() {
      return read().messages;
    },

    // Care logs: demo mirror of care_logs. Allowed on an open or ended shift (the demo shift is
    // always in the date window), only for a task checked in it. Never edited or deleted.
    getLogs() {
      return read().logs || [];
    },

    addCareLog({ taskId, category, note, mealAmount, bottleOz, author }) {
      const state = read();
      if (!state.shift) state.shift = newShift(Date.now());
      if (!state.completions[taskId]) {
        throw new StoreError("task_not_completed", "Complete this task before adding details.");
      }
      const log = {
        id: newId(),
        shiftId: state.shift.id,
        taskId,
        category,
        note: note || "",
        mealAmount: mealAmount || null,
        bottleOz: bottleOz == null ? null : bottleOz,
        author: author === "parent" ? "parent" : "sitter",
        createdAt: Date.now(),
      };
      state.logs = (state.logs || []).concat(log);
      write(state);
      return log;
    },

    // Care Log page entry (SI-63): demo mirror of a task-less care_logs row about one child, kept
    // with the child's name as it was (care_logs.child_name). Its author may edit it; never deleted.
    addSessionEntry(entry) {
      const state = read();
      if (!state.shift) state.shift = newShift(Date.now());
      const log = Object.assign(
        {
          id: newId(),
          shiftId: state.shift.id,
          taskId: null,
          childId: entry.childId,
          childName: entry.childName || "",
          category: "note",
          mealAmount: null,
          bottleOz: null,
          author: entry.author === "parent" ? "parent" : "sitter",
          createdAt: Date.now(),
          editedAt: null,
        },
        editableFields(entry)
      );
      state.logs = (state.logs || []).concat(log);
      write(state);
      return log;
    },

    // Demo mirror of editing a Care Log entry (20261203000000): the editable fields only.
    updateSessionEntry(id, entry) {
      const state = read();
      const log = (state.logs || []).find((l) => l.id === id && !l.taskId);
      if (!log) throw new StoreError("entry_not_found", "This entry is no longer available.");
      Object.assign(log, editableFields(entry), { editedAt: Date.now() });
      write(state);
      return log;
    },


    // The photo check-in photo (a "moment"): one per shift, any time after the prompt while the
    // shift is open. Whether the card shows is js/photo-settings.js promptStatus().
    postMoment({ photoDataUrl, body }) {
      const state = read();
      requireActiveShift(state);
      requirePhotosAllowed(state);
      if (!isPhotoDataUrl(photoDataUrl)) throw new Error("A photo is required.");
      const sentAt = Date.now();
      const message = {
        id: newId(),
        kind: "moment",
        body: String(body || "").trim(),
        photo: photoDataUrl,
        shiftId: state.shift.id,
        sender: "sitter",
        sentAt,
      };
      state.messages.push(message);
      write(state);
      return message;
    },

    // Photo message (gallery "+"): a sitter's chat message with a photo; the caption may be empty.
    postPhoto({ photoDataUrl, body }) {
      const state = read();
      requireActiveShift(state);
      requirePhotosAllowed(state);
      if (!isPhotoDataUrl(photoDataUrl)) throw new Error("A photo is required.");
      const message = {
        id: newId(),
        kind: "chat",
        body: String(body || "").trim(),
        photo: photoDataUrl,
        shiftId: state.shift.id,
        sender: "sitter",
        sentAt: Date.now(),
      };
      state.messages.push(message);
      write(state);
      return message;
    },

    // A parent's album photo (gallery Add Photo): a chat message with a photo and no shift, so
    // it works with or without a shift. Allow photos off refuses it, like every new photo.
    postFamilyPhoto({ photoDataUrl, body }) {
      const state = read();
      requirePhotosAllowed(state);
      if (!isPhotoDataUrl(photoDataUrl)) throw new Error("A photo is required.");
      const message = {
        id: newId(),
        kind: "chat",
        body: String(body || "").trim(),
        photo: photoDataUrl,
        shiftId: null,
        sender: "parent",
        sentAt: Date.now(),
      };
      state.messages.push(message);
      write(state);
      return message;
    },

    // Parent read receipts: messageId -> { messageId, reader, seenAt }.
    getReads() {
      return read().reads;
    },

    markSeen(messageIds, reader = "parent") {
      const state = read();
      const seenAt = Date.now();
      let changed = false;
      messageIds.forEach((id) => {
        if (state.reads[id] || !isPhotoMessage(state, id)) return;
        state.reads[id] = { messageId: id, reader, seenAt };
        changed = true;
      });
      if (changed) write(state);
    },

    // Parent album: messageId -> { messageId, savedBy, savedAt }.
    getSaves() {
      return read().saves;
    },

    savePhoto(messageId, savedBy = "parent") {
      const state = read();
      if (!isPhotoMessage(state, messageId)) throw new Error("That photo is no longer available.");
      state.saves[messageId] = { messageId, savedBy, savedAt: Date.now() };
      write(state);
    },

    unsavePhoto(messageId) {
      const state = read();
      if (!state.saves[messageId]) return;
      delete state.saves[messageId];
      write(state);
    },

    // Concept-only "insight" on a photo. source is always "concept_demo": nothing analyses
    // the image; a demo control sets the text by hand.
    getInsights() {
      return read().insights;
    },

    setConceptAlert(messageId, text) {
      const state = read();
      if (!isPhotoMessage(state, messageId)) return;
      state.insights[messageId] = {
        messageId,
        text: String(text),
        source: "concept_demo",
        createdAt: Date.now(),
      };
      write(state);
    },

    clearConceptAlerts() {
      const state = read();
      state.insights = {};
      write(state);
    },

    // Dev-only helpers (UI shows them on localhost only).
    triggerMomentNow() {
      const state = read();
      if (!state.shift) state.shift = newShift(Date.now());
      state.shift.momentAt = Date.now();
      write(state);
    },

    resetShift() {
      // A new shift keeps the family's photo settings (they belong to the family, not the shift).
      const settings = api.getPhotoSettings();
      const state = emptyState();
      state.settings = settings;
      state.shift = newShift(Date.now());
      write(state);
    },
  };

  // Downscale any image Blob to a JPEG data URL (longest side <= maxSide) so a shift's
  // worth of photos fits in localStorage's ~5MB.
  api.downscaleImage = function (blob, maxSide = 1280, quality = 0.82) {
    return loadImage(blob).then((img) => {
      const canvas = drawScaled(img, maxSide);
      if (img.close) img.close();
      return canvas.toDataURL("image/jpeg", quality);
    });
  };

  // Same downscale, as a JPEG Blob for upload to Storage.
  api.downscaleImageBlob = function (blob, maxSide = 1280, quality = 0.82) {
    return loadImage(blob).then((img) => {
      const canvas = drawScaled(img, maxSide);
      if (img.close) img.close();
      return new Promise((resolve, reject) => {
        canvas.toBlob(
          (out) => (out ? resolve(out) : reject(new Error("That photo couldn't be prepared. Try another."))),
          "image/jpeg",
          quality
        );
      });
    });
  };

  function loadImage(blob) {
    if (window.createImageBitmap) return createImageBitmap(blob);
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error("That file isn't an image we can read."));
      };
      img.src = url;
    });
  }

  function drawScaled(source, maxSide) {
    const w = source.width || source.videoWidth;
    const h = source.height || source.videoHeight;
    const scale = Math.min(1, maxSide / Math.max(w, h));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    canvas.getContext("2d").drawImage(source, 0, 0, canvas.width, canvas.height);
    return canvas;
  }

  api.drawScaled = drawScaled;
  api.loadImage = loadImage;

  window.CareNestStore = api;
})();
