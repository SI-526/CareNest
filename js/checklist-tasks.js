// CareNestTodos: the Checklist card (Figma 2090:1167), free-form to-dos for one care day such as
// "Pack Jack's school bag", separate from the timed schedule, and its New Task sheet
// (Figma 2097:2132). Shown on the sitter's Home (index.html, today) and on the Schedule page
// (schedule.html, both roles, the day selected in the Schedule card).
//
// Signed in, the to-dos are public.checklist_tasks rows (20261203100000): every member reads,
// adds, and checks or unchecks them; nobody deletes one. Editing the title and notes
// (20261203300000, SI-106): a parent edits any to-do of the family, a sitter only the ones they
// added. The database enforces that rule; this file only decides where to show "Edit". task_date is the LOCAL calendar date,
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
      createdBy: r.created_by || null,
      createdAt: Date.parse(r.created_at) || 0,
      // Set by the server only when the title or notes change; a check-off leaves it alone.
      editedAt: r.edited_at ? Date.parse(r.edited_at) || null : null,
    };
  }

  // Demo mode has no accounts: the demo parent and the demo sitter each get a fixed id, so the
  // same rule as signed in applies (the parent edits any to-do, the sitter only their own).
  const DEMO_PARENT_ID = "demo-parent";
  const DEMO_SITTER_ID = "demo-sitter";
  const EDIT_REFUSED = "Only a parent or the person who added this to-do can edit it.";
  const GONE = "This to-do is no longer here. Reload the page.";

  function mayEdit(task, role, userId) {
    if (role === "parent") return true;
    return Boolean(userId && task.createdBy && task.createdBy === userId);
  }

  // ---------------------------------------------------------------- data access

  // Demo: this tab's sample family. A family saved before the Checklist existed starts empty.
  function demoBackend(userId) {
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
        const task = Object.assign({ id: newId(), done: false, createdBy: userId, createdAt: Date.now() }, values);
        list().push(task);
        save(() => list().splice(list().indexOf(task), 1));
      },
      async setDone(id, done) {
        const task = list().find((t) => t.id === id);
        if (!task) throw Object.assign(new Error(GONE), { friendly: true });
        const was = task.done;
        task.done = done;
        save(() => (task.done = was));
      },
      async edit(id, values, role) {
        const task = list().find((t) => t.id === id);
        if (!task) throw Object.assign(new Error(GONE), { friendly: true });
        if (!mayEdit(task, role, userId)) throw Object.assign(new Error(EDIT_REFUSED), { friendly: true });
        const was = { title: task.title, notes: task.notes, editedAt: task.editedAt || null };
        // The server's rule: editedAt moves only when the text really changes.
        const changed = Object.keys(values).some((key) => values[key] !== task[key]);
        Object.assign(task, values);
        if (changed) task.editedAt = Date.now();
        save(() => Object.assign(task, was));
        return { editedAt: task.editedAt || null };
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
          .select("id, task_date, child_id, title, notes, done, created_by, created_at, edited_at")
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
          throw Object.assign(new Error(GONE), { friendly: true });
        }
      },
      // Only the changed fields of title and notes, so an untouched field never overwrites a
      // newer value saved by someone else. 42501 is the database's who-may-edit check (or a lost
      // grant).
      async edit(id, values) {
        const result = await client
          .from("checklist_tasks")
          .update(values)
          .eq("id", id)
          .select("id, edited_at");
        if (result.error) {
          if (result.error.code === "42501") throw Object.assign(new Error(EDIT_REFUSED), { friendly: true });
          throw result.error;
        }
        if (!result.data || !result.data.length) throw Object.assign(new Error(GONE), { friendly: true });
        return { editedAt: Date.parse(result.data[0].edited_at) || Date.now() };
      },
      // Filtered to the active family (RLS alone would pass every family the caller is in).
      // There is no DELETE listener: nobody can delete a to-do (no grant, no policy), and one only
      // goes with its child or family by cascade. Realtime can't filter DELETE events by column,
      // so a listener would hear every family's deletes. A cascaded delete shows on the next
      // reload or the next change in this family.
      subscribe(onChange) {
        client
          .channel(`carenest-todos-${householdId}-${Math.random().toString(36).slice(2, 8)}`)
          .on(
            "postgres_changes",
            { event: "*", schema: "public", table: "checklist_tasks", filter: `household_id=eq.${householdId}` },
            onChange
          )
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

  // The row while it is being edited: the title and notes as fields, with Save and Cancel. The
  // same limits as the New Task sheet. `draft` holds what was typed, so a live reload keeps it.
  function editRowHtml(task, draft) {
    const id = esc(task.id);
    return `<li class="todo-row is-editing" data-todo-row="${id}">
      <form class="todo-edit-form" data-todo-edit-form="${id}" novalidate>
        <div class="todo-field">
          <label class="todo-label" for="todo-edit-title-${id}">Task name <span class="todo-required" aria-hidden="true">*</span></label>
          <input class="todo-input" id="todo-edit-title-${id}" name="title" type="text" maxlength="${TITLE_MAX}" autocomplete="off" required value="${esc(draft.title)}" aria-describedby="todo-edit-error-${id}" />
        </div>
        <div class="todo-field">
          <div class="todo-label-row"><label class="todo-label" for="todo-edit-notes-${id}">Notes</label><span class="todo-optional">Optional</span></div>
          <textarea class="todo-input todo-notes-input" id="todo-edit-notes-${id}" name="notes" rows="2" maxlength="${NOTES_MAX}">${esc(draft.notes)}</textarea>
        </div>
        <p class="form-error" id="todo-edit-error-${id}" role="alert"${draft.error ? "" : " hidden"}>${esc(draft.error || "")}</p>
        <div class="todo-edit-actions">
          <button type="button" class="todo-edit-cancel" data-todo-edit-cancel>Cancel</button>
          <button type="submit" class="todo-edit-save" data-todo-edit-save${draft.saving || !clean(draft.title, TITLE_MAX) ? " disabled" : ""}>${draft.saving ? "Saving…" : "Save"}</button>
        </div>
      </form>
    </li>`;
  }

  // "Edited" after the meta line when the title or notes were changed; the tooltip and the
  // screen reader text give when ("Edited at 3:42 PM"). Not interactive.
  function editedHtml(task, afterMeta) {
    const helper = window.CareNestTodoEdited;
    const ui = window.CareNestUI;
    if (!task.editedAt || !helper || !ui || !ui.formatTime) return "";
    const title = helper.editedTitle(task.editedAt, Date.now(), ui.formatTime);
    if (!title) return "";
    return `${afterMeta ? '<span aria-hidden="true"> · </span>' : ""}<span class="todo-edited" data-todo-edited title="${esc(title)}"><span aria-hidden="true">Edited</span><span class="visually-hidden">${esc(title)}</span></span>`;
  }

  function rowHtml(task, kids, editable) {
    const kid = task.childId ? kids.find((k) => k.id === task.childId) : null;
    const metaText = [kid ? `For ${firstName(kid.name)}` : "", task.notes].filter(Boolean).join(" · ");
    const edited = editedHtml(task, Boolean(metaText));
    const meta = metaText || edited ? `${esc(metaText)}${edited}` : "";
    const id = esc(task.id);
    const editBtn = editable
      ? `<button type="button" class="todo-edit" data-todo-edit="${id}" aria-label="Edit ${esc(task.title)}">Edit</button>`
      : "";
    return `<li class="todo-row${task.done ? " is-done" : ""}" data-todo-row="${id}">
      <input class="todo-checkbox" type="checkbox" id="todo-${id}" data-todo-id="${id}"${task.done ? " checked" : ""} />
      <label class="todo-row-label" for="todo-${id}">
        <span class="todo-box" aria-hidden="true"><svg viewBox="0 0 20 20" width="14" height="14" focusable="false"><path d="M4.5 10.5 8.25 14 15.5 6.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" /></svg></span>
        <span class="todo-copy"><span class="todo-name">${esc(task.title)}</span>${meta ? `<span class="todo-meta">${meta}</span>` : ""}</span>
      </label>${editBtn}
    </li>`;
  }

  function mount(section, options) {
    if (!section) return null;
    const ctx = (options && options.ctx) || {};
    const followToday = Boolean(options && options.followToday);
    let date = (options && options.date) || localDateKey(Date.now());
    const live = Boolean(!ctx.demo && ctx.client && ctx.household);
    const role = ctx.role || null;
    const userId = live ? (ctx.user && ctx.user.id) || null : role === "parent" ? DEMO_PARENT_ID : DEMO_SITTER_ID;
    const backend = live ? liveBackend(ctx) : demoBackend(userId);
    const canEdit = (task) => mayEdit(task, role, userId);
    let tasks = [];
    // The to-do being edited, if any: { id, title, notes, error, saving }. One at a time.
    let editing = null;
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
      // A live reload while editing keeps the form, what was typed, and where the focus was.
      const active = document.activeElement;
      const refocus = editing && active && listEl.contains(active) && active.id ? active.id : null;
      if (editing && !sorted.some((t) => t.id === editing.id && canEdit(t))) editing = null;
      listEl.innerHTML = sorted
        .map((t) => (editing && t.id === editing.id ? editRowHtml(t, editing) : rowHtml(t, kids, canEdit(t))))
        .join("");
      if (refocus) {
        const again = document.getElementById(refocus);
        if (again) again.focus();
      }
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

    const editButtonFor = (id) =>
      Array.from(listEl.querySelectorAll("[data-todo-edit]")).find((b) => b.dataset.todoEdit === id);
    const editFormFor = (id) =>
      Array.from(listEl.querySelectorAll("[data-todo-edit-form]")).find((f) => f.dataset.todoEditForm === id);

    function startEdit(task) {
      // `opened` is what the form started with: a save sends only the fields that differ from it.
      const opened = { title: task.title, notes: task.notes || "" };
      editing = { id: task.id, ...opened, opened, error: "", saving: false };
      showError("");
      render();
      const form = editFormFor(task.id);
      if (form) {
        const input = form.elements.title;
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      }
    }

    // Back to the row, with the focus on its Edit button (or the list's first one if it is gone).
    function endEdit(id) {
      editing = null;
      render();
      const btn = editButtonFor(id) || listEl.querySelector("[data-todo-edit]") || addBtn;
      btn.focus();
    }

    listEl.addEventListener("click", (event) => {
      const editBtn = event.target.closest("[data-todo-edit]");
      if (editBtn) {
        const task = tasks.find((t) => t.id === editBtn.dataset.todoEdit);
        if (task && canEdit(task)) {
          if (editing && editing.saving) return;
          startEdit(task);
        }
        return;
      }
      if (event.target.closest("[data-todo-edit-cancel]") && editing && !editing.saving) {
        endEdit(editing.id);
        announce("Edit cancelled.");
      }
    });

    listEl.addEventListener("input", (event) => {
      const form = event.target.closest("[data-todo-edit-form]");
      if (!form || !editing) return;
      editing.title = form.elements.title.value;
      editing.notes = form.elements.notes.value;
      form.querySelector("[data-todo-edit-save]").disabled = editing.saving || !clean(editing.title, TITLE_MAX);
    });

    listEl.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || !editing || editing.saving) return;
      if (!event.target.closest("[data-todo-edit-form]")) return;
      event.preventDefault();
      endEdit(editing.id);
      announce("Edit cancelled.");
    });

    listEl.addEventListener("submit", async (event) => {
      const form = event.target.closest("[data-todo-edit-form]");
      if (!form) return;
      event.preventDefault();
      if (!editing || editing.saving) return;
      const id = editing.id;
      const title = clean(form.elements.title.value, TITLE_MAX);
      const notes = clean(form.elements.notes.value, NOTES_MAX);
      const setFormError = (text) => {
        editing.error = text;
        const errorP = form.querySelector(".form-error");
        errorP.textContent = text;
        errorP.hidden = !text;
      };
      if (!title) {
        setFormError("Please enter a task name.");
        form.elements.title.focus();
        return;
      }
      const task = tasks.find((t) => t.id === id);
      const changes = {};
      if (title !== clean(editing.opened.title, TITLE_MAX)) changes.title = title;
      if (notes !== clean(editing.opened.notes, NOTES_MAX)) changes.notes = notes;
      if (!Object.keys(changes).length) {
        endEdit(id);
        return;
      }
      editing.saving = true;
      setFormError("");
      const saveBtn = form.querySelector("[data-todo-edit-save]");
      saveBtn.disabled = true;
      saveBtn.textContent = "Saving…";
      try {
        const saved = await backend.edit(id, changes, role);
        if (task) Object.assign(task, changes, saved && saved.editedAt ? { editedAt: saved.editedAt } : {});
        endEdit(id);
        announce("Task saved.");
        if (backend.live) scheduleReload();
      } catch (error) {
        // Keep what was typed; say what went wrong.
        if (!editing || editing.id !== id) return;
        editing.saving = false;
        const current = editFormFor(id);
        if (!current) return;
        current.querySelector("[data-todo-edit-save]").textContent = "Save";
        current.querySelector("[data-todo-edit-save]").disabled = !clean(editing.title, TITLE_MAX);
        editing.error = `Couldn't save your changes. ${friendly(error)}`;
        const errorP = current.querySelector(".form-error");
        errorP.textContent = editing.error;
        errorP.hidden = false;
        current.elements.title.focus();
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

    backend.subscribe(scheduleReload);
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
