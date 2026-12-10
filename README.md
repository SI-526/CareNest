# CareNest

A babysitter app for two phones. A parent sets up the family space and invites a babysitter by
email; the babysitter sees the schedule and each child's care info, logs care and shares photos,
and checks off the day's to-dos while the parent follows along live.

The site itself is plain HTML, CSS, and JavaScript served as static files (Vercel, no build
step). There is deliberately **no `package.json` at the repo root**; database tooling lives in
`tests/`, and `.vercelignore` keeps `supabase/` and `tests/` off the deployed site.

## Accounts and sign-in

Pages: `signin.html` (Google sign-in, the data notice), `onboarding.html` (create a family space;
requires ticking the at-your-own-risk acknowledgement), `people.html` (parents: invite a sitter,
revoke invites, remove sitters), `account.html` (parents: their name and phone number, and whether
their sitter sees that phone on the Children page; the email is read-only), `invite.html#<token>` (accept an invite), and `privacy.html` /
`terms.html`. Every app page (`index`, `parent`, `people`, `account`, `manage`, `schedule`, `care-log`,
`children`, `profile`, `gallery`, `info`, `food-allergies`) loads `js/auth.js`, which keeps the page hidden until it has checked the
session: signed out goes to `signin.html`, no family space goes to `onboarding.html`, a parent's
home is `parent.html`, a sitter's is `index.html`, and a page for the other role redirects to the
right one. The Profile tab (`profile.html`, both roles, Figma 316:2252 / 316:2360) shows the signed-in account: name and
role (with no name or phone yet, the chick mascot on a teal circle and "Your profile"), Personal information (the sign-in email address and the phone number), Account settings, then a "Family spaces" switcher
(only with more than one family), Log out, Delete my account and data (with a confirmation), and Privacy / Terms. While the
account is being deleted, Log out, both family switchers (the "Family spaces" buttons and the "Family space" bar at the top)
and every link on the page (the nav, Account settings, Privacy and Terms) wait, with disabled buttons greyed out, and the
browser asks before leaving the page; they come back, with focus on Delete, if the deletion fails. Account
settings has Profile management (a parent goes to `account.html`; a sitter opens their public profile form and Parent preview),
Manage household (parents only: Family info, `manage.html`, which links on to People and invites, `people.html`, whose Back arrow returns to Family info), and
Notifications. Notifications, for both roles, explains that CareNest shows alerts in the app while it is open and sends no
push notifications. It has no switches: the sitter's old "Receive session update reminders" switch was removed because
CareNest cannot reach anyone while the app is closed (no push, email or text), so it promised reminders that never came. Its
stored value (`sitter_profiles.wants_updates`) is kept unchanged for when real reminders exist. The sitter's two sub-views open in the page
by hash (`profile.html#profile-management`, `#profile-notifications`), so Back or the phone's back button returns to the list.
There is no "Login & security" row: sign-in is Google only. In demo mode both buttons stay on the device: Log out ends the demo (as "Exit demo" does) and Delete
resets this tab's sample data, and the email is a sample `@example.com` address made from the demo name. The children,
the schedule, care info (Good to know, food and allergies, emergency steps) and contacts come from
the family space in Supabase (`js/family-data.js` loads them into the shape `js/data.js` defines);
parents edit them on `manage.html` ("Family info"). Family info is not a nav tab: a parent reaches it
from the "Family info" button at the top of their Children tab (SI-84), the Manage household row on Profile, and
in-page links, which all name it "Family info" (for example "Add it in Family info", "Add tasks in Family info").
Sitters never see the button.
Family info has a Photos card with two switches, styled like the Personal details switch, that save
as soon as they are flipped (`households.photos_allowed` and `households.moment_prompts`, both on
for every family until a parent turns one off; 20261210000000). **Allow photos**: "When this is
off, no new photos can be added and sitters won't see the photo album. Photos already shared stay
in your album." **Photo check-in**: "Once each shift, your sitter sees a friendly invitation to share a
few photos of their day. There's no time limit, and they can always choose Not now." With Allow
photos off, Photo check-in is disabled ("Turn on Allow photos to use this."). Only a parent of the
family can change them (the database refuses sitters and other families); every member reads them,
and a change reaches a sitter's open pages live (the households Realtime stream). With Allow photos
off the sitter has no photo album: the Care Log's "View photo album" link is gone, and opening
`gallery.html` sends them to Home (also live, if a parent turns photos off while the album is open;
`showAlbum` in `js/photo-settings.js`). The sitter sees "Photos are turned off for this family." on
the Care Log form's photo field, and nowhere a photo check-in card. Parents keep the album, view only
(`canAddPhotos`), so they can still see, save, and remove past photos. Nothing is deleted: turning
photos back on brings the album back for sitters with everything in it. Child profile photos (parents only) are not
affected. In demo mode the demo parent's Family info shows the same Photos card (kept in the tab's
demo store), and the demo sitter's pages follow it. The app has no screen that uploads task photo
proofs any more; while photos are off, `complete_task` also lets a sitter check a task off with no
photo.
The Children tab (`children.html`, both roles, Figma 210:155) shows one card per family the
signed-in person belongs to: the family name, a Next Sit tag (Teal when the sit is under way,
today, or tomorrow; grey when it is later; "No Scheduled Sits" with none), the primary contact,
phone, and home address, "Children (n)", and each child, with their age, stage, pinned note, and
any severe allergies (or "No children added yet."). Each card's header stays pinned to the top
while that family's children scroll under it (SI-68). The current family (the one the family bar
at the top has picked, which every other tab, the Care Log included, shows) comes first; the
others follow by their next sit, soonest first, then families with no sit by name. Only the
current family's card is live and has a parent's controls (Add a child and the
"Shared by the whole family" editors under that card); each other family is read once, read only,
when the list opens, and one that fails to load shows its own "Try again" without blanking the
rest. Opening a child of another family (`children.html?child=<id>&family=<id>`) makes that family
the current one first. Changing family with the family bar on this tab stays on the Children list.
A parent (usually in one family) sees their one card. Each child's page keeps the family name
pinned in its header. Tapping a child (`children.html?child=<id>`, Figma 2117:1549) shows, in
white cards: that child's food and allergies, one row each with a Severe, Moderate, or Mild tag and
a "Show details" button that unfolds the row's details (all folded when the page opens); the
child's care note, if any, under the rows; their preferences as short cards; the family's
contacts; and Good to Know, with tiles for Where things are and Instructions
(`info.html?category=where` and `?category=instructions`) and, for a parent, "View all" (the Children
list's shared info; a sitter has no View all, since the child's page already shows the rest). Instructions are read from that tile, not
listed on the child's page. A category with nothing in it says "No information provided". Parents
add, edit, and delete children and each child's items there too (an allergy's Edit is in its
unfolded details; a parent-only card lists the child's instructions by title with Add and Edit),
and set the home address and primary contact in Family info. Pages that list care info for the whole family
(the food page, the care info pages) tag each per-child item with the child's first name once
the family has more than one child. A parent can add an optional photo for each child (Children tab, the child's Edit form:
"Photo", with Add, Change and Remove photo); the family's sitters see it. Wherever a child's
avatar is drawn (Children, Home shift card, Care Log, Schedule) the photo covers the initials once
it has loaded, and the initials remain the fallback (no photo, still loading, or failed). The demo
(`?demo=1`) shows the Figma photos for Jack, Kylie and Mary Ann Thomas and Unsplash stock photos for
its other people (`assets/demo/CREDITS.md`); a photo picked in the demo stays in that tab only.
The sitter's Home (`index.html`, Figma 153:5) has exactly the Figma cards, top to bottom: the
Welcome row (the chick mascot, decorative, beside "Welcome <name>"; the parent's Today page has it too), Current Shift (or Your Next Shift), Emergency Contacts, What's important today, Today's
Schedule, and the Checklist (then the localhost-only demo tools). On a wide screen they are one
centred column. Allergies, Good to Know and What's next are no longer on Home: allergies and Good to
Know are on each child's page, and the schedule's "Next" highlight shows the next activity.
Emergency Contacts is the family's primary contact only
(`contacts.is_primary`, with a call button; "All contacts" opens the first child's page on the
Children tab, which lists every contact), or "No primary contact yet.". On the parent's Today page,
when that contact is the signed-in parent (the stand-in for their shared phone, or a contact whose
number matches their own shared phone, digits only; `js/contact-self.js`), the card reads "You" and
"Sitters call you first", keeps the number so they can check it, has no call button, and links
"Change in Family info" to `manage.html#primary-contact`. The sitter's Home always shows the name
and call button. Under it, "If something goes
wrong" is a folding section (`js/emergency-fold.js`, a native `<details>`), closed when the page
opens: opened, it shows the Call 911 callout and the family's emergency steps, the same as
`info.html?category=emergency`, and "Full emergency page" links there (hospital, every contact).
Every fold on Home starts closed: this one, each note in What's important today, and each row of
Today's Schedule.
Meals carry allergies (SI-92 to SI-95, `js/children.js` `isMealTitle`, `js/meal-allergies.js`): a
task or Schedule-tab activity whose title has one of the words breakfast, brunch, lunch, dinner,
supper, snack, meal, bottle, feeding, or feed (a whole word, any case, plurals too) is a meal. Its
row shows a tag without tapping ("3 allergies, 2 Severe", red with the word Severe when any is
severe); a meal for children with no allergies has no tag. Opening the row shows "Allergies and
preferences": per child (the ones the activity is for, else the whole family; Home tasks are for
everyone), "Allergies" with each severity tag, always shown, or "No allergies"; "Preferences",
folded behind "Show preferences" ("Hide preferences" when open); "No allergies or preferences" for
a child with neither; and a link to the child's page. The show or hide choice applies to every
meal on the page and is remembered on this device (`localStorage` key `carenest.showPreferences`;
folded when storage is unavailable). On the Schedule tab a meal row is a button that opens in
place, and the parent's Schedule Details list shows the same tag.
"What's important today" holds the parent's notes
for that day (`day_notes`: routine change, special instruction, schedule change, food or
medication, other), each opening in place to its details and marked "Updated <time>" after a
parent edits it, or "No special updates for today." The day is today's local date (the browser's,
re-checked at local midnight); while a shift that started on an earlier local date is still open
(overnight, or never ended), the notes for that start date are shown too, under "Today" and the
start date's own heading. Parents pick the date for each note in the "Important today" card on
`manage.html`. The notes refresh live (Realtime), and if they
fail to load only that section says so.
Today's Schedule (Figma 153:5) is the day's timed activities as a plain, read-only list: the time
in its own column, the title, one grey line of notes or the place, a meal's allergy summary as a
line of red text, and a rule between rows. Nothing is checked off there (the Checklist below is
where to-dos are ticked); with no activities it says "Nothing on today's schedule." (a parent also
gets a link to Family info). The list is in time order with "Any time" tasks last (SI-98,
`js/next-activity.js` `scheduleTimeline`): the next activity (the earliest at or after now) sits
on a soft Bg Teal fill with rounded corners, its time in Teal with "Next" under it, and activities
whose time has gone by are greyed out. The marks update each
minute without closing an open row. Each row has a chevron; tapping it opens the parent's
instructions in place (the task's notes, its location with Open in Maps, and the care note), or
"No additional instructions provided." when there are none. The parent's Today page shows the
same list. The demo's Thomas family has "Tidy up toys" at 6:30 PM with no notes, to show that
case.
The Checklist (Figma 2090:1167, `js/checklist-tasks.js`) is the day's untimed to-dos ("Pack Jack's
school bag"), separate from the timed schedule: each row is a checkbox (Green with a white check
when done) and the title, with a small grey line for who it is for ("For Jack") and its notes when
there are any, then "+ New Task". New Task opens a sheet (a bottom sheet on phones, a dialog on
wider screens; Figma 2097:2132): Task name (required, up to 140 characters; Add Task stays
disabled until one is typed), For (All children or one child; left out when the family has one
child), optional Notes (up to 500), and "Untimed tasks appear in the checklist on Home and
Schedule." If saving fails the sheet stays open with what was typed and says why. Parents and
sitters both add and check to-dos; nobody deletes one (not in Figma yet). A parent can edit the
title and notes of any to-do in the family, and a sitter only the ones they added: those rows
have an Edit button that turns the row into Task name and Notes fields (the same limits as New
Task) with Save and Cancel, and the database enforces the same rule (SI-106). A to-do whose title or notes were changed shows a small grey "Edited" in its meta line, and hovering it (or a screen reader) gives when, such as "Edited at 3:42 PM" (SI-108, `js/todo-edited.js`); checking one off does not count as an edit. Home shows today's local
date (re-checked at local midnight); the Schedule tab shows the same card, for both roles, between
the Schedule card and Upcoming, for the day selected in the Schedule card (today by default, so a
parent can add a to-do for a coming session; the card shows that day's date when it is not today).
To-dos are `checklist_tasks` rows and refresh live (Realtime), so a check on one phone shows on
the other; in demo mode they are kept in the tab with the demo family (three sample to-dos for the
Thomas family, one done). Empty, it says "No to-dos for today." (or "for this day.").
The "Next" highlight is re-checked every minute (`js/next-activity.js`), so a 3:00pm activity gives
way to the next one at 3:01pm; tasks with no time are never "Next". Home no longer has a separate
"What's next" card (SI-69/SI-70) and no longer previews the care log.
The Care Log tab (`care-log.html`, both roles; parents at `care-log.html?as=parent`, and
`js/auth.js` sends each role to its side) is the current session's log: the family's latest shift,
its entries oldest first, each with the child it is about (initials and first name), what happened,
the time, and who wrote it; details logged under completed tasks are listed in the same order,
labelled with the task. With no entries it says "No entries yet". The sitter's "New entry"
(`care-log.html#new`, so the phone's back button closes it) picks the child (skipped when the
family has one child) and takes a note of up to 1000 characters; the entry is saved to
`care_logs` (in demo mode, to the tab's sessionStorage) and shows for everyone in the family
live. If saving fails the form says "Your entry wasn't saved" with the reason and keeps what was
typed, so Save can be tapped again. New entry is offered only while the shift's date is in the
window (open or ended); before the sitter starts a shift the page says to start it on Home, and an
older session is read-only. Parents read the log and do not add to it.
The Care Log tab now opens on a home screen (Figma 2065:977 "Care Log · Current sit"). Under the
heading it says what the Care Log is for, apart from the Schedule: "The Schedule is the plan for the
day. The Care Log is what actually happened: meals, naps, moods and photos, one log per child."
Below that: the
family in your care with an "Active sit" tag and today's window, one row per child that opens
that child's log (`care-log.html?child=<id>`), and "View photo album". The day on that card ("Today",
"Yesterday", or a date) is the local day the shift started (`js/shift-day.js`), not the UTC date
the database files the shift under, so an evening shift in the US no longer reads as "Tomorrow";
Home's "This shift was on ..." uses the same day. A child's log (Figma
303:634) shows entries about that child, the shift's task details, and the shift's shared photos
as Photo Updates, with chips per activity (Feeding, Naptimes, Bath, Play…). After the timeline,
a "Shift Handover Readiness" card shows the shift's handoff note (`visits.handoff_note`, line
breaks kept) under every chip. The sitter writes it right there: "Add handover note" (no note
yet) or Edit (a note) opens a labelled box (3000 characters at most, with a counter) with Save
and Cancel. One note covers the whole shift, so it shows on every child's log for that shift, and
Realtime brings a save to the family's other open pages. Saving an empty box clears the note. The
sitter can write it while the shift's date is within today UTC plus or minus one day, open or
ended, the same window the database checks (policy "Members can write handoff notes"); after that,
and after a load error, the card is read-only. The `stamp_handoff` trigger records who wrote it and
when. Parents read it and never see the buttons; with no note, or only spaces, they see no card.
The demo's Thomas family has a sample note and the Rivera family has none.
Decision record: the sitter writes the note on the child's Care Log (option A), through
`saveHandoverNote()` in `js/shift-data.js` (an update of `handoff_note` alone on Supabase, the
demo store otherwise), with no new migration. Parents stay read-only by choice, though RLS would
let any member write it; the check is in the page and in `saveHandoverNote()`. Rejected: a
writer on Home's end-of-shift flow (a second place for the same note) and a per-child note (the
column is per shift). What breaks next: a parent who wants to add to the note can't; a page left
open across the UTC day boundary keeps showing Edit until it re-renders, and the database then
refuses the save with a plain error. To reverse: drop the `isParent` check in
`canWriteHandover()` and the role check in `checkHandoverWrite()`. Log Activity
(`#new`) and the pencil on the sitter's own entries (`#edit=<id>`) open Log Care / Edit Care
(Figma 421:1058 / 421:1282, 2139:1669 / 2139:1818): Activity Category as six icon tiles (Feeding,
Medication, Nap & Rest, Bath Time, Potty Time, Play & Learn; a native radio group, so arrow keys
move and select), Entry Title, Time of Activity, Intake Type (Feeding only: Bottle / Formula,
Snack, Full Meal, one choice), Offered Portion and Portion Eaten as - / + steppers (Feeding),
Location (Play & Learn), Logged Detail, optional Caregiver Notes, and an optional photo ("Add
Photo of Meal or Activity"); an edit opens filled in with what was saved, photo included. The
steppers (`js/care-log.js` `portionScale`) step over a fixed list and save its text in the
existing portion columns: with Bottle / Formula, ounces ("1 oz" to "16 oz" offered, "0 oz" to
"16 oz" drunk); otherwise servings offered ("1/2 serving" to "4 servings") and how much was eaten
("None", "Some", "Half", "Most", "All"). A stepper starts "Not set"; + picks a starting value
(4 oz, 1 serving, All) and - below the first value clears it. Each value is a spinbutton
(Up/Down, Home clears, End is the most) and the buttons announce the new value. Text saved before
the steppers is shown as it is and replaced by the first press. The photo reuses the album's
"Share a moment" pipeline: the device picker, a preview with Change photo / Remove photo, and on
Log Activity the photo is downscaled and re-encoded (which drops EXIF such as location), uploaded
to the shift's folder, and posted as a photo message (counts toward the 20 per shift; needs an
open shift, so an ended shift's form says photos can be added while the shift is open); then the
entry is saved linked to it. If the entry then fails to save, the form keeps the posted photo and
sends it again on retry instead of uploading twice. In the child's log an entry shows its Intake
Type on its kind line ("Feeding · Snack"), the portions ("1 serving offered • Ate all"; older
amounts still read "Finished 5 oz"), and its photo; a photo attached to any entry of the shift is
not listed again as a separate Photo Update (it stays in the family photo album). The Figma "Notify
Parents Instantly" toggle is intentionally not built: the app sends no notifications. Parents read
and never edit. In demo mode the form works the same against the tab's demo store; the sample
"Whole Milk & Afternoon Snack" entry is Bottle / Formula (the demo has no sample photos, so attach
one to see it on an entry).
The Family photo album (`gallery.html`, Figma 2065:978) has "Share a moment" (SI-99, sitter
only, marked Optional): Add Photo opens the device's photo/file picker, then a preview screen
(Change photo, an optional caption with Clear, Share). The photo is a photo message of the
current shift, so it also appears in that shift's Care Log. Parents add photos too, at any time,
with or without a shift ("Add to the album", 20261213000000): the same picker, preview and
caption, saved to the album with no shift. They show to every member, sitters included, labelled
"From a parent" (and a "From parents" filter), grouped by the day they were added ("Today" or the
date; `js/album-groups.js`). A family takes up to 30 of them a day ("You've added 30 photos today,
the most for one day. Try again tomorrow."). Nobody, parents included, sees Add Photo while Allow
photos is off. If the upload fails the screen says
"Your photo couldn't be shared. Please try again." and keeps the photo and caption for Try again.
The photo check-in on the sitter's Home page (`js/moment.js`, formerly the timed "BeReal-style"
moment) is an invitation, not a deadline. Once the shift's prompt time has passed it shows a share
card titled "Photo check-in" with an Optional tag and the family's words, names filled in:
"Mary would be grateful to receive a few photos of your day with Jack and Kylie and welcomes you
to share them here." (`js/photo-settings.js` `checkInText`; children joined as "Jack and Kylie" or
"A, B and C"; "The family" when no parent name is known). There is no countdown, no "Late", and no
reminders; it is announced once, politely, when it appears. Share a photo opens a share screen like
the album's (camera or upload, Change photo, caption with Clear, Share, Upload failed with Try
again, Not now); Not now hides the card for that shift on this device (in `localStorage`; nothing
is stored in the database). The card shows only while the family has both Photo check-in and Allow
photos on, and it follows a parent's change live. A shared check-in photo is shown in the family
photo album ("Photo check-in", filter "Photo check-ins") and in each child's Care Log for that
shift.
Messages was removed (SI-66): there is no chat screen and no Messages item in the navigation.
`messages.html` is now a tiny page that sends old links and bookmarks to `care-log.html`, keeping
the query (`?as=parent`, `?demo=1`; `js/messages-redirect.js`, with a meta refresh as the
fallback), chosen over a `vercel.json` redirect because it also works with the local
`python3 -m http.server` and needs no extra CSP rule. The `messages` table and its data stay: photo
messages, task proofs, and moments are rows of it. Parents can no longer reply under a photo (no
sitter screen showed replies once Messages was gone); replies written before stay under their
photo in the parent's Today feed, read-only.
The shift (start, end, reopen, history), task check-offs with photo proofs, moments, photo messages, and care logs are in Supabase (`js/shift-data.js`: Postgres, the private `photos` Storage bucket, and Realtime) for both roles; `?demo=1` keeps them in this browser (`js/store.js`). The parent's Today page (`parent.html`) has the sitter Home's card set in the same order (the Figma file has no parent Home frame). Its heading and the active shift line name every child: "Jack's day" and "Ana is with Jack" with one child, "Jack and Kylie's day" with two, "Maya, Leo, and Sam" with three, and "The children's day" when a child has no name yet, two share a first name, or the names would run past 32 characters (`js/children.js` `childrenPhrase` and `dayHeading`). A saved photo's file name starts with the child's first name with one child and the family's name with several (`photoFileLabel`). The cards are: the welcome row, today's shift status (not started / active / reopened / ended) with its history and End / Reopen shift, Emergency Contacts with the same closed "If something goes wrong" fold, What's important today, Today's Schedule (the same read-only list as the sitter's Home), and the Checklist (the same to-dos as the Schedule tab, `js/checklist-tasks.js`). After those, Care log and Photos are folding sections, closed when the page opens, whose summary line gives a count ("2 tasks done, 5 details"; "4 photos, 1 new" in bold while any is unseen). Photos is a live feed of the shift's proofs and check-in photos ("Photo check-in", "Added after reopen", "Photo removed by <name>", earlier replies (read-only), "New" until seen via `message_reads`; a photo counts as seen after it has been on screen, so not while Photos is folded). New photos (proofs, moments, and the sitter's photo messages) and shift events raise an in-app banner and a polite live announcement (no push notifications); View opens the Photos fold and scrolls to a new feed photo, or opens the Gallery when only photo messages are new (they stay out of the Today feed). Save photo uses the Web Share API with files on touch devices, otherwise a JPEG download, and adds it to the parent's saved photos (`parent.html#album`, `photo_saves`). The parent nav has five tabs like the sitter's (Home, Schedule, Care Log, Children, Profile; Figma); there is no Album tab, so saved photos are reached from the Care Log's "View photo album" and then "Your saved photos" in the family album, with Care Log as the current tab. Remove photo calls `remove_photo` and then deletes the object from Storage. The concept alert (`concept_flags`) and "Bring moment forward" (`trigger_moment_now`) are demo controls shown only on localhost; the concept alert is labelled "Concept — not real analysis". The Gallery (`gallery.html`, both roles; parents at `gallery.html?as=parent`) shows every photo of the family's shifts, oldest first with the newest at the bottom, under a heading per shift date (parents' album photos under the day they were added), each labelled Task update, Shared moment, Photo check-in, or From a parent, with a filter (native radios styled as chips); removed photos are skipped. The sitter's "+" (Add a photo) opens the phone's camera or library (`<input type="file" accept="image/*">`), then a dialog with the preview and an optional caption, and sends a photo message; it is disabled with the reason when the shift isn't open, and sitters don't reach the Gallery at all while a parent has Allow photos off (they are sent to Home). A shift takes up to 20 photo messages; past that the sitter sees "Photo limit reached for this shift." Parents get "Remove photo" on each photo. On `manage.html`, "Remove from schedule" archives a task (`archived_at`, stamped by the database); past shifts keep it.
Parents book and edit sessions on the Schedule tab (`schedule.html`) in Schedule Details. Times
are picked with hour, minute (5-minute steps), and AM/PM selects, which phones show as scroll
wheels; a new session opens with the start and end time of the family's most recent session
(the latest date, then the latest start that day), or 3:00 PM to 7:00 PM when there is none yet,
and a new activity starts at the session's start time. An end time earlier than the start
means the session ends the next day (SI-80): 7:00 PM to 1:00 AM is listed on the day it starts as
"7:00pm – 1:00am (next day)", and the dialog shows its length under the pickers ("6 hours, ends
1:00am the next day"). An end equal to the start is refused, so a session is always under 24
hours. Sessions may not overlap, across midnight too (Friday's 7:00 PM – 1:00 AM clashes with
Saturday's 12:30 AM); the app checks this (`js/schedule-dates.js`) and so does the database
(SI-82), so two parents saving clashing sessions at the same moment cannot both succeed. An
overnight session's activities after midnight sort after its evening ones, and the Current
Session/Shift card (and the Children tab's next-sit tag, "Now until 1:00 AM") keep showing it
after midnight until it ends, updating each minute without a reload. While it is under way, today's
list starts with "Continues from yesterday until 1:00am" (tap it to see that session) and offers
no Request Schedule, and the Current Session pencil edits that session (its own date stays
allowed). Saving a session longer than 12 hours asks first ("This session is 20 hours long,
ending 5:00am the next day. Save it?"), to catch an AM/PM slip. There is no caregiver picker: a session is not assigned to a sitter
yet. Parents pick which children a session
is for (every child by default, and for sessions saved before children were recorded) and which of
those children each activity is for; the sitter sees "For Jack" on an activity that is for only
some of the session's children. Each activity has a name, a time, optional notes, and an optional
location (an address or place, up to 200 characters), which the schedule shows behind a pin; a
cleared location is removed. Adding, editing, or deleting an activity shows in the list at
once and is kept when the parent taps Save (closing without saving discards it); an activity
still being typed when Save is tapped is added, and Enter in the activity's name adds it rather
than saving the whole session. Delete Schedule removes the whole session, after a confirmation,
for everyone in the family.
Outside demo mode the bundled sample family is discarded before anything renders, so a
signed-in person never sees sample content; an empty family shows "No information provided".
A parent's edits (schedule, care info, contacts, children) reach every open page of the
family within a second or two, without a reload (Realtime; refetched on return to the tab, and
when a dropped Realtime connection comes back, for family data, the shift, and today's notes).

### Demo for user testing

Open **`demo.html`** and pick **Try as the babysitter** (`index.html?demo=1`) or **Try as a parent**
(`parent.html?demo=1`). No sign-in is needed. The demo families are in `js/data.js`:

- **Babysitter (Bethany)** sits for the **Thomas family** (Jack, age 3, and Kylie, age 6) and the
  **Rivera family** (Sofia, age 6), and switches between them with the "Family space" bar at the
  top of each page. Kylie has no food info, so her page shows "No information provided".
- **Parent (Mary Ann Thomas)** sees the Thomas family, the same one the babysitter sees.

Each family has a profile, care info (food and allergies, preferences, where things are,
instructions, emergency steps, contacts), today's schedule, upcoming sessions, and today's care
log already started (two tasks done, with care log details on them). Testers can check
off tasks, add care log details and photos, add Care Log entries about each child on the Care Log
tab, edit the sitter profile, and, as the parent,
add, edit, and delete children and their care info, contacts, where things are, and emergency
steps on the Children tab, and schedule sessions on the Schedule tab. Everything is kept in the
tab's sessionStorage, so closing the tab resets the demo for the next tester. The parent's
"Important today" notes are read-only in the demo. The demo tools panels (moment trigger,
"Start a new shift", concept alerts) show only on localhost.

`?demo=1` (remembered for the browser tab) shows the demo families from `js/data.js` with a
"Demo mode" banner, as before accounts existed. It does not sign anyone in or out: signed out, the
banner links to sign-in; signed in, it reads "Demo mode — signed in as <name> · Exit demo" (Exit
demo clears the flag; so does Log out on the Profile page, after a confirmation). Sign-in, `invite.html`, and `onboarding.html` also clear it. Demo mode never
reads the database (signed-out requests can read nothing anyway) and never reads an account's
device data.

Demo data (`js/store.js`, `?demo=1` only: task photos, moments, messages, check-offs, care logs
and Care Log entries)
is in sessionStorage under `carenest:demo:v1:<family>`, with the demo family's edits under
`carenest:demo:data:<family>`; all of it ends with the tab. Signed-in people's photos and messages
are not kept on the device. Each account's device key is `carenest:v1:<user id>`, picked by the
auth guard; signed-out visitors get no key.
Signing out, or the guard finding no family space, removes that account's key; deleting the
account removes every `carenest:*` key in that browser. The pre-accounts shared key `carenest:v1`
is discarded on load (it can't be attributed to one account). The sitter profile used to be kept only on the device
under `carenest:sitter-profile:<user id>`; it now lives in the database, and the profile page
moves that old copy there once and then deletes the key.

Page cache (`js/page-cache.js`), so moving between pages feels instant: after a page loads, the
rows it already fetched are kept in that tab's sessionStorage (never localStorage), under
`carenest:cache:v1:roster:<user id>` (the family rosters the auth guard read) and
`carenest:cache:v1:<user id>:<family id>` (the active family's care info, one family at a time).
No token is stored; supabase-js keeps its own session. The next page in the tab decides
signed-in or signed-out from the session supabase-js stored on the device (`getSession()`, no
network), draws from the cache at once, then checks in the background: `getUser()` with a fresh
roster, and a fresh read of the family's rows. A revoked or deleted account is sent to sign-in;
a changed role or family, or removal from the family, reloads the page and routes as usual;
changed rows re-render the page (a page with no update listeners, such as Profile, reloads once
instead). If the server cannot be reached (network error, 5xx, 429, or no answer within 8
seconds), the check retries once; if that fails too, the cache is cleared and the page shows
"We couldn't reach CareNest", as the first page in a tab does. The first page in a new tab has
nothing cached and loads as before, with the "Loading…" layer only if loading takes over half a
second. No wait before a page draws is open-ended: the sign-in check and the first family load
each get 15 seconds, then the page shows the error with "Try again", and each database request
gives up after 10 seconds so a slow optional one (such as parent phone numbers) is skipped and
the page still draws. Auth and photo storage requests are not cut off; the 15 second sign-in limit
covers them. Closing the tab drops the cache, but the browser's tab restore and tab duplication carry
it over; it stays tied to the same signed-in person and is dropped on read when another account
is signed in. It is cleared on sign-out (in this tab or another), account deletion, switching
family, accepting an invite, and creating a family space (`CareNestFamilies.remember` /
`forgetAll`). It changes only what is drawn first. Row Level Security still decides what each
request returns: a removed member or a deleted account gets nothing new, but a revoked session's
access token stays valid until it expires, so for that case it is the background check that
sends the person away.

Security headers (CSP with Google Identity Services' documented sources, `frame-ancestors
'none'`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`) are set for every route in
`vercel.json`. `style-src` includes `'unsafe-inline'` because Google's sign-in script injects
its own `<style>` element and `style` attributes (the button renders broken without it);
`script-src` has no inline allowance. `python3 -m http.server` does not send these headers.

Config is in `js/config.js` and is public by design: the Supabase URL, the publishable key, and
the Google OAuth client ID. On `localhost`/`127.0.0.1` the app uses the local stack
(`http://127.0.0.1:55321`, the CLI's built-in local publishable key) and shows a password
"Local development sign-in" form; every other host uses the hosted project. Run it locally with
`python3 -m http.server 8000` from the repo root and open `http://localhost:8000/signin.html`.

### Sign-in architecture

Google is the only sign-in method, through Supabase Auth with Google Identity Services (GIS):

- `signin.html` and `invite.html` load `https://accounts.google.com/gsi/client` and render
  Google's button on our own origin (`js/signin-widget.js`), popup or FedCM only: no One Tap and
  no auto-select. Google returns an ID token; `supabase.auth.signInWithIdToken` exchanges it for a
  session. No redirect, so no tokens ever appear in the URL (`detectSessionInUrl: false`).
- Nonce: each page load makes a random 256-bit raw nonce and its SHA-256 hex. Google gets the
  **hash** (it copies it into the ID token); Supabase gets the **raw** value, hashes it, and
  compares, so an ID token from another page load is rejected.
- supabase-js is the UMD build from jsDelivr pinned to an exact version (2.117.2, matching
  `tests/package.json`) with a Subresource Integrity hash, so a changed file is refused. Google's
  GIS script is evergreen and cannot be pinned or hashed.
- Invite links put the token in the URL **fragment** (`invite.html#<token>`), which browsers never
  send to a server, and `invite.html` sets `<meta name="referrer" content="strict-origin">` so only
  the origin ever leaves in a Referer. After accepting, the page `replace`s itself, so the token
  leaves the tab's history.
- Hosted project setup: Supabase → Auth → Providers → Google enabled with this client ID listed;
  the Email provider OFF (see below). The Google OAuth client must list each site origin (the
  Vercel URL, and `http://localhost:8000` for local Google testing) as an authorized JavaScript
  origin.

## Local database

The Supabase schema is in `supabase/migrations/`. Everything below runs against a **local**
Supabase stack in Docker; nothing here touches a hosted project.

```sh
cd tests
npm install          # pinned Supabase CLI + supabase-js
npm run db:start     # local stack; ports are 553xx so it never collides with Carekeeper's 543xx
npm run db:reset     # applies migrations, then supabase/seed.sql
npm run test:rls     # authorization tests (refuse to run against a non-local URL)
npm run test:unit    # care-log age parser, config port override, next activity, ... (no database needed)
npm run db:lint      # supabase db lint
npm run db:stop
npm run db:env       # which stack this checkout uses, and its ports
```

Local ports: API `55321`, Postgres `55322`, Studio `55323`, Mailpit `55324`.

### Parallel worktrees

Every `npm run db:*` and `test:rls` goes through `tests/stack.sh`. In the main checkout it changes
nothing. In a linked git worktree (`git worktree add ../CareNest-x`) it runs a separate stack:
project `carenest-<worktree folder>-<slot>` with its own containers and volumes, and every port
shifted by `slot × 100`, where the slot (1-40) is derived from the folder name, so one session's `db reset` cannot wipe another's
data. `npm run db:env` prints the slot and ports. If two worktrees land on the same slot,
`db:start` fails with "port is already allocated"; pick a free one with
`CARENEST_STACK_SLOT=<n> npm run db:start` and use the same variable for that worktree's other
commands (without it they find no running stack and fail). `CARENEST_STACK_SLOT=0` means the main
checkout's shared stack. A stack started before this script existed (or under a hand-picked
`project_id`) is not stopped by `db:stop`; stop it once by name with
`npx supabase stop --project-id <old id>` if it holds the ports. Stop stacks you are done with (`npm run db:stop`); each one holds a few GB of Docker
memory. When Docker is short on memory and `db:start` times out on health checks, start only what
the tests need: `npm run db:start -- -x studio,logflare,vector,edge-runtime,imgproxy,postgres-meta`.

To point the site at a worktree's stack, serve that checkout on its own port and open it once
with `?supabasePort=<API port>` (for example `http://localhost:8001/?supabasePort=57521`). The
page remembers it for that origin; `?supabasePort=` (empty) goes back to `55321`. The override
works only on localhost, only changes the port on `127.0.0.1`, and only accepts stack API ports
(`55321` plus a multiple of 100, up to `59321`).

### Demo family (local only)

`supabase/seed.sql` loads the demo family from `js/data.js` (Jack Thomas and Kylie Thomas: the
day's schedule, care info, food and allergies, emergency steps, contacts with Mary Ann as the
primary contact, the home address, and the hospital) into a household
with id `00000000-0000-4000-8000-00000000c0de` that has **no members**. Users cannot be created
from SQL, so sign up on the local stack, then attach yourself as its parent in Studio's SQL
editor:

```sql
insert into public.household_members (household_id, user_id, role, email, display_name)
select '00000000-0000-4000-8000-00000000c0de', id, 'parent', lower(email), 'Mary'
from auth.users where email = 'you@example.test';
```

Seeds run only on a local `supabase db reset`; never run `seed.sql` against a hosted project.

## Data model

| Table | Holds | Who can write |
| --- | --- | --- |
| `households` | Family space name, optional home address, and the photo settings `moment_prompts` (Photo check-in) and `photos_allowed` (Allow photos), both default true. Its children are rows in `children` (the old single-child columns were dropped by `20261212000000`) | Created by `create_household`, which also creates the first child; parents edit the name, the home address, and the photo settings. Only current members read the address and the settings |
| `children` | One row per child: name, age label, stage label, pinned note, order | Members read; parents add, edit, and delete. Reads, adds, and edits use column grants (delete is table-level): a child's household, id, and creation time are fixed, so a child never moves to another family space |
| `household_members` | Parent and caretaker roles. An account is a parent of at most one family space (a partial unique index) and a sitter in any number, including while a parent elsewhere | Added only by RPCs; parents remove caretakers |
| `invites` | Email-bound invites (token hash, 7-day expiry) | Created by `create_invite`; parents revoke |
| `care_items` | Preferences, where things are, instructions, emergency steps, food/allergies (with severity). Food, preferences, and instructions belong to one child (`child_id` set, enforced by a check); where things are and emergency steps are family-wide (`child_id` is null, enforced by a check) | Parents. A composite foreign key means an item can only point at a child of its own family space. Deleting a child deletes that child's items |
| `contacts` | People and places to call (including the hospital, with address), shared by the family space; at most one primary contact per family space (`is_primary`, a deferrable exclusion constraint, so one update can move primary to another contact) | Parents |
| `checklist_tasks` | The Checklist's untimed to-dos for one local calendar date (`task_date`, set by the client like `day_notes.note_date`): title, notes, the child it is for (null = all children), done, who checked it and when, who added it and when | Members (parents and sitters) add and check or uncheck; members read; nobody deletes. Parents edit the title and notes of any to-do in the family, sitters only of the ones they added (trigger `guard_checklist_task_edit`, 42501 otherwise). The guard refuses any text change without a signed-in user, including the postgres role and Studio. A data fix that has to change a to-do's title or notes must either set `request.jwt.claims` to a parent of that family inside the transaction (`set local request.jwt.claims = '{"sub":"<parent uuid>","role":"authenticated"}'`) or disable and re-enable the `checklist_tasks_edit_guard` trigger in that migration. Column grants: insert only `household_id`, `task_date`, `child_id`, `title`, `notes`; update only `done`, `title`, `notes`. A trigger (`stamp_checklist_task`) sets `created_by`/`created_at`, `done_by`/`done_at`, and `edited_at` and keeps every other column on update. A composite foreign key keeps the child in the same family space; deleting the child deletes its to-dos |
| `day_notes` | "Important today": notes for one calendar date (category, title, detail); who wrote and last edited each, and when | Parents add, edit, delete; members read. Authorship and edit times are set by the database (a trigger), so "Updated" cannot be forged; a note never moves to another family space |
| `plans`, `tasks` | The child's day (one plan per family space): ordered tasks with time, detail, location, care note, usual hours | Parents; clients update only a plan's `schedule` (its household and title are fixed); archived tasks are frozen |
| `appointments` | Care booked ahead on the plan: date (the day the session starts), start and end time (an end earlier than the start ends the next day, an overnight session; never equal to the start, `appointments_end_differs_from_start`), note, activities (each with the children it is for), and the children the session is for (`child_ids`). Sessions on one plan may not overlap, across midnight too, touching ends allowed (an exclusion constraint, `appointments_no_overlap`, 23P01, which holds at every isolation level and for every row) | Parents book and edit the date, times, note, activities, and children, and delete a session; members read. Household and plan are fixed (an appointment never moves to another family space or plan). Every id in `child_ids` must be a child of the same family space (a trigger, `child_not_found`) |
| `schedule_requests` | A sitter's "Request Schedule" reminder: family space, date, who asked, when, and when it was resolved | Caretakers ask (today or later in the app; the database accepts yesterday UTC up to a year ahead, never for a day that already has an appointment; one open request per day); members read; parents dismiss (set `resolved_at`). `requested_by` is set by the database. Booking or moving an appointment onto that date resolves it (a trigger). Nobody deletes |
| `visits` | One babysitting shift per plan per date (yesterday, today, or tomorrow); start, handoff note, current end, moment time | Members start and write the note (dates in the window only); any member can `end_visit` and `reopen_visit` |
| `task_checks` | Which tasks are done in a shift, by whom, and when (`checked_at`) | Only `complete_task` (photo required for caretakers while the family allows photos, and optional when Allow photos is off; always optional for parents), while the shift is open and in the window; members uncheck |
| `shift_events` | Append-only shift history: ends, reopens, and unchecks of original-shift tasks after a reopen, with who, which task, and when | Nobody directly; only `end_visit`, `reopen_visit`, and the uncheck trigger write it. Members read |
| `care_logs` | A shift's care log. Details on a task completed in the shift: `meal` (amount all/most/some/none and/or a note), `bottle` (ounces, optional note), or `care` (a note). Care Log page entries (SI-63): `note`, no task, about one child (`child_id`, with the child's name kept in `child_name`). Who wrote it, their role, and when | Members add task details to a checked task, and entries about a child of the same family space, while the shift's date is in the window (open or ended); the app offers New entry to sitters only. Author, role, household, time, and the child's name are set by the database. A composite foreign key keeps the child in the same family space; deleting a child keeps its entries (`child_id` becomes null, the name stays). Task details are append-only. Care Log entries also carry activity, title, time of activity, portions, location, and detail, and their author can edit them while the shift's date is in the window (`edited_at`); nobody deletes |
| `messages` | Chat, photo messages (chat with a photo and its shift, caption optional), task proofs (photo, note, tag), and moments (photo check-ins; `late` is always false since 20261210000000); replies to a photo (since Messages was removed the app writes no text-only chat or replies; existing replies are shown read-only) | Members post chat; sitters post photo messages and the shift's moment; proofs only via `complete_task`. Sender, role, time, and `late` are set by the database. Clients never edit or delete; a parent can remove a photo with `remove_photo` (the message stays, marked "Photo removed by …") |
| `message_reads` | Which messages a user has seen | Each user, for themselves; private |
| `photo_saves` | A parent's saved-photo album | Each parent, for themselves; private |
| `concept_flags` | **Concept only**: the demo "child seems off" alert on a photo; nothing analyses photos | Parents set and clear; members read |
| `sitter_profiles` | A sitter's public profile: display name, about, phone, availability, which of about/phone/availability parents may see, and a private `wants_updates` flag (no longer shown in the app; kept for future reminders) | Each user, for their own row only (create and edit; nobody deletes, account deletion removes it). Parents never read the table; they get only the shared fields through `household_sitter_profiles` |
| `removed_photos` | Every Storage path a parent removed (internal) | Nobody directly; only `remove_photo` and `remove_all_photos`. Clients cannot read it |
| `household_deletions` | Family spaces whose sole parent started deleting their account: who started it and when (internal; uploads into them are refused for 10 minutes) | Nobody directly; only `remove_all_photos`. Clients cannot read it. Goes with the family space or with the account that started it |
| Storage `photos` | Private bucket, 5 MB, JPEG/PNG/WebP, at `<household_id>/<visit_id>/<uuid>.<jpg\|png\|webp>` (shift photos) or `<household_id>/family/<uuid>.<jpg\|png\|webp>` (a parent's album photo, no shift; 20261213000000) | Members upload into an open, in-window shift of their household (at most 2 photos per active task + 10 per shift); parents of the household upload into its family folder at any time (at most 30 a day, UTC); never while the family's account deletion runs; with Allow photos off nobody uploads; members read photos that were not removed; no overwrite |

## Data and risk boundaries

- Every table has Row Level Security enabled and denies by default. Signed-out (anon) requests
  can read nothing and call no function in `public`. The browser will only ever hold the public publishable
  key; there is no service-role or secret key in the app.
- Signed-in users get only the table and column privileges the app needs, and RLS narrows rows
  to their own household. Only parents change care info, contacts, plans, and tasks. Caretakers
  read everything in their household, start shifts, check and uncheck tasks, add care logs to
  checked tasks and Care Log entries about the family's children, and write the handoff note. Later migrations start closed too: new tables, sequences, and functions in
  `public` get no anon/authenticated privileges (schema-scoped default privileges revoked).
  Postgres also gives every new function `EXECUTE` to `PUBLIC` in every schema by default, which
  a schema-scoped revoke cannot remove, so the migration additionally revokes that globally for
  functions created by `postgres`: any function a later migration adds, in any schema, must be
  granted explicitly to be callable.
- **Note for T3 and later migrations:** every function created by `postgres` in a later migration
  is NOT executable by `anon` or `authenticated` until it is explicitly granted
  (`grant execute on function ... to authenticated`). This also covers helpers used in column
  defaults, `CHECK` constraints, RLS or storage policies, and functions from extensions created
  by `postgres`. The migration author must add the grant; a missing grant fails closed with
  `42501` (permission denied).
- **Sitter profiles.** Each sitter owns their `sitter_profiles` row; only they can read or change
  it, and the row's owner is set by the database (`auth.uid()`), never by the client. Parents
  see a sitter's profile only through `household_sitter_profiles(household)`, which returns
  rows to a parent of that family space, only for its current caretakers, and returns about,
  phone, and availability as NULL unless the sitter chose to share them. That filtering is
  server-side, so hidden fields and the private `wants_updates` flag never reach a parent's
  browser. A profile saved on a device before this change is moved to the database once and
  the device copy is deleted.
- **Children (SI-45).** `20261102000000_carenest_children.sql` gave every household exactly one
  `children` row (blank ones included) and moved its food, preferences, and instructions to that
  child. The client reads and writes `children` and per-child `care_items` directly
  (`20261106000000_carenest_children_client.sql`): `create_household` creates the first child,
  and onboarding names it. The check `care_items_per_child_has_child` (validated by
  `20261106000100`) makes a child required for food, preferences, and instructions. Since
  SI-526/CareNest#48 (#103) the client neither selects nor writes the household's old child
  columns; every child's name and age come from `children`, and `tests/no-household-child-columns.test.mjs`
  (in `test:unit`) fails if a file in `js/` names them again. The grace period ended with
  `20261212000000_carenest_drop_legacy_child_columns.sql`: it dropped the transitional triggers
  `households_sync_first_child` and `care_items_default_child` (with their functions), then
  `ensure_first_child`, then `households.child_name` and `child_age_label`, in that order.
  Nothing fills in a child any more: a per-child item saved with no child is refused (23514). A
  tab still running a client from before #103 gets 400 (42703) on its household reads after the
  drop: Family info shows a load error, while Today, Home, and Children keep their last data with
  only a console warning, until any page is opened again. `supabase/seed.sql` names the child of
  every per-child demo item itself.
- **Several families (SI-45).** `20261105000000_carenest_several_families.sql` lets a sitter
  join more than one family space by invite; `create_household` still refuses anyone already in a
  family space. RLS was already per family, so someone in two families reads both. The app shows
  one at a time: `js/active-family.js` picks it (this tab's choice, then the last family chosen
  on this device, then the family where they are a parent, then the first joined). Every query
  filters on that family's id. Realtime subscriptions do too, except the `task_checks` and
  `shift_events` listeners (no household column), which can only cause an extra reload of the
  shown family. A family switcher appears at the top of each page and on the Profile page once
  there is more than one. The Children tab is the one page that lists every family at once: it
  reads each other family's name, address, primary contact, children, food items, and sessions
  with the same per-family queries (`loadSummary` in `js/family-data.js`), read only. Deleting an account leaves every family it is in and deletes only
  a family where it was the sole parent.
- **Home address.** `households.home_address` is optional (empty when not set) and only parents write it. It is
  protected by the household's select policy, so only current members read it and a removed
  sitter loses access as soon as their membership row is gone, including on a Realtime
  subscription. A copy already on a sitter's screen or in their browser cannot be recalled.
- Households, memberships, and invites are created only through `SECURITY DEFINER` functions with
  a fixed empty `search_path`. Creating a family space requires an explicit risk acknowledgement,
  stored as `households.risk_acknowledged_at`.
- Invite links carry a random 256-bit token. Only its SHA-256 hash is stored. Accepting requires
  the signed-in account's verified email to match the invite; invites expire after 7 days, can be
  revoked, are single-use, and a new invite to the same address revokes the previous one.
- **Shift window.** A shift can only be started for yesterday, today, or tomorrow (the
  database's UTC date, `(now() at time zone 'utc')::date`, which ignores the client-settable
  session time zone, including PostgREST's `Prefer: timezone`), so a client cannot claim a
  plan's far-off dates. A shift dated outside that window is **read-only even if nobody ended
  it**: no check, no uncheck, no handoff-note edit, no reopen.
- **Ending.** A shift ends through `end_visit`, which records who ended it and when (one
  timestamp, read under the visit's row lock, is used for `visits.ended_at`, the `ended` event,
  and the return value). After that its task checks are frozen. `end_visit` also works on an
  open shift outside the window, so a forgotten shift can still be closed for the record. The
  handoff note stays editable after the end while the shift's date is in the window.
- **Reopening.** Any member, the sitter or a parent, can reopen an ended shift with
  `reopen_visit` (for example, if the sitter ended it by mistake), but only while its date is in
  the window; otherwise `visit_too_old`, so old days cannot be backfilled. Reopening clears the
  current end on `visits` so tasks can be checked again; nothing else is erased.
- **Shift history.** Every end and every reopen is appended to `shift_events` (kind, who,
  when), so the app can show "Ended 5:02pm by Bethany · reopened 5:10pm by Bethany". Members
  read it; no client can insert, update, or delete it (no table or column write privilege);
  only `end_visit`, `reopen_visit`, and the uncheck trigger (all `SECURITY DEFINER`, empty
  `search_path`) write it. It is published to Realtime so the parent's page can alert them when
  a shift is reopened. Append-only is enforced against members' direct writes; deleting a plan
  (a parent) or a family space (`delete_my_account`) cascades its shifts and their history away.
- **"Added after reopen".** A task check is labelled so only when the shift has a `reopened`
  event **and** the check's `checked_at` (set by the database; clients cannot write it) is later
  than the shift's first `ended` event. A check that raced the first end without any reopen is
  not labelled.
- **Unchecks after a reopen.** Unchecking is allowed after a reopen. When a member unchecks a
  task that was checked in the original shift (`checked_at` no later than the first `ended`
  event), an `unchecked` event with the task and the member is appended. Unchecking a task that
  was checked after the reopen, or before any end, is not logged. Checks removed because a task,
  plan, shift, or family space was deleted are not unchecks and are not logged. If the task is
  later deleted, its `unchecked` events stay with no task (`task_id` null).
- Task checks cannot race `end_visit`: a `BEFORE INSERT` trigger on `task_checks` locks the visit
  (`for share`, which waits for `end_visit`'s `for update`) and re-checks the end and the date
  window for every signed-in insert, whatever path made it; `complete_task` also takes the same
  lock. Two-session tests cover both RPC paths and a raw insert.
- **Care logs (SI-28).** After a task is checked in a shift, any member (sitter or parent) can
  add a `care_logs` entry to it: `meal` (an amount, a note, or both), `bottle` (ounces, more than
  0 and at most 16, required), or `care` (a note, required); a note is at most 1000 characters.
  An empty entry is refused by `CHECK` constraints (the app shows "No information provided"
  instead of saving it), and a meal amount or ounces on the wrong category is refused too. Ounces
  are `numeric(3,1)`, so a value is rounded to 0.1 before the range check (the app rounds to 0.1
  as well). A `BEFORE INSERT` trigger (`stamp_care_log`, `SECURITY DEFINER`, empty `search_path`)
  requires a signed-in user (`not_authenticated`; the service role is refused too) who is a
  member of the shift's household (`visit_not_found`: a shift of another family looks the same
  as one that does not exist, as in `complete_task`), the shift's date in the window whether it
  is open or ended, like the handoff note (`visit_too_old`), a task of the shift's plan
  (`task_not_found`, as in `complete_task`; this is checked even if a `task_checks` row says
  otherwise), and the task checked in that shift at that moment, read under a share lock that
  serialises with a concurrent uncheck (`task_not_completed`); it sets the household, author,
  role, and time whatever the client sent (those columns are not even insertable). Two-session
  tests cover a log racing an uncheck in both orders. Append-only: members have no `UPDATE` or
  `DELETE` privilege, and an edit is a new row under the same task: the app keeps every entry
  visible under its task, oldest first, with later ones labelled "Update". The task's check and
  its `checked_at` are never touched; a later uncheck leaves earlier logs in place. Members
  read all logs of their household; anon nothing. Published to Realtime (the DELETE-event
  limitation below applies: one random UUID per log removed with a family space).
  `delete_my_account` cascades a sole parent's logs away; a departed sitter's logs stay without
  their name.
- **Care Log entries (SI-63, `20261109000000_carenest_care_log_entries.sql`).** The Care Log
  page's entries are `care_logs` rows with category `note`, no task, and a child. Every rule above
  still applies: the same `stamp_care_log` trigger (replaced, with the task path unchanged)
  requires a signed-in member of the shift's family space (`not_authenticated`,
  `visit_not_found`) and the shift's date in the window, open or ended (`visit_too_old`; the same
  window as a task log and the handoff note, so an end-of-session recap is allowed), and sets the
  household, author, role, and time. It also checks the child: one of the shift's family space
  (`child_not_found`, also enforced by the composite foreign key `(child_id, household_id)` ->
  `children (id, household_id)`), required for a `note` (`child_required`), and copies the
  child's name into `child_name`. Clients may insert `child_id` but not `child_name`. A CHECK
  (`care_logs_task_category`) pairs the shapes: a `note` has no task and meal/bottle/care need
  one, and a `note` needs a non-blank note (`care_logs_not_empty`). Deleting a child sets its
  entries' `child_id` to null (only that column) and keeps the name, so past sessions stay
  readable. The deployed client's task logs (no child) are accepted exactly as before, so the
  migration can be pushed before the page ships. Members read every entry of their household;
  anon nothing. Tests: `tests/care-log-entries.test.mjs`.
  Decision record: extend `care_logs` instead of a new table, so one append-only log carries one
  set of grants, one trigger, one Realtime publication, and one read query per shift (the
  standard: one table per kind of record, with the rules in the database). Rejected: a parallel
  `session_entries` table, which would copy the trigger, grants, and Realtime wiring and split the
  session log across two reads. What breaks next: `task_id` is now nullable, so any new code that
  assumes a log has a task must check `category`; and a family space with no children cannot
  have entries. Reversal: a later migration can move `note` rows into their own table (insert
  ... select, then delete them and restore `task_id not null` and the old CHECKs); no client
  depends on the shared table beyond the `care_logs` select in `js/shift-data.js`.
- **Editable Care Log entries (`20261203000000_carenest_care_log_edits.sql`).** A `note` entry
  gains `activity` (feeding, medication, nap, bath, potty, play), `title`, `activity_at`,
  `offered_portion`, `eaten_portion`, `location`, `detail`, and a server-set `edited_at`; task
  details must leave them empty (`care_logs_entry_fields`). A `note` needs a title or a note.
  Editing: an UPDATE policy limits it to the entry's author, still a member, on `note` rows; column
  grants allow only the edit fields; `stamp_care_log_edit` (security invoker, app role only, so
  the child foreign key's set-null still works) rechecks the shift window (`visit_too_old`) and
  stamps `edited_at`. `activity_at` must be within a day of `created_at`. Nobody deletes.
  Task details stay append-only. Tests: `tests/care-log-entries.test.mjs`.
- **Intake Type and an attached photo (`20261203200000_carenest_care_log_intake_photo.sql`).**
  A `note` entry gains `intake_type` (null, or `bottle_formula`, `snack`, `full_meal`:
  `care_logs_intake_type_check`; set only when `activity` is `feeding`: `care_logs_intake_feeding`,
  so changing the activity clears it in the same update) and `photo_message_id` (null, or a
  `messages` row; `on delete set null`; only on `note` rows: `care_logs_photo_entry_only`; unique:
  `care_logs_photo_message_key`, one photo per entry). `stamp_care_log` (insert) and
  `stamp_care_log_edit` (update, only when the link changes; clearing it is always allowed) check
  that the message is a photo message (kind `chat`, `photo_path` set, not removed) of the same
  family space and the same shift as the entry, sent by the person writing the entry; anything
  else raises `photo_message_not_found` (23503). Both columns join the insert and update column
  grants for authenticated next to the other entry fields; nothing for anon. No Storage or photo
  read rule changes: the photo stays an ordinary photo message (parents and sitters of the family
  read it, a parent can remove it; the link then stays and the app shows no photo). The portion
  columns stay free text (the steppers store fixed text). Tests:
  `tests/care-log-intake-photo.test.mjs` (in `test:rls`) and `tests/care-log-portions.test.mjs`
  (in `test:unit`).
  Decision record: link to the existing photo message instead of a new photo column or table, so
  one upload pipeline, one 20-per-shift cap, one set of Storage and read policies, and one parent
  removal cover every photo (the standard: one record per thing, rules in the database). Rejected:
  a `care_logs.photo_path` with its own Storage rules, which would duplicate the upload checks and
  the removal and cleanup paths. Unique because a photo belongs to one entry, which lets the
  timeline hide it as a Photo Update without guessing. What breaks next: a photo needs an open
  shift, so an entry on an ended (still in-window) shift cannot get a new photo; an entry whose
  save fails after its photo posted leaves that photo in the album (the form retries with it).
  Reversal: drop the two columns and their constraints and restore the 20261203000000 trigger
  bodies; the photo messages stay as shared photos.
- **Checklist to-dos (`20261203100000_carenest_checklist_tasks.sql`).** `checklist_tasks`: one
  row per untimed to-do, for one family space and one local calendar date. RLS: members
  (`is_member`, parents and sitters) select, insert, and update; no delete policy or grant; anon
  nothing. Column grants: insert `household_id, task_date, child_id, title, notes`; update `done`
  only. `stamp_checklist_task` (security invoker, `search_path = ''`, no EXECUTE grant needed)
  stamps `created_by = auth.uid()` and `created_at = now()` on insert, keeps the family, date,
  child, title, notes, and creation stamps on every update (even the service role's), and sets
  `done_by = auth.uid()`, `done_at = now()` when `done` turns true and clears both when it turns
  false (an unchanged `done` keeps the stamp; a null author or checker is let through for the
  `on delete set null` of a deleted account). `title` is at most 140 characters as stored and not
  blank (an explicit whitespace list, NBSP and zero-width space included, so it does not depend on
  the database locale), `notes` at most 500, `task_date` within 2000 to 2100, and a checked to-do
  always has `done_at`. The migration sets `lock_timeout = '2s'`. `child_id` is null (all children) or a child of the same family space (composite
  foreign key to `children (id, household_id)`, `on delete cascade`). Published to Realtime.
  Tests: `tests/checklist-tasks.test.mjs`.
  Decision record: a new table rather than reusing `tasks`/`task_checks`, because a to-do has no
  time, plan, shift, or photo proof and both roles may add one (the standard: one table per kind
  of record, rules in the database, as `day_notes`). Keyed by local date like `day_notes`, not by
  shift, so a parent can add one for a coming session and Home needs no open shift. Rejected: a
  `tasks` row with no time (it would inherit parent-only writes, the photo-proof check flow, and
  archive rules). What breaks next: nobody can delete or edit a mistyped to-do (update is `done`
  only); a to-do does not follow an overnight shift past midnight (Home shows today's date). To
  reverse: drop the table (no other table references it) and remove `js/checklist-tasks.js`. To
  allow delete, add a delete policy and grant in a new migration. To allow edit, an update grant
  on the columns is not enough: `stamp_checklist_task` puts the stored title, notes, child, and
  date back on every update, so the trigger must change too (done for title and notes below).
- **Editing a to-do (`20261203300000_carenest_checklist_task_edits.sql`, SI-106).** Adds
  `grant update (title, notes)` for authenticated and a nullable `edited_at` (no client grant).
  `guard_checklist_task_edit` (security invoker, `search_path = ''`, no EXECUTE grant needed) is
  a BEFORE UPDATE trigger that runs only when the title or notes change. It lets the change
  through when the caller is a parent of the row's family (`is_parent(old.household_id)`) or
  added the to-do (`old.created_by = auth.uid()`), and raises 42501 otherwise, so a to-do whose
  author's account was deleted is editable by parents only and the service role (no
  `auth.uid()`) cannot change the text. The guard refuses any text change without a signed-in
  user, including the postgres role and Studio. A data fix that has to change a to-do's title or notes must either set `request.jwt.claims` to a parent of that family inside the transaction (`set local request.jwt.claims = '{"sub":"<parent uuid>","role":"authenticated"}'`) or disable and re-enable the `checklist_tasks_edit_guard` trigger in that migration. `stamp_checklist_task` is replaced to keep the new title
  and notes, stamp `edited_at = now()` when either changes, and still put back the family, date,
  child, authorship, and `edited_at` itself. Check-off is unchanged for every member. The table's
  title and notes checks apply to an edit as to an insert. The migration sets
  `lock_timeout = '2s'`. Tests: `tests/checklist-tasks.test.mjs`.
  Decision record: a trigger rather than a second UPDATE policy, because policies for one command
  OR together and cannot tell columns apart, so "Members can check checklist tasks" would still
  let every sitter edit any text (the standard: who may change what is enforced in the database,
  as `stamp_checklist_task` does). What breaks next: the child and date still cannot be changed
  (a mistyped day means a new to-do), and a sitter who is promoted to parent can edit everything
  while a parent who becomes a sitter keeps only their own. To reverse: revoke the grant, drop
  the guard trigger and function, restore the 20261203100000 body of `stamp_checklist_task`, and
  drop `edited_at`.
- Each check stores a snapshot of the task as it was when it was checked (`task_title`,
  `task_time_of_day`, `task_detail`, `task_location`, `task_care_note`), filled by the database.
  **Frontend: past shifts render the snapshot, not the live task.** Archived tasks are frozen
  (parents cannot edit them) and `archived_at` is stamped by the database and never changes back.
- Correction to a comment in the first migration (frozen): members cannot delete a task, a plan
  with shifts, or a visit, so no member action cascades checks away except `delete_my_account`
  removing a sole parent's whole family space. The service role can still delete visits.
- `delete_my_account` deletes every family space where you are the only parent (cascading all
  care info, contacts, plans, tasks, shifts, checks, and invites), removes your other
  memberships, and deletes your sign-in account. When a caretaker deletes their account, checks,
  notes, and shift-history entries they made stay in the family's history without their name
  (the user column becomes null, shown as a former member). Storage objects do not cascade, so a
  sole parent's app first calls `remove_all_photos` (every photo in those family spaces' folders,
  including ones of deleted shifts, is marked removed and its path returned), deletes the returned
  objects with the Storage API, then calls `delete_my_account`, which refuses with
  `photos_remaining` (shift photos) or `child_photos_remaining` (child photos) while any file of
  those family spaces is still in Storage. The first `remove_all_photos` call also freezes
  uploads into those family spaces (see "Upload freeze during account deletion" below), so the
  only photo that can still turn up is one whose upload was already on its way. While
  `delete_my_account` reports one, the app repeats all the steps by itself for up to about 20
  seconds (pauses of 1, 2, then 3 seconds, at most 10 attempts; the button reads "Still
  deleting…"). Any other error stops at once. Only after that does it say "A photo was added
  while your account was being deleted. Please try again." (or "A child photo was added…" for a
  child photo). A file that lands after the account is gone is an orphan of a deleted family
  space: the hourly photo sweep removes a shift photo, and #100's child photo sweep
  (`20261207000000`) removes a child photo.
- Photos (T3a): the `photos` bucket is private (no public URLs, and no signed download or upload
  URLs for anyone: the app uses authenticated downloads and uploads only). Members of the
  household in the path's first folder read; a member uploads only into an open shift of their household whose
  date is in the start window; nobody overwrites or moves a photo. A task is completed only with
  `complete_task(visit, task, photo_path, note, tag)`, which writes the check and the proof
  message together; proofs, moments, and photo messages re-check the shift under a share lock on
  the visit, so they cannot slip in after a concurrent `end_visit`. Chat stays open after a shift ends.
  Caretakers must attach a photo to complete a task; parents may check off without one (shown as
  done by them, no proof message). Each shift gets one moment prompt (`visits.moment_at`, chosen
  by the database at a random time from 30 minutes after the start to 30 minutes before the usual
  end, using the usual shift length parsed from the plan's schedule label such as "3:00pm -
  7:00pm", "3-7pm", "9am to 1pm", "15:00–19:00", or "9-5", which means 9am-5pm; "10pm-6am" is
  overnight; 30 minutes to 3 hours when the label is not understood, including labels with
  non-ASCII digits such as "３-７pm": an odd label never blocks starting a shift). A parent can call
  `trigger_moment_now(visit)` on an open, in-window shift with no moment yet to move it to 1-5
  minutes from now (demo). Only a sitter posts the moment (the photo check-in photo), once,
  any time after the prompt while the shift is open (there is no other deadline); its photo must
  have been uploaded at or after the prompt (Storage's server-set `created_at`), otherwise
  `moment_photo_too_early`. Since 20261210000000 nothing is late: a trigger after
  `stamp_message` sets `late` to false on every new message (older rows keep the flag; the app no
  longer shows it). The app
  also refuses an uploaded (not camera-captured) moment photo whose own capture time (EXIF) is
  more than 2 minutes before the prompt; photos with no capture time are accepted. The database
  keeps choosing `moment_at` for every shift whatever the family's Photo check-in setting; the app
  decides whether to show the card (`promptStatus` in `js/photo-settings.js`), so turning the
  switch back on mid-shift brings the card back at that shift's own time.
- Photo settings (20261210000000_carenest_photo_settings.sql): `households.photos_allowed` off
  refuses, for everyone (parents too since 20261213000000, which removed their exemption from
  `photos_allowed_for`), (1) Storage uploads into the family's folder
  of the `photos` bucket, through a RESTRICTIVE insert policy ("carenest photos: only while the
  family allows photos", calling `family_allows_photo(name)`, which raises `photos_off` with 42501
  so Storage passes the reason through). Being restrictive, it is ANDed with every permissive
  insert policy, so later conditions on those (or on `can_upload_photo`) compose with it. It
  covers normal and resumable (TUS) uploads; signed upload URLs are refused anyway. (2) New
  messages with a photo (photo messages, moments, task proofs), by the
  `messages_stamp_photo_settings` trigger, which runs after `messages_stamp`. (3) A Care Log
  entry's photo link, on insert or when an update changes it (`care_logs_stamp_photo_settings`).
  Existing photos stay readable and removable, edits that keep a photo link still work, and
  `complete_task` stops requiring a sitter's photo while photos are off. Outsiders get the usual
  refusal, never `photos_off`. The `child-photos` bucket is untouched.
- Parent album photos (20261213000000_carenest_parent_album_photos.sql): a `messages` row of kind
  `chat` with `visit_id` null, `sender_role` parent and a photo at `<household>/family/<uuid>.<ext>`
  (`family_photo_path_parts()`, ungranted; `photo_path_parts()` still parses shift paths only).
  `stamp_message` allows a photo with no shift only for a parent of the household and only in the
  family folder; the `messages_photo_folder` check ties a photo with no shift to the family folder
  and a photo with a shift to its shift's folder. Upload: a parent of the household, Allow photos
  on, not during an account deletion, at most 30 family-folder objects created per household per
  UTC day (a best-effort count: storage-api checks the policy in a rolled-back transaction, so it
  cannot hold a lock); `stamp_message` caps the family's live album photos at 30 per UTC day
  exactly, under a per-household advisory lock. Read: members, unless removed. Delete: any parent,
  or the uploader for an upload no message uses; `remove_photo` works as for shift photos. The
  per-shift caps do not apply. `delete_my_account`'s Storage guard counts family photos too.
- Uploads: at most **2 photos per active (not archived) task of the plan + 10, + 20 for photo
  messages** per shift folder (every object in the folder counts, used or not, until it is
  deleted), so up to 20 photo messages never eat into the room task photos and the moment need.
  Over the cap the upload fails with
  `photo_limit_reached` (the app shows "Photo limit reached for this shift."); deleting an unused
  photo frees room. A sitter cannot delete a photo a message uses (a proof, moment, or photo
  message), so a used photo keeps its slot until a parent removes and deletes it. Never at a path
  a message uses or a parent removed, and never while the family's sole parent is deleting their
  account (`household_being_deleted`, below).
- Photo removal: a parent may remove any photo in the family space. `remove_photo(message)`
  clears the message's photo, records `photo_removed_by`/`photo_removed_at` ("Photo removed by
  Mary"; the message, its task check, and the history stay), records the path in
  `removed_photos`, deletes every parent's save of it and its concept flag, and returns the path;
  the client then deletes the object with the Storage API. From the moment of removal, before the
  object is deleted, nobody can download it or sign a URL for it, nobody can upload to that path
  again, and it cannot be attached to a proof, moment, or photo message again (`photo_removed`). Saves and flags
  cannot be added to a removed photo, including one racing the removal (a trigger locks the
  message and re-checks; `photo_removed`). Someone outside the family gets the same refusal
  whether or not the message has a photo.
- Photo messages: a `chat` row with `photo_path` and `visit_id` (the shift); the body may be empty.
  Only the sitter posts one, only into an open shift dated in the window, with a photo they
  uploaded to that shift's folder and no message uses yet (`not_caretaker`, `visit_ended`,
  `visit_too_old`, `photo_not_found`, `photo_removed`); it is never a reply. A parent removes its
  photo with `remove_photo` like any other (the message stays as a tombstone). A shift takes at
  most **20 live photo messages** (`stamp_message`, serialized per shift with an advisory lock;
  a removed one frees room); the 21st fails with `photo_limit_reached`. Saves and concept
  flags remain for proofs and moments only. The Gallery loads the newest 500 photos.
- Photo deletion: a photo no message uses can be deleted by its uploader (whether or not the
  shift is open) or by any parent; a removed photo only by a parent (the read policy shows it
  to a parent only inside a Storage delete request, using `storage.operation()`). Database
  cascades do not remove Storage objects, so deleting an account is four client steps:
  1. `remove_all_photos()`: in every family space where you are the only parent (the ones
     `delete_my_account()` deletes), freezes new uploads (below), removes every photo exactly as
     `remove_photo` does, and returns every Storage path in those family spaces' shift folders
     (removed and unused). For a sitter, or a parent with a co-parent, it does nothing and
     returns an empty list. The app repeats it until it returns an empty list.
  2. `storage.from('photos').remove(paths)` with the returned list.
  3. `child_photos_to_delete()` and `storage.from('child-photos').remove(paths)`.
  4. `delete_my_account()`.
  If the client stops after step 1, the family space stays, with every photo marked "Photo
  removed by …" and no message pointing at a missing photo.
- Upload freeze during account deletion (issue #26, `20261208000000_carenest_deletion_upload_freeze.sql`):
  without it, a sitter who kept uploading photos could make every deletion attempt end with
  `photos_remaining`. `remove_all_photos()` records each family space it works on in
  `household_deletions` (who started it, when) in the same transaction that lists the photos.
  From then on `can_upload_photo` and `can_upload_child_photo` refuse any new file in that family
  space, in both buckets, with `household_being_deleted` (a 403 from Storage; the app says "A
  parent is deleting this family space, so photos can't be added."). That covers the plain
  upload, a TUS resumable upload (refused when it is created and on every later PATCH, so one
  created before the freeze cannot finish), a copy, and the S3 protocol endpoint used with a
  signed-in session (PutObject, multipart uploads, and CopyObject each answer "AccessDenied:
  household_being_deleted"); signed upload URLs and overwrites were already refused. The parent's own uploads in another tab are refused too. Only the family's
  members can get this error: anyone else gets the usual refusal, so nobody outside learns that a
  deletion is under way. Only the family spaces the deletion deletes are frozen: a family where
  the parent only sits, or one with a co-parent, is not. The freeze lasts 10 minutes from the
  latest `remove_all_photos()` call (each call renews it), so an abandoned deletion releases the
  family space on its own. It also goes when the family space is deleted, or when the account
  that started it is deleted (a family that gained a co-parent mid-deletion is kept and released
  at once). Shift starts, messages, care logs and every other write are not frozen: they cannot
  create a Storage file, and every path `remove_all_photos()` returned is already dead
  (`photo_removed`). One gap remains, by how storage-api works: it checks the upload policy
  before it receives the bytes and writes the object row later without RLS, so an upload whose
  check passed just before the freeze can land a moment after it. If it lands before
  `delete_my_account()`, the guard refuses and the app's next attempt deletes it (the app keeps
  trying for up to about 20 seconds, which covers a slow upload or a gateway that buffers the
  whole body first). If it lands after the account is gone, it is an orphan of a deleted family
  space: the hourly photo sweep deletes a shift photo (below). A child photo can only come from
  the deleting parent's own other tab; nobody can read it (its child row is gone), and #100's
  child photo sweep deletes it.
  `tests/deletion-freeze.test.mjs` runs the app's sequence while a sitter keeps uploading.
- Orphaned photos (issue #7): a photo is readable only while its path's shift still exists in
  that household, so photos of a deleted shift or family space are hidden from everyone (and so
  cannot be deleted by clients either). An hourly pg_cron job (`carenest-photo-cleanup`, at :17)
  deletes them through the Storage API, together with removed photos whose client delete failed
  and uploads no message uses once their shift can no longer use them (its date is outside
  yesterday–tomorrow UTC) and they are over 24 hours old (`photo_orphans()` lists them; up to
  1000 per run). A parent's album photo (family folder, 20261213000000) goes only once a parent
  removed it, or once it is over 24 hours old and no message uses it. A second job (`carenest-photo-cleanup-check`, at :47) fails when Storage refused
  a delete; refused paths back off (up to a day) so newer orphans still go.
  It needs the one-time Vault setup under "Deploying to a hosted Supabase project"; locally it
  fails every hour with `photo_cleanup_not_configured` unless you add those secrets.
- Schedule requests (SI-50): a sitter's "Request Schedule" on `schedule.html` saves a
  `schedule_requests` row; the family's parents see it on their schedule page and on `parent.html`
  (live, Realtime) and can dismiss it. Both notices name the sitter by the display name on their
  sitter profile (the name they chose to show parents, read through `household_sitter_profiles()`),
  else by their name in the family, else "Your sitter" (`js/request-name.js`). `sitter_profiles`
  is not published to Realtime, so a sitter who renames their profile shows under the new name on
  the parent's next family refresh (any family change, a return to the tab, a reconnect, or a
  reload), not at once. Adding a schedule (appointment) for that date clears it
  automatically. Only caretakers can ask, only parents can dismiss, nobody can ask in someone
  else's name. A request can be for yesterday (UTC) up to a year ahead, and not for a day that
  already has a session. In-app only: no email or push notification is sent.
- Known limitation (same as Carekeeper): Supabase Realtime does not apply RLS to DELETE events,
  so a signed-in user subscribed to `task_checks` also receives the primary keys (two random
  UUIDs, no content) of unchecks in other family spaces. The same applies to `visits` and
  `shift_events` rows removed when a family space or plan is deleted (one random UUID each), and
  to `messages` and `care_logs` (one random UUID each; clients never delete messages or care
  logs, so only cascades emit them), to `day_notes` (one random UUID per deleted note), to
  `checklist_tasks` (one random UUID per to-do removed with its child or family space; clients
  never delete to-dos, and the app refetches only when the deleted id is one it is showing), and to
  `contacts`, `care_items`, `plans`, `tasks`, `households`, `children`, `appointments`, and
  `schedule_requests` (one random UUID per deleted row; clients never delete schedule requests,
  so only cascades emit them; parents delete appointments, and the app refetches only when the
  deleted id is one it is showing;
  with RLS on, a DELETE event carries only the primary key whatever the replica identity, so no
  content is sent; it stays default because FULL adds write-ahead-log volume for no benefit).
  `tasks` go only by cascade from a plan or family-space delete, so those cascades still emit task
  ids to any subscriber of the table, though the app itself does not listen for task deletes.
  Clients must ignore events for shifts they are not showing.

- **Child photos** (`20261206000000_carenest_child_photos.sql`, cleanup in
  `20261207000000_carenest_child_photo_cleanup.sql`): a separate private Storage bucket
  `child-photos` (2 MB, JPEG only; the app re-encodes every pick to a JPEG of at most 640px, which
  drops EXIF and location), not the shift-based `photos` bucket, whose hourly sweep would delete
  them. Objects live at `<household>/<child>/<random uuid>.jpg`. While the child is still in the
  family, a sitter of that family can read only the child's current photo (the object
  `children.photo_path` names), and its parents can read every object in the child's folder (the
  app lists it to clean up); only its parents upload
  (at most 10 objects per child, and never through a signed upload URL, which would skip that cap)
  or delete, through the plain upload or the TUS resumable endpoint alike (a sitter's or another
  family's resumable upload is refused when it is created, `tests/child-photos.test.mjs`);
  nobody overwrites, moves or copies a photo out (no update policy, and copy needs the
  upload policy) or gets a signed URL (the app downloads with the session). "JPEG only" checks the
  declared content type, not the bytes. Display is still safe: only a family's parents can upload,
  and the app shows the download as an `image/jpeg` blob in an `<img>`, so a file that is not
  really a JPEG simply fails to draw (initials show). `children.photo_path` must be exactly this
  child's own path (CHECK), and only parents can set it. Remove means removed: replacing or
  removing updates the row first, then deletes the old file and every other file in the child's
  folder except the new photo, best effort (a file created in the last 10 minutes stays unless it
  is the old photo, so another parent's upload in progress is not deleted). The sitter loses the
  old photo as soon as the row changes, even if that delete fails, and the hourly child photo
  sweep (see "Photo cleanup") deletes any file no child points at once it is an hour old, so
  leftovers never count against the 10 per child cap for long. Deleting a child first deletes
  every file in the child's folder (best effort, while it can still be listed), then the row; if
  the row delete then fails, the error says the child was not deleted but their photo was
  removed. Deleting the account as a sole parent deletes those families' child photos first,
  and `delete_my_account()` refuses with `child_photos_remaining` while one is left. Stock
  photos are demo data only (`js/data.js`) and never stand in for a real family's child.
## Deploying to a hosted Supabase project

The migration does not depend on dashboard toggles, but two settings must match it:

- **Auth providers: Google only, with the Email provider OFF.** Invites trust the account's
  verified email. With email sign-up enabled (especially with "Confirm email" off), anyone could
  create a self-confirmed account under an invitee's address and accept their invite.
- **"Automatically expose new tables" OFF** (Data API settings), matching the migration's revoked
  default privileges, so a table added later is not exposed until a migration grants it.

Schema changes reach the hosted project (`carenest`, ref `ibwshlbhszznfhmeckda`) only through
`supabase db push`, which records each version in `supabase_migrations.schema_migrations`, so
the project's history shows exactly which migrations it has. Never apply a migration by pasting
SQL or with `supabase db query`: that skips the history, and the next `db push` would try to run
it again. From `tests/`, with the pinned CLI installed (`npm ci`) and logged in
(`npx supabase login`):

```bash
npm ci
npx supabase db push --workdir .. --project-ref ibwshlbhszznfhmeckda --dry-run
npx supabase db push --workdir .. --project-ref ibwshlbhszznfhmeckda
```

- Run the dry run first: it must list exactly the new migration files, in version order. If it
  lists a migration the project already has, stop and compare the hosted schema with that file
  before repairing the history
  (`npx supabase migration repair --workdir .. --project-ref ibwshlbhszznfhmeckda --status applied <version>`).
- Deploy migrations before merging the frontend change that needs them: once the PR is
  approved, rebase it on `main`, push, and merge right away. Vercel deploys `main` on merge, so the new pages must
  never reach a database without their tables and functions (and the live site must keep
  working against the migrated database until the merge lands).
- A pushed migration is frozen: never edit its file (the history only records the version, so
  `db push` would report up to date while production differs). Fix it with a new migration.
- Never use `db push --include-all` or `migration repair --status reverted` here. If the dry run
  says a remote version is missing locally, rebase on `main`; if a new migration's version is
  older than one already pushed, rename it to a newer timestamp so it runs in order.
- Migrations up to `20261017000000` were applied as SQL before the history existed and were
  marked applied with `migration repair` after their hosted schema was compared with the repo.

### Photo cleanup (one-time per project)

The cleanup job reads two Vault secrets, which are not in any migration because one is a secret
key. Its deletes are permanent: database backups do not restore Storage objects. So first, in the
SQL editor (after `db push`), review what the first runs will delete, and move anything that must
stay out of the `photos` bucket:

```sql
select o.name, o.created_at
  from public.photo_orphans() n (name)
  join storage.objects o on o.bucket_id = 'photos' and o.name = n.name;
```

Then create a dedicated secret key (Dashboard → Project Settings → API Keys → Secret keys → New,
named `photo-cleanup`) so it can be revoked on its own, and run:

```sql
select vault.create_secret('https://ibwshlbhszznfhmeckda.supabase.co', 'carenest_project_url');
select vault.create_secret('<the sb_secret_... key>', 'carenest_photo_cleanup_key');
```

Check the URL and key right away, without waiting for an orphan. Run this on its own (pg_net
sends the request only after the statement commits):

```sql
select net.http_get(
  (select decrypted_secret from vault.decrypted_secrets where name = 'carenest_project_url')
    || '/storage/v1/bucket/photos',
  headers := jsonb_build_object('apikey',
    (select decrypted_secret from vault.decrypted_secrets where name = 'carenest_photo_cleanup_key'))
) as request_id;
```

A few seconds later, with the returned id, this must show 200:

```sql
select status_code, left(content, 200), error_msg from net._http_response where id = <request_id>;
```

After a run (each hour at :17), the job's latest run should have succeeded and, when there was
something to delete, Storage should have answered 200 (pg_net keeps responses for 6 hours).
Storage answers after the sweep has committed, so a rejected delete (a wrong or revoked key)
shows in the check job, `carenest-photo-cleanup-check` at :47: it fails with
`photo_cleanup_failed`, and its `return_message` has the status and response. The refused
paths are skipped with backoff (1 to 2 hours, doubling with each failure up to a day) so newer
orphans still go; they are listed in `public.photo_sweep_failures`. To retry them at the next
run, `update public.photo_sweep_failures set retry_at = now();`. A manual
`select public.sweep_orphan_photos()` settles the earlier requests itself, so after one, look
at `last_status` in `public.photo_sweep_failures` rather than at the check job.
pg_net briefly stores the key in `net.http_request_queue`: never add the `net` schema to the
Data API's exposed schemas.

The check job also fails when the sweep itself errors, which leaves no Storage response to look
at (for example while the Vault secrets above are missing). It reads the sweep job's runs in
`cron.job_run_details` and fails while the sweep's latest finished run of the last 2 hours
failed, with the sweep's own error, for example
`photo_cleanup_failed: sweep run failed: photo_cleanup_not_configured (run 123 at 2026-12-09 10:17:00+00)`:
`photo_cleanup_not_configured` means the two Vault secrets do not exist, anything else is the
sweep's error (that run's own `return_message` has the full text). It also fails with
`photo_cleanup_failed: sweep has not finished a run since <time>` when the sweep job is active
but finished no run in 2 hours (one missed run is tolerated; for the first 2 hours after the
jobs are scheduled it waits for the first run). And it fails with
`photo_cleanup_failed: sweep job carenest-photo-cleanup is missing or paused while its check is active`
when the check job runs but its sweep job was unscheduled, renamed or paused on its own; the
pause recipe below pauses or unschedules both jobs together, so it stays quiet. Several problems
show in one message, joined by `; `, the sweep job first, then requests. Only pg_cron's runs
count, so once the cause is fixed the check keeps failing until the next scheduled sweep (at
:17) succeeds.

One false alarm is expected: the first check can fail once with "has not finished a run since"
when the sweep has older runs but has not had its turn yet. That happens when only the sweep
job is re-created (it gets a new id), after both jobs resume from a pause with
`cron.alter_job(..., active := true)`, or after an outage of more than about 1.5 hours that ends
between :17 and :47. It clears by itself after the next successful sweep.

The child photo sweep (`carenest-child-photo-cleanup` at :32, its check
`carenest-child-photo-cleanup-check` at :02) works the same way once its migration
(`20261207000000`) is pushed: its check also fails with `child_photo_cleanup_failed: sweep run
failed: ...` when a child sweep run fails. It uses the same Vault secrets, so until the setup
above is done both checks fail every hour, by design.

```sql
select j.jobname, d.status, d.return_message, d.start_time
  from cron.job_run_details d join cron.job j using (jobid)
 where j.jobname in ('carenest-photo-cleanup', 'carenest-photo-cleanup-check')
 order by d.start_time desc limit 6;
select status_code, left(content, 200), error_msg, created from net._http_response
 order by created desc limit 3;
```

To rotate the key, `select vault.update_secret(id, '<new key>') from vault.secrets where name =
'carenest_photo_cleanup_key';`. To pause the cleanup, pause both jobs (the check alone would fail
once pg_net drops the last response),
`select cron.unschedule('carenest-photo-cleanup'); select cron.unschedule('carenest-photo-cleanup-check');`;
to resume, `select cron.schedule('carenest-photo-cleanup', '17 * * * *', 'select public.sweep_orphan_photos()');
select cron.schedule('carenest-photo-cleanup-check', '47 * * * *', 'select public.check_photo_sweep()');`.

**Child photos** (`20261207000000_carenest_child_photo_cleanup.sql`) have their own sweep with
the same design and the same two Vault secrets, so no extra setup: `carenest-child-photo-cleanup`
at :32 runs `sweep_orphan_child_photos()`, which deletes up to 1000 objects of the
`child-photos` bucket per run that no `children.photo_path` names and that are over an hour old
(`child_photo_orphans()`), and `carenest-child-photo-cleanup-check` at :02 fails with
`child_photo_cleanup_failed` while a request was rejected. Refused paths back off in
`public.child_photo_sweep_failures`; to retry them at the next run,
`update public.child_photo_sweep_failures set retry_at = now();`. A manual
`select public.sweep_orphan_child_photos()` in the SQL editor settles the earlier requests itself,
so after one, look at `last_status` in `public.child_photo_sweep_failures` rather than at the
check job. The bookkeeping is separate from the photos sweep's, so neither sweep ever names the
other's bucket. Without the secrets it fails with
`child_photo_cleanup_not_configured`. Its deletes are permanent too; with the secrets already in
place it starts at the next :32 after `db push`, so review what it will take before pushing:

```sql
select o.name, o.created_at
  from storage.objects o
 where o.bucket_id = 'child-photos' and o.created_at < now() - interval '1 hour'
   and not exists (select 1 from public.children c where c.photo_path = o.name)
 order by o.created_at;
```

Its runs show with `where j.jobname like 'carenest-child-photo-cleanup%'` in the query above. To
pause it, `select cron.unschedule('carenest-child-photo-cleanup'); select
cron.unschedule('carenest-child-photo-cleanup-check');`; to resume,
`select cron.schedule('carenest-child-photo-cleanup', '32 * * * *', 'select public.sweep_orphan_child_photos()');
select cron.schedule('carenest-child-photo-cleanup-check', '2 * * * *', 'select public.check_child_photo_sweep()');`.
