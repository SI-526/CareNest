// CareNestRequestName: the name on a sitter's "Request Schedule" notice (js/family-data.js sets
// it, js/secondary.js and js/parent.js show it).
//
// Parents see the sitter by the display name on their sitter profile (the name the sitter chose
// to show parents, from household_sitter_profiles()), else by their display name in the family,
// else the first part of their email (`firstName`, js/auth.js, passed in so this file stays free
// of the page and can be unit tested). "" when nothing is known; the pages then say "Your sitter".
(function (root) {
  const clean = (value) => String(value == null ? "" : value).trim();

  // request: { requested_by }. members: household_members rows. profiles: { user_id, display_name }.
  const requesterName = (request, members, profiles, firstName) => {
    const userId = request && request.requested_by;
    if (!userId) return "";
    const profile = (profiles || []).find((row) => row && row.user_id === userId);
    const profileName = clean(profile && profile.display_name);
    if (profileName) return profileName;
    const member = (members || []).find((row) => row && row.user_id === userId);
    if (!member) return "";
    return clean(member.display_name) || clean(firstName ? firstName(member) : "");
  };

  const api = { requesterName };

  if (root) root.CareNestRequestName = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : null);
