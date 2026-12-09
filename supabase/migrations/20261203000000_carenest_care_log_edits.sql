-- CareNest: richer, editable Care Log entries (Figma "Edit Care Log Entry" 2139:1669 / 2139:1818).
--
-- Builds on 20261109000000_carenest_care_log_entries.sql (frozen). A Care Log entry (category
-- 'note', about one child, no task) gains the fields the Log Care / Edit Care screens show, and
-- its author may now correct it. Task details (meal/bottle/care rows under a checked task) stay
-- append-only, exactly as before.
--
--   * New columns, all optional:
--       activity         the Activity Category: feeding, medication, nap, bath, potty, play
--       title            the Entry Title ("Whole Milk & Afternoon Snack")
--       activity_at      the Time of Activity (created_at stays the time it was logged)
--       offered_portion  Feeding: "Offered Portion" ("6 oz")
--       eaten_portion    Feeding: "Portion Eaten" ("5 oz")
--       location         Play & Learn and outings: where it happened
--       detail           a short "Logged Detail" line ("6 oz bottle • Finished 5 oz")
--       edited_at        set by the server when the entry is changed (shown as "Edited")
--     Lengths are capped by CHECKs. activity_at must be within a day of when the entry was
--     logged (care_logs_activity_at), so a typo cannot move an entry into another shift.
--   * Not empty: a 'note' entry now needs a title or a note (the Figma screens mark Caregiver
--     Notes optional). The meal/bottle/care rules are unchanged.
--   * Editing: only the entry's author, while still a member of the family space, only a 'note'
--     entry, and only while the shift's date is in the same window as adding (yesterday..tomorrow,
--     database UTC date; visit_too_old otherwise). Column grants allow the edit fields only:
--     the child, shift, category, author, and times cannot be changed. A BEFORE UPDATE trigger
--     checks the window and stamps edited_at. No DELETE (still none).
--   * Realtime already carries care_logs; the app now also listens for UPDATE.
--
-- Lock order: care_logs only, with a 2 second lock timeout; if the lock is not free in time the
-- push fails cleanly (55P03) with nothing changed and can be rerun.

do $$
begin
  set local lock_timeout = '2s';
  lock table public.care_logs in share row exclusive mode;
end;
$$;

-- ---------------------------------------------------------------------------
-- Columns and constraints
-- ---------------------------------------------------------------------------

alter table public.care_logs
  add column activity text
    constraint care_logs_activity_check
    check (activity in ('feeding', 'medication', 'nap', 'bath', 'potty', 'play')),
  add column title text not null default ''
    constraint care_logs_title_check check (char_length(title) <= 120),
  add column activity_at timestamptz,
  add column offered_portion text not null default ''
    constraint care_logs_offered_portion_check check (char_length(offered_portion) <= 40),
  add column eaten_portion text not null default ''
    constraint care_logs_eaten_portion_check check (char_length(eaten_portion) <= 40),
  add column location text not null default ''
    constraint care_logs_location_check check (char_length(location) <= 200),
  add column detail text not null default ''
    constraint care_logs_detail_check check (char_length(detail) <= 200),
  add column edited_at timestamptz;

alter table public.care_logs
  add constraint care_logs_activity_at
    check (activity_at is null or activity_at between created_at - interval '1 day' and created_at + interval '1 day'),
  -- The new fields belong to Care Log entries only; task details keep their own shape.
  add constraint care_logs_entry_fields
    check (
      category = 'note'
      or (activity is null and title = '' and activity_at is null and offered_portion = ''
          and eaten_portion = '' and location = '' and detail = '')
    ),
  drop constraint care_logs_not_empty,
  add constraint care_logs_not_empty
    check (
      (category <> 'meal' or meal_amount is not null or note ~ '[^[:space:]]')
      and (category <> 'bottle' or bottle_oz is not null)
      and (category <> 'care' or note ~ '[^[:space:]]')
      and (category <> 'note' or note ~ '[^[:space:]]' or title ~ '[^[:space:]]')
    );

-- ---------------------------------------------------------------------------
-- Update trigger: the window, and who may change what
-- ---------------------------------------------------------------------------

-- Error codes: not_authenticated; visit_too_old (the shift's date left the window);
-- entry_not_editable (a task detail, or a column the client may not change). RLS has already
-- limited the row to its author, a current member.
--
-- Security invoker, and only for the app's role: updates the database makes itself (deleting a
-- child sets child_id to null through the foreign key, run as the table owner) and service_role
-- maintenance pass through unchanged. The visit lookup runs under the author's RLS, which lets a
-- member read their family's shifts.
create function public.stamp_care_log_edit()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  visit_day date;
begin
  if current_user <> 'authenticated' then
    return new;
  end if;
  if auth.uid() is null then
    raise exception 'not_authenticated';
  end if;

  -- Column grants already stop these; this keeps the rule if a grant is ever widened.
  if new.category <> 'note' or old.category <> 'note'
     or new.visit_id is distinct from old.visit_id
     or new.task_id is distinct from old.task_id
     or new.child_id is distinct from old.child_id
     or new.household_id is distinct from old.household_id
     or new.author_id is distinct from old.author_id
     or new.author_role is distinct from old.author_role
     or new.child_name is distinct from old.child_name
     or new.created_at is distinct from old.created_at then
    raise exception 'entry_not_editable';
  end if;

  select v.visit_date into visit_day from public.visits v where v.id = new.visit_id;
  if visit_day is null
     or visit_day not between (now() at time zone 'utc')::date - 1
                          and (now() at time zone 'utc')::date + 1 then
    raise exception 'visit_too_old';
  end if;

  new.edited_at := clock_timestamp();
  return new;
end;
$$;

revoke all on function public.stamp_care_log_edit() from public;

create trigger care_logs_stamp_edit
  before update on public.care_logs
  for each row execute function public.stamp_care_log_edit();

-- ---------------------------------------------------------------------------
-- Row Level Security and privileges
-- ---------------------------------------------------------------------------

create policy "Authors can edit their Care Log entries"
  on public.care_logs for update to authenticated
  using (
    author_id = (select auth.uid())
    and category = 'note'
    and public.is_member(household_id)
  )
  with check (
    author_id = (select auth.uid())
    and category = 'note'
    and public.is_member(household_id)
  );

grant insert (activity, title, activity_at, offered_portion, eaten_portion, location, detail)
  on public.care_logs to authenticated;
grant update (note, activity, title, activity_at, offered_portion, eaten_portion, location, detail)
  on public.care_logs to authenticated;
