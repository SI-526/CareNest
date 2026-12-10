// The family's photo settings (Family info, parents only; 20261210000000_carenest_photo_settings.sql):
//   * Photo check-in (households.moment_prompts): once a shift's prompt time (visits.moment_at)
//     has passed, the sitter's Home shows a gentle card inviting a few photos. No time limit.
//   * Allow photos (households.photos_allowed): when off, no new photos can be added and sitters
//     don't see the family photo album (showAlbum: no album link, and gallery.html sends them to
//     Home). Parents keep the album, view only (canAddPhotos). The database refuses everyone's
//     uploads; the pages hide every photo button and say why (PHOTOS_OFF_TEXT). Nothing is
//     deleted: turning photos back on brings the album back for sitters as it was.
// Both are on unless a parent turned them off. Pure helpers with no DOM: tests/photo-check-in.test.mjs
// requires this file under Node. Load it before js/family-data.js and js/shift-data.js.
(function (root) {
  const PHOTOS_OFF_TEXT = "Photos are turned off for this family.";

  // A households row (or the demo store's settings) -> { momentPrompts, photosAllowed }. Anything
  // but an explicit false is on, so a row read before the migration (no columns) keeps both on.
  function fromRow(row) {
    return {
      momentPrompts: !(row && (row.moment_prompts === false || row.momentPrompts === false)),
      photosAllowed: !(row && (row.photos_allowed === false || row.photosAllowed === false)),
    };
  }

  // What the Photo check-in switch on Family info shows: { checked, disabled }. With Allow photos
  // off it shows off and disabled, even if an older row still has moment_prompts on. Missing
  // values count as on, like fromRow.
  function momentSwitchState(values) {
    const s = fromRow(values);
    return { checked: s.photosAllowed && s.momentPrompts, disabled: !s.photosAllowed };
  }

  // The values to save when a parent flips one switch (key is "photosAllowed" or "momentPrompts").
  // Flipping Allow photos either way also saves Photo check-in off, in the same update: off turns
  // both off, and back on leaves Photo check-in off (as it was shown) until the parent turns it on.
  function photoSettingsChange(key, on) {
    if (key === "photosAllowed") return { photosAllowed: on, momentPrompts: false };
    return { [key]: on };
  }

  // What both switches on Family info show: { photos, moment }, each { checked, disabled, busy }.
  // saving is the set of keys ("photosAllowed", "momentPrompts") whose save is on its way. A busy
  // switch can't be flipped again until its save is done but keeps its normal look (only
  // disabled greys out). Linkage is one way: saving Allow photos holds Photo check-in too, since
  // that save changes it, but saving Photo check-in never touches Allow photos.
  function photoSwitches(values, saving) {
    const keys = saving || new Set();
    const moment = momentSwitchState(values);
    return {
      photos: { checked: fromRow(values).photosAllowed, disabled: false, busy: keys.has("photosAllowed") },
      moment: {
        checked: moment.checked,
        disabled: moment.disabled,
        busy: keys.has("momentPrompts") || keys.has("photosAllowed"),
      },
    };
  }

  // Does this person see the family photo album (gallery.html and the links to it)? Parents
  // always do, so they can see and save past photos. Sitters only while Allow photos is on, and
  // only once that is known to be true: a page that hasn't loaded the setting yet shows no album
  // link rather than one that might vanish a moment later.
  function showAlbum(opts) {
    const o = opts || {};
    if (o.role === "parent") return true;
    return o.photosAllowed === true;
  }

  // Can this person add a new photo (photo message, check-in photo, task proof, a parent's album
  // photo)? Only while Allow photos is known to be on, for parents and sitters alike. The
  // database refuses everyone too while it is off (20261213000000 removed the parent exemption).
  function canAddPhotos(opts) {
    const o = opts || {};
    return o.photosAllowed === true;
  }

  function firstName(name) {
    const text = String(name == null ? "" : name).trim();
    return text ? text.split(/\s+/)[0] : "";
  }

  // "Jack", "Jack and Kylie", "Ava, Ben and Cal". Blank names are skipped.
  function joinNames(names) {
    const list = (Array.isArray(names) ? names : [])
      .map((n) => String(n == null ? "" : n).trim())
      .filter(Boolean);
    if (list.length <= 1) return list[0] || "";
    return `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`;
  }

  // The check-in card's words, with first names filled in:
  // "Mary would be grateful to receive a few photos of your day with Jack and Kylie and welcomes
  // you to share them here." Without a parent's name it reads "The family ...", and without
  // children's names it leaves out "with ...".
  function checkInText(parentName, childNames) {
    const who = firstName(parentName) || "The family";
    const kids = joinNames((Array.isArray(childNames) ? childNames : []).map(firstName));
    return `${who} would be grateful to receive a few photos of your day${kids ? ` with ${kids}` : ""} and welcomes you to share them here.`;
  }

  // Is the check-in card due for this shift? state is the shift state (js/shift-data.js): active,
  // visit.momentAt (epoch ms), moment (the shift's check-in photo, if shared), momentPrompts and
  // photosAllowed. Returns { state: "none" | "off" | "posted" | "waiting" | "due", momentAt }.
  // There is no deadline: once due it stays due until a photo is shared, the sitter dismisses it,
  // or the shift ends.
  function promptStatus(state, now) {
    if (!state || !state.active || !state.visit) return { state: "none" };
    if (state.momentPrompts === false || state.photosAllowed === false) return { state: "off" };
    if (state.moment) return { state: "posted" };
    const momentAt = state.visit.momentAt;
    if (!Number.isFinite(momentAt) || now < momentAt) return { state: "waiting", momentAt };
    return { state: "due", momentAt };
  }

  const api = { PHOTOS_OFF_TEXT, fromRow, showAlbum, canAddPhotos, momentSwitchState, photoSwitches, photoSettingsChange, firstName, joinNames, checkInText, promptStatus };
  if (root) root.CareNestPhotoSettings = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : null);
