// CareNestNext: picks the sitter Home's "What's next" activity (SI-70) from the day's tasks, and
// orders and labels Home's "Today's Schedule" (SI-98: past, next, upcoming, done).
//
// Task times are display strings ("3:00pm", "3:00 PM", "15:00", "Any time"). The next activity is
// the earliest timed task that is not checked off and whose time is now or later (to the minute),
// so a 3:00pm task is next until 3:01pm. Tasks without a readable time are left out: they have no
// scheduled time to be "next" by. Ties keep the schedule's order.
(function (root) {
  // Minutes after local midnight for a display time, or null when it isn't a time.
  function minutesOf(value) {
    const match = String(value || "")
      .trim()
      .toLowerCase()
      .match(/^(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?$/);
    if (!match) return null;
    let hour = Number(match[1]);
    const minute = match[2] ? Number(match[2]) : 0;
    const period = match[3] ? match[3].charAt(0) : null;
    if (minute > 59) return null;
    if (period) {
      if (hour < 1 || hour > 12) return null;
      if (hour === 12) hour = 0;
      if (period === "p") hour += 12;
    } else if (hour > 23 || !match[2]) {
      // A bare number ("3") is too ambiguous to schedule by.
      return null;
    }
    return hour * 60 + minute;
  }

  // items: [{ time, completed }]; now: a Date. Returns the item, or null when none is left.
  function nextActivity(items, now) {
    const nowMinutes = now.getHours() * 60 + now.getMinutes();
    let best = null;
    let bestMinutes = Infinity;
    (items || []).forEach((item) => {
      if (!item || item.completed) return;
      const minutes = minutesOf(item.time);
      if (minutes === null || minutes < nowMinutes) return;
      if (minutes < bestMinutes) {
        best = item;
        bestMinutes = minutes;
      }
    });
    return best;
  }

  // The day's activities in time order for Home's "Today's Schedule" (SI-98). Untimed tasks
  // ("Any time") go last; ties and untimed tasks keep the list's order (a stable sort).
  function sortByTime(items) {
    return (items || [])
      .filter(Boolean)
      .map((item, index) => ({ item, index, minutes: minutesOf(item.time) }))
      .sort((a, b) => {
        const am = a.minutes === null ? Infinity : a.minutes;
        const bm = b.minutes === null ? Infinity : b.minutes;
        return am - bm || a.index - b.index;
      })
      .map((entry) => entry.item);
  }

  // Each activity with where it stands at `now`, in time order:
  //   "done"     checked off (only a real check counts, never the clock),
  //   "next"     the same pick as nextActivity(), so Home's list and "What's next" agree,
  //   "past"     timed, not checked off, and its minute has gone by,
  //   "upcoming" timed and still ahead, or untimed ("Any time": there is no time for it to pass).
  // Returns [{ item, state, minutes }], minutes null for untimed tasks.
  function scheduleTimeline(items, now) {
    const sorted = sortByTime(items);
    const next = nextActivity(sorted, now);
    const nowMinutes = now.getHours() * 60 + now.getMinutes();
    return sorted.map((item) => {
      const minutes = minutesOf(item.time);
      let state = "upcoming";
      if (item.completed) state = "done";
      else if (item === next) state = "next";
      else if (minutes !== null && minutes < nowMinutes) state = "past";
      return { item, state, minutes };
    });
  }

  const api = { minutesOf, nextActivity, sortByTime, scheduleTimeline };
  if (root) root.CareNestNext = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : null);
