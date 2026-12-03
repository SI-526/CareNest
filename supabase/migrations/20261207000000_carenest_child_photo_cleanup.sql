-- CareNest: "remove means removed" for child photos (issue #93).
--
-- Builds on 20261206000000_carenest_child_photos.sql. Replacing or removing a child's photo
-- updates children.photo_path and then deletes the old Storage object best effort (js/child-photo.js).
-- When that delete failed, the old object stayed in the private `child-photos` bucket: every
-- member of the family, sitters too, could still list and download it through the Storage API,
-- and it counted toward the 10 per child upload cap. This migration closes both gaps; the app's
-- own self-heal (save() deletes every stale object in the child's folder) is the third layer.
--
--   * Sitters read only the current photo. can_read_child_photo() now lets a member who is not a
--     parent of the household read only the object the child's row points at
--     (children.photo_path = name). Parents still read every object in their children's folders:
--     the app lists the folder to clean up (removeChildFolder, save()). Signed URLs stay refused.
--     `create or replace` keeps the function's grants, and the "members read" policy calls it by
--     name, so the policy needs no change.
--   * An hourly sweep deletes the leftovers. child_photo_orphans() lists every object in the
--     `child-photos` bucket that no children.photo_path points at and that is over 1 hour old
--     (a failed replace or remove delete, a child or family deleted while its folder removal
--     failed, a name the app never makes). The hour leaves an in-flight upload alone: the app
--     uploads, then points the row at the new object within seconds. sweep_orphan_child_photos()
--     sends up to 1000 of them per run to the Storage API's bulk delete through pg_net, and
--     check_child_photo_sweep() fails loudly while a request failed. Same design, same Vault
--     secrets (carenest_project_url, carenest_photo_cleanup_key; README "Photo cleanup") and
--     same backoff as the `photos` sweep (20261020000000_carenest_photo_cleanup.sql and
--     20261023000000_carenest_photo_sweep_hardening.sql), but separate functions, bookkeeping
--     tables and cron jobs, so the production `photos` sweep is not changed, and each sweep
--     only ever names its own bucket.
--
-- Storage refuses SQL deletes on storage.objects (protect_objects_delete), so the delete must go
-- through the Storage API, like the `photos` sweep.

-- ---------------------------------------------------------------------------
-- Read: sitters see only the current photo
-- ---------------------------------------------------------------------------

-- Members of the household in the path, while the path's child is still a child of that same
-- household: a parent of the household reads every object in the child's folder, any other
-- member (a sitter) only the object the child's row currently points at. A removed member is no
-- longer a member, so loses read at once.
-- Refused inside a sign / sign_many request: no signed URLs (they would outlive membership).
-- `create or replace` keeps the grants of 20261206000000 (execute for authenticated only).
create or replace function public.can_read_child_photo(object_name text)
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
          and (c.photo_path = object_name or public.is_parent(parts.household_id))
     );
$$;

-- ---------------------------------------------------------------------------
-- Sweep bookkeeping (internal: no policies and no client privileges, like photo_sweep_*)
-- ---------------------------------------------------------------------------

-- Bulk deletes queued through pg_net and not yet settled by a later sweep.
create table public.child_photo_sweep_requests (
  request_id bigint primary key,
  paths text[] not null,
  created_at timestamptz not null default now()
);

-- Orphans whose delete failed; the sweep skips them until retry_at.
create table public.child_photo_sweep_failures (
  path text primary key,
  failures integer not null,
  last_status integer,
  retry_at timestamptz not null
);

alter table public.child_photo_sweep_requests enable row level security;
alter table public.child_photo_sweep_failures enable row level security;
-- Default privileges may grant new public tables to the API roles; take them back.
revoke all on public.child_photo_sweep_requests, public.child_photo_sweep_failures from anon, authenticated;

-- ---------------------------------------------------------------------------
-- The orphans: no row points at them, and they are over an hour old
-- ---------------------------------------------------------------------------

-- Every object in the child-photos bucket that no child's photo_path names and that was created
-- over 1 hour ago, oldest first. A child's current photo is never listed, however old. A name
-- the app never makes (not '<household>/<child>/<uuid>.jpg') cannot be any child's photo_path
-- (children_photo_path_check), so it is listed once it is an hour old.
create function public.child_photo_orphans()
returns setof text
language sql
stable
security definer
set search_path = ''
as $$
  select o.name
    from storage.objects o
   where o.bucket_id = 'child-photos'
     and o.created_at < now() - interval '1 hour'
     and not exists (select 1 from public.children c where c.photo_path = o.name)
   order by o.created_at, o.name;
$$;

-- ---------------------------------------------------------------------------
-- The sweep: settle earlier requests, then queue the next batch
-- ---------------------------------------------------------------------------

-- The `photos` sweep's algorithm (20261023000000_carenest_photo_sweep_hardening.sql), on the
-- child-photos bucket and its own bookkeeping. Returns the pg_net request id, or null when there
-- is nothing to delete.
create function public.sweep_orphan_child_photos()
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  base_url text;
  api_key text;
  batch text[];
  sent_id bigint;
  req record;
begin
  -- 1. Settle requests that have a response, or have had none for 10 minutes (pg_net's
  --    timeout here is 30 seconds, so none is coming). 2xx clears the paths' failures;
  --    anything else (an error status, a timeout, no response) backs them off.
  for req in
    select q.request_id as id, q.paths, r.status_code
      from public.child_photo_sweep_requests q
      -- pg_net's ids and responses are unlogged, so ids can repeat after crash recovery; a
      -- response older than the request belongs to another request.
      left join net._http_response r on r.id = q.request_id and r.created >= q.created_at
     where r.id is not null or q.created_at < now() - interval '10 minutes'
       for update of q skip locked
  loop
    if req.status_code between 200 and 299 then
      delete from public.child_photo_sweep_failures f where f.path = any (req.paths);
    else
      insert into public.child_photo_sweep_failures as f (path, failures, last_status, retry_at)
      select distinct p.path, 1, req.status_code, now() from unnest(req.paths) as p(path)
      on conflict (path) do update
        set failures = f.failures + 1, last_status = excluded.last_status;
      -- Exponential backoff with equal jitter, 2^failures hours capped at 24 (as the photos sweep).
      update public.child_photo_sweep_failures f
         set retry_at = now()
           + interval '1 hour' * least(2 ^ least(f.failures, 5), 24) * (0.5 + random() / 2)
       where f.path = any (req.paths);
    end if;
    delete from public.child_photo_sweep_requests q where q.request_id = req.id;
  end loop;

  -- 2. Forget failures of objects that are gone (deleted later, or by a parent).
  delete from public.child_photo_sweep_failures f
   where not exists (
     select 1 from storage.objects o where o.bucket_id = 'child-photos' and o.name = f.path
   );

  -- 3. Configuration: the photos sweep's Vault secrets (README "Photo cleanup").
  select s.decrypted_secret into base_url
    from vault.decrypted_secrets s where s.name = 'carenest_project_url';
  select s.decrypted_secret into api_key
    from vault.decrypted_secrets s where s.name = 'carenest_photo_cleanup_key';
  if coalesce(base_url, '') = '' or coalesce(api_key, '') = '' then
    raise exception 'child_photo_cleanup_not_configured';
  end if;

  -- 4. Up to 1000 orphans (the Storage API's limit), oldest first, minus those backing off.
  batch := array(
    select o.path
      from public.child_photo_orphans() with ordinality as o(path, n)
     where not exists (
       select 1 from public.child_photo_sweep_failures f where f.path = o.path and f.retry_at > now()
     )
     order by o.n
     limit 1000
  );
  if cardinality(batch) = 0 then
    return null;
  end if;

  -- 5. Queue the delete and remember it for the next run and the check job.
  sent_id := net.http_delete(
    url := rtrim(base_url, '/') || '/storage/v1/object/child-photos',
    headers := jsonb_build_object('apikey', api_key, 'Content-Type', 'application/json'),
    body := jsonb_build_object('prefixes', to_jsonb(batch)),
    timeout_milliseconds := 30000
  );
  insert into public.child_photo_sweep_requests (request_id, paths) values (sent_id, batch);
  return sent_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- The check: fails while an unsettled request failed
-- ---------------------------------------------------------------------------

-- Read-only, so raising loses nothing; the sweep settles (and forgets) the request afterwards.
create function public.check_child_photo_sweep()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  details text;
begin
  select string_agg(
           format('request %s: %s %s', q.request_id,
                  coalesce(r.status_code::text, r.error_msg, 'no response'),
                  coalesce(left(r.content, 200), '')),
           '; ' order by q.request_id)
    into details
    from public.child_photo_sweep_requests q
    left join net._http_response r on r.id = q.request_id and r.created >= q.created_at
   where (r.id is not null and coalesce(r.status_code not between 200 and 299, true))
      or (r.id is null and q.created_at < now() - interval '10 minutes');
  if details is not null then
    raise exception 'child_photo_cleanup_failed: %', details;
  end if;
end;
$$;

-- Internal: only postgres (pg_cron) runs these.
revoke execute on function
  public.child_photo_orphans(),
  public.sweep_orphan_child_photos(),
  public.check_child_photo_sweep()
from public, anon, authenticated, service_role;

-- Other minutes than the photos sweep (:17) and its check (:47), so the two never queue their
-- requests in the same minute; the check runs 30 minutes after the sweep. Re-running schedule()
-- with the same name updates the job.
select cron.schedule('carenest-child-photo-cleanup', '32 * * * *', 'select public.sweep_orphan_child_photos()');
select cron.schedule('carenest-child-photo-cleanup-check', '2 * * * *', 'select public.check_child_photo_sweep()');
