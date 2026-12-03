// CareNestTodos: the Checklist card (Figma 2090:1167), free-form to-dos for one care day such as
// "Pack Jack's school bag", separate from the timed schedule, and its New Task sheet
// (Figma 2097:2132). Shown on the sitter's Home (index.html, today) and on the Schedule page
// (schedule.html, both roles, the day selected in the Schedule card).
//
// Signed in, the to-dos are public.checklist_tasks rows (20261203100000): every member reads,
// adds, and checks or unchecks them; nobody deletes one. task_date is the LOCAL calendar date,
// like day_notes.note_date. Changes arrive live through Realtime, so a check on one phone shows
// on the other. In demo mode (?demo=1) they are window.CareNestData.checklistTasks (js/data.js),
// saved in this browser tab.
//
//   const todos = CareNestTodos.mount(sectionEl, { ctx, date, followToday });
//   todos.setDate("2026-12-05");
(function () {
  const auth = window.CareNestAuth;
  const esc =
    (auth && auth.escapeHtml) ||
    ((value) =>
      String(value == null ? "" : value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]));

  const TITLE_MAX = 140;
  const NOTES_MAX = 500;

  // The same blank characters the database's title check lists: JS \s plus NEL and zero-width
  // space. Trim, cap at `max` characters (code points, as Postgres char_length counts them, so an
  // emoji is not cut in half), and trim again in case the cut left a space at the end.
  const EDGE_BLANKS = /^[\s\u0085\u200b]+|[\s\u0085\u200b]+$/g;
  function clean(value, max) {
    const trimmed = String(value || "").replace(EDGE_BLANKS, "");
    return Array.from(trimmed).slice(0, max).join("").replace(EDGE_BLANKS, "");
  }

  function localDateKey(ms) {
    const d = new Date(ms);
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function dateLabel(date) {
    return new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  }

  function newId() {
    return `todo-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  }

  const firstName = (name) => String(name || "").trim().split(/\s+/)[0] || "Child";
  const familyChildren = () => {
    const data = window.CareNestData || {};
    return Array.isArray(data.children) ? data.children : [];
  };

  function fromRow(r) {
    return {
      id: r.id,
      date: r.task_date,
      childId: r.child_id || null,
      title: r.title,
      notes: r.notes || "",
      done: Boolean(r.done),
      createdAt: Date.parse(r.created_at) || 0,
    };
  }

  // ---------------------------------------------------------------- data access

  // Demo: this tab's sample family. A family saved before the Checklist existed starts empty.
  function demoBackend() {
    const list = () => {
      const data = window.CareNestData;
      if (!Array.isArray(data.checklistTasks)) data.checklistTasks = [];
      return data.checklistTasks;
    };
    // Saves the tab's family; on failure `undo` puts the in-memory list back as it was.
    const save = (undo) => {
      const demo = window.CareNestDemo;
      const error = demo && demo.save ? demo.save() : null;
      if (error) {
        undo();
        throw Object.assign(error, { friendly: true });
      }
    };
    return {
      live: false,
      async load(date) {
        return list().filter((t) => t.date === date).map((t) => Object.assign({}, t));
      },
      async add(values) {
        const task = Object.assign({ id: newId(), done: false, createdAt: Date.now() }, values);
        list().push(task);
        save(() => list().splice(list().indexOf(task), 1));
      },
      async setDone(id, done) {
        const task = list().find((t) => t.id === id);
        if (!task) throw Object.assign(new Error("This to-do is no longer here. Reload the page."), { friendly: true });
        const was = task.done;
        task.done = done;
        save(() => (task.done = was));
      },
      subscribe() {},
    };
  }

  function liveBackend(ctx) {
    const client = ctx.client;
    const householdId = ctx.household.id;
    return {
      live: true,
      async load(date) {
        const { data: rows, error } = await client
          .from("checklist_tasks")
          .select("id, task_date, child_id, title, notes, done, created_at")
          .eq("household_id", householdId)
          .eq("task_date", date)
          .order("created_at", { ascending: true });
        if (error) throw error;
        return (rows || []).map(fromRow);
      },
      async add(values) {
        const { error } = await client.from("checklist_tasks").insert({
          household_id: householdId,
          task_date: values.date,
          child_id: values.childId,
          title: values.title,
          notes: values.notes,
        });
        if (error) throw error;
      },
      async setDone(id, done) {
        const result = await client.from("checklist_tasks").update({ done }).eq("id", id).select("id");
        if (result.error) throw result.error;
        if (!result.data || !result.data.length) {
          throw Object.assign(new Error("This to-do is no longer here. Reload the page."), { friendly: true });
        }
      },
      // Filtered to the active family (RLS alone would pass every family the caller is in).
      // Realtime cannot filter DELETE events by column (a to-do goes only with its child or
      // family), so those arrive unfiltered: reload only when a to-do on screen went.
      subscribe(onChange, isShown) {
        client
          .channel(`carenest-todos-${householdId}-${Math.random().toString(36).slice(2, 8)}`)
          .on(
            "postgres_changes",
            { event: "*", schema: "public", table: "checklist_tasks", filter: `household_id=eq.${householdId}` },
            onChange
          )
          .on("postgres_changes", { event: "DELETE", schema: "public", table: "checklist_tasks" }, (payload) => {
            if (payload.old && isShown(payload.old.id)) onChange();
          })
          .subscribe();
      },
    };
  }

  function friendly(error) {
    if (error && error.friendly) return error.message;
    return auth && auth.friendlyError ? auth.friendlyError(error) : "Something went wrong. Please try again.";
  }

  // ---------------------------------------------------------------- the New Task sheet

  let sheet = null;

  // One <dialog> per page, opened by whichever card's "New Task" was pressed. A bottom sheet on
  // phones, a centred dialog on wider screens (css/styles.css .todo-sheet).
  function ensureSheet() {
    if (sheet) return sheet;
    const dialog = document.createElement("dialog");
    dialog.className = "confirm-dialog todo-sheet";
    dialog.id = "todo-dialog";
    dialog.setAttribute("aria-labelledby", "todo-dialog-title");
    dialog.setAttribute("aria-describedby", "todo-dialog-help");
    dialog.innerHTML = `<form class="todo-form" id="todo-form" novalidate>
      <div class="todo-sheet-handle" aria-hidden="true"></div>
      <div class="todo-sheet-head">
        <h2 class="todo-sheet-title" id="todo-dialog-title">New Task</h2>
        <button type="button" class="todo-sheet-cancel" data-todo-cancel>Cancel</button>
      </div>
      <p class="todo-sheet-help" id="todo-dialog-help">Add an untimed to-do for this care session.</p>
      <p class="todo-sheet-date" data-todo-sheet-date hidden></p>
      <div class="todo-field">
        <label class="todo-label" for="todo-name">Task name <span class="todo-required" aria-hidden="true">*</span></label>
        <input class="todo-input" id="todo-name" name="title" type="text" maxlength="${TITLE_MAX}" placeholder="e.g., Pack school bag" autocomplete="off" required aria-describedby="todo-form-error" />
      </div>
      <div class="todo-field todo-for" data-todo-for role="radiogroup" aria-labelledby="todo-for-label">
        <div class="todo-label-row"><span class="todo-label" id="todo-for-label">For</span><span class="todo-optional">Optional</span></div>
        <div class="todo-chips" data-todo-chips></div>
      </div>
      <div class="todo-field">
        <div class="todo-label-row"><label class="todo-label" for="todo-notes">Notes</label><span class="todo-optional">Optional</span></div>
        <textarea class="todo-input todo-notes-input" id="todo-notes" name="notes" rows="2" maxlength="${NOTES_MAX}"></textarea>
      </div>
      <p class="todo-info">Untimed tasks appear in the checklist on Home and Schedule.</p>
      <p class="form-error" id="todo-form-error" role="alert" hidden></p>
      <button type="submit" class="todo-submit" data-todo-submit disabled>Add Task</button>
    </form>`;
    document.body.appendChild(dialog);
    const form = dialog.querySelector("form");
    const nameEl = form.elements.title;
    const submit = dialog.querySelector("[data-todo-submit]");
    const errorEl = dialog.querySelector("#todo-form-error");
    let current = null; // { date, onSave }
    let saving = false;

    const showError = (text) => {
      errorEl.textContent = text || "";
      errorEl.hidden = !text;
    };
    const syncSubmit = () => {
      submit.disabled = saving || !clean(nameEl.value, TITLE_MAX);
    };
    nameEl.addEventListener("input", syncSubmit);
    dialog.querySelector("[data-todo-cancel]").addEventListener("click", () => dialog.close("cancel"));
    // A click on the backdrop (outside the form) closes it like Cancel.
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog && !saving) dialog.close("cancel");
    });
    dialog.addEventListener("close", () => {
      if (dialog.returnValue === "saved" || dialog.returnValue === "cancel" || !dialog.returnValue) {
        form.reset();
        showError("");
        syncSubmit();
      }
      if (current && current.returnFocus && current.returnFocus.isConnected) current.returnFocus.focus();
      current = null;
    });

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!current || saving) return;
      const title = clean(nameEl.value, TITLE_MAX);
      if (!title) {
        showError("Please enter a task name.");
        nameEl.focus();
        return;
      }
      const picked = form.querySelector('input[name="todo-child"]:checked');
      const values = {
        date: current.date,
        title,
        notes: clean(form.elements.notes.value, NOTES_MAX),
        childId: picked && picked.value ? picked.value : null,
      };
      saving = true;
      syncSubmit();
      showError("");
      try {
        await current.onSave(values);
        dialog.close("saved");
      } catch (error) {
        // Keep what was typed; say what went wrong.
        showError(friendly(error));
      } finally {
        saving = false;
        syncSubmit();
      }
    });

    sheet = {
      open({ date, onSave, returnFocus }) {
        current = { date, onSave, returnFocus };
        // "For" chips: All children, then one per child. A family with one child has no choice.
        const kids = familyChildren();
        const forEl = dialog.querySelector("[data-todo-for]");
        forEl.hidden = kids.length < 2;
        dialog.querySelector("[data-todo-chips]").innerHTML = kids.length < 2
          ? ""
          : [{ id: "", name: "All children" }]
              .concat(kids)
              .map(
                (kid, index) =>
                  `<label class="todo-chip"><input type="radio" name="todo-child" value="${esc(kid.id)}"${index === 0 ? " checked" : ""} /><span>${esc(index === 0 ? kid.name : firstName(kid.name))}</span></label>`
              )
              .join("");
        const today = localDateKey(Date.now());
        const dateEl = dialog.querySelector("[data-todo-sheet-date]");
        dateEl.textContent = date === today ? "" : `For ${dateLabel(date)}`;
        dateEl.hidden = date === today;
        showError("");
        syncSubmit();
        dialog.showModal();
        nameEl.focus();
      },
    };
    return sheet;
  }

  // ---------------------------------------------------------------- the card

  function rowHtml(task, kids) {
    const kid = task.childId ? kids.find((k) => k.id === task.childId) : null;
    const meta = [kid ? `For ${firstName(kid.name)}` : "", task.notes].filter(Boolean).join(" · ");
    const id = esc(task.id);
    return `<li class="todo-row${task.done ? " is-done" : ""}">
      <input class="todo-checkbox" type="checkbox" id="todo-${id}" data-todo-id="${id}"${task.done ? " checked" : ""} />
      <label class="todo-row-label" for="todo-${id}">
        <span class="todo-box" aria-hidden="true"><svg viewBox="0 0 20 20" width="14" height="14" focusable="false"><path d="M4.5 10.5 8.25 14 15.5 6.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" /></svg></span>
        <span class="todo-copy"><span class="todo-name">${esc(task.title)}</span>${meta ? `<span class="todo-meta">${esc(meta)}</span>` : ""}</span>
      </label>
    </li>`;
  }

  function mount(section, options) {
    if (!section) return null;
    const ctx = (options && options.ctx) || {};
    const followToday = Boolean(options && options.followToday);
    let date = (options && options.date) || localDateKey(Date.now());
    const live = Boolean(!ctx.demo && ctx.client && ctx.household);
    const backend = live ? liveBackend(ctx) : demoBackend();
    let tasks = [];
    let loadSeq = 0;
    let reloadTimer = null;
    let loaded = false;

    section.classList.add("todo-panel");
    section.innerHTML = `<div class="panel-header todo-header">
        <div>
          <h2 class="panel-title" id="todo-heading">Checklist</h2>
          <p class="todo-date" data-todo-date hidden></p>
        </div>
      </div>
      <ul class="todo-list" data-todo-list aria-labelledby="todo-heading" hidden></ul>
      <p class="todo-status" data-todo-status>Loading the checklist…</p>
      <p class="form-error todo-error" data-todo-error role="alert" hidden></p>
      <button type="button" class="todo-add" data-todo-add><img src="assets/icon-add.svg" alt="" width="20" height="20" /><span>New Task</span></button>
      <p class="visually-hidden" data-todo-announce aria-live="polite"></p>`;
    if (!section.hasAttribute("aria-labelledby")) section.setAttribute("aria-labelledby", "todo-heading");
    const listEl = section.querySelector("[data-todo-list]");
    const statusEl = section.querySelector("[data-todo-status]");
    const errorEl = section.querySelector("[data-todo-error]");
    const dateEl = section.querySelector("[data-todo-date]");
    const addBtn = section.querySelector("[data-todo-add]");
    const announceEl = section.querySelector("[data-todo-announce]");

    const announce = (text) => {
      announceEl.textContent = "";
      window.setTimeout(() => (announceEl.textContent = text), 50);
    };
    const showError = (text) => {
      errorEl.textContent = text || "";
      errorEl.hidden = !text;
    };

    function render() {
      const today = localDateKey(Date.now());
      dateEl.textContent = date === today ? "" : dateLabel(date);
      dateEl.hidden = date === today;
      const kids = familyChildren();
      const sorted = tasks.slice().sort((a, b) => a.createdAt - b.createdAt);
      listEl.innerHTML = sorted.map((t) => rowHtml(t, kids)).join("");
      listEl.hidden = !sorted.length;
      statusEl.textContent = sorted.length ? "" : date === today ? "No to-dos for today." : "No to-dos for this day.";
      statusEl.hidden = Boolean(sorted.length);
    }

    async function load() {
      const seq = ++loadSeq;
      const forDate = date;
      try {
        const rows = await backend.load(forDate);
        if (seq !== loadSeq) return; // a newer load is on its way
        tasks = rows;
        loaded = true;
        render();
      } catch (error) {
        if (seq !== loadSeq) return;
        console.warn("CareNest: the checklist failed to load", error);
        tasks = [];
        listEl.innerHTML = "";
        listEl.hidden = true;
        statusEl.textContent = "Couldn't load the checklist.";
        statusEl.hidden = false;
      }
    }

    function scheduleReload() {
      clearTimeout(reloadTimer);
      reloadTimer = setTimeout(load, 250);
    }

    listEl.addEventListener("change", async (event) => {
      const box = event.target.closest("[data-todo-id]");
      if (!box) return;
      const task = tasks.find((t) => t.id === box.dataset.todoId);
      if (!task) return;
      const done = box.checked;
      // Show the check at once; put it back if the save fails.
      task.done = done;
      box.closest(".todo-row").classList.toggle("is-done", done);
      box.disabled = true;
      showError("");
      try {
        await backend.setDone(task.id, done);
        announce(done ? `${task.title} checked.` : `${task.title} unchecked.`);
      } catch (error) {
        task.done = !done;
        box.checked = !done;
        box.closest(".todo-row").classList.toggle("is-done", !done);
        showError(`Couldn't save that check. ${friendly(error)}`);
      } finally {
        box.disabled = false;
        if (backend.live) scheduleReload();
      }
    });

    addBtn.addEventListener("click", () => {
      ensureSheet().open({
        date,
        returnFocus: addBtn,
        onSave: async (values) => {
          await backend.add(values);
          announce("Task added.");
          await load();
        },
      });
    });

    backend.subscribe(scheduleReload, (id) => tasks.some((t) => t.id === id));
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        if (followToday) date = localDateKey(Date.now());
        scheduleReload();
      }
    });
    window.addEventListener("online", scheduleReload);
    // A child renamed or removed: redraw the "For" lines (a removed child's to-dos reload above).
    const family = window.CareNestFamily;
    if (family && family.subscribe) family.subscribe(() => { if (loaded) render(); });

    // Home follows the local day: re-check just after each local midnight.
    if (followToday) {
      const armMidnight = () => {
        const next = new Date();
        next.setHours(24, 0, 5, 0);
        setTimeout(() => {
          date = localDateKey(Date.now());
          load();
          armMidnight();
        }, Math.max(1000, next.getTime() - Date.now()));
      };
      armMidnight();
    }

    load();

    return {
      setDate(next) {
        if (!next || next === date) return;
        date = next;
        tasks = [];
        loaded = false;
        showError("");
        listEl.hidden = true;
        statusEl.textContent = "Loading the checklist…";
        statusEl.hidden = false;
        load();
      },
    };
  }

  window.CareNestTodos = { mount, localDateKey };
})();
