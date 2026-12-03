// CareNestShiftDay: which day a shift reads as, for labels such as "Today · Started 7:04 PM"
// (js/care-log-page.js) and "This shift was on Thu, Dec 3" (js/app.js).
//
// js/shift-data.js keys a shift by the UTC day (visit.date, the database's shift-window clock), so
// a shift started at 7:04 PM US Eastern is stored under the next UTC date. Labels compare against
// the viewer's local day, so they use the local day the shift started on (visit.startedAt) and fall
// back to the stored date only when there is no start time. The shift windows themselves are not
// changed here; this is only about what the label says.
(function (root) {
  const pad = (n) => String(n).padStart(2, "0");
  // 'YYYY-MM-DD' of the local calendar day holding this moment (ms or Date).
  const localKey = (when) => {
    const d = new Date(when);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };

  // The local day a shift belongs to, or "" when there is nothing to go on.
  const shiftDayKey = (visit) => {
    if (!visit) return "";
    const started = visit.startedAt == null ? NaN : new Date(visit.startedAt).getTime();
    if (Number.isFinite(started)) return localKey(started);
    return visit.date || "";
  };

  // 'YYYY-MM-DD' -> "Thu, Dec 3".
  const shortDayLabel = (key) => {
    const [y, m, d] = String(key).split("-").map(Number);
    return new Date(y, m - 1, d).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
  };

  // 'YYYY-MM-DD' -> "Today", "Yesterday", "Tomorrow", or "Thu, Dec 3", against the local day of
  // `now`. Days are stepped on the calendar, not by 24 hours, so daylight saving days count right.
  // No key reads as "Today", as before.
  const relativeDayLabel = (key, now) => {
    if (!key) return "Today";
    const today = new Date(now == null ? Date.now() : now);
    const offset = (days) => localKey(new Date(today.getFullYear(), today.getMonth(), today.getDate() + days));
    if (key === offset(0)) return "Today";
    if (key === offset(-1)) return "Yesterday";
    if (key === offset(1)) return "Tomorrow";
    return shortDayLabel(key);
  };

  const api = { localKey, shiftDayKey, shortDayLabel, relativeDayLabel };

  if (root) root.CareNestShiftDay = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : null);
