-- CareNest: parents add photos to the family photo album at any time, not tied to a shift.
--
-- Owner's product rules:
--   * A parent of the family adds a photo (with an optional caption) to the album whenever they
--     like, with or without a shift. Sitters keep today's flow: only during their shift, into the
--     shift's folder.
--   * While "Allow photos" is off (households.photos_allowed = false) nobody adds new photos,
--     parents included. 20261210000000 exempted parents (photos_allowed_for: "photos_allowed or
--     is_parent"); this removes the exemption, so every caller of photos_allowed_for() now refuses
--     parents too: the photos bucket's restrictive insert policy (family_allows_photo), new
--     messages with a photo (apply_photo_settings_to_message), Care Log photo links
--     (apply_photo_settings_to_care_log), and complete_task's photo_required rule (unchanged in
--     effect: it already skipped parents). Nothing else used the exemption: the app hid every
--     photo button from parents while photos were off (js/photo-settings.js canAddPhotos), and
--     the child-photos bucket never called photos_allowed_for.
--   * Parent photos show in the album to every member (sitters included), and are removed the
--     same way as shift photos: any parent removes one (remove_photo, message based, unchanged);
--     the uploader or any parent deletes an upload no message uses.
--
-- Storage path: '<household uuid>/family/<uuid>.<jpg|png|webp>' in the existing private
-- `photos` bucket. family_photo_path_parts() parses it, like child_photo_path_parts()
-- (20261206000000). photo_path_parts() keeps its meaning (shift paths only), so every existing
-- shift rule is untouched; each photo function below gains a family-folder branch. The household
-- prefix keeps remove_all_photos() (lists '<household>/' by byte range) and account deletion
-- working without change to how they list.
--
-- The row: a `messages` row of kind 'chat', visit_id null, sender_role 'parent', photo_path in
-- the family folder. stamp_message() allows a photo with no shift only for a parent of that
-- household and only for a family-folder path; sitters still need an open shift and a shift
-- path, and a parent's photo in a shift path is still refused (not_caretaker). Two CHECK
-- constraints are replaced (Postgres cannot alter a CHECK in place), each by a broader one in
-- the same transaction: messages_chat_photo_shape no longer needs a shift for a photo message,
-- and the photo folder check now says a photo with no shift must be in the family folder (and a
-- photo with a shift must be in that shift's folder, as before). Existing rows already satisfy
-- both: no message has a photo and no shift today (stamp_message refused it).
--
-- Limits: the per-shift caps do not apply to family photos. Instead a household takes at most 30
-- family-folder uploads and 30 family photo messages per UTC day:
--   * can_upload_photo() counts the family folder's objects created since UTC midnight. Not
--     race-safe by design: storage-api checks the insert policy in a rolled-back test
--     transaction and writes the row later as a superuser (see 20261208000000), so a lock here
--     would serialize nothing. Concurrent uploads can overshoot by the number in flight.
--   * stamp_message() counts the family's live family photo messages since UTC midnight under a
--     per-household advisory lock (the per-shift cap's pattern), so what members see is capped
--     exactly.
--
-- Cleanup: photo_orphans() treated every object whose path is not a shift path as an orphan with
-- no grace period, so the hourly sweep would have deleted every parent photo. A family-folder
-- object is now an orphan only when a parent removed it, or when it is over 24 hours old and no
-- message uses it (a family whose space was deleted loses its messages by cascade, so its
-- photos go once they are a day old; account deletion deletes them first anyway).
-- stamp_message() refuses to post a family upload over 23 hours old, so a message is never
-- written for an object the sweep is about to delete (the hour is the margin).
--
-- Account deletion: delete_my_account()'s Storage guard (photos_remaining) counted only
-- well-formed shift paths; it now counts family paths too, so the app's retry deletes them first.
-- The deletion freeze (household_deletion_started, 20261208000000) refuses family uploads too.
--
-- Privileges: family_photo_path_parts() is called only inside security definer functions and the
-- CHECK constraint spells the regex out, so it stays ungranted (like child_photo_path_parts);
-- the pinned list in tests/rls.test.mjs does not change. Every other function here is
-- `create or replace` of an existing one, which keeps its owner and grants.
--
-- No data is written, nothing is dropped but the two CHECK constraints replaced above, and the
-- current app never writes a family path, so this is safe to push before the client ships.
--
-- Locks: only public.messages (access exclusive, for the constraints). CREATE OR REPLACE
-- FUNCTION takes no table lock. lock_timeout makes the push give up (55P03, nothing changed,
-- safe to rerun) rather than queue the app's writes behind a long transaction.
do $$
begin
  set local lock_timeout = '2s';
  lock table public.messages in access exclusive mode;
end;
$$;

-- ---------------------------------------------------------------------------
-- Path parser
-- ---------------------------------------------------------------------------

-- '<household uuid>/family/<uuid>.<jpg|png|webp>' -> household and photo ids, or nulls.
create function public.family_photo_path_parts(object_name text, out household_id uuid, out photo_id uuid)
language plpgsql
immutable
set search_path = ''
as $$
begin
  if object_name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/family/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$' then
    household_id := split_part(object_name, '/', 1)::uuid;
    photo_id := split_part(split_part(object_name, '/', 3), '.', 1)::uuid;
  end if;
end;
$$;

comment on function public.family_photo_path_parts(text) is
  'Parent album photos in the photos bucket. photo_orphans() keeps objects in this format only while a message uses them or for 24 hours, and stamp_message() refuses to post one over 23 hours old; change them together.';

-- ---------------------------------------------------------------------------
-- Messages: a parent's photo with no shift, in the family folder
-- ---------------------------------------------------------------------------

do $$
declare
  folder_check text;
begin
  -- The unnamed folder check from 20261015000000 (the only one that compares the path's second
  -- folder with visit_id). Fail the push rather than guess if the hosted schema differs.
  select c.conname into strict folder_check
    from pg_constraint c
   where c.conrelid = 'public.messages'::regclass
     and c.contype = 'c'
     and pg_get_constraintdef(c.oid) like '%split_part(photo_path, ''/''::text, 2) = (visit_id)::text%';
  execute format('alter table public.messages drop constraint %I', folder_check);
exception
  when no_data_found or too_many_rows then
    raise exception 'messages photo folder check is not the expected one; fix this migration';
end;
$$;

alter table public.messages
  drop constraint messages_chat_photo_shape,
  -- Chat is text only, or a photo message (a sitter's in a shift, or a parent's album photo with
  -- no shift): not a reply, with its photo or a removal record (never both).
  add constraint messages_chat_photo_shape check (
    kind <> 'chat'
    or (photo_path is null and photo_removed_at is null)
    or (reply_to is null and (photo_path is null) = (photo_removed_at is not null))
  ),
  -- The photo is in this message's household folder: its shift's folder, or (no shift) the
  -- family folder.
  add constraint messages_photo_folder check (
    photo_path is null
    or (
      split_part(photo_path, '/', 1) = household_id::text
      and (
        (
          visit_id is not null
          and photo_path ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$'
          and split_part(photo_path, '/', 2) = visit_id::text
        )
        or (
          visit_id is null
          and photo_path ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/family/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$'
        )
      )
    )
  );

-- stamp_message() from 20261018000000, plus the family photo branch (a parent, no shift, the
-- family folder, 30 a day) and the per-shift cap limited to shift photos. Grants and the trigger
-- are kept by create or replace.
create or replace function public.stamp_message()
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
  visit_ended_at timestamptz;
  visit_day date;
  visit_moment_at timestamptz;
  parent_kind text;
  parent_household_id uuid;
  photo_created_at timestamptz;
  family_photo boolean;
  -- Live photo messages a shift takes. can_upload_photo() adds the same 20 to the folder cap,
  -- so change both together.
  photo_message_cap constant int := 20;
  -- Live family album photos a household takes per UTC day. can_upload_photo() has the same 30
  -- for family-folder uploads; change both together.
  family_photo_cap constant int := 30;
begin
  if caller is null then
    raise exception 'not_authenticated';
  end if;

  select m.role into caller_role
    from public.household_members m
   where m.household_id = new.household_id and m.user_id = caller;
  if not found then
    raise exception 'household_not_found';
  end if;

  -- Whatever the client sent, these come from the server.
  new.sender_id := caller;
  new.sender_role := caller_role;
  new.created_at := now();
  new.late := false;
  new.photo_removed_by := null;
  new.photo_removed_at := null;

  -- A parent's album photo: a chat message with no shift whose photo is in this household's
  -- family folder. Anything else with a photo follows the shift rules below. coalesce: the
  -- parser returns null for a non-family path, and a null here would skip the not_caretaker
  -- refusal below (`not null` is null, not true).
  family_photo := coalesce(
    new.kind = 'chat'
    and new.photo_path is not null
    and new.visit_id is null
    and caller_role = 'parent'
    and (public.family_photo_path_parts(new.photo_path)).household_id = new.household_id,
    false);

  -- Photo messages in a shift are the sitter's way to share a photo (the gallery's "+").
  if new.kind = 'chat' and new.photo_path is not null and caller_role <> 'caretaker'
     and not family_photo then
    raise exception 'not_caretaker';
  end if;

  if new.visit_id is not null then
    -- The share lock waits for a concurrent end_visit() (which holds the row for update) and
    -- then reads the committed end, so a proof or moment cannot slip in after the end.
    select p.household_id, v.plan_id, v.ended_at, v.visit_date, v.moment_at
      into visit_household_id, visit_plan_id, visit_ended_at, visit_day, visit_moment_at
      from public.visits v
      join public.plans p on p.id = v.plan_id
     where v.id = new.visit_id
       for share of v;
    if not found or visit_household_id <> new.household_id then
      raise exception 'visit_not_found';
    end if;
  end if;

  if family_photo then
    -- The same removal lock and checks as a shift photo (below), without a shift.
    perform 1 from public.messages m
     where m.photo_path = new.photo_path and m.household_id = new.household_id
       for share;
    if exists (select 1 from public.removed_photos r where r.path = new.photo_path) then
      raise exception 'photo_removed';
    end if;
    -- The photo must exist, uploaded by the sender. Storage stamps created_at (column default
    -- now(), not client-settable). An upload over 23 hours old is refused: photo_orphans()
    -- deletes an unposted family upload after 24 hours, and the hour's margin keeps a message
    -- from being posted for an object the sweep is about to delete.
    select o.created_at into photo_created_at
      from storage.objects o
     where o.bucket_id = 'photos'
       and o.name = new.photo_path
       and o.owner_id = caller::text;
    if not found or photo_created_at < now() - interval '23 hours' then
      raise exception 'photo_not_found';
    end if;
    -- At most family_photo_cap live album photos per household per UTC day (a removed one frees
    -- room). The advisory lock (held to the end of the transaction) makes the count and the
    -- insert one step.
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('carenest:family_photos:' || new.household_id::text, 0));
    if (select count(*) from public.messages m
         where m.household_id = new.household_id
           and m.visit_id is null
           and m.kind = 'chat'
           and m.photo_path is not null
           and m.created_at >= ((now() at time zone 'utc')::date)::timestamp at time zone 'utc')
       >= family_photo_cap then
      raise exception 'photo_limit_reached';
    end if;
  elsif new.kind in ('task_proof', 'moment') or new.photo_path is not null then
    if new.visit_id is null then
      raise exception 'visit_not_found';
    end if;
    if visit_ended_at is not null then
      raise exception 'visit_ended';
    end if;
    if visit_day not between (now() at time zone 'utc')::date - 1
                         and (now() at time zone 'utc')::date + 1 then
      raise exception 'visit_too_old';
    end if;
    -- A photo a parent removed is never attached again. A removal holds the message that uses
    -- the path FOR UPDATE; the share lock waits for it to commit (the re-check then skips the
    -- cleared row), so the check below reads the committed removal, not an older snapshot.
    -- Only the caller's household (checked above): a path is always in its own household's
    -- folder, and this runs as the owner, so it must not lock other households' messages.
    perform 1 from public.messages m
     where m.photo_path = new.photo_path and m.household_id = new.household_id
       for share;
    if exists (select 1 from public.removed_photos r where r.path = new.photo_path) then
      raise exception 'photo_removed';
    end if;
    -- The photo must exist, uploaded by the sender, in this household/visit folder (the path
    -- check constraint ties the folder to household_id and visit_id). Storage stamps
    -- created_at (column default now(), not client-settable) when the object is uploaded.
    select o.created_at into photo_created_at
      from storage.objects o
     where o.bucket_id = 'photos'
       and o.name = new.photo_path
       and o.owner_id = caller::text;
    if not found then
      raise exception 'photo_not_found';
    end if;
  end if;

  -- At most photo_message_cap live photo messages per shift (a removed one frees room). The
  -- visit's share lock does not serialize two inserts, so a per-visit advisory lock (held to the
  -- end of the transaction) makes the count and the insert one step.
  if new.kind = 'chat' and new.photo_path is not null and not family_photo then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('carenest:photo_msgs:' || new.visit_id::text, 0));
    if (select count(*) from public.messages m
         where m.visit_id = new.visit_id and m.kind = 'chat' and m.photo_path is not null)
       >= photo_message_cap then
      raise exception 'photo_limit_reached';
    end if;
  end if;

  if new.kind = 'task_proof' then
    if new.task_id is null or not exists (
      select 1 from public.tasks t where t.id = new.task_id and t.plan_id = visit_plan_id
    ) then
      raise exception 'task_not_found';
    end if;
  elsif new.kind = 'moment' then
    if caller_role <> 'caretaker' then
      raise exception 'not_caretaker';
    end if;
    if now() < visit_moment_at then
      raise exception 'moment_not_due';
    end if;
    if exists (
      select 1 from public.messages m where m.visit_id = new.visit_id and m.kind = 'moment'
    ) then
      raise exception 'moment_already_posted';
    end if;
    -- BeReal-style: the moment's photo is taken after the prompt, not picked from earlier ones.
    if photo_created_at < visit_moment_at then
      raise exception 'moment_photo_too_early';
    end if;
    new.late := now() > visit_moment_at + interval '2 minutes';
  end if;

  -- Replies point at a photo (proof or moment) in the same household.
  if new.reply_to is not null then
    select m.kind, m.household_id into parent_kind, parent_household_id
      from public.messages m
     where m.id = new.reply_to;
    if not found
       or parent_household_id <> new.household_id
       or parent_kind not in ('task_proof', 'moment') then
      raise exception 'reply_not_found';
    end if;
  end if;

  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Allow photos: no parent exemption
-- ---------------------------------------------------------------------------

-- 20261210000000's helper without "or is_parent": while photos are off nobody adds photos.
create or replace function public.photos_allowed_for(target_household_id uuid)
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
       and h.photos_allowed
  );
$$;

comment on column public.households.photos_allowed is
  'Allow photos: when false, nobody (parents included) may upload to the photos bucket or attach photos (family_allows_photo, photos_allowed_for).';

-- 20261210000000's body, reading the household from a shift path or a family path.
create or replace function public.family_allows_photo(object_name text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  target_household_id uuid := coalesce(
    (public.photo_path_parts(object_name)).household_id,
    (public.family_photo_path_parts(object_name)).household_id
  );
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

-- ---------------------------------------------------------------------------
-- Storage policy helpers: the family folder
-- ---------------------------------------------------------------------------

-- 20261208000000's body, plus the family folder: a parent of the household, at a path no message
-- uses and no parent removed, not during an account deletion, and at most 30 family uploads per
-- household per UTC day. Allow photos is checked by the restrictive policy (family_allows_photo).
create or replace function public.can_upload_photo(object_name text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  target_household_id uuid;
  target_visit_id uuid;
  target_plan_id uuid;
  photo_cap int;
  photo_count int;
  -- Family-folder uploads a household takes per UTC day. stamp_message() has the same 30 for
  -- family photo messages; change both together.
  family_upload_cap constant int := 30;
begin
  -- A signed upload URL is checked only when it is signed; the upload through it skips RLS.
  if coalesce(storage.operation(), '') = 'storage.object.sign_upload_url' then
    return false;
  end if;

  -- A parent's album photo (no shift).
  target_household_id := (public.family_photo_path_parts(object_name)).household_id;
  if target_household_id is not null then
    if not public.is_parent(target_household_id) then
      return false;
    end if;
    if exists (select 1 from public.messages m where m.photo_path = object_name)
       or exists (select 1 from public.removed_photos r where r.path = object_name) then
      return false;
    end if;
    if public.household_deletion_started(target_household_id) then
      raise exception 'household_being_deleted' using errcode = '42501';
    end if;
    -- Not race-safe (storage-api checks this policy in a rolled-back transaction, see the
    -- header); stamp_message() caps the messages exactly. A byte range so it is an index scan.
    select count(*) into photo_count
      from storage.objects o
     where o.bucket_id = 'photos'
       and o.name collate "C" >= target_household_id::text || '/family/'
       and o.name collate "C" < target_household_id::text || '/family0'
       and o.created_at >= ((now() at time zone 'utc')::date)::timestamp at time zone 'utc';
    if photo_count >= family_upload_cap then
      raise exception 'photo_limit_reached' using errcode = '42501';
    end if;
    return true;
  end if;

  select p.household_id, v.id, v.plan_id
    into target_household_id, target_visit_id, target_plan_id
    from public.photo_path_parts(object_name) parts
    join public.visits v on v.id = parts.visit_id
    join public.plans p on p.id = v.plan_id and p.household_id = parts.household_id
   where v.ended_at is null
     and v.visit_date between (now() at time zone 'utc')::date - 1
                          and (now() at time zone 'utc')::date + 1
     and public.is_member(p.household_id);
  if not found then
    return false;
  end if;
  if exists (select 1 from public.messages m where m.photo_path = object_name)
     or exists (select 1 from public.removed_photos r where r.path = object_name) then
    return false;
  end if;

  -- Issue #26: the family's sole parent is deleting their account (remove_all_photos()).
  -- 42501 so storage-api passes the message through (403) instead of a generic database error.
  if public.household_deletion_started(target_household_id) then
    raise exception 'household_being_deleted' using errcode = '42501';
  end if;

  -- + 20: room for stamp_message()'s photo-message cap; change both together.
  select 2 * count(*) + 10 + 20 into photo_cap
    from public.tasks t
   where t.plan_id = target_plan_id and t.archived_at is null;
  select count(*) into photo_count
    from storage.objects o
   where o.bucket_id = 'photos'
     and o.name like target_household_id::text || '/' || target_visit_id::text || '/%';
  if photo_count >= photo_cap then
    -- 42501 so storage-api passes the message through (403) instead of a generic database error.
    raise exception 'photo_limit_reached' using errcode = '42501';
  end if;
  return true;
end;
$$;

-- 20261021000000's body, plus the family folder: members of the household, unless removed.
create or replace function public.can_read_photo(object_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(storage.operation(), '') not in ('storage.object.sign', 'storage.object.sign_many')
     and not exists (select 1 from public.removed_photos r where r.path = object_name)
     and (
       exists (
         select 1
           from public.photo_path_parts(object_name) parts
           join public.visits v on v.id = parts.visit_id
           join public.plans p on p.id = v.plan_id and p.household_id = parts.household_id
          where public.is_member(p.household_id)
       )
       or public.is_member((public.family_photo_path_parts(object_name)).household_id)
     );
$$;

-- 20261015000000's body, reading the household from a shift path or a family path.
create or replace function public.can_delete_removed_photo(object_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(storage.operation(), '') in ('storage.object.delete', 'storage.object.delete_many')
     and exists (select 1 from public.removed_photos r where r.path = object_name)
     and public.is_parent(coalesce(
       (public.photo_path_parts(object_name)).household_id,
       (public.family_photo_path_parts(object_name)).household_id
     ));
$$;

-- 20261015000000's body, reading the household from a shift path or a family path: an upload no
-- message uses goes by any parent, or by its uploader while a member and not removed.
create or replace function public.can_delete_photo(object_name text, object_owner_id text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select
    not exists (select 1 from public.messages m where m.photo_path = object_name)
    and (
      public.is_parent(coalesce(
        (public.photo_path_parts(object_name)).household_id,
        (public.family_photo_path_parts(object_name)).household_id
      ))
      or (
        not exists (select 1 from public.removed_photos r where r.path = object_name)
        and object_owner_id = (select auth.uid())::text
        and public.is_member(coalesce(
          (public.photo_path_parts(object_name)).household_id,
          (public.family_photo_path_parts(object_name)).household_id
        ))
      )
    );
$$;

-- ---------------------------------------------------------------------------
-- Cleanup: keep family photos
-- ---------------------------------------------------------------------------

-- 20261020000000's body, plus the family folder: an orphan only once a parent removed it, or once
-- it is over 24 hours old and no message uses it. Shift paths and anything else are unchanged.
create or replace function public.photo_orphans()
returns setof text
language sql
stable
security definer
set search_path = ''
as $$
  select o.name
    from storage.objects o
    left join lateral (
      select v.visit_date
        from public.photo_path_parts(o.name) parts
        join public.visits v on v.id = parts.visit_id
        join public.plans p on p.id = v.plan_id and p.household_id = parts.household_id
    ) shift on true
    left join lateral (
      select (public.family_photo_path_parts(o.name)).household_id
    ) family on true
   where o.bucket_id = 'photos'
     and (
       case
         when family.household_id is not null then
           exists (select 1 from public.removed_photos r where r.path = o.name)
           or (
             o.created_at < now() - interval '24 hours'
             and not exists (select 1 from public.messages m where m.photo_path = o.name)
           )
         else
           shift.visit_date is null
           or exists (select 1 from public.removed_photos r where r.path = o.name)
           or (
             o.created_at < now() - interval '24 hours'
             and shift.visit_date < (now() at time zone 'utc')::date - 1
             and not exists (select 1 from public.messages m where m.photo_path = o.name)
           )
       end
     )
   order by o.created_at, o.name;
$$;

-- ---------------------------------------------------------------------------
-- Account deletion: the Storage guard counts family photos
-- ---------------------------------------------------------------------------

-- 20261206000000's body; the photos_remaining guard also counts well-formed family paths.
create or replace function public.delete_my_account()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
begin
  if caller is null then
    raise exception 'not_authenticated';
  end if;

  -- Storage objects do not go with the household's rows. Refuse while one is left in a
  -- household this would delete; the app then repeats remove_all_photos() and the Storage step.
  -- Only well-formed photo paths count (the only ones clients can upload, and the ones a parent
  -- can delete), so a stray object can never block account deletion.
  if exists (
       select 1
         from public.households h
         join storage.objects o
           on o.bucket_id = 'photos'
          and o.name collate "C" >= h.id::text || '/' and o.name collate "C" < h.id::text || '0'
        where exists (
                select 1 from public.household_members m
                where m.household_id = h.id and m.user_id = caller and m.role = 'parent'
              )
          and not exists (
                select 1 from public.household_members m
                where m.household_id = h.id and m.user_id <> caller and m.role = 'parent'
              )
          -- Well-formed (the range already pins the household; an equality here would hash-join
          -- the whole bucket).
          and ((public.photo_path_parts(o.name)).household_id is not null
               or (public.family_photo_path_parts(o.name)).household_id is not null)
     ) then
    raise exception 'photos_remaining';
  end if;

  -- The same for child photos (only parents upload them; the app's retry repeats
  -- child_photos_to_delete() and the Storage step).
  if exists (
       select 1
         from public.households h
         join storage.objects o
           on o.bucket_id = 'child-photos'
          and o.name collate "C" >= h.id::text || '/' and o.name collate "C" < h.id::text || '0'
        where exists (
                select 1 from public.household_members m
                where m.household_id = h.id and m.user_id = caller and m.role = 'parent'
              )
          and not exists (
                select 1 from public.household_members m
                where m.household_id = h.id and m.user_id <> caller and m.role = 'parent'
              )
          and (public.child_photo_path_parts(o.name)).household_id is not null
     ) then
    raise exception 'child_photos_remaining';
  end if;

  delete from public.households h
   where exists (
           select 1 from public.household_members m
           where m.household_id = h.id and m.user_id = caller and m.role = 'parent'
         )
     and not exists (
           select 1 from public.household_members m
           where m.household_id = h.id and m.user_id <> caller and m.role = 'parent'
         );

  delete from public.household_members where user_id = caller;
  delete from auth.users where id = caller;
end;
$$;


-- create or replace kept every grant above; family_photo_path_parts() stays ungranted (only the
-- security definer functions above call it, and the CHECK constraint spells its regex out).
