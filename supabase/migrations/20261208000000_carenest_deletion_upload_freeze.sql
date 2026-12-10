-- CareNest: freeze uploads into a family space while its parent deletes their account
-- (GitHub SI-526/CareNest#26), and pin the Storage guard of delete_my_account() (#34).
--
-- The problem. Deleting a sole parent's account is three client steps (js/auth.js deleteAccount):
-- remove_all_photos() and child_photos_to_delete() list every Storage object of the family spaces
-- the account deletion deletes, the app deletes them through the Storage API, then
-- delete_my_account() refuses with photos_remaining / child_photos_remaining while one is still
-- there (20261021000000, 20261206000000). A sitter who keeps uploading photos while that runs
-- makes every attempt end with "A photo was added while your account was being deleted", so a
-- hostile sitter could keep a parent from ever deleting their account.
--
-- What this adds:
--   * public.household_deletions: one row per family space whose account deletion has started
--     (household, who started it, when). Internal: RLS on and no privilege for anon or
--     authenticated, like removed_photos; only the security definer functions below use it.
--   * remove_all_photos() (redefined; its latest body from 20261021000000 plus one statement)
--     now starts the freeze: for every family space it works on (the ones the caller is the only
--     parent of, the same ones delete_my_account() deletes) it records or refreshes the row,
--     in the same transaction that lists the family's photos. It is already the first step of
--     the app's deletion flow, so tabs still open on the previous app version get the freeze too,
--     and every remove round keeps it fresh.
--   * can_upload_photo() and can_upload_child_photo() (redefined; latest bodies from
--     20261021000000 and 20261206000000 plus one check) refuse an upload into a frozen family
--     space with household_being_deleted (42501, so storage-api passes the message through with
--     a 403). The check sits after the existing "could this person upload here at all" checks,
--     so only the family's own members ever see it. Every way to create an object goes through
--     these two functions: a plain upload, a TUS resumable upload (storage-api checks the INSERT
--     policy on the create request and again on every PATCH), a copy, and the S3 protocol
--     endpoint with a user's session (PutObject, multipart uploads, CopyObject; each answers
--     AccessDenied: household_being_deleted). Signed upload URLs were already refused by both
--     (no UPDATE policy, so no upsert or move either).
--
-- The freeze lasts 10 minutes from the last remove_all_photos() call, so a deletion that is
-- abandoned (tab closed, network lost) releases the family on its own. It goes away earlier with
-- its row: the family space is deleted (cascade), or the account that started it is deleted
-- (cascade on started_by), which also covers a family that gained a co-parent mid-deletion and is
-- therefore kept. A co-parent's or a sitter's account deletion never freezes anything: their
-- remove_all_photos() works on no family space.
--
-- Why no lock: storage-api (v1.77, the pinned local CLI's version) evaluates the INSERT policy in
-- a test transaction that it rolls back before it receives the bytes, and later inserts the
-- storage.objects row as a superuser without RLS. A row lock taken by the policy would therefore
-- be released before the object exists and could not serialize anything. An upload whose request
-- passed its check before the freeze committed can still land a moment later; the app's
-- delete_my_account() retry (js/auth.js, for up to about 20 seconds) and its existing Storage
-- guard absorb that: the guard refuses, the next remove round lists the late object, and no new
-- one can follow. What is left
-- is an upload that lands after delete_my_account() has committed: the family's rows are gone,
-- so the hourly photo sweep (photo_orphans(), 20261023000000) deletes it, and a child photo is
-- deleted by the child photo sweep once 20261207000000 (PR #100) is applied. See the README.
--
-- delete_my_account() is unchanged: its Storage guard (#34) already counts both buckets.
-- No new callable function: household_deletion_started() is called only by the security definer
-- upload checks and stays ungranted, so the pinned list in tests/rls.test.mjs does not change.
--
-- Lock order: the table's two foreign keys lock public.households and then auth.users (share
-- row exclusive). An account deletion through GoTrue's admin API can take them in the other
-- order, so every lock wait is capped at 2 seconds. If the push meets one, it fails cleanly with
-- 55P03 (lock timeout) or 40P01 (deadlock) and nothing has changed: rerun it.

do $$
begin
  set local lock_timeout = '2s';
end;
$$;

-- ---------------------------------------------------------------------------
-- The freeze marker
-- ---------------------------------------------------------------------------

create table public.household_deletions (
  household_id uuid primary key references public.households (id) on delete cascade,
  started_by uuid not null references auth.users (id) on delete cascade,
  started_at timestamptz not null default now()
);

create index household_deletions_started_by_idx on public.household_deletions (started_by);

alter table public.household_deletions enable row level security;
revoke all on public.household_deletions from anon, authenticated;
grant all on public.household_deletions to service_role;

-- True while an account deletion of this family space started in the last 10 minutes. The one
-- place the window is defined. Stable: an upload's policy check runs in one snapshot.
create function public.household_deletion_started(target_household_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from public.household_deletions d
     where d.household_id = target_household_id
       and d.started_at > now() - interval '10 minutes'
  );
$$;

-- ---------------------------------------------------------------------------
-- Start (or refresh) the freeze in the first step of the deletion flow
-- ---------------------------------------------------------------------------

-- 20261021000000's body, plus the household_deletions upsert before the Storage listing.
create or replace function public.remove_all_photos()
returns text[]
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  sole_households uuid[];
  target record;
  result text[];
begin
  if caller is null then
    raise exception 'not_authenticated';
  end if;

  select coalesce(array_agg(h.id), '{}') into sole_households
    from public.households h
   where exists (
           select 1 from public.household_members m
           where m.household_id = h.id and m.user_id = caller and m.role = 'parent'
         )
     and not exists (
           select 1 from public.household_members m
           where m.household_id = h.id and m.user_id <> caller and m.role = 'parent'
         );

  for target in
    select m.id, m.household_id, m.photo_path
      from public.messages m
     where m.household_id = any (sole_households) and m.photo_path is not null
     order by m.id
       for update
  loop
    update public.messages
       set photo_path = null, photo_removed_by = caller, photo_removed_at = now()
     where id = target.id;
    insert into public.removed_photos (path, household_id)
    values (target.photo_path, target.household_id)
    on conflict (path) do nothing;
  end loop;

  delete from public.photo_saves s
   using public.messages m
   where m.id = s.message_id and m.household_id = any (sole_households);
  delete from public.concept_flags f
   using public.messages m
   where m.id = f.message_id and m.household_id = any (sole_households);

  -- Issue #26: from this commit on, can_upload_photo() and can_upload_child_photo() refuse new
  -- uploads into these family spaces (household_being_deleted) for 10 minutes. Each round
  -- refreshes the time, so a long deletion stays frozen while the app is still working on it.
  insert into public.household_deletions (household_id, started_by, started_at)
  select h.id, caller, now()
    from unnest(sole_households) as h (id)
  on conflict (household_id) do update
    set started_by = excluded.started_by, started_at = excluded.started_at;

  -- Every object in those households' folders, including ones of deleted shifts. A byte range
  -- ('<id>/' up to '<id>0', '0' follows '/') so each household is an index range scan.
  select coalesce(array_agg(o.name order by o.name), '{}') into result
    from storage.objects o
    join unnest(sole_households) as h (id)
      on o.name collate "C" >= h.id::text || '/' and o.name collate "C" < h.id::text || '0'
   where o.bucket_id = 'photos';

  -- Recorded as removed: never attached or uploaded to again, and deletable by the parent
  -- (can_delete_removed_photo) even when its shift is gone.
  insert into public.removed_photos (path, household_id)
  select r.path, split_part(r.path, '/', 1)::uuid
    from unnest(result) as r (path)
  on conflict (path) do nothing;

  return result;
end;
$$;

-- ---------------------------------------------------------------------------
-- Refuse uploads into a family space under deletion
-- ---------------------------------------------------------------------------

-- 20261021000000's body, plus the household_being_deleted check once the caller is known to be
-- allowed to upload into this shift (so an outsider learns nothing about the family).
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
begin
  -- A signed upload URL is checked only when it is signed; the upload through it skips RLS.
  if coalesce(storage.operation(), '') = 'storage.object.sign_upload_url' then
    return false;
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

-- 20261206000000's body, plus the same check once the caller is known to be a parent of the
-- child's family space.
create or replace function public.can_upload_child_photo(object_name text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  target_household_id uuid;
  target_child_id uuid;
  photo_count int;
begin
  if coalesce(storage.operation(), '') = 'storage.object.sign_upload_url' then
    return false;
  end if;

  select c.household_id, c.id
    into target_household_id, target_child_id
    from public.child_photo_path_parts(object_name) parts
    join public.children c on c.id = parts.child_id and c.household_id = parts.household_id
   where public.is_parent(c.household_id);
  if not found then
    return false;
  end if;

  -- Issue #26: the family's sole parent is deleting their account (remove_all_photos()).
  if public.household_deletion_started(target_household_id) then
    raise exception 'household_being_deleted' using errcode = '42501';
  end if;

  select count(*) into photo_count
    from storage.objects o
   where o.bucket_id = 'child-photos'
     and o.name like target_household_id::text || '/' || target_child_id::text || '/%';
  if photo_count >= 10 then
    -- 42501 so storage-api passes the message through (403) instead of a generic database error.
    raise exception 'photo_limit_reached' using errcode = '42501';
  end if;
  return true;
end;
$$;

-- ---------------------------------------------------------------------------
-- Privileges (new functions are not executable until granted; see README)
-- ---------------------------------------------------------------------------

-- Called only inside the security definer upload checks above (which run as their owner), so it
-- stays ungranted, like child_photo_path_parts().
-- `create or replace` kept the grants of remove_all_photos, can_upload_photo and
-- can_upload_child_photo (authenticated may execute them; the storage policies call the last two).
revoke execute on function public.household_deletion_started(uuid) from public, anon, authenticated;
