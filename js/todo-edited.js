// CareNestTodoEdited: the words for the small "Edited" label on a to-do (js/checklist-tasks.js).
//
// The row shows just "Edited"; its tooltip and accessible text give the time of the last edit:
// "Edited at 3:42 PM" today, "Edited Dec 2, 3:42 PM" on another day, with the year added when it
// is not this year. `formatTime` is the app's one clock format (CareNestUI.formatTime, js/app.js);
// it is passed in so this file stays free of the page and can be unit tested.
(function (root) {
  const sameDay = (a, b) =>
    a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

  // editedAt: ms, ISO string or Date. Returns "" when there is no valid time.
  const editedTitle = (editedAt, now, formatTime) => {
    if (editedAt == null || editedAt === "") return "";
    const when = new Date(editedAt);
    const ms = when.getTime();
    if (!Number.isFinite(ms)) return "";
    const today = new Date(now == null ? Date.now() : now);
    const time = formatTime(ms);
    if (sameDay(when, today)) return `Edited at ${time}`;
    const options = { month: "short", day: "numeric" };
    if (when.getFullYear() !== today.getFullYear()) options.year = "numeric";
    return `Edited ${when.toLocaleDateString("en-US", options)}, ${time}`;
  };

  const api = { editedTitle };

  if (root) root.CareNestTodoEdited = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : null);
