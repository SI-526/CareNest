-- CareNest: an optional photo per child (round 2, PR 2 of 4).
--
-- Builds on 20261102000000_carenest_children.sql (children table, is_member / is_parent RLS) and
-- copies the Storage pattern of 20261015000000_carenest_photos_messages.sql (private bucket,
-- security definer path checks, no UPDATE policy) and 20261021000000_carenest_photo_review_followups.sql
-- (no signed URLs).
--
-- What it adds:
--   * children.photo_path: NULL (show initials) or '<household uuid>/<child uuid>/<uuid>.jpg', and
--     the CHECK ties that path to the row's own household and id, so a path made for child X can
--     never be stored on child Y or in another family.
--   * A separate private Storage bucket `child-photos` (2 MB, image/jpeg only). Not the shared
--     `photos` bucket: that bucket's path parser, upload caps and hourly orphan sweep are all
--     shift based, and the sweep deletes any object whose name is not '<household>/<visit>/<uuid>.ext'
--     with a live shift, so a child photo stored there would be swept within the hour. The photo
--     sweep (photo_orphans / sweep_orphan_photos) only looks at bucket_id = 'photos' and is not
--     changed here.
--   * Storage policies, by role:
--       read   any member (parent or sitter) of the household in the first folder, while the child
--              in the second folder is still a child of that household. Never through a signed URL
--              (the app downloads with the session, like Gallery photos).
--       upload a parent of that household, for a child of that household, at most 10 objects per
--              child folder.
--       delete a parent of that household (also an orphan whose child row is already gone).
--       update nobody (no policy): every upload is a new random name, so caches never show a stale
--              photo, and nothing is overwritten or moved.
--   * child_photos_to_delete(): the child photo objects of the family spaces the caller is the only
--     parent of, so the app can delete them before delete_my_account() cascades those families away
--     (after that nobody but the service role could reach them).
--   * delete_my_account() (redefined, unchanged otherwise) also refuses with child_photos_remaining
--     while a child photo is still in Storage under a family space it would delete, so a client that
--     skips or fails the Storage step cannot leave unreachable child photos behind.
--
-- Who writes photo_path: the existing "Parents can update children" policy (is_parent) already
-- limits updates to parents; this migration only adds the column to the UPDATE column grant.
-- It is not added to the INSERT grant on purpose: the CHECK needs the row's id, which the database
-- chooses (id is not in the insert grant), so the app uploads after the insert returns the id.

-- ---------------------------------------------------------------------------
-- Column
-- ---------------------------------------------------------------------------

alter table public.children add column photo_path text;

-- uuid::text is lowercase hex and hyphens only, so concatenating it into the pattern adds no regex
-- syntax. Anchored at both ends: exactly '<household_id>/<id>/<uuid>.jpg'.
alter table public.children
  add constraint children_photo_path_check check (
    photo_path is null
    or photo_path ~ (
      '^' || household_id::text || '/' || id::text
      || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$'
    )
  );

grant select (photo_path) on public.children to authenticated;
grant update (photo_path) on public.children to authenticated;

-- ---------------------------------------------------------------------------
-- Storage: private `child-photos` bucket
-- ---------------------------------------------------------------------------

-- 2 MB is far above what the app uploads (it re-encodes to a JPEG of at most 640px a side).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('child-photos', 'child-photos', false, 2097152, array['image/jpeg'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- '<household uuid>/<child uuid>/<uuid>.jpg' -> household and child ids, or nulls for any other name.
create function public.child_photo_path_parts(object_name text, out household_id uuid, out child_id uuid)
language plpgsql
immutable
set search_path = ''
as $$
begin
  if object_name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$' then
    household_id := split_part(object_name, '/', 1)::uuid;
    child_id := split_part(object_name, '/', 2)::uuid;
  end if;
end;
$$;

-- Members (parents and sitters) of the household in the path, while the path's child is still a
-- child of that same household. A removed sitter is no longer a member, so loses read at once.
-- Refused inside a sign / sign_many request: no signed URLs (they would outlive membership).
create function public.can_read_child_photo(object_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(storage.operation(), '') not in ('storage.object.sign', 'storage.object.sign_many')
     and exists (
       select 1
         from public.child_photo_path_parts(object_name) parts
         join public.children c on c.id = parts.child_id and c.household_id = parts.household_id
        where public.is_member(parts.household_id)
     );
$$;

-- A parent of the household in the path. Used for delete, and (inside a Storage delete request
-- only) to let that parent see an object whose child row is already gone, because a Storage
-- delete must see the row through the SELECT policy to delete it. storage-api sets
-- storage.operation() to 'storage.object.delete' / 'storage.object.delete_many' for those routes;
-- a missing setting fails closed.
create function public.can_delete_child_photo(object_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(public.is_parent((public.child_photo_path_parts(object_name)).household_id), false);
$$;

create function public.can_see_child_photo_for_delete(object_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(storage.operation(), '') in ('storage.object.delete', 'storage.object.delete_many')
     and public.can_delete_child_photo(object_name);
$$;

-- A parent of the household, for a child of that household, while the child's folder holds fewer
-- than 10 objects (the app keeps one and deletes the old one on replace; the margin covers failed
-- deletes). Over the cap it raises photo_limit_reached, only for a caller who could otherwise
-- upload there, so it reveals nothing to others.
-- Refused inside a sign_upload_url request (storage-api v1.77 operation name): that route only
-- checks this policy when it signs, and the later upload to the signed URL runs without RLS, so
-- each signed URL would be one upload past the cap. The app never uses signed uploads.
create function public.can_upload_child_photo(object_name text)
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

-- Policy names on storage.objects are shared by all buckets, hence the prefix. No UPDATE policy:
-- nobody overwrites or moves a child photo (this also refuses upsert uploads).
create policy "carenest child photos: members read"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'child-photos'
    and (public.can_read_child_photo(name) or public.can_see_child_photo_for_delete(name))
  );

create policy "carenest child photos: parents upload"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'child-photos' and public.can_upload_child_photo(name));

create policy "carenest child photos: parents delete"
  on storage.objects for delete to authenticated
  using (bucket_id = 'child-photos' and public.can_delete_child_photo(name));

-- ---------------------------------------------------------------------------
-- Account deletion
-- ---------------------------------------------------------------------------

-- Every child photo object of the family spaces the caller is the only parent of (the ones
-- delete_my_account() deletes). Read only: the app removes these through the Storage API (the
-- delete policy above allows it) before it calls delete_my_account(). A byte range per household
-- ('<id>/' up to '<id>0', '0' follows '/') keeps each one an index range scan.
create function public.child_photos_to_delete()
returns text[]
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  result text[];
begin
  if caller is null then
    raise exception 'not_authenticated';
  end if;

  select coalesce(array_agg(o.name order by o.name), '{}') into result
    from storage.objects o
    join public.households h
      on o.name collate "C" >= h.id::text || '/' and o.name collate "C" < h.id::text || '0'
   where o.bucket_id = 'child-photos'
     and exists (
           select 1 from public.household_members m
           where m.household_id = h.id and m.user_id = caller and m.role = 'parent'
         )
     and not exists (
           select 1 from public.household_members m
           where m.household_id = h.id and m.user_id <> caller and m.role = 'parent'
         );
  return result;
end;
$$;

-- The current definition (20261021000000_carenest_photo_review_followups.sql) plus one more
-- refusal: child_photos_remaining while a well-formed child photo is still in Storage under a
-- household this would delete. The app removes them first (child_photos_to_delete() and the
-- Storage API) and its retry repeats that step. `create or replace` keeps the existing grants.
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
          and (public.photo_path_parts(o.name)).household_id is not null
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

-- ---------------------------------------------------------------------------
-- Privileges (new functions are not executable until granted; see README)
-- ---------------------------------------------------------------------------

revoke execute on function
  public.child_photo_path_parts(text),
  public.can_read_child_photo(text),
  public.can_delete_child_photo(text),
  public.can_see_child_photo_for_delete(text),
  public.can_upload_child_photo(text),
  public.child_photos_to_delete()
from public, anon;

-- child_photo_path_parts() stays ungranted: only the security definer helpers above call it.
grant execute on function
  public.can_read_child_photo(text),
  public.can_delete_child_photo(text),
  public.can_see_child_photo_for_delete(text),
  public.can_upload_child_photo(text),
  public.child_photos_to_delete()
to authenticated;
