// Is Home's primary contact the signed-in parent? On the parent's own Home the Emergency Contacts
// card then reads "You" with no Call button (js/app.js renderContacts). The sitter's Home never asks.
// A match is either the parent phone stand-in for this user (id "parent-<user id>", see
// js/family-data.js primaryContactOf) or a contact whose phone is the same number as this user's
// own entry in the household's parent phones, compared on digits only.
// Pure functions: tests/contact-self.test.mjs requires this file under Node.
(function (root) {
  // "+1 (588) 909-3489" and "588 - 909 - 3489" both read "5889093489".
  function phoneDigits(phone) {
    const digits = String(phone == null ? "" : phone).replace(/\D/g, "");
    return digits.length === 11 && digits[0] === "1" ? digits.slice(1) : digits;
  }

  // contact: data.primaryContact. viewer: { role, userId, parentPhones } where parentPhones are the
  // household_parent_phones rows { user_id, display_name, phone }.
  function isViewerContact(contact, viewer) {
    const v = viewer || {};
    if (!contact || v.role !== "parent" || !v.userId) return false;
    if (contact.id === `parent-${v.userId}`) return true;
    const own = (v.parentPhones || []).find((row) => row && row.user_id === v.userId);
    const mine = phoneDigits(own && own.phone);
    return Boolean(mine) && phoneDigits(contact.phone) === mine;
  }

  const api = { phoneDigits, isViewerContact };
  if (root) root.CareNestContactSelf = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : null);
