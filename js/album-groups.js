// Sections of the family photo album (gallery.html). Shift photos group by their shift, as
// before; a parent's album photo has no shift (20261213000000), so it groups by the local day it
// was added, labelled "Today" or with its date. Sections run in order of their first photo (the
// list is oldest first). Pure helpers with no DOM: tests/album-groups.test.mjs requires this
// file under Node. Load it before js/gallery.js.
(function (root) {
  // 'YYYY-MM-DD' of a time (ms) in this device's time zone.
  function localDay(ms) {
    const d = new Date(ms);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  // Items -> [{ key, date, family, items }]. A photo with no shift is a parent's album photo.
  function groupAlbum(items) {
    const groups = new Map();
    (items || []).forEach((item) => {
      const family = !item.visitId;
      const date = family ? localDay(item.createdAt) : item.shiftDate || null;
      const key = family ? `family:${date}` : item.visitId;
      if (!groups.has(key)) groups.set(key, { key, date, family, items: [] });
      groups.get(key).items.push(item);
    });
    return Array.from(groups.values());
  }

  // A section's heading. Album photos added today say "Today"; everything else is its date,
  // formatted by the page (formatDate('YYYY-MM-DD' or null)).
  function groupLabel(group, now, formatDate) {
    if (group.family && group.date === localDay(now)) return "Today";
    return formatDate(group.date);
  }

  const api = { localDay, groupAlbum, groupLabel };
  if (root) root.CareNestAlbumGroups = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : null);
