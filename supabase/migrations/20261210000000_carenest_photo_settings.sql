-- CareNest: two family photo settings, chosen by the family's parents in Family info.
--
-- Why: a parent's feedback. A timed photo prompt puts pressure on a sitter who is busy caring
-- for a child, and some parents do not want their children photographed on a sitter's own phone
-- at all. Both are now the family's choice.
--
--   * households.moment_prompts ("Photo check-in", default on): whether the sitter's Home shows
--     the gentle photo check-in card once the shift's prompt time (visits.moment_at) has passed.
--     The database keeps choosing moment_at for every new shift whatever the setting: the app
--     decides whether to show the card (js/photo-settings.js promptStatus), so turning the switch
--     on in the middle of a shift brings the card back at that shift's own time, and nothing that
--     reads moment_at has to handle a missing value.
--   * households.photos_allowed ("Allow photos", default on): whether anyone but a parent of the
--     family may add photos to the `photos` bucket or attach them to messages and Care Log
--     entries. Off refuses, for sitters only:
--       - Storage uploads into the family's folder of the `photos` bucket. A RESTRICTIVE insert
--         policy calls family_allows_photo(name), so it adds to whatever the permissive policies
--         say (can_upload_photo and any later condition) instead of replacing them. It covers
--         normal and resumable (TUS) uploads, and signing an upload URL (which can_upload_photo
--         already refuses).
--       - New messages with a photo (photo messages, moments, task proofs through complete_task),
--         by a trigger that runs after stamp_message.
--       - Linking a photo to a Care Log entry (insert, or an update that changes the link).
--     Existing photos stay readable, and removable by a parent, whatever the setting. Parents of
--     the family are never refused (they do not take photos in the app today; the database still
--     lets them, as before). The `child-photos` bucket (parents only) is not affected.
--     complete_task: while photos are off a sitter may check a task off without a photo (the
--     photo proof was required before); with photos on nothing changes.
--
-- Also: a check-in photo is no longer labelled late. The prompt has no time limit, so the
-- messages trigger below sets late = false on every new message (stamp_message still computes it
-- first; this trigger runs after it). Rows already marked late keep the flag; the app no longer
-- shows it. The other moment rules stay: not before the prompt (moment_not_due), a photo uploaded
-- at or after the prompt (moment_photo_too_early), one per shift, from the sitter, while the shift
-- is open. There was never a deadline after moment_at beyond the shift itself.
--
-- Who changes the settings: the existing "Parents can update their household" policy (is_parent)
-- with a column grant, the same way home_address is written. Sitters and other families are
-- refused. Every member reads them (households select policy), and households is already in the
-- Realtime publication (20261024000000), so a change reaches open sitter pages live.
--
-- Locks: ADD COLUMN with a constant default does not rewrite the table (existing rows read the
-- default, true), but it takes an ACCESS EXCLUSIVE lock on households for a moment. CREATE POLICY
-- takes an ACCESS EXCLUSIVE lock on storage.objects, and the two triggers take SHARE ROW
-- EXCLUSIVE locks on messages and care_logs. The app takes these tables in this order: a Care
-- Log entry holds care_logs and then checks its photo message; a message insert holds messages,
-- then stamp_message() reads storage.objects, then its foreign key checks read households. So
-- the block below takes every lock up front in that same order (care_logs and messages as in
-- 20261203200000, then storage.objects, then households), each in the mode the statement below
-- needs, so the migration never waits for a table while holding one an app transaction that
-- holds the first may also want, and never upgrades a lock halfway. lock_timeout (2 seconds)
-- makes the push give up (55P03, nothing changed, safe to rerun) rather than queue the app's
-- writes behind a long transaction.
do $$
begin
  set local lock_timeout = '2s';
  lock table public.care_logs, public.messages in share row exclusive mode;
  lock table storage.objects in access exclusive mode;
  lock table public.households in access exclusive mode;
end;
$$;

-- ---------------------------------------------------------------------------
-- Columns
-- ---------------------------------------------------------------------------

alter table public.households
  add column moment_prompts boolean not null default true,
  add column photos_allowed boolean not null default true;

comment on column public.households.moment_prompts is
  'Photo check-in: the sitter''s Home shows the photo check-in card after visits.moment_at. The app reads it; the database still sets moment_at.';
comment on column public.households.photos_allowed is
  'Allow photos: when false, only parents of the family may upload to the photos bucket or attach photos (family_allows_photo, photos_allowed_for).';

-- Parents only, through the existing "Parents can update their household" policy.
grant update (moment_prompts, photos_allowed) on public.households to authenticated;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

-- True when the caller may add photos to this family: photos are allowed, or the caller is one of
-- its parents. False for a family that does not exist. Called only from the security definer
-- functions below, so it is not granted to anyone.
create function public.photos_allowed_for(target_household_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from public.households h
     where h.id = target_household_id
       and (h.photos_allowed or public.is_parent(h.id))
  );
$$;

-- The Storage check (restrictive insert policy on the photos bucket). Raises photos_off with
-- 42501 so storage-api passes the reason through (403), like photo_limit_reached. A path that is
-- not a photo path, or a family the caller is not in, returns false without saying why (the
-- permissive policy refuses those anyway).
create function public.family_allows_photo(object_name text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  target_household_id uuid := (public.photo_path_parts(object_name)).household_id;
begin
  if target_household_id is null or not public.is_member(target_household_id) then
    return false;
  end if;
  if not public.photos_allowed_for(target_household_id) then
    raise exception 'photos_off' using errcode = '42501';
  end if;
  return true;
end;
$$;

grant execute on function public.family_allows_photo(text) to authenticated;

-- ---------------------------------------------------------------------------
-- Storage: a RESTRICTIVE policy, ANDed with every permissive insert policy
-- ---------------------------------------------------------------------------

-- Other buckets (child-photos) pass untouched; CASE keeps the helper out of their inserts.
create policy "carenest photos: only while the family allows photos"
  on storage.objects as restrictive for insert to authenticated
  with check (
    case when bucket_id = 'photos' then public.family_allows_photo(name) else true end
  );

-- ---------------------------------------------------------------------------
-- Messages: no new photo while photos are off; no "late"
-- ---------------------------------------------------------------------------

-- Runs after messages_stamp (triggers of one event fire in name order), so stamp_message's own
-- checks (who, which shift, which photo) come first.
create function public.apply_photo_settings_to_message()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.photo_path is not null and not public.photos_allowed_for(new.household_id) then
    raise exception 'photos_off' using errcode = '42501';
  end if;
  -- The photo check-in has no time limit, so nothing is late.
  new.late := false;
  return new;
end;
$$;

create trigger messages_stamp_photo_settings
  before insert on public.messages
  for each row execute function public.apply_photo_settings_to_message();

-- ---------------------------------------------------------------------------
-- Care Log entries: no new photo link while photos are off
-- ---------------------------------------------------------------------------

-- After care_logs_stamp (insert) and care_logs_stamp_edit (update), which set and guard
-- household_id. Removing a link (null) and edits that keep the link are always allowed.
create function public.apply_photo_settings_to_care_log()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.photo_message_id is not null
     and (tg_op = 'INSERT' or new.photo_message_id is distinct from old.photo_message_id)
     and not public.photos_allowed_for(new.household_id) then
    raise exception 'photos_off' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger care_logs_stamp_photo_settings
  before insert or update of photo_message_id on public.care_logs
  for each row execute function public.apply_photo_settings_to_care_log();

-- ---------------------------------------------------------------------------
-- complete_task: no photo needed from a sitter while photos are off
-- ---------------------------------------------------------------------------

-- complete_task() from 20261015000000, unchanged except for the photo_required check. Grants
-- are kept by create or replace.
create or replace function public.complete_task(
  target_visit_id uuid,
  target_task_id uuid,
  proof_photo_path text default null,
  proof_note text default '',
  proof_tag text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  caller_role text;
  visit_household_id uuid;
  visit_plan_id uuid;
  visit_ended_at timestamptz;
  visit_day date;
  task_archived_at timestamptz;
  message_id uuid;
begin
  if caller is null then
    raise exception 'not_authenticated';
  end if;

  select p.household_id, v.plan_id, v.ended_at, v.visit_date
    into visit_household_id, visit_plan_id, visit_ended_at, visit_day
    from public.visits v
    join public.plans p on p.id = v.plan_id
   where v.id = target_visit_id
     for share of v;

  -- Visits in other households look the same as visits that do not exist.
  select m.role into caller_role
    from public.household_members m
   where m.household_id = visit_household_id and m.user_id = caller;
  if visit_household_id is null or caller_role is null then
    raise exception 'visit_not_found';
  end if;
  if visit_ended_at is not null then
    raise exception 'visit_ended';
  end if;
  if visit_day not between (now() at time zone 'utc')::date - 1
                       and (now() at time zone 'utc')::date + 1 then
    raise exception 'visit_too_old';
  end if;

  select t.archived_at into task_archived_at
    from public.tasks t
   where t.id = target_task_id and t.plan_id = visit_plan_id
     for share;
  if not found then
    raise exception 'task_not_found';
  end if;
  if task_archived_at is not null then
    raise exception 'task_archived';
  end if;
  -- A sitter's proof photo is required only while the family allows photos. With photos off a
  -- photo is refused (apply_photo_settings_to_message), so the check stands alone.
  if proof_photo_path is null and caller_role <> 'parent'
     and public.photos_allowed_for(visit_household_id) then
    raise exception 'photo_required';
  end if;

  insert into public.task_checks (visit_id, task_id, checked_by)
  values (target_visit_id, target_task_id, caller)
  on conflict do nothing;
  if not found then
    raise exception 'task_already_done';
  end if;

  if proof_photo_path is null then
    return null;
  end if;

  insert into public.messages (household_id, visit_id, kind, body, photo_path, task_id, tag)
  values (
    visit_household_id,
    target_visit_id,
    'task_proof',
    coalesce(btrim(proof_note), ''),
    proof_photo_path,
    target_task_id,
    nullif(btrim(proof_tag), '')
  )
  returning id into message_id;

  return message_id;
end;
$$;
