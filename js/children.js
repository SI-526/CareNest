// Several children per family (SI-45, slice C): the helpers every page shares.
//
// window.CareNestData.children is the source of truth for what belongs to one child: each child
// has its own food, preferences, and instructions. Where things are, emergency steps, contacts,
// the schedule, and shifts stay family-wide (README, "Children"). flatten() rebuilds the
// family-wide lists the older pages read (food page, care info pages, home tiles) from the
// children, tagging each item with its child, so those pages can say whose item it is.
//
// No DOM and no network: js/family-data.js (signed in) and js/data.js (demo) call these, and
// tests/children.test.mjs runs them under Node.
(function (root) {
  const PER_CHILD = ["food", "preferences", "instructions"];
  const SEVERITY_CLASS = { Severe: "badge--severe", Moderate: "badge--moderate", Mild: "badge--mild" };

  // The order the database uses for "first child": position, then oldest, then id.
  function sortChildren(children) {
    return (children || []).slice().sort((a, b) => {
      if ((a.position || 0) !== (b.position || 0)) return (a.position || 0) - (b.position || 0);
      const at = String(a.createdAt || "");
      const bt = String(b.createdAt || "");
      if (at !== bt) return at < bt ? -1 : 1;
      return String(a.id).localeCompare(String(b.id));
    });
  }

  // Two letters for the avatar circle: the fallback under a photo, or alone when there is none.
  function initials(name) {
    const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return "?";
    return parts.map((part) => part[0]).slice(0, 2).join("").toUpperCase();
  }

  function displayName(child) {
    return String((child && child.name) || "").trim() || "Child";
  }

  function firstName(child) {
    return displayName(child).split(/\s+/)[0];
  }

  // "Age 3 · Preschooler", whichever parts the parent filled in.
  function detailParts(child) {
    return [child && child.age, child && child.stage].map((part) => String(part || "").trim()).filter(Boolean);
  }

  // The age as the Children tab shows it (Figma 210:155): "3 years old", "1 year old", "11 months
  // old". Display only; the stored label is unchanged. Uses the care log's parser when that page
  // loaded it, else the same rule locally ("Age 3" is years). Unreadable labels come back as typed.
  const AGE_PART = /(\d+(?:\.\d+)?)\s*(years?|yrs?|y\.?o\.?|y|months?|mos?|mths?|m|weeks?|wks?|w|days?|d)?(?![a-z])/g;
  const UNIT_MONTHS = { y: 12, m: 1, w: 12 / 52, d: 12 / 365 };
  function localAgeMonths(label) {
    const text = String(label == null ? "" : label).trim().toLowerCase();
    if (!text) return null;
    let total = 0;
    let found = false;
    let match;
    AGE_PART.lastIndex = 0;
    while ((match = AGE_PART.exec(text))) {
      total += Number(match[1]) * UNIT_MONTHS[match[2] ? match[2].charAt(0) : "y"];
      found = true;
    }
    return found ? total : null;
  }

  function ageText(label) {
    const raw = String(label || "").trim();
    if (!raw) return "";
    const careLog = root.CareNestCareLog;
    const months = careLog && careLog.parseAgeMonths ? careLog.parseAgeMonths(raw) : localAgeMonths(raw);
    if (months === null || !Number.isFinite(months)) return raw;
    if (months >= 24 || months === 12) {
      const years = Math.floor(months / 12);
      return `${years} ${years === 1 ? "year" : "years"} old`;
    }
    const whole = Math.floor(months);
    if (whole < 1) return raw;
    return `${whole} ${whole === 1 ? "month" : "months"} old`;
  }

  // detailParts with the age written out, for the Children tab.
  function displayParts(child) {
    return [ageText(child && child.age), String((child && child.stage) || "").trim()].filter(Boolean);
  }

  // "Thomas family" / "The Thomas Family" / "Thomas" -> "Thomas", so the page can say "The Thomas
  // Family" or "Thomas Family" whichever way the name was stored. Display only.
  function familyBase(name) {
    const text = String(name || "").trim();
    const base = text.replace(/^the\s+/i, "").replace(/\s+family$/i, "").trim();
    return base || text;
  }

  // Names of this child's food items marked Severe, for the red tag on the list.
  function severeAllergies(child) {
    return ((child && child.food) || []).filter((item) => item.severity === "Severe").map((item) => item.name);
  }

  // The tag on one allergy row of a child's page (Figma 2117:1549): Figma draws two, Severe (red,
  // with the error icon) and Mild (yellow). The database also allows Moderate
  // (care_items.severity in Mild, Moderate, Severe); it keeps its own word and an orange tag
  // rather than being shown as Mild (understates a reaction) or Severe (overstates it). Any other
  // stored text is shown as typed in a neutral tag; no severity means no tag (null).
  const ALLERGY_TONES = { severe: "severe", moderate: "moderate", mild: "mild" };
  function allergyTag(severity) {
    const label = String(severity == null ? "" : severity).trim();
    if (!label) return null;
    const tone = ALLERGY_TONES[label.toLowerCase()] || "neutral";
    const word = tone === "neutral" ? label : tone.charAt(0).toUpperCase() + tone.slice(1);
    return { label: word, tone, icon: tone === "severe" };
  }

  // Meals in the schedule (SI-92, SI-93, SI-95): an activity or task whose title has one of these
  // words, as a whole word and in any case ("After-school snack", "Bottle", "DINNER"). A trailing
  // "s" counts too ("Pack snacks"), so a plural never hides an allergy. One list, easy to change.
  const MEAL_WORDS = ["breakfast", "brunch", "lunch", "dinner", "supper", "snack", "meal", "bottle", "feeding", "feed"];
  const MEAL_PATTERN = new RegExp(`(^|[^a-z0-9])(${MEAL_WORDS.join("|")})s?(?![a-z0-9])`, "i");
  function isMealTitle(title) {
    return MEAL_PATTERN.test(String(title == null ? "" : title));
  }

  // The children an activity is for: the ones it names (an appointment activity's childIds), else
  // every child in the family. Home tasks have no childIds, so they are for everyone.
  function childrenForActivity(activity, children) {
    const all = (children || []).filter(Boolean);
    const ids = activity && Array.isArray(activity.childIds) ? activity.childIds : [];
    const picked = all.filter((child) => ids.includes(child.id));
    return picked.length ? picked : all;
  }

  // Most serious first: Severe, Moderate, Mild, then anything else or no severity. Stable.
  const SEVERITY_RANK = { severe: 0, moderate: 1, mild: 2 };
  const rankOf = (item) => {
    const key = String((item && item.severity) || "").trim().toLowerCase();
    return key in SEVERITY_RANK ? SEVERITY_RANK[key] : 3;
  };
  function sortBySeverity(items) {
    return (items || []).map((item, index) => ({ item, index }))
      .sort((a, b) => rankOf(a.item) - rankOf(b.item) || a.index - b.index)
      .map((entry) => entry.item);
  }

  // One child's allergies (food items, most serious first) and preferences, and whether they
  // have neither ("No allergies or preferences").
  function childAllergyInfo(child) {
    const allergies = sortBySeverity((child && child.food) || []);
    const preferences = ((child && child.preferences) || []).slice();
    return { allergies, preferences, none: !allergies.length && !preferences.length };
  }

  // The tag on a meal row (seen without tapping): "1 allergy", "3 allergies, 2 Severe", "2 Severe
  // allergies". Tone is
  // the most serious severity, so Severe reads in words and in red. null when nobody the meal is
  // for has an allergy (the row then shows no tag).
  function allergySummary(children) {
    const items = (children || []).flatMap((child) => (child && child.food) || []);
    if (!items.length) return null;
    const severe = items.filter((item) => rankOf(item) === 0).length;
    const top = sortBySeverity(items)[0];
    const tag = allergyTag(top.severity);
    const noun = items.length === 1 ? "allergy" : "allergies";
    let label = `${items.length} ${noun}`;
    if (severe === items.length) label = `${items.length} Severe ${noun}`;
    else if (severe) label = `${label}, ${severe} Severe`;
    return {
      total: items.length,
      severe,
      label,
      tone: tag ? tag.tone : "neutral",
      icon: severe > 0,
    };
  }

  function hasAnyInfo(child) {
    return PER_CHILD.some((key) => ((child && child[key]) || []).length) || Boolean(child && child.careNote);
  }

  // "3:00pm", "3:00 PM", "15:00" -> minutes after midnight, or null.
  function minutesOf(value) {
    const match = /^(\d{1,2}):(\d{2})\s*(am|pm)?$/i.exec(String(value || "").trim());
    if (!match) return null;
    let hours = Number(match[1]);
    const period = (match[3] || "").toLowerCase();
    if (period === "pm" && hours !== 12) hours += 12;
    if (period === "am" && hours === 12) hours = 0;
    return hours * 60 + Number(match[2]);
  }

  function clock(minutes) {
    const hours = Math.floor(minutes / 60);
    return `${hours % 12 === 0 ? 12 : hours % 12}:${String(minutes % 60).padStart(2, "0")} ${hours >= 12 ? "PM" : "AM"}`;
  }

  function localKey(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  }

  function fromKey(key) {
    const [y, m, d] = key.split("-").map(Number);
    return new Date(y, m - 1, d);
  }

  // Every sit still to come or under way, earliest first, as { date, start, end } (minutes).
  function upcomingSits(appointments, now) {
    const current = now || new Date();
    const today = localKey(current);
    const nowMinutes = current.getHours() * 60 + current.getMinutes();
    const yesterday = localKey(new Date(current.getFullYear(), current.getMonth(), current.getDate() - 1));
    // An end before the start ends the next day (SI-80): yesterday's 7:00 PM - 1:00 AM sit is
    // still under way at 12:30 AM, and today's is until 1:00 AM tomorrow.
    const overnight = (item) => item.end !== null && item.end < item.start;
    return (appointments || [])
      .map((item) => ({ date: item.date, start: minutesOf(item.start_time), end: minutesOf(item.end_time) }))
      .filter((item) => /^\d{4}-\d{2}-\d{2}$/.test(item.date || "") && item.start !== null)
      .filter((item) => item.date > today
        || (item.date === today && (overnight(item) || (item.end === null ? item.start : item.end) > nowMinutes))
        || (item.date === yesterday && overnight(item) && item.end > nowMinutes))
      .sort((a, b) => (a.date === b.date ? a.start - b.start : a.date < b.date ? -1 : 1));
  }

  // The family's next sit, for the tag on the family card. A sit still under way today counts.
  // Returns { text, soon } (soon: under way, today, or tomorrow, shown Teal), or null for none.
  function nextSit(appointments, now) {
    const current = now || new Date();
    const today = localKey(current);
    const yesterday = localKey(new Date(current.getFullYear(), current.getMonth(), current.getDate() - 1));
    const upcoming = upcomingSits(appointments, current);
    const next = upcoming[0];
    if (!next) return null;
    if (next.date === yesterday) return { text: `Now until ${clock(next.end)}`, soon: true };
    const tomorrow = localKey(new Date(current.getFullYear(), current.getMonth(), current.getDate() + 1));
    const time = clock(next.start);
    if (next.date === today) return { text: `Today ${time}`, soon: true };
    if (next.date === tomorrow) return { text: `Tomorrow ${time}`, soon: true };
    const day = fromKey(next.date).toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" });
    return { text: `${day} at ${time}`, soon: false };
  }

  // The Children tab's family cards (Figma 210:155), in order: the family the app is on (the
  // family bar's choice) first, then the others by their next sit, soonest first, and families
  // with no sit to come last, by name. families: [{ id, name, appointments }]. Returns a copy.
  function orderFamilies(families, activeId, now) {
    const current = now || new Date();
    const keyed = (families || []).map((family) => {
      const next = upcomingSits(family.appointments, current)[0];
      return { family, key: next ? `${next.date} ${String(next.start).padStart(4, "0")}` : null };
    });
    const rank = (entry) => (entry.family.id === activeId ? 0 : entry.key ? 1 : 2);
    return keyed
      .sort((a, b) => {
        if (rank(a) !== rank(b)) return rank(a) - rank(b);
        if (a.key !== b.key && a.key && b.key) return a.key < b.key ? -1 : 1;
        const byName = String(a.family.name || "").localeCompare(String(b.family.name || ""));
        return byName || String(a.family.id).localeCompare(String(b.family.id));
      })
      .map((entry) => entry.family);
  }

  function foodItem(row) {
    return {
      id: row.id,
      name: row.title,
      severity: row.severity || "",
      severityClass: SEVERITY_CLASS[row.severity] || "",
      image: null,
      description: row.detail || "",
    };
  }

  // Database rows (children, care_items) -> data.children. Items whose child is gone are dropped;
  // there are none while the foreign key cascades.
  function fromRows(childRows, careRows) {
    const children = sortChildren(
      (childRows || []).map((row) => ({
        id: row.id,
        name: row.name || "",
        age: row.age_label || "",
        stage: row.stage_label || "",
        pinnedNote: row.pinned_note || "",
        position: row.position || 0,
        createdAt: row.created_at || "",
        avatar: null,
        // Storage path of the optional photo (js/child-photo.js), or null: initials.
        photoPath: row.photo_path || null,
        careNote: "",
        food: [],
        preferences: [],
        instructions: [],
      })),
    );
    const byId = new Map(children.map((child) => [child.id, child]));
    (careRows || []).forEach((row) => {
      if (!PER_CHILD.includes(row.category)) return;
      const child = byId.get(row.child_id);
      if (!child) return;
      child[row.category].push(row.category === "food" ? foodItem(row) : { id: row.id, title: row.title, detail: row.detail || "" });
    });
    return children;
  }

  // Rebuilds the family-wide views of per-child items from data.children, and data.child (the
  // first child, which the home and schedule pages still name).
  function flatten(data) {
    const children = sortChildren(data.children || []);
    data.children = children;
    const several = children.length > 1;
    const tag = (child) => (item) => Object.assign({}, item, { childId: child.id, childName: several ? displayName(child) : "" });
    const all = (key) => children.flatMap((child) => (child[key] || []).map(tag(child)));
    data.allergies.items = all("food");
    data.categories.preferences.items = all("preferences");
    data.categories.instructions.items = all("instructions");
    // Demo care notes are per child; the food page shows them under one heading.
    const notes = children.filter((child) => child.careNote).map((child) => (several ? `${firstName(child)}: ${child.careNote}` : child.careNote));
    data.allergies.careNote = notes.length ? notes.join("\n") : null;
    const first = children[0];
    const previous = data.child || {};
    data.child = {
      name: first ? displayName(first) : "Child",
      age: first ? first.age : "",
      avatar: null,
      dateLabel: previous.dateLabel || "",
      shiftTime: previous.shiftTime || "",
    };
    return data;
  }

  function findChild(data, id) {
    return (data.children || []).find((child) => child.id === id) || null;
  }

  // "Jack" / "Jack and Kylie" / "Jack, Kylie, and Sam" (or "or"), for lines that name the children.
  function namesList(children, word) {
    const joiner = word || "and";
    const names = (children || []).map(firstName);
    if (names.length <= 1) return names[0] || "";
    if (names.length === 2) return `${names[0]} ${joiner} ${names[1]}`;
    return `${names.slice(0, -1).join(", ")}, ${joiner} ${names[names.length - 1]}`;
  }

  // Who a line about the whole family's day is about (the parent's Today page): "Maya" with one
  // child (as before, "Child" when that child has no name yet), "Maya and Leo", "Maya, Leo, and
  // Sam" with several. Several children fall back to "the children" when one has no name yet, two
  // share a first name, or the names would run past maxLength characters (default 32).
  // Pass children in display order (sortChildren). plural tells the caller "is" from "are".
  const PHRASE_MAX = 32;
  function childrenPhrase(children, maxLength) {
    const list = children || [];
    if (list.length === 1) return { text: firstName(list[0]), plural: false };
    const fallback = { text: "the children", plural: true };
    if (!list.length) return fallback;
    if (!list.every((child) => String((child && child.name) || "").trim())) return fallback;
    const names = list.map(firstName);
    if (new Set(names.map((name) => name.toLowerCase())).size !== names.length) return fallback;
    const text = namesList(list);
    return text.length <= (maxLength || PHRASE_MAX) ? { text, plural: true } : fallback;
  }

  // The empty photo album (gallery.html): "No photos yet. Capture a moment with Jack and Kylie!"
  // Names come from childrenPhrase; when it can't name them (a child with no name yet, two
  // first names the same, too long, no children) it says "your child" for one, else "your children".
  function albumEmptyText(children) {
    const list = children || [];
    const named = list.length > 0 && list.every((child) => String((child && child.name) || "").trim());
    const phrase = named ? childrenPhrase(list) : null;
    const canName = phrase && (list.length === 1 || phrase.text !== "the children");
    const who = canName ? phrase.text : list.length === 1 ? "your child" : "your children";
    return `No photos yet. Capture a moment with ${who}!`;
  }

  // "Maya's day", "Maya and Leo's day", "The children's day": the parent's Today heading.
  // "Today" when the family has no children yet (every child was removed).
  function dayHeading(children) {
    if (!(children || []).length) return "Today";
    const { text } = childrenPhrase(children);
    return `${text.charAt(0).toUpperCase()}${text.slice(1)}'s day`;
  }

  // A short, file-name-safe word for a saved photo ("carenest-<this>-<title>-<date>.jpg"): the
  // child's first name with one child, else the family's name ("Thomas family" -> "thomas"), else
  // every first name ("maya-leo") when every child has one. Lowercase letters, digits, and single
  // hyphens; at most 24 characters; "family" when nothing usable is left. Letters that NFD does not
  // split into a base letter and a mark (ø, ł, ß, æ...) are folded by hand so "Søren" stays "soren".
  const FOLD = { ø: "o", Ø: "o", ł: "l", Ł: "l", ß: "ss", æ: "ae", Æ: "ae", œ: "oe", Œ: "oe", đ: "d", Đ: "d", þ: "th", Þ: "th", ð: "d", Ð: "d" };
  function photoFileLabel(children, familyName) {
    const slug = (text) =>
      String(text || "")
        .replace(/[øØłŁßæÆœŒđĐþÞðÐ]/g, (letter) => FOLD[letter])
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
    const cut = (text) => text.slice(0, 24).replace(/-+$/, "");
    const list = children || [];
    const named = list.filter((child) => String((child && child.name) || "").trim());
    if (list.length === 1 && named.length === 1) return cut(slug(firstName(named[0]))) || "family";
    const family = cut(slug(familyBase(familyName)));
    if (family) return family;
    if (!list.length || named.length !== list.length) return "family";
    return cut(slug(named.map(firstName).join(" "))) || "family";
  }

  // The Call 911 callout, naming every child when they all have names ("If Jack or Kylie is...").
  function emergencyText(children) {
    const named = (children || []).filter((child) => String(child.name || "").trim());
    const who = named.length && named.length === children.length ? namesList(named, "or") : "a child";
    return `If ${who} is in danger, not breathing, or having a severe allergic reaction, call 911 first.`;
  }

  const api = {
    PER_CHILD,
    SEVERITY_CLASS,
    sortChildren,
    initials,
    displayName,
    firstName,
    detailParts,
    ageText,
    displayParts,
    familyBase,
    severeAllergies,
    allergyTag,
    MEAL_WORDS,
    isMealTitle,
    childrenForActivity,
    sortBySeverity,
    childAllergyInfo,
    allergySummary,
    hasAnyInfo,
    nextSit,
    orderFamilies,
    fromRows,
    flatten,
    findChild,
    namesList,
    childrenPhrase,
    albumEmptyText,
    dayHeading,
    photoFileLabel,
    emergencyText,
  };
  root.CareNestChildren = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
