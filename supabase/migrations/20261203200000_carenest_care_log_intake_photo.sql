-- CareNest: Log Care form, Intake Type and an attached photo (Figma 421:1058 / 421:1282).
--
-- Builds on 20261109000000_carenest_care_log_entries.sql and 20261203000000_carenest_care_log_edits.sql
-- (both frozen) and keeps every rule they set: RLS, explicit column grants, stamp_care_log() on
-- insert (household, author, role, time, child name from the server), stamp_care_log_edit() on
-- update (author only, entry fields only, shift window, edited_at). A Care Log entry gains:
--
--   * intake_type (nullable): the Feeding "Intake Type" chip, one of bottle_formula, snack,
--     full_meal. CHECK care_logs_intake_type_check refuses other values; CHECK
--     care_logs_intake_feeding refuses it unless activity = 'feeding' (so changing an entry to
--     another activity must clear it in the same update).
--   * photo_message_id (nullable): the "Add Photo of Meal or Activity" photo. Decision: the photo
--     stays an ordinary photo message (public.messages, kind 'chat' with photo_path, posted with
--     the Gallery's "Share a moment" pipeline: same upload, same 20-per-shift cap, same Storage
--     and read rules, same parent removal) and the entry only points at it. No new Storage
--     policy, no second copy of the bytes, and parents keep the access they already have.
--       - The trigger checks the link when it is set on insert, and on update when it changes:
--         the message must exist, be a photo message (kind 'chat', photo_path set, not removed)
--         of the SAME family space and the SAME shift as the entry, and be sent by the person
--         writing the entry (sender_id = auth.uid()). Anything else is refused with
--         photo_message_not_found (errcode 23503, like child_not_found): another family's, another
--         shift's, someone else's, a removed photo, and a text chat message all look the same.
--       - Unique (care_logs_photo_message_key): a photo is attached to at most one entry, so the
--         timeline can hide it as a separate "Photo Update" without guessing which entry owns it.
--       - ON DELETE SET NULL: if the message row goes (its shift or family space is deleted), the
--         entry stays and loses only the link. A parent's remove_photo() keeps the message row
--         (photo_path cleared), so the link stays and the app shows no photo.
--       - Only Care Log entries (category 'note') carry a photo (care_logs_photo_entry_only).
--   * Grants: both columns join the existing insert and update column grants for authenticated,
--     next to title, detail, offered_portion, ... Authors set and edit them under the existing
--     RLS and edit rules. Nothing for anon.
--   * offered_portion / eaten_portion keep their free-text type: the form's steppers store a
--     fixed text format ("6 oz", "1 serving", "All"); older free text stays valid and readable.
--
-- Lock order: a client insert holds care_logs and then checks its foreign keys, now including
-- messages, so care_logs is locked first, then messages, with a 2 second lock timeout; if a lock
-- is not free in time the push fails cleanly (55P03) with nothing changed and can be rerun.
-- care_logs is taken in access exclusive mode up front (the alter table below needs it anyway),
-- so the migration never upgrades its lock halfway, which could deadlock with a reader of
-- care_logs that waits on messages.

do $$
begin
  set local lock_timeout = '2s';
  lock table public.care_logs in access exclusive mode;
  lock table public.messages in share row exclusive mode;
end;
$$;

-- ---------------------------------------------------------------------------
-- Columns and constraints
-- ---------------------------------------------------------------------------

alter table public.care_logs
  add column intake_type text
    constraint care_logs_intake_type_check
    check (intake_type in ('bottle_formula', 'snack', 'full_meal')),
  add column photo_message_id uuid
    constraint care_logs_photo_message_id_fkey
    references public.messages (id) on delete set null;

alter table public.care_logs
  -- "is not distinct from": with activity null, "activity = 'feeding'" would be null and pass.
  add constraint care_logs_intake_feeding
    check (intake_type is null or activity is not distinct from 'feeding'),
  add constraint care_logs_photo_entry_only
    check (photo_message_id is null or category = 'note'),
  -- Also the index behind the ON DELETE SET NULL from messages (NULLs do not collide).
  add constraint care_logs_photo_message_key unique (photo_message_id);

-- ---------------------------------------------------------------------------
-- Insert trigger (replaces the 20261109000000 version; adds the photo check at the end)
-- ---------------------------------------------------------------------------

-- Error codes, in the order they are checked: not_authenticated; visit_not_found; visit_too_old;
-- for a task log: task_not_found, task_not_completed; child_not_found, child_required (as before);
-- then photo_message_not_found (the attached message is not the caller's own live photo message
-- of this shift).
create or replace function public.stamp_care_log()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  caller_role text;
  visit_household_id uuid;
  visit_plan_id uuid;
  visit_day date;
  picked_child_name text;
begin
  if caller is null then
    raise exception 'not_authenticated';
  end if;

  select p.household_id, v.plan_id, v.visit_date
    into visit_household_id, visit_plan_id, visit_day
    from public.visits v
    join public.plans p on p.id = v.plan_id
   where v.id = new.visit_id
     for share of v;

  -- Visits in other households look the same as visits that do not exist.
  select m.role into caller_role
    from public.household_members m
   where m.household_id = visit_household_id and m.user_id = caller;
  if visit_household_id is null or caller_role is null then
    raise exception 'visit_not_found';
  end if;

  -- Open or ended, but only while the shift's date is in the window (same as the handoff note).
  if visit_day not between (now() at time zone 'utc')::date - 1
                       and (now() at time zone 'utc')::date + 1 then
    raise exception 'visit_too_old';
  end if;

  if new.task_id is not null then
    -- The task must belong to the shift's plan (see 20261016000000 for why this is not trusted
    -- from task_checks).
    perform 1
       from public.tasks t
      where t.id = new.task_id and t.plan_id = visit_plan_id;
    if not found then
      raise exception 'task_not_found';
    end if;

    -- The task must be checked in this shift now. The share lock waits for a concurrent uncheck.
    perform 1
       from public.task_checks c
      where c.visit_id = new.visit_id and c.task_id = new.task_id
        for share;
    if not found then
      raise exception 'task_not_completed';
    end if;
  end if;

  -- The child must be one of the shift's family space (the composite foreign key enforces the
  -- same; this gives the app a clear code). Its name is kept with the entry.
  if new.child_id is not null then
    select c.name into picked_child_name
      from public.children c
     where c.id = new.child_id and c.household_id = visit_household_id;
    if not found then
      raise exception 'child_not_found' using errcode = '23503';
    end if;
  elsif new.category = 'note' then
    raise exception 'child_required';
  end if;

  -- The attached photo is the caller's own live photo message of this shift. The share lock
  -- waits for a concurrent remove_photo() of the same message.
  if new.photo_message_id is not null then
    perform 1
       from public.messages m
      where m.id = new.photo_message_id
        and m.household_id = visit_household_id
        and m.visit_id = new.visit_id
        and m.kind = 'chat'
        and m.photo_path is not null
        and m.photo_removed_at is null
        and m.sender_id = caller
        for share;
    if not found then
      raise exception 'photo_message_not_found' using errcode = '23503';
    end if;
  end if;

  -- Whatever the client sent, these come from the server.
  new.household_id := visit_household_id;
  new.author_id := caller;
  new.author_role := caller_role;
  new.child_name := picked_child_name;
  new.created_at := clock_timestamp();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Update trigger (replaces the 20261203000000 version; adds the photo check)
-- ---------------------------------------------------------------------------

-- Error codes: not_authenticated; entry_not_editable; visit_too_old (as before); then
-- photo_message_not_found when the link is set to a message that is not the author's own live
-- photo message of the entry's shift. Clearing the link (null) is always allowed. Security
-- invoker as before: the message lookup runs under the author's RLS (members read their family's
-- messages), and the explicit household, shift, and sender conditions decide.
create or replace function public.stamp_care_log_edit()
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

  -- Checked only when the link changes, so an entry whose photo a parent later removed can still
  -- be edited (the link stays; the app shows the photo as no longer available). Unlike the insert
  -- trigger this runs as the caller, who cannot lock messages rows (no UPDATE on messages), so a
  -- link set at the very moment a parent removes that photo can land on the removed photo; the
  -- result is the same as a removal after linking, which the app already handles.
  if new.photo_message_id is not null
     and new.photo_message_id is distinct from old.photo_message_id then
    perform 1
       from public.messages m
      where m.id = new.photo_message_id
        and m.household_id = new.household_id
        and m.visit_id = new.visit_id
        and m.kind = 'chat'
        and m.photo_path is not null
        and m.photo_removed_at is null
        and m.sender_id = auth.uid();
    if not found then
      raise exception 'photo_message_not_found' using errcode = '23503';
    end if;
  end if;

  new.edited_at := clock_timestamp();
  return new;
end;
$$;

revoke all on function public.stamp_care_log_edit() from public;

-- ---------------------------------------------------------------------------
-- Privileges: the two new columns join the entry's editable columns (20261203000000).
-- ---------------------------------------------------------------------------

grant insert (intake_type, photo_message_id) on public.care_logs to authenticated;
grant update (intake_type, photo_message_id) on public.care_logs to authenticated;
