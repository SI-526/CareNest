// CareNestShift — the sitter's shift, task checks, proofs, moments, and the message thread.
//
// One module, two backends with the same shape:
//   * Supabase (every signed-in person): visits, task_checks, shift_events, messages, and the
//     private `photos` Storage bucket. The database decides everything that matters (who sent a
//     message, its time, whether a moment is late, whether a shift is open); this file only asks.
//   * Demo (?demo=1 only): js/store.js in localStorage, unchanged in spirit.
//
// Load order: after js/family-data.js and js/store.js, before js/app.js and js/moment.js. Page
// scripts wait on CareNestShift.ready, which resolves to the backend once its first load is done
// (or failed; then state.loadError is set and refresh() retries).
//
// state (read it after ready or in a subscribe() callback):
//   visit     the latest shift of the family's plan, or null
//   active    open and dated yesterday..tomorrow (database UTC date), so photos can be added
//   ended / tooOld / canReopen / canStart / noPlan, lock explanation inputs (planId: the plan they came from)
//   events    shift history [{ kind: ended|reopened|unchecked, at, actorName, taskTitle }]
//   checks    taskId -> { checkedAt, checkedByName, afterReopen, snapshot, proof }
//   moment    this shift's moment (photo check-in) message, or null
//   momentPrompts / photosAllowed  the family's photo settings (js/photo-settings.js), live
//   thread    the household's messages, oldest first (parent page: photo replies and banners)
//   feed      this shift's proofs and moments, newest first (parent page)
//   reads     Set of message ids this person has seen (message_reads)
//   saves     message id -> saved time (this parent's photo_saves)
//   album     this parent's saved photo messages, newest save first
//   flags     message id -> concept flag text (CONCEPT ONLY: typed by a parent, never analysis)
//   logs      this shift's care logs, oldest first [{ id, taskId, childId, childName, category,
//             note, mealAmount, bottleOz, authorName, authorRole, createdAt }] (append-only;
//             SI-28). A Care Log page entry (SI-63) has no taskId, category 'note', and a child.
//   canLog    care logs can be added (a shift dated in the window, open or ended)
//   gallery   the family's photos across shifts, oldest first, removed ones skipped (gallery page):
//             messages plus source (task|message|moment), title, shiftDate ('YYYY-MM-DD')
(function () {
  const auth = window.CareNestAuth;
  const store = window.CareNestStore;
  const family = window.CareNestFamily;
  const careLog = window.CareNestCareLog;
  const page = document.body.dataset.page;
  if (!store || !["home", "carelog", "parent", "gallery"].includes(page)) return;

  const photoSettings = window.CareNestPhotoSettings;
  const PHOTOS_OFF_TEXT = photoSettings ? photoSettings.PHOTOS_OFF_TEXT : "Photos are turned off for this family.";
  const THREAD_LIMIT = 300;
  // ponytail: the gallery shows the newest 500 photos; past that, paginate (load older on scroll).
  const GALLERY_LIMIT = 500;
  const FORMER = "a former member";
  // Demo photos live in localStorage (about 5 MB), so they are stored smaller than real ones.
  const DEMO_PHOTO_SIDE = 640;

  // Server error codes (raise exception '<code>') -> what to tell the person.
  const ERRORS = {
    // Before message_not_found, which it contains: the first code found in the message wins.
    // A Care Log entry's photo (20261203200000_carenest_care_log_intake_photo.sql).
    photo_message_not_found: "That photo can't be attached to this entry. Remove it and add it again.",
    care_logs_photo_message_key: "That photo is already attached to another entry.",
    care_logs_photo_message_id_fkey: "That photo is no longer available. Remove it and add it again.",
    care_logs_intake_type_check: "Choose Bottle / Formula, Snack, or Full Meal.",
    care_logs_intake_feeding: "Intake Type is only for Feeding entries.",
    visit_already_ended: "This shift has already ended.",
    visit_not_ended: "This shift is already open.",
    visit_not_found: "We couldn't find this shift. Reload the page and try again.",
    visit_ended: "This shift has ended. Photos can't be added after a shift.",
    visit_too_old: "This shift is too old to change. Shifts before yesterday are read-only.",
    task_archived: "This task was taken off the schedule, so it can't be checked off.",
    task_not_found: "This task is no longer on the schedule.",
    task_already_done: "This task is already checked off.",
    moment_not_due: "It isn't time for a moment yet.",
    moment_already_posted: "A moment has already been shared for this shift.",
    photo_required: "Please add a photo before sending.",
    // "Allow photos" is off for this family (20261210000000_carenest_photo_settings.sql).
    photos_off: PHOTOS_OFF_TEXT,
    photo_not_found: "The photo didn't finish uploading. Please try again.",
    photo_already_removed: "That photo was already removed.",
    photo_removed: "That photo was removed by a parent.",
    photo_limit_reached: "Photo limit reached for this shift.",
    // The family's sole parent is deleting their account (issue #26): uploads are frozen.
    household_being_deleted: "A parent is deleting this family space, so photos can't be added.",
    moment_photo_too_early: "That photo was taken before the moment prompt. Take a new one now.",
    message_not_found: "That photo is no longer available. Reload the page.",
    reply_not_found: "That photo is no longer available.",
    not_caretaker: "Only the sitter can do that.",
    not_parent: "Only a parent can do that.",
    household_not_found: "Please sign in again.",
    not_authenticated: "Please sign in again.",
    task_not_completed: "Complete this task before adding details.",
    // CHECK constraints on care_logs (Postgres names them in the 23514 message).
    care_logs_not_empty: "No information provided",
    care_logs_bottle_oz_check: "Enter between 0.5 and 16 oz.",
    care_logs_note_check: "Keep the note to 1000 characters or fewer.",
    // Care Log page entries (SI-63, 20261109000000_carenest_care_log_entries.sql).
    child_not_found: "That child is no longer in this family space. Reload the page and pick again.",
    // The child was deleted while the entry was being saved: the composite foreign key fails
    // (23503) before stamp_care_log's own child_not_found check can see it.
    care_logs_child_fkey: "That child is no longer in this family space. Reload the page and pick again.",
    child_required: "Choose which child this entry is about.",
    // Editing a Care Log entry (20261203000000_carenest_care_log_edits.sql).
    entry_not_editable: "This entry can't be changed.",
    care_logs_activity_at: "Pick a time within a day of when the entry was logged.",
    care_logs_title_check: "Keep the title to 120 characters or fewer.",
    care_logs_location_check: "Keep the location to 200 characters or fewer.",
    care_logs_detail_check: "Keep the logged detail to 200 characters or fewer.",
  };

  // A parent's album photo was refused. The generic texts talk about shifts, so this says what
  // the album's limits are instead; known reasons (photos off, account deletion) keep theirs.
  const FAMILY_LIMIT_TEXT = "You've added 30 photos today, the most for one day. Try again tomorrow.";
  function familyPhotoError(err) {
    if (!err || err.friendly || err instanceof store.StoreError) return err;
    const message = String(err.message || err.error || err.msg || "");
    if (message.includes("photo_limit_reached")) return friendly(FAMILY_LIMIT_TEXT);
    if (Object.keys(ERRORS).some((key) => message.includes(key))) return err;
    const status = Number(err.statusCode || err.status || 0);
    if (/row-level security|unauthorized|forbidden/i.test(message) || status === 403) {
      return friendly("Only a parent can add photos to the album. Reload the page and try again.");
    }
    return err;
  }

  const CONNECTION_TEXT = "We couldn't reach CareNest. Check your connection and try again.";

  // A request whose outcome is unknown (#118): it may have been carried out even though no answer
  // came back (no response, a network error, an abort, a timeout, or a 5xx from a proxy or the
  // server). A refusal by the database is definite: a 4xx, or a PostgREST/SQLSTATE code.
  function outcomeUnknown(error, status) {
    if (!error) return false;
    const code = Number(status || error.status || error.statusCode || 0);
    if (code >= 400 && code < 500) return false;
    if (code >= 500) return true;
    return !/^(?:(?=.*\d)[0-9A-Z]{5}|PGRST\d+)$/.test(String(error.code || ""));
  }

  // The same photo picked again: the same File (or one with the same name, size, type and time),
  // or the same data: URL (the Home check-in).
  function samePhoto(a, b) {
    if (a === b) return true;
    if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
    return ["name", "size", "type", "lastModified"].every((k) => a[k] !== undefined && a[k] === b[k]);
  }

  function friendly(message) {
    const err = new Error(message);
    err.friendly = true;
    return err;
  }

  function errorMessage(err) {
    if (!err) return "Something went wrong. Please try again.";
    if (err.friendly || err instanceof store.StoreError) return err.message;
    const message = String(err.message || err.error || err.msg || "");
    const code = Object.keys(ERRORS).find((key) => message.includes(key));
    if (code) return ERRORS[code];
    const status = Number(err.statusCode || err.status || 0);
    if (status === 413 || /maximum allowed size|too large|payload/i.test(message)) {
      return "This photo is too large (5 MB at most). Try a smaller one.";
    }
    if (status === 415 || /mime type|invalid_mime|not supported/i.test(message)) {
      return "That file type isn't supported. Use a JPEG, PNG, or WebP photo.";
    }
    if (/quota/i.test(message)) {
      return "There's no room left for photos on this shift.";
    }
    if (err.code === "23505" || /duplicate key/i.test(message)) {
      return "Today's shift has already started. Reload the page.";
    }
    if (/row-level security|unauthorized|forbidden/i.test(message) || status === 403) {
      return "This shift isn't open for photos right now. Reload the page and try again.";
    }
    if (/fetch|network|load failed/i.test(message) || err.name === "TypeError") {
      return CONNECTION_TEXT;
    }
    return auth ? auth.friendlyError(err) : "Something went wrong. Please try again.";
  }

  // 'YYYY-MM-DD' of the UTC day offset from today (the database's shift-window clock).
  function utcDay(offset) {
    return new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
  }

  function formatTaskTime(value) {
    return family && family.formatTaskTime ? family.formatTaskTime(value) : "";
  }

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

  function dataUrlToBlob(dataUrl) {
    const [head, b64] = dataUrl.split(",");
    const type = (/data:([^;]+)/.exec(head) || [])[1] || "image/jpeg";
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type });
  }

  // Shared by both backends: is the photo check-in card due for this shift? No deadline, and
  // never while the family has Photo check-in or Allow photos off (js/photo-settings.js).
  function momentStatus(state, now) {
    return photoSettings ? photoSettings.promptStatus(state, now) : { state: "none" };
  }

  // The family's photo settings as shift state fields. Signed in: from js/family-data.js
  // (data.photoSettings, refreshed live); demo: from the demo store.
  function settingsState(source) {
    const s = photoSettings ? photoSettings.fromRow(source) : { momentPrompts: true, photosAllowed: true };
    return { momentPrompts: s.momentPrompts, photosAllowed: s.photosAllowed };
  }

  // New photos (uploads, check-in photos, photo messages) need Allow photos on. The database
  // refuses them too; this says why before anything is uploaded.
  function requirePhotos(state) {
    if (state && state.photosAllowed === false) throw friendly(PHOTOS_OFF_TEXT);
  }

  function emptyState() {
    return {
      loaded: false,
      loadError: null,
      visit: null,
      active: false,
      ended: false,
      tooOld: false,
      canReopen: false,
      canStart: false,
      noPlan: false,
      planId: null,
      events: [],
      checks: {},
      moment: null,
      thread: [],
      feed: [],
      reads: new Set(),
      saves: {},
      album: [],
      flags: {},
      logs: [],
      canLog: false,
      gallery: [],
      momentPrompts: true,
      photosAllowed: true,
    };
  }

  // Client-side check before any write; the database enforces the same rules (care_logs CHECKs).
  function checkCareLog(input) {
    if (!careLog) return input;
    const result = careLog.validate(input);
    if (result.error) throw friendly(result.error);
    return Object.assign({ taskId: input.taskId }, result.entry);
  }

  function checkEntry(input, childIds, now) {
    if (!careLog) throw friendly("Something went wrong. Please reload the page.");
    const result = careLog.validateEntry(input, childIds, now);
    if (result.error) throw friendly(result.error);
    return result.entry;
  }

  // The handover note to save (js/care-log.js checkHandover): trimmed, at most 3000 characters.
  // Only the sitter writes it (a product choice; the database would also let a parent), and only
  // while the shift's date is in the window.
  function checkHandoverWrite(role, visit, canLog, text) {
    if (!careLog || !careLog.checkHandover) throw friendly("Something went wrong. Please reload the page.");
    if (role === "parent") throw friendly("Only the sitter writes the handover note.");
    if (!visit) throw friendly("Start your shift on Home before writing a handover note.");
    if (!canLog || !careLog.handoverEditable(visit)) throw friendly(ERRORS.visit_too_old);
    const result = careLog.checkHandover(text);
    if (result.error) throw friendly(result.error);
    return result.note;
  }

  // The editable columns of a Care Log entry (care_logs, 20261203000000 and 20261203200000).
  // photoMessageId: the attached photo message's id, or null for none.
  function entryColumns(entry, photoMessageId) {
    return {
      intake_type: entry.activity === "feeding" ? entry.intakeType || null : null,
      photo_message_id: photoMessageId || null,
      note: entry.note || "",
      activity: entry.activity || null,
      title: entry.title || "",
      activity_at: entry.activityAt ? new Date(entry.activityAt).toISOString() : null,
      offered_portion: entry.offered || "",
      eaten_portion: entry.eaten || "",
      location: entry.location || "",
      detail: entry.detail || "",
    };
  }

  // The photo of a Care Log entry (20261203200000): a new one (input.photoFile) goes through the
  // Gallery's "Share a moment" pipeline, backend.postPhoto() (downscaled and re-encoded, which drops
  // EXIF such as GPS, uploaded to the shift's folder, posted as a photo message; 20 per shift),
  // and the entry links to that message. Otherwise the photo already attached
  // (input.photoMessageId), or none.
  async function entryPhotoId(backend, input) {
    if (input && input.photoFile) {
      let posted;
      try {
        posted = await backend.postPhoto({ file: input.photoFile, body: "" }, { reload: false });
      } catch (err) {
        // The photo, not the entry, failed: the page says so (SI-85).
        const e = err && typeof err === "object" ? err : new Error(String(err || ""));
        e.photoUploadFailed = true;
        throw e;
      }
      return posted.id;
    }
    return (input && input.photoMessageId) || null;
  }

  // After a Care Log entry is written, refresh the page's state. The row is already saved, so a
  // failed refresh must not read as a failed save (a retry would add the entry and its photo twice).
  async function refreshAfterSave(load) {
    try {
      await load();
      return { refreshed: true };
    } catch (e) {
      return { refreshed: false };
    }
  }

  // The entry failed after its new photo was posted: the error carries the message id so the form
  // retries with it (input.photoMessageId) instead of posting the same photo twice. The photo
  // message itself stays (a shared photo, like one from the Gallery).
  function keepPostedPhoto(err, input, photoId) {
    if (err && typeof err === "object" && input && input.photoFile && photoId) err.postedPhotoId = photoId;
    return err;
  }

  // A photo for the gallery: task update (proof), photo message (chat with a photo), moment, or
  // a parent's album photo (chat with a photo and no shift, 20261213000000).
  function galleryItem(m, title, shiftDate) {
    const family = m.kind === "chat" && !m.visitId && m.senderRole === "parent";
    const source = m.kind === "task_proof" ? "task" : m.kind === "moment" ? "moment" : family ? "family" : "message";
    const fallback = source === "task" ? "Task" : source === "moment" ? "Moment" : family ? "Photo" : "Photo message";
    return Object.assign({}, m, { source, title: title || fallback, shiftDate });
  }

  // Proofs and moments of the current shift, newest first, with the check's snapshot title.
  function buildFeed(visitMessages, checks, reopened, firstEnded) {
    return visitMessages
      .filter((m) => m.kind === "task_proof" || m.kind === "moment")
      .map((m) => {
        const check = m.kind === "task_proof" ? checks[m.taskId] : null;
        const own = check && check.proof && check.proof.id === m.id;
        return Object.assign({}, m, {
          title: m.kind === "moment" ? "Moment" : (own && check.snapshot.title) || m.taskTitle || "Task",
          taskTime: own ? check.snapshot.time : m.taskTime,
          afterReopen:
            m.kind === "task_proof" && reopened && firstEnded !== null && m.createdAt > firstEnded,
        });
      })
      .reverse();
  }

  // ---------------------------------------------------------------- Supabase

  const MSG_COLS =
    "id, household_id, visit_id, kind, body, photo_path, task_id, tag, reply_to, sender_id, " +
    "sender_role, created_at, late, photo_removed_by, photo_removed_at, task:tasks(title, time_of_day)";
  // The caller's own read mark, if any (RLS returns only their message_reads rows).
  const READ_COL = ", reads:message_reads(message_id)";

  function createSupabaseBackend(ctx, data) {
    const client = ctx.client;
    const householdId = ctx.household.id;
    const me = ctx.user.id;
    const listeners = new Set();
    const photoCache = new Map(); // Storage path -> Promise<object URL>
    const blobCache = new Map(); // Storage path -> Promise<Blob>
    const blobReady = new Map(); // Storage path -> Blob, once downloaded (for a synchronous share)
    const wantParent = page === "parent" && ctx.role === "parent";
    const wantThread = wantParent;
    // The Care Log page shows this shift's shared photos (SI-99) from the same list.
    const wantGallery = page === "gallery" || page === "carelog";
    let state = emptyState();
    let loadSeq = 0;
    let reloadTimer = null;
    let unknownIds = new Set(); // ids nameOf() didn't find in this load's roster
    const refetchedFor = new Set(); // ids a roster refetch already ran for

    function nameOf(userId) {
      if (!userId) return FORMER;
      const member = (ctx.members || []).find((m) => m.user_id === userId);
      if (!member) unknownIds.add(userId);
      return member ? auth.firstName(member) : FORMER;
    }

    function toMessage(row) {
      return {
        id: row.id,
        kind: row.kind,
        body: row.body || "",
        visitId: row.visit_id,
        taskId: row.task_id,
        taskTitle: row.task ? row.task.title : null,
        taskTime: row.task ? formatTaskTime(row.task.time_of_day) : "",
        tag: row.tag || null,
        replyTo: row.reply_to,
        senderRole: row.sender_role,
        senderName: nameOf(row.sender_id),
        mine: row.sender_id === me,
        createdAt: Date.parse(row.created_at),
        late: Boolean(row.late),
        photoPath: row.photo_path,
        photoRemoved: Boolean(row.photo_removed_at),
        photoRemovedByName: row.photo_removed_at ? nameOf(row.photo_removed_by) : null,
      };
    }

    function notify() {
      listeners.forEach((fn) => fn(state));
    }

    async function load() {
      const seq = ++loadSeq;
      const planId = data.planId;
      let visit = null;
      if (planId) {
        const res = await client
          .from("visits")
          .select("id, visit_date, started_at, started_by, ended_at, ended_by, moment_at, handoff_note")
          .eq("plan_id", planId)
          .order("visit_date", { ascending: false })
          .order("started_at", { ascending: false })
          .limit(1);
        if (res.error) throw res.error;
        visit = (res.data && res.data[0]) || null;
      }

      const none = { data: [] };
      // Parent page: each message carries this person's read mark, so "New" holds for any age.
      const msgCols = wantParent ? MSG_COLS + READ_COL : MSG_COLS;
      const [checksRes, eventsRes, visitMsgsRes, threadRes, savesRes, flagsRes, logsRes, galleryRes] = await Promise.all([
        visit
          ? client
              .from("task_checks")
              .select(
                "task_id, checked_by, checked_at, task_title, task_time_of_day, task_detail, task_location, task_care_note"
              )
              .eq("visit_id", visit.id)
          : { data: [] },
        visit
          ? client
              .from("shift_events")
              .select("kind, task_id, actor_id, created_at, task:tasks(title)")
              .eq("visit_id", visit.id)
              .order("created_at", { ascending: true })
          : { data: [] },
        visit
          ? client
              .from("messages")
              .select(msgCols)
              .eq("visit_id", visit.id)
              .neq("kind", "chat")
              .order("created_at", { ascending: true })
          : { data: [] },
        wantThread
          ? client
              .from("messages")
              .select(msgCols)
              .eq("household_id", householdId)
              .order("created_at", { ascending: false })
              .limit(THREAD_LIMIT)
          : { data: [] },
        // RLS: each person reads only their own saves, and flags of every family they belong
        // to, so both are narrowed to this family's messages (an inner join on the message).
        wantParent
          ? client
              .from("photo_saves")
              .select(`message_id, saved_at, message:messages!inner(${msgCols})`)
              .eq("message.household_id", householdId)
              .order("saved_at", { ascending: false })
              .limit(THREAD_LIMIT)
          : none,
        wantParent
          ? client
              .from("concept_flags")
              .select("message_id, text, message:messages!inner(household_id)")
              .eq("message.household_id", householdId)
          : none,
        visit && (page === "home" || page === "parent" || page === "carelog")
          ? client
              .from("care_logs")
              .select(
                "id, task_id, child_id, child_name, category, note, meal_amount, bottle_oz, author_id, author_role, created_at, activity, title, activity_at, offered_portion, eaten_portion, location, detail, edited_at, intake_type, photo_message_id"
              )
              .eq("visit_id", visit.id)
              .order("created_at", { ascending: true })
          : none,
        // Newest first so the ceiling drops the oldest photos; shown oldest first below.
        wantGallery
          ? client
              .from("messages")
              .select(`${MSG_COLS}, visit:visits(visit_date)`)
              .eq("household_id", householdId)
              .not("photo_path", "is", null)
              .order("created_at", { ascending: false })
              .limit(GALLERY_LIMIT)
          : none,
      ]);
      const failed = [checksRes, eventsRes, visitMsgsRes, threadRes, savesRes, flagsRes, logsRes, galleryRes].find(
        (r) => r.error
      );
      if (failed) throw failed.error;
      // Past shifts show the task as it was checked off (task_checks snapshot), not the live task.
      const galleryRows = (galleryRes.data || []).slice().reverse();
      const proofVisits = Array.from(new Set(galleryRows.filter((r) => r.kind === "task_proof").map((r) => r.visit_id)));
      // 100 ids per request keeps each URL well under PostgREST/proxy limits on a long history.
      const visitChunks = [];
      for (let i = 0; i < proofVisits.length; i += 100) visitChunks.push(proofVisits.slice(i, i + 100));
      const snapshotResults = await Promise.all(
        visitChunks.map((ids) => client.from("task_checks").select("visit_id, task_id, task_title").in("visit_id", ids))
      );
      const snapshotFailed = snapshotResults.find((r) => r.error);
      if (snapshotFailed) throw snapshotFailed.error;
      const snapshotTitles = new Map(
        snapshotResults.flatMap((r) => r.data || []).map((c) => [`${c.visit_id}/${c.task_id}`, c.task_title])
      );
      if (seq !== loadSeq) return; // a newer load is on its way
      unknownIds = new Set();

      const events = (eventsRes.data || []).map((e) => ({
        kind: e.kind,
        at: Date.parse(e.created_at),
        mine: e.actor_id === me,
        actorName: nameOf(e.actor_id),
        taskTitle: e.task ? e.task.title : null,
      }));
      const endedTimes = events.filter((e) => e.kind === "ended").map((e) => e.at);
      const firstEnded = endedTimes.length ? Math.min.apply(null, endedTimes) : null;
      const reopened = events.some((e) => e.kind === "reopened");
      const visitMessages = (visitMsgsRes.data || []).map(toMessage);
      const proofs = visitMessages.filter((m) => m.kind === "task_proof");

      const checks = {};
      (checksRes.data || []).forEach((c) => {
        const at = Date.parse(c.checked_at);
        // complete_task() writes the check and its proof in one transaction, so both carry the
        // same now(). A check with no such proof is a parent's no-photo check-off.
        const proof = proofs.filter((p) => p.taskId === c.task_id && p.createdAt === at).pop() || null;
        checks[c.task_id] = {
          taskId: c.task_id,
          checkedAt: at,
          checkedByName: nameOf(c.checked_by),
          afterReopen: reopened && firstEnded !== null && at > firstEnded,
          snapshot: {
            title: c.task_title,
            time: formatTaskTime(c.task_time_of_day),
            detail: c.task_detail || null,
            location: c.task_location || null,
            careNote: c.task_care_note || null,
          },
          proof,
        };
      });

      const ended = Boolean(visit && visit.ended_at);
      const tooOld = Boolean(visit && visit.visit_date < utcDay(-1));
      const inWindow = Boolean(visit && !tooOld && visit.visit_date <= utcDay(1));
      state = {
        ...settingsState(data.photoSettings),
        loaded: true,
        loadError: null,
        visit: visit
          ? {
              id: visit.id,
              date: visit.visit_date,
              startedAt: Date.parse(visit.started_at),
              startedByName: nameOf(visit.started_by),
              endedAt: visit.ended_at ? Date.parse(visit.ended_at) : null,
              endedByName: visit.ended_at ? nameOf(visit.ended_by) : null,
              momentAt: Date.parse(visit.moment_at),
              handoffNote: visit.handoff_note || "",
            }
          : null,
        active: inWindow && !ended,
        ended,
        tooOld,
        canReopen: ended && inWindow,
        canStart: Boolean(planId) && (!visit || (visit.visit_date !== utcDay(0) && (ended || tooOld))),
        noPlan: !planId,
        // The family plan this state was built from (init() reloads when the family's differs).
        planId: planId || null,
        events,
        checks,
        moment: visitMessages.find((m) => m.kind === "moment") || null,
        thread: (threadRes.data || []).slice().reverse().map(toMessage),
        feed: buildFeed(visitMessages, checks, reopened, firstEnded),
        reads: new Set(
          [visitMsgsRes, threadRes, { data: (savesRes.data || []).map((r) => r.message).filter(Boolean) }]
            .flatMap((r) => r.data || [])
            .filter((r) => r.reads && r.reads.length)
            .map((r) => r.id)
        ),
        saves: Object.fromEntries((savesRes.data || []).map((r) => [r.message_id, Date.parse(r.saved_at)])),
        album: (savesRes.data || [])
          .filter((r) => r.message && r.message.photo_path)
          .map((r) => Object.assign(toMessage(r.message), { title: r.message.kind === "moment" ? "Moment" : (r.message.task && r.message.task.title) || "Task" })),
        flags: Object.fromEntries((flagsRes.data || []).map((r) => [r.message_id, r.text])),
        logs: (logsRes.data || []).map((r) => ({
          id: r.id,
          taskId: r.task_id,
          childId: r.child_id || null,
          childName: r.child_name || "",
          category: r.category,
          note: r.note || "",
          mealAmount: r.meal_amount || null,
          bottleOz: r.bottle_oz == null ? null : Number(r.bottle_oz),
          authorName: nameOf(r.author_id),
          authorRole: r.author_role,
          mine: r.author_id === me,
          createdAt: Date.parse(r.created_at),
          activity: r.activity || null,
          title: r.title || "",
          activityAt: r.activity_at ? Date.parse(r.activity_at) : null,
          offered: r.offered_portion || "",
          eaten: r.eaten_portion || "",
          intakeType: r.intake_type || null,
          photoMessageId: r.photo_message_id || null,
          location: r.location || "",
          detail: r.detail || "",
          editedAt: r.edited_at ? Date.parse(r.edited_at) : null,
        })),
        canLog: inWindow,
        gallery: galleryRows.map((r) => {
          const m = toMessage(r);
          const title = m.kind === "task_proof" ? snapshotTitles.get(`${r.visit_id}/${r.task_id}`) || m.taskTitle : null;
          return galleryItem(m, title, r.visit ? r.visit.visit_date : null);
        }),
      };
      notify();
      // Someone who joined after this page loaded reads as a former member until the roster is
      // fetched again (once per id: one still unknown after that is a real former member). It
      // runs in the background and reloads only when it found one of them.
      const fresh = Array.from(unknownIds).filter((id) => !refetchedFor.has(id));
      if (fresh.length) {
        fresh.forEach((id) => refetchedFor.add(id));
        // auth.js loadContext()'s roster, narrowed to this family space (RLS returns every
        // family the caller belongs to).
        client
          .from("household_members")
          .select("household_id, user_id, role, email, display_name, households(id, name)")
          .eq("household_id", householdId)
          .order("created_at", { ascending: true })
          .then((roster) => {
            if (roster.error) throw roster.error;
            const members = roster.data || [];
            if (!members.some((m) => fresh.includes(m.user_id))) return;
            ctx.members = members;
            scheduleReload();
          })
          .catch((err) => console.warn("CareNest: roster refresh failed", err));
      }
    }

    function scheduleReload() {
      clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => {
        load().catch((err) => console.warn("CareNest: refresh failed", err));
      }, 250);
    }

    // Realtime can't filter or RLS-check a DELETE (the old row carries only its primary key), so
    // deletes from every family reach this tab: reload only when the deleted row is on screen.
    function onChange(payload) {
      const old = payload.old || {};
      const visitId = state.visit && state.visit.id;
      const shown =
        payload.eventType !== "DELETE" ||
        (payload.table === "visits" && old.id === visitId) ||
        (payload.table === "task_checks" && old.visit_id === visitId) ||
        (payload.table === "messages" &&
          [state.thread, state.feed, state.album, state.gallery, state.moment ? [state.moment] : []].some((list) =>
            list.some((m) => m.id === old.id)
          ));
      if (shown) scheduleReload();
    }

    // RLS limits every INSERT/UPDATE stream to the caller's families. messages, visits, and
    // care_logs are filtered to this family; task_checks and shift_events have no household
    // column, so someone in several families also hears the others' and reloads this one for
    // nothing (the reload reads only this family's shift). DELETEs go through onChange's
    // on-screen check.
    function subscribeRealtime() {
      const visitsFilter = data.planId ? { filter: `plan_id=eq.${data.planId}` } : {};
      client
        .channel(`carenest-shift-${householdId}`)
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "messages", filter: `household_id=eq.${householdId}` },
          onChange
        )
        .on("postgres_changes", Object.assign({ event: "*", schema: "public", table: "visits" }, visitsFilter), onChange)
        .on("postgres_changes", { event: "*", schema: "public", table: "task_checks" }, onChange)
        .on("postgres_changes", { event: "INSERT", schema: "public", table: "shift_events" }, onChange)
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "care_logs", filter: `household_id=eq.${householdId}` },
          onChange
        )
        // SUBSCRIBED comes on the first join and again on every rejoin after a dropped
        // connection. Changes made before a join (between init()'s first load and the first
        // join, or while the socket was down) arrive with no event, so every join reloads, as
        // js/family-data.js does. Debounced, and load()'s loadSeq drops an older result.
        .subscribe((status) => {
          if (status === "SUBSCRIBED") scheduleReload();
        });
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") scheduleReload();
      });
      window.addEventListener("online", scheduleReload);
    }

    function requireActive() {
      if (!state.visit) throw friendly("Start your shift first.");
      if (state.tooOld) throw friendly(ERRORS.visit_too_old);
      if (!state.active) throw friendly(ERRORS.visit_ended);
    }

    // Uploads a JPEG into this shift's folder; returns its path. Never overwrites (upsert off).
    async function uploadPhoto(blob) {
      const path = `${householdId}/${state.visit.id}/${crypto.randomUUID()}.jpg`;
      const { error } = await client.storage
        .from("photos")
        .upload(path, blob, { contentType: "image/jpeg", upsert: false });
      if (error) throw error;
      // Show our own photo straight away without downloading it again.
      photoCache.set(path, Promise.resolve(URL.createObjectURL(blob)));
      return path;
    }

    // Uploads a parent's album photo into the family folder (no shift); returns its path.
    async function uploadFamilyPhoto(blob) {
      const path = `${householdId}/family/${crypto.randomUUID()}.jpg`;
      const { error } = await client.storage
        .from("photos")
        .upload(path, blob, { contentType: "image/jpeg", upsert: false });
      if (error) throw error;
      photoCache.set(path, Promise.resolve(URL.createObjectURL(blob)));
      return path;
    }

    // A failed message or check leaves our upload unreferenced; remove it (best effort; the
    // delete policy allows the uploader to remove anything no message uses).
    async function discardUpload(path) {
      try {
        await client.storage.from("photos").remove([path]);
      } catch (e) {
        /* a cleanup job (#7) catches what this misses */
      }
      forgetPhoto(path);
    }

    // A photo message whose insert got no answer (#118), per kind ("chat", "family", "moment"):
    // { photo, folder, path }. The insert may still commit, so its upload is kept (deleting it could
    // leave the message without its file) and Try again with the same photo reuses it. Kept in
    // memory only; an upload never posted is removed by the hourly sweep (photo_orphans(): a day
    // old and no message uses it, 20261020000000 and 20261213000000).
    const pendingPosts = new Map();

    // The message that uses this photo, { id }, or null. photo_path is unique (20261015000000), so
    // there is at most one, and members read their family's messages.
    async function photoMessageAt(path) {
      const { data, error, status } = await client
        .from("messages")
        .select("id")
        .eq("household_id", householdId)
        .eq("photo_path", path)
        .maybeSingle();
      if (error) throw outcomeUnknown(error, status) ? friendly(CONNECTION_TEXT) : error;
      return data && data.id ? { id: data.id } : null;
    }

    // Uploads and posts one photo message (#118); resolves { id }. A lost answer keeps the upload
    // and remembers it; the same photo posted again (Try again) first looks for the message that
    // may have committed and, if none did, posts with the same upload. photo_path is unique, so a
    // second insert of that path never adds a copy: if the first commits while this one waits on
    // the index, this one fails with 23505 and the lookup finds the first. A kept upload the
    // database no longer takes (photo_not_found: swept, or a family upload over 23 hours old) is
    // replaced by a fresh one. A definite refusal deletes the upload and throws, as before.
    async function postPhotoMessage({ kind, photo, folder, makeBlob, upload, fields }) {
      const pending = pendingPosts.get(kind);
      pendingPosts.delete(kind);
      let path = null;
      if (pending && pending.folder === folder && samePhoto(pending.photo, photo)) {
        try {
          const found = await photoMessageAt(pending.path);
          if (found) return found;
        } catch (err) {
          pendingPosts.set(kind, pending);
          throw err;
        }
        path = pending.path;
      }
      // A thrown error (an abort, say) is an answer that never came, like a returned network error.
      const insert = () =>
        Promise.resolve()
          .then(() =>
            client
              .from("messages")
              .insert(Object.assign({}, fields, { photo_path: path }))
              .select("id")
              .single()
          )
          .catch((error) => ({ data: null, error: error || new Error("insert failed"), status: 0 }));
      let reused = Boolean(path);
      if (!path) path = await upload(await makeBlob());
      let result = await insert();
      const refused = (pattern) =>
        Boolean(result.error) &&
        !outcomeUnknown(result.error, result.status) &&
        pattern.test(`${result.error.code || ""} ${result.error.message || ""}`);
      if (reused && refused(/photo_not_found/)) {
        forgetPhoto(path);
        reused = false;
        path = await upload(await makeBlob());
        result = await insert();
      }
      if (!result.error) return { id: result.data && result.data.id };
      if (outcomeUnknown(result.error, result.status)) {
        pendingPosts.set(kind, { photo, folder, path });
        throw friendly(CONNECTION_TEXT);
      }
      if (reused && refused(/23505|duplicate key/)) {
        const found = await photoMessageAt(path);
        if (found) return found;
      }
      await discardUpload(path);
      throw result.error;
    }

    // Drops a path's cached download and revokes its object URL (the cache holds a Promise<url>).
    function forgetPhoto(path) {
      const pending = photoCache.get(path);
      if (pending) pending.then((url) => URL.revokeObjectURL(url), () => {});
      photoCache.delete(path);
      blobCache.delete(path);
      blobReady.delete(path);
    }

    // Object URLs keep their photos in memory, in the back/forward cache too, so leaving the page
    // frees them. A page restored from that cache asks again: the renderers keep <img> elements
    // across renders, so re-point any that show an object URL, then reload the data.
    function watchPageCache() {
      let forgotten = new Map(); // path -> the download pagehide revoked
      window.addEventListener("pagehide", () => {
        forgotten = new Map(photoCache);
        forgotten.forEach((pending, path) => forgetPhoto(path));
      });
      window.addEventListener("pageshow", (event) => {
        if (!event.persisted) return;
        document.querySelectorAll("img[data-photo-path]").forEach((img) => {
          const path = img.dataset.photoPath;
          if (!img.src.startsWith("blob:") && !forgotten.has(path)) return;
          // A download pending at pagehide still hands its (revoked) URL to a renderer, so re-point
          // after it settles; photos no renderer had asked for stay lazy.
          Promise.resolve(forgotten.get(path))
            .catch(() => {})
            .then(() => backend.photoUrl(path))
            .then((url) => {
              if (url && img.dataset.photoPath === path) img.src = url;
            })
            .catch(() => {});
        });
        scheduleReload();
      });
    }

    // Deletes a photo's stored file, retrying once. Resolves the Storage error, or null.
    async function deleteStoredPhoto(path) {
      let { error } = await client.storage.from("photos").remove([path]);
      if (error) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        ({ error } = await client.storage.from("photos").remove([path]));
      }
      return error;
    }

    // The database already removed the photo for everyone; only its file is left. err.retry()
    // deletes just that file (and throws this again if it still fails).
    function fileNotDeleted(path, cause) {
      console.warn("CareNest: photo file not removed", cause);
      const err = friendly("Photo removed for everyone, but its stored file couldn't be deleted. Try again.");
      err.retry = async () => {
        const error = await deleteStoredPhoto(path);
        if (error) throw fileNotDeleted(path, error);
      };
      return err;
    }

    const backend = {
      demo: false,
      role: ctx.role,
      errorMessage,
      get state() {
        return state;
      },
      subscribe(fn) {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
      async init() {
        subscribeRealtime();
        watchPageCache();
        // A first plan created while this page is open (issue #11), or a state built from a tab's
        // older cached family rows: reload so "no schedule yet" and Start shift follow the plan.
        // Compared with the plan the shown state was built from, not the one last seen here, so a
        // reload that failed is retried on the next family change (Photo check-in flipped, say)
        // instead of keeping "Your family hasn't set up a schedule yet." with a plan in place.
        // ponytail: the visits filter keeps the old plan until reload.
        if (family && family.subscribe) {
          family.subscribe(() => {
            if ((data.planId || null) !== state.planId) scheduleReload();
            // Photo check-in / Allow photos changed in Family info: pass it on at once.
            const next = settingsState(data.photoSettings);
            if (next.momentPrompts !== state.momentPrompts || next.photosAllowed !== state.photosAllowed) {
              state = Object.assign({}, state, next);
              notify();
            }
          });
        }
        try {
          await load();
        } catch (err) {
          state = Object.assign(emptyState(), { loadError: errorMessage(err) });
          notify();
        }
      },
      async refresh() {
        try {
          await load();
        } catch (err) {
          state = Object.assign({}, state, { loadError: errorMessage(err) });
          notify();
          throw err;
        }
      },
      getMomentStatus(now = Date.now()) {
        return momentStatus(state, now);
      },

      async startShift() {
        if (!data.planId) throw friendly("Your family hasn't set up a schedule yet.");
        const { error } = await client.from("visits").insert({ plan_id: data.planId });
        if (error) throw error;
        await load();
      },
      async endShift() {
        if (!state.visit) return;
        const { error } = await client.rpc("end_visit", { target_visit_id: state.visit.id });
        if (error) throw error;
        await load();
      },
      async reopenShift() {
        if (!state.visit) return;
        const { error } = await client.rpc("reopen_visit", { target_visit_id: state.visit.id });
        if (error) throw error;
        await load();
      },
      async completeTask({ taskId, file, note, tag }) {
        requireActive();
        const blob = await store.downscaleImageBlob(file);
        const path = await uploadPhoto(blob);
        const { error } = await client.rpc("complete_task", {
          target_visit_id: state.visit.id,
          target_task_id: taskId,
          proof_photo_path: path,
          proof_note: note || "",
          proof_tag: tag || null,
        });
        if (error) {
          await discardUpload(path);
          throw error;
        }
        await load();
      },
      // Care details under a completed task (SI-28). Append-only: an edit is another entry. Open or
      // ended shifts both work while the shift's date is in the window. Only the insertable columns
      // are sent; the database stamps the household, author, role, and time.
      async addCareLog(input) {
        if (!state.visit) throw friendly("Start your shift first.");
        if (state.tooOld) throw friendly(ERRORS.visit_too_old);
        const entry = checkCareLog(input);
        const { error } = await client.from("care_logs").insert({
          visit_id: state.visit.id,
          task_id: entry.taskId,
          category: entry.category,
          note: entry.note || "",
          meal_amount: entry.mealAmount || null,
          bottle_oz: entry.bottleOz == null ? null : entry.bottleOz,
        });
        if (error) throw error;
        await load();
      },
      // A Care Log page entry (SI-63): about one child of the family, not tied to a task. Same
      // window as a task log (open or ended, while the shift's date is in the window).
      // input.photoFile: a new photo to attach (posted first as a photo message, see
      // entryPhotoId()); input.photoMessageId: an already posted one to keep.
      async addSessionEntry(input, childIds) {
        if (!state.visit) throw friendly("Start your shift on Home before adding entries.");
        if (state.tooOld) throw friendly(ERRORS.visit_too_old);
        const entry = checkEntry(input, childIds);
        const photoId = await entryPhotoId(backend, input);
        const { error } = await client.from("care_logs").insert(
          Object.assign({ visit_id: state.visit.id, child_id: entry.childId, category: entry.category }, entryColumns(entry, photoId))
        );
        if (error) throw keepPostedPhoto(error, input, photoId);
        return refreshAfterSave(load);
      },
      // Edit a Care Log entry: only its author, only the fields the form shows (the database
      // allows nothing else, and checks the shift window again: visit_too_old).
      async updateSessionEntry(id, input, childIds) {
        const log = (state.logs || []).find((l) => l.id === id);
        if (!log || log.taskId) throw friendly("This entry is no longer available. Reload the page.");
        if (!log.mine) throw friendly(ERRORS.entry_not_editable);
        if (state.tooOld) throw friendly(ERRORS.visit_too_old);
        const entry = checkEntry(Object.assign({}, input, { childId: log.childId }), log.childId ? [log.childId] : childIds, log.createdAt);
        const photoId = await entryPhotoId(backend, input);
        const { data: rows, error } = await client.from("care_logs").update(entryColumns(entry, photoId)).eq("id", id).select("id");
        if (error) throw keepPostedPhoto(error, input, photoId);
        if (!rows || !rows.length) throw keepPostedPhoto(friendly("This entry couldn't be changed. Reload the page."), input, photoId);
        return refreshAfterSave(load);
      },
      // The shift's handover note (visits.handoff_note). Only that column is granted; the database
      // checks the window again and stamps who wrote it and when (stamp_handoff). Realtime on
      // visits refreshes the note on the family's other devices.
      async saveHandoverNote(text) {
        const note = checkHandoverWrite(ctx.role, state.visit, state.canLog, text);
        const { data: rows, error } = await client
          .from("visits")
          .update({ handoff_note: note })
          .eq("id", state.visit.id)
          .select("id");
        if (error) throw error;
        if (!rows || !rows.length) throw friendly("The handover note can't be changed now. Reload the page.");
        return refreshAfterSave(load);
      },
      async uncheckTask(taskId) {
        requireActive();
        const { data: rows, error } = await client
          .from("task_checks")
          .delete()
          .eq("visit_id", state.visit.id)
          .eq("task_id", taskId)
          .select("task_id");
        if (error) throw error;
        if (!rows || !rows.length) throw friendly("This task couldn't be unchecked. Reload the page.");
        await load();
      },
      async postMoment({ dataUrl, body }) {
        requireActive();
        requirePhotos(state);
        const row = await postPhotoMessage({
          kind: "moment",
          photo: dataUrl,
          folder: state.visit.id,
          makeBlob: async () => dataUrlToBlob(dataUrl),
          upload: uploadPhoto,
          fields: { household_id: householdId, visit_id: state.visit.id, kind: "moment", body: String(body || "").trim() },
        });
        await load();
        return { id: row.id };
      },
      // A photo message (gallery "+"): a chat row with a photo in this shift's folder. The
      // database allows it only for the sitter, in an open in-window shift; the caption may be empty.
      // Resolves { id } of the new message. opts.reload false skips the reload (the Care Log form
      // reloads once after the entry is saved).
      async postPhoto({ file, body }, opts) {
        requireActive();
        requirePhotos(state);
        const row = await postPhotoMessage({
          kind: "chat",
          photo: file,
          folder: state.visit.id,
          makeBlob: () => store.downscaleImageBlob(file),
          upload: uploadPhoto,
          fields: { household_id: householdId, visit_id: state.visit.id, kind: "chat", body: String(body || "").trim() },
        });
        if (!opts || opts.reload !== false) await load();
        return { id: row.id };
      },
      // A parent's album photo (gallery Add Photo): a chat row with no shift and a photo in the
      // family folder, at any time. The database allows it only for a parent while Allow photos
      // is on, 30 a day per family; the caption may be empty. Resolves { id }.
      async postFamilyPhoto({ file, body }) {
        requirePhotos(state);
        let row = null;
        try {
          // A definite refusal deletes the unused upload; a lost answer keeps it for Try again (#118).
          row = await postPhotoMessage({
            kind: "family",
            photo: file,
            folder: "family",
            makeBlob: () => store.downscaleImageBlob(file),
            upload: uploadFamilyPhoto,
            fields: { household_id: householdId, visit_id: null, kind: "chat", body: String(body || "").trim() },
          });
        } catch (err) {
          throw familyPhotoError(err);
        }
        // The photo is shared: a failed refresh must not read as a failed share (a retry would
        // post it twice).
        const { refreshed } = await refreshAfterSave(load);
        return { id: row.id, refreshed };
      },
      // Parents only (the database refuses sitters): moves the prompt to 1-5 minutes from now.
      async triggerMomentNow() {
        if (!state.visit) throw friendly("No shift is open.");
        const { error } = await client.rpc("trigger_moment_now", { target_visit_id: state.visit.id });
        if (error) throw error;
        await load();
      },
      // Private bucket: download with the session and show an object URL (see the PR's
      // Decisions). Cached per path for the life of the page.
      photoUrl(path) {
        if (!path) return Promise.resolve(null);
        if (!photoCache.has(path)) {
          const pending = backend.photoBlob(path).then((blob) => URL.createObjectURL(blob));
          pending.catch(() => photoCache.delete(path));
          photoCache.set(path, pending);
        }
        return photoCache.get(path);
      },
      photoBlob(path) {
        if (!path) return Promise.reject(friendly("This photo was removed."));
        if (!blobCache.has(path)) {
          const pending = client.storage
            .from("photos")
            .download(path)
            .then(({ data: blob, error }) => {
              if (error) throw error;
              blobReady.set(path, blob);
              return blob;
            });
          pending.catch(() => blobCache.delete(path));
          blobCache.set(path, pending);
        }
        return blobCache.get(path);
      },
      // The already-downloaded photo, or null. iOS opens the share sheet only when
      // navigator.share() runs inside the tap, so saving must not await a download.
      photoBlobNow(path) {
        return blobReady.get(path) || null;
      },

      // ---------- parent side ----------

      // "New" until seen: one read mark per person and message (message_reads).
      async markSeen(ids) {
        const fresh = ids.filter((id) => !state.reads.has(id));
        if (!fresh.length) return;
        fresh.forEach((id) => state.reads.add(id));
        notify();
        // Multi-row insert: defaultToNull false so user_id takes its auth.uid() default.
        const { error } = await client
          .from("message_reads")
          .upsert(
            fresh.map((id) => ({ message_id: id })),
            { onConflict: "message_id,user_id", ignoreDuplicates: true, defaultToNull: false }
          );
        if (error) {
          fresh.forEach((id) => state.reads.delete(id));
          throw error;
        }
      },
      async savePhoto(messageId) {
        const { error } = await client.from("photo_saves").insert({ message_id: messageId });
        if (error && error.code !== "23505") throw error;
        await load();
      },
      async unsavePhoto(messageId) {
        const { error } = await client
          .from("photo_saves")
          .delete()
          .eq("message_id", messageId)
          .eq("user_id", me);
        if (error) throw error;
        await load();
      },
      // CONCEPT ONLY: the text is typed here, nothing looks at the photo.
      async setConceptFlag(messageId, text) {
        const { error } = await client.from("concept_flags").insert({ message_id: messageId, text });
        if (error && error.code !== "23505") throw error;
        await load();
      },
      async clearConceptFlags() {
        const ids = Object.keys(state.flags);
        if (!ids.length) return;
        const { error } = await client.from("concept_flags").delete().in("message_id", ids);
        if (error) throw error;
        await load();
      },
      // A parent removes any family photo: the database clears the message's photo first
      // (remove_photo returns the old path), then the bytes go through the Storage API.
      // A failed file delete keeps the photo's slot in the shift's upload cap, so it retries once,
      // then throws an error whose retry() deletes only the file.
      // ponytail: the orphan cleanup job (#7) catches files nobody retries.
      async removePhoto(messageId) {
        const { data: path, error } = await client.rpc("remove_photo", { target_message_id: messageId });
        if (error) throw error;
        const removeError = path ? await deleteStoredPhoto(path) : null;
        if (path) forgetPhoto(path);
        try {
          await load();
        } catch (e) {
          if (!removeError) throw e;
          scheduleReload(); // the file's retry matters more than this refresh
        }
        if (removeError) throw fileNotDeleted(path, removeError);
      },
      // A parent checks a task off with no photo ("Done by Mary").
      async checkTask(taskId) {
        requireActive();
        const { error } = await client.rpc("complete_task", {
          target_visit_id: state.visit.id,
          target_task_id: taskId,
          proof_photo_path: null,
          proof_note: "",
          proof_tag: null,
        });
        if (error) throw error;
        await load();
      },
    };
    return backend;
  }

  // ---------------------------------------------------------------- Demo (?demo=1)

  function createDemoBackend(data, role) {
    const listeners = new Set();
    let state = emptyState();

    function parentName() {
      if (data.parentName) return data.parentName;
      const c = data.contacts && data.contacts[0];
      return (c && c.name) || "Parent";
    }

    function build() {
      const shift = store.getShift();
      const completions = store.getCompletions();
      const sitter = data.babysitter.name;
      const events = (shift.events || []).map((e) => ({
        kind: e.kind,
        at: e.at,
        actorName: e.by === "parent" ? parentName() : sitter,
        taskTitle: e.taskTitle || null,
      }));
      const endedTimes = events.filter((e) => e.kind === "ended").map((e) => e.at);
      const firstEnded = endedTimes.length ? Math.min.apply(null, endedTimes) : null;
      const reopened = events.some((e) => e.kind === "reopened");

      const thread = store.getMessages().map((m) => {
        const senderRole = m.sender === "parent" ? "parent" : "caretaker";
        const completion = m.kind === "task_proof" ? completions[m.taskId] : null;
        const task = data.schedule.find((s) => s.id === m.taskId);
        const photo = m.kind === "task_proof" ? completion && completion.photoDataUrl : m.photo;
        return {
          id: m.id,
          kind: m.kind,
          body: m.kind === "task_proof" ? (completion && completion.note) || "" : m.body || "",
          visitId: m.shiftId || (m.kind === "task_proof" ? shift.id : null),
          taskId: m.taskId || null,
          taskTitle: task ? task.title : null,
          taskTime: task ? task.time : "",
          tag: (completion && completion.tag) || null,
          replyTo: m.replyTo || null,
          senderRole,
          senderName: senderRole === "parent" ? parentName() : sitter,
          mine: senderRole === role,
          createdAt: m.sentAt,
          late: Boolean(m.late),
          photoPath: store.isPhotoDataUrl(photo) ? photo : null,
          photoRemoved: false,
          photoRemovedByName: null,
        };
      });

      const checks = {};
      Object.keys(completions).forEach((taskId) => {
        const c = completions[taskId];
        const task = data.schedule.find((s) => s.id === taskId) || {};
        const proof = thread.filter((m) => m.kind === "task_proof" && m.taskId === taskId).pop() || null;
        checks[taskId] = {
          taskId,
          checkedAt: c.sentAt,
          checkedByName: sitter,
          afterReopen: reopened && firstEnded !== null && c.sentAt > firstEnded,
          snapshot: {
            title: task.title || "Task",
            time: task.time || "",
            detail: task.detail || null,
            location: task.location || null,
            careNote: task.careNote || null,
          },
          proof,
        };
      });

      const ended = Boolean(shift.endedAt);
      state = {
        ...settingsState(store.getPhotoSettings()),
        loaded: true,
        loadError: null,
        visit: {
          id: shift.id,
          date: utcDay(0),
          startedAt: shift.startedAt,
          startedByName: sitter,
          endedAt: shift.endedAt,
          endedByName: ended ? sitter : null,
          momentAt: shift.momentAt,
          handoffNote: shift.handoffNote || "",
        },
        active: !ended,
        ended,
        tooOld: false,
        canReopen: ended,
        canStart: false,
        noPlan: false,
        events,
        checks,
        moment: thread.find((m) => m.kind === "moment" && m.visitId === shift.id) || null,
        thread,
        feed: buildFeed(
          thread.filter((m) => m.visitId === shift.id && m.photoPath),
          checks,
          reopened,
          firstEnded
        ),
        reads: new Set(Object.keys(store.getReads())),
        saves: Object.fromEntries(Object.entries(store.getSaves()).map(([id, s]) => [id, s.savedAt || 0])),
        album: thread
          .filter((m) => m.photoPath && store.getSaves()[m.id])
          .map((m) => Object.assign({}, m, { title: m.kind === "moment" ? "Moment" : m.taskTitle || "Task" }))
          .reverse(),
        flags: Object.fromEntries(Object.entries(store.getInsights()).map(([id, i]) => [id, i.text])),
        logs: store
          .getLogs()
          .filter((l) => l.shiftId === shift.id)
          .map((l) => ({
            id: l.id,
            taskId: l.taskId || null,
            childId: l.childId || null,
            childName: l.childName || "",
            category: l.category,
            note: l.note || "",
            mealAmount: l.mealAmount || null,
            bottleOz: l.bottleOz == null ? null : l.bottleOz,
            activity: l.activity || null,
            title: l.title || "",
            activityAt: l.activityAt || null,
            offered: l.offered || "",
            eaten: l.eaten || "",
            intakeType: l.activity === "feeding" ? l.intakeType || null : null,
            photoMessageId: l.photoMessageId || null,
            location: l.location || "",
            detail: l.detail || "",
            editedAt: l.editedAt || null,
            authorName: l.author === "parent" ? parentName() : sitter,
            authorRole: l.author === "parent" ? "parent" : "caretaker",
            mine: (l.author === "parent") === (role === "parent"),
            createdAt: l.createdAt,
          }))
          .sort((a, b) => a.createdAt - b.createdAt),
        canLog: true,
        // The demo keeps no shift dates, so a photo's shift date is its local send date.
        gallery: thread
          .filter((m) => m.photoPath)
          .map((m) => galleryItem(m, m.kind === "task_proof" ? m.taskTitle : null, localDay(m.createdAt))),
      };
    }

    function localDay(ms) {
      const d = new Date(ms);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    }

    function rebuild() {
      build();
      listeners.forEach((fn) => fn(state));
    }

    store.subscribe(rebuild);

    const backend = {
      demo: true,
      role,
      errorMessage,
      get state() {
        return state;
      },
      subscribe(fn) {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
      async init() {
        build();
      },
      async refresh() {
        rebuild();
      },
      getMomentStatus(now = Date.now()) {
        return momentStatus(state, now);
      },
      async startShift() {
        store.resetShift();
      },
      async endShift() {
        store.endShift();
      },
      async reopenShift() {
        store.reopenShift();
      },
      async completeTask({ taskId, file, note, tag }) {
        const photoDataUrl = await store.downscaleImage(file, DEMO_PHOTO_SIDE, 0.7);
        store.completeTask({ taskId, photoDataUrl, note, tag });
      },
      async addCareLog(input) {
        const entry = checkCareLog(input);
        store.addCareLog(Object.assign({}, entry, { author: role === "parent" ? "parent" : "sitter" }));
      },
      async addSessionEntry(input, childIds) {
        const entry = checkEntry(input, childIds);
        const child = (data.children || []).find((c) => c.id === entry.childId);
        const photoMessageId = await entryPhotoId(backend, input);
        try {
          store.addSessionEntry(
            Object.assign({}, entry, {
              photoMessageId,
              childName: child ? child.name : "",
              author: role === "parent" ? "parent" : "sitter",
            })
          );
        } catch (err) {
          throw keepPostedPhoto(err, input, photoMessageId);
        }
      },
      async updateSessionEntry(id, input, childIds) {
        const log = store.getLogs().find((l) => l.id === id);
        if (!log || log.taskId) throw friendly("This entry is no longer available. Reload the page.");
        if ((log.author === "parent") !== (role === "parent")) throw friendly(ERRORS.entry_not_editable);
        const entry = checkEntry(Object.assign({}, input, { childId: log.childId }), log.childId ? [log.childId] : childIds, log.createdAt);
        const photoMessageId = await entryPhotoId(backend, input);
        try {
          store.updateSessionEntry(id, Object.assign({}, entry, { photoMessageId }));
        } catch (err) {
          throw keepPostedPhoto(err, input, photoMessageId);
        }
      },
      async saveHandoverNote(text) {
        store.setHandoffNote(checkHandoverWrite(role, state.visit, state.canLog, text));
        return { refreshed: true };
      },
      async uncheckTask(taskId) {
        const task = data.schedule.find((s) => s.id === taskId);
        store.uncheckTask(taskId, task ? task.title : null);
      },
      async postMoment({ dataUrl, body }) {
        requirePhotos(state);
        const message = store.postMoment({ photoDataUrl: dataUrl, body });
        return { id: message.id };
      },
      async postPhoto({ file, body }) {
        requirePhotos(state);
        const photoDataUrl = await store.downscaleImage(file, DEMO_PHOTO_SIDE, 0.7);
        const message = store.postPhoto({ photoDataUrl, body });
        return { id: message.id };
      },
      async postFamilyPhoto({ file, body }) {
        requirePhotos(state);
        const photoDataUrl = await store.downscaleImage(file, DEMO_PHOTO_SIDE, 0.7);
        const message = store.postFamilyPhoto({ photoDataUrl, body });
        return { id: message.id };
      },
      async triggerMomentNow() {
        if (!store.isShiftActive()) store.resetShift();
        store.triggerMomentNow();
      },
      photoUrl(path) {
        return Promise.resolve(store.isPhotoDataUrl(path) ? path : null);
      },
      photoBlob(path) {
        return store.isPhotoDataUrl(path)
          ? Promise.resolve(dataUrlToBlob(path))
          : Promise.reject(friendly("This photo was removed."));
      },
      photoBlobNow(path) {
        return store.isPhotoDataUrl(path) ? dataUrlToBlob(path) : null;
      },
      async markSeen(ids) {
        store.markSeen(ids);
      },
      async savePhoto(messageId) {
        store.savePhoto(messageId);
      },
      async unsavePhoto(messageId) {
        store.unsavePhoto(messageId);
      },
      async setConceptFlag(messageId, text) {
        store.setConceptAlert(messageId, text);
      },
      async clearConceptFlags() {
        store.clearConceptAlerts();
      },
      async removePhoto() {
        throw friendly("Removing photos needs a signed-in parent (not available in the demo).");
      },
      async checkTask() {
        throw friendly("Checking off without a photo needs a signed-in parent (not available in the demo).");
      },
    };
    return backend;
  }

  // ---------------------------------------------------------------- pick one

  const readySource = window.CareNestFamily || window.CareNestAuth;
  const ready = (readySource ? readySource.ready : Promise.resolve(null)).then(async (ctx) => {
    const data = window.CareNestData;
    let backend;
    if (ctx && !ctx.demo && ctx.household && ctx.client && !demoMode()) {
      backend = createSupabaseBackend(ctx, data);
    } else {
      const asParent =
        page === "parent" || new URLSearchParams(window.location.search).get("as") === "parent";
      backend = createDemoBackend(data, asParent ? "parent" : "caretaker");
    }
    await backend.init();
    return backend;
  });

  window.CareNestShift = { ready, errorMessage };
})();
