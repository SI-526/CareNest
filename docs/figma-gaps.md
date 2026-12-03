# Figma gaps: what isn't built yet, and where the app differs

Figma file: SI-526 - Product Foundation (Copy), page 1, "Hifi Designs" and "Baby Design System".
Node ids are in brackets (open them with `?node-id=<id>` in the file URL, `:` written as `-`).
Last updated with the Care Log and SI-99 work on branch `claude/cool-mendel-fhj1ni`.

Each item: what Figma shows, what the app does today, and what it would take.

## Care Log

### Not built

- [x] **Log Care entry screen: tiles, intake type, photo** [421:1058, 421:1282] (slice 8)
  - Built: Activity Category as six icon tiles (a radio group), Intake Type for Feeding
    (`care_logs.intake_type`), Offered Portion and Portion Eaten as - / + steppers (stored as
    text in the existing portion columns), and an optional photo posted through the album's
    "Share a moment" pipeline and linked to the entry (`care_logs.photo_message_id`,
    `20261203200000_carenest_care_log_intake_photo.sql`). The child's log shows the intake type and
    the photo on the entry, and hides that photo as a separate Photo Update.
  - Differs: the form keeps Entry Title, Location (Play & Learn), and Logged Detail, which the
    Figma frames don't show; Activity Category is not marked "Required" (an entry may still have
    none, as before).
  - Intentionally not built: the "Notify Parents Instantly" toggle. The app sends no
    notifications (no push), so a toggle would promise something that doesn't happen.

- [x] **Shift Handover Readiness card** [303:634] (slice 9)
  - Figma: a card at the end of the child's timeline ("Dad pickup scheduled for 8:00pm. All
    mandatory health notes and meal milestones completed.").
  - App: built. The card shows the shift's handoff note (`visits.handoff_note`) after the child's
    timeline, under every filter chip. Parents see it read-only and see no card when it is empty.
  - [x] Writer (ship tail): the sitter adds, edits, or clears the note on the card while the
    shift's date is within today UTC plus or minus one day ("Add handover note", Edit, a
    3000-character box with a counter, Save and Cancel). Figma has no frame for writing it, so
    it reuses the Log Care form's text box and buttons.

- [ ] **Edit on Photo Update entries** [303:634]
  - Figma: Photo Update entries have the edit pencil.
  - App: only Care Log entries have the pencil. Shared photos can't be edited (caption) from the
    log; a parent can still remove a photo in the album.
  - To build: a database change to let the sitter edit their photo's caption.

- [ ] **Edit on task details**
  - Not in Figma, noted for completeness: details logged under a checklist task (e.g. Snack,
    "Ate most") stay add-only and have no pencil.

### Different from Figma

- [ ] **Photos are not tagged to a child (decided: OK for now)** [2065:978, 2066:1238]
  - Figma: album photos are labelled with the child ("Jack Thomas").
  - App: photos aren't linked to a child; the album credits the sitter who shared them
    ("Bethany · 4:11 PM"). A shared photo also shows as a Photo Update in every child's log for
    that shift (SI-99: "appear in the current session's Care Log").

- [ ] **Task details show in every child's log** [303:634]
  - Details logged under checklist tasks aren't linked to a child, so they appear in each
    child's log for the shift.

- [ ] **Album source filter** [2065:978]
  - Figma: no filter.
  - App: keeps the existing chips (All, Task updates, Shared moments, Timed moments).

- [ ] **"Share a moment · Choose photo" screen** [was 2143:1788]
  - This frame has been deleted from the file. Add Photo opens the device's own photo/file
    picker instead, then the Preview screen [2143:1836].

- [ ] **Timed moment prompt (not in Figma)**
  - The sitter's timed "Time to share a moment" prompt has no Figma frame. It reuses the album's
    Share a moment card [2065:978] (Optional tag, plus a countdown and Dismiss) and the preview
    and upload-failed screens [2143:1836, 2143:1891] in a dialog (plus the camera steps and "Not
    now"). In the album and Care Log it is labelled "Timed moment".
  - Dismissal is remembered per device only; a parent can't see that a moment was dismissed.

- [ ] **Album photos grouped by shift date** [2065:978]
  - Figma: a "Today" heading with a photo count ("2 photos").
  - App: one heading per shift date ("Thu, Dec 3"), no count.

- [x] **Child avatars are initials, not photos** [2065:977, 303:634] (round 2, PR 2)
  - Figma: child photos.
  - App: a parent can add an optional photo per child (Children tab, Edit); the family's sitters
    see it on every child avatar, with initials as the fallback. The demo uses the Figma photos
    and Unsplash stock photos (`assets/demo/CREDITS.md`). Checked signed in on the local stack
    (round 2 tail, `docs/design-proof/round2-tail/check-child-photo-e2e.mjs`): the parent adds a
    photo, the family's sitter sees it, and removing it brings the initials back.

- [ ] **Edit Care time field** [2139:1669]
  - Figma: a static time with a "Today (Current)" pill.
  - App: an editable time picker; the pill reads "Today (Current)", "Yesterday", etc.

- [x] **Old tabs after the slice 8 deploy** (accepted, not buildable): a tab opened before the
  slice 8 deploy runs the old client, and an edit there that changes the activity of a Feeding
  entry with an Intake Type is refused by `care_logs_intake_feeding`. A reload fixes it; nothing
  in code can reach tabs that are already open.

## Cards and section titles

- [x] **Section cards and in-card titles (alignment slice 1)** [153:5, 158:193, 238:687,
  239:1560, 210:155, 255:790, 316:2252, 316:2360, 2065:977]
  - Figma: white cards (radius 12, 1px Soft Border) on Cloud; each section title inside its card
    in Subheading 1 (Poppins Bold 18/26) over a Soft Border divider; nested rows (upcoming
    shifts, child rows, notes) keep a light Cloud fill.
  - App: now matches on sitter Home, parent Today, Schedule (both roles), Children (list and a
    child), Profile (both roles) and the Care Log home. Schedule, Children and Profile moved from
    a white page or grey cards to Cloud with white cards. CSS only (`css/styles.css`, end of
    file); no markup changed.
  - Still different: the allergy rows' folding and Good to Know "View all" on a child's page
    were done in slice 4 (below). The card edge uses the
    `#EDEDED` swatch, not the file's `#DFE0E9` variable (see Colors).

- [x] **Page title bars** [238:687, 2065:977, 210:155, 303:634, 2117:1549, 421:1058]
  - Figma: two kinds. A tab's page (Schedule, Care Log, Children) has a white bar with the title
    centred in Poppins Bold 24 (66px tall on a phone). A page with a Back button (a child, one
    child's Care Log, Log Care) has a white bar with the arrow on the left and the title centred
    in Poppins Bold 18 (62px). Home and Profile have no title bar.
  - App: now matches. The Care Log tab's title was 18px in a 72px bar; it is 24px in 66px like
    Schedule and Children (and a plain title on wide screens, like them). Profile's sub-views
    (Profile management, Notifications) use the same Back-button bar as every other detail page,
    and a child's page bar is 62px like the rest.

## Children list

- [x] **Every family on the Children list (alignment slice 5)** [210:155]
  - Figma: one card per family, stacked 12px apart: family name, a Next Sit tag (Teal for
    "Tomorrow 3:00 PM", grey for "Friday, Oct 9 at 3:00 PM" and "No Scheduled Sits"), primary
    contact and relation, phone, address, "Children (n)", then the child rows. No family switcher
    inside a card.
  - App: built as drawn (`js/children-page.js`, `loadSummary` in `js/family-data.js`,
    `orderFamilies` in `js/children.js`). The in-card household dropdown is gone; the top family
    bar stays and still picks the family every other tab shows. "Soon" (Teal) is a sit under way,
    today, or tomorrow; anything later is grey (`nextSit`, unchanged). Order: the current family
    first, then the others by next sit, soonest first, then families with no sit by name.
  - Still different: (1) the frame looks ordered purely by next sit; the app keeps the current
    family first so the card the parent controls and the family bar's choice lead. (2) Only the
    current family's card is live (Realtime) and has a parent's controls; the others are read once
    when the list opens and refresh on the next visit. (3) "Shared by the whole family" (parents)
    stays with the current family, under its card, so a child's "View all" anchor
    (`#family-wide-title`) still lands. (4) Opening a child of another family switches to that
    family first (`&family=<id>` on its link), so the child's page, Care Log, and Home all show
    it. (5) A card that fails to load says so with "Try again"; the rest of the page still shows.
    (6) The primary contact's role is the stored contact role ("Parent"), not "Mom" or "Dad", and
    the address is the full stored address, as before.

## A child's page

- [x] **Allergy rows, preferences, contacts, Good to Know (alignment slice 4)** [2117:1549,
  2119:1572, 2119:1681, 255:790]
  - Figma: Food & Allergies as one row per allergy (name, Severe or Mild tag, "Show details ↓" /
    "Hide details ↑" unfolding the row's details), all folded in the base frame [255:790];
    Preferences as short Cloud cards; Contacts; Good to Know with "View all" and two tiles,
    Where things are and Instructions. No Instructions section.
  - App: built as drawn (`js/children-page.js`, end of `css/styles.css`). Each toggle is a
    `<button>` with `aria-expanded` and `aria-controls`, named for its row ("Show details for
    Nut-free"), with a 44px tap target and a Teal focus ring. A row stays open across a live
    re-render. Instructions are reached from the Good to Know tile (`info.html?category=instructions`).
  - Still different: (1) the database allows a third severity, Moderate; it keeps its word on an
    orange tag (no icon) instead of being shown as Mild or Severe (`allergyTag()` in
    `js/children.js`). (2) The care note (the EpiPen) is for the child, not one allergy, so it
    stays in view under the rows instead of inside Nut-free's details [2119:1681]. (3) "View all"
    has no Figma target: a parent goes to the Children list's "Shared by the whole family"
    (where things are, emergency steps, contacts, editable); a sitter has no View all since
    round 2 (Home's Good to Know is gone). (4) The Emergency steps tile is gone from this page,
    as in Figma; emergency steps are in Home's "If something goes wrong" fold (inside Emergency
    Contacts) and at `info.html?category=emergency`. (5) Parents
    only: an allergy's Edit sits in its unfolded details, and a card below Good to Know lists
    the child's instructions by title with Add and Edit, since the page no longer shows them and
    the Instructions page is read-only. (6) A sitter's row with no details has no toggle.
    (7) Children show initials, never photos (decided; superseded in round 2: an optional parent-added photo per child, initials as the fallback).

## Section order

- [x] **Sitter Home order (alignment slice 2)** [153:5, 158:193]
  - Figma: Your Next Shift (or Current Shift), Emergency Contacts, What's important today,
    Today's Schedule, Checklist.
  - App: now Current Shift, Emergency Contacts (the family's primary contact with its call
    button, "All contacts", or "No primary contact yet."), What's important today, Today's
    Schedule (the timed activities, read only; formerly titled Checklist), the
    Checklist, then only the localhost demo tools.
  - Round 2 (Home, 1 of 4): the cards not in the frame are gone. Allergies and Good to Know are
    on each child's page; What's next is the schedule's "Next" highlight; "If something goes
    wrong" is a closed fold inside Emergency Contacts (callout, steps, link to the full page).
    Every fold on Home starts closed. At 768px and wider Home is one centred 720px column (no
    side column). The parent's Today page has the same card set and order (no parent Home frame
    in Figma), then Care log and Photos as closed folds with a count in the summary. The styles
    of the removed cards (What's next, the Emergency entry card, the Good to Know grid) are gone
    from `css/styles.css` too (round 2 tail), with no visible change.
  - Round 2 (Home, 4 of 4): the chick mascot replaces the initials avatar in the welcome row, on
    the sitter's Home and the parent's Today page (Figma 153:5, 158:193, 2100:1316). The Profile
    tab's empty identity shows it on a teal circle (316:2360).
  - Still different: child photos in the shift card (round 2, PR 2).
  - Parent's Today page only (no parent Home frame in Figma): when the primary contact is the signed-in parent, Emergency Contacts reads "You" / "Sitters call you first" with the number, no call button, and a "Change in Family info" link (SI-526/CareNest#93).
  - The free-form to-do Checklist now sits right after Today's Schedule (slice 3, below).

- [x] **Schedule order (alignment slice 2)** [238:687, 239:1560]
  - Figma (sitter): Current Shift, Schedule, Checklist, Upcoming Shifts. Figma (parent): Current
    Session, Schedule (with Edit Schedule), Checklist, Upcoming Sessions (with + New Session).
  - App: the sitter's existing Checklist (the timed tasks with checks) moved from under Current
    Shift to between the Schedule card and Upcoming Shifts; on a wide screen it sits under the
    Schedule card and Upcoming keeps the right column. The parent's order was already Current
    Session, Schedule, Upcoming Sessions; Edit Schedule and + New Session were already inside
    those cards.
  - Slice 3 replaced the sitter's timed-task Checklist there with Figma's free-form to-do
    Checklist, for both roles (below).

## Checklist (to-dos)

- [x] **Checklist card and New Task sheet (alignment slice 3)** [2090:1167, 2097:2132, 2100:1315,
  153:5, 238:687, 239:1560]
  - Figma: a Checklist card of untimed to-dos (checkbox and title; a checked box is Green with a
    white check) with "+ New Task" in Teal, on sitter Home after Today's Schedule and on Schedule
    (both roles) between the Schedule card and Upcoming. New Task is a bottom sheet: Task name *,
    For (All children / each child, Optional), the untimed-tasks note, Add Task (disabled until a
    name is typed), Cancel.
  - App: built as drawn, stored in `checklist_tasks` (live for both phones). The sheet is a centred
    dialog on wide screens. The sitter's Schedule no longer repeats the timed tasks with check
    circles, and Home's Today's Schedule is read only too: only the Checklist's to-dos are ticked.
  - Still different: (1) an optional Notes field in the sheet (from the approved plan; not in the
    frames), shown as a small grey line under the title; (2) that line also says who a to-do is
    for ("For Jack") when one child was picked, since the rows in Figma have no place for it;
    (3) the open box's edge is Light Gray `#8E8E8E`, not Soft Border `#DFE0E9` (1.3:1 on white),
    so the box meets WCAG 1.4.11's 3:1; (4) the check is a drawn tick, not the "✓" text glyph;
    (5) on Schedule the card follows the day picked in the Schedule card and shows that date when
    it is not today; (6) the For chips are left out when the family has one child.
- [x] **Edit a to-do (SI-106)** [2090:1167]
  - Figma: no edit.
  - App: an "Edit" text button at the end of each row the signed-in person may edit (a parent:
    every to-do in the family; a sitter: the ones they added). It turns the row into Task name
    and Notes fields with the New Task sheet's limits, then Save and Cancel; the child and date
    cannot be changed. Migration `20261203300000_carenest_checklist_task_edits.sql` enforces the
    same rule. Not drawn in Figma, so the button and the inline fields reuse the sheet's styles.
- [ ] **Delete a to-do** [2090:1167]
  - Figma: no delete.
  - App: none; the database has no delete policy or grant (the product decision for SI-106 was edit only).
    A to-do added by mistake stays (it can be left unchecked or edited). To build: a Figma
    pattern (swipe or a row menu), then a delete policy and grant in a migration.

## Profile

- [x] **Email address, Log out and Delete for both roles (alignment slice 6)** [316:2252, 316:2360]
  - Figma: Personal information lists "Email address" above "Phone number"; under Account settings
    sit a full-width Teal "Log out" and a red-outline "Delete my account and data", on Cloud with
    no card or heading.
  - App: built as drawn for the sitter and the parent. The email is the sign-in address
    (`ctx.email`, the same one `account.html` shows read-only). The buttons were already styled
    this way but only rendered when signed in (`mountAccountPanel` in `js/auth.js` returned early
    in demo mode), so the demo showed neither; now they render in demo mode too. Signed in, both
    keep their handlers and the same confirmation dialog.
  - Still different: (1) demo mode has no account, so the email is a sample `@example.com` address
    made from the demo name (`mary.ann.thomas@example.com`, `bethany@example.com`), Log out asks
    "Leave the demo?" and ends the demo (as the banner's "Exit demo" does), and Delete asks "Reset
    the demo data?" and clears this tab's sample changes; neither calls the server. (2) With more
    than one family, a "Family spaces" card with the switch buttons sits between Account settings
    and Log out (the sitter demo shows it for the Rivera family); Figma has one family. (3) Small
    Privacy and Terms links stay under Delete. (4) Account settings rows: see the next item.
- [x] **Account settings rows and their sub-views (round 2)** [316:2252, 316:2360]
  - Figma: Profile management, Manage household ("People & invites"), Login & security and
    Notifications, for both frames; nothing below Delete.
  - App: Profile management, Manage household and Notifications in that order. The parent's
    Profile management goes to `account.html`; the sitter's opens their public profile form and
    Parent preview as an in-page sub-view (`profile.html#profile-management`), no longer under the
    buttons. Manage household goes to Family info (`manage.html`), which now links to People and
    invites (`people.html`) at the top, and People's Back arrow returns to Family info; the separate Family info row is gone. Notifications opens a
    sub-view (`#profile-notifications`) for both roles with one card explaining that CareNest shows
    alerts in the app while it is open, with no push notifications.
  - Still different: (1) no "Login & security" row: sign-in is Google only, so there is no password
    or sign-in preference to manage. (2) Manage household is parents only: `manage.html` is a
    parent page and sends a sitter away. (3) Notifications has no switch for either role. The
    sitter's "Receive session update reminders" switch was removed: it saved
    `sitter_profiles.wants_updates`, but nothing read it and CareNest cannot reach anyone while the
    app is closed (no push, email or text), so it promised something that never happens (the same
    reason as the "Notify Parents Instantly" toggle above). The column and its stored value are
    kept, untouched by profile saves, for when real reminders exist. (4) Profile management's subtitle reads
    "Personal details" (parent) or "Your public profile" (sitter), without "& profile photo": there
    is no profile photo upload. (5) The sub-views are not drawn in Figma; they reuse the Profile
    cards, form fields and switches, with a Back arrow and the title above.

## Colors (Baby Design System)

### Figma file issues to fix

- [ ] **Teal swatch label** [2047:996]: labelled `#009DA6`, filled `#0A838C`. The app uses
  `#0A838C`. White text on `#009DA6` would be under 4.5:1.
- [ ] **Bg Teal swatch label** [2047:996]: labelled `#FFFCF2` (a cream), but the screens use
  `#EDF3F4`. The app uses `#EDF3F4`.
- [ ] **Soft Border variable** still holds `#DFE0E9`; the swatch shows `#EDEDED`. The app
  uses `#EDEDED`.
- [ ] **Old Deep Teal `#00324E`** is still used on some screens (e.g. Profile icon tiles
  [316:2252], some text). The app uses Navy `#003D66` everywhere.

### Different from Figma, for readability (WCAG AA)

- [ ] **Small Teal text on tinted fills.** Teal text is under 4.5:1 on Bg Teal and light grey,
  so the app uses Navy for: the "Live" pill, child chips, "Add" text buttons, the Today's Notes
  title, and the demo banner link.
- [ ] **"Active sit" tag text** [2065:977]: Figma Green `#268514` on the green tag is 3.95:1; the
  app uses the darker `#397456`. The parent home "Active" status pill still uses `#268514`
  (3.95:1) and should get the same fix.
- [ ] **Album filter chip, selected:** Navy with white text (Navy on Aqua was 3.76:1).

## Navigation

### Aligned

- [x] **Parent tab bar: five tabs** [316:2360, 239:1560]
  - Figma: Home, Schedule, Care Log, Children, and a last tab labelled "Account" on some frames
    and "Profile" on the Profile frame.
  - App: the parent nav no longer has an Album tab, and the last tab stays "Profile" (decided).
    The family photo album is reached from the Care Log ("View photo album"). The parent's saved
    photos (`parent.html#album`) are linked from the album page ("Your saved photos", parents
    only); Care Log is the current tab there.

