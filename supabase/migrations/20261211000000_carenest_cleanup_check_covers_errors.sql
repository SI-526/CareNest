-- CareNest: the photo cleanup check job also fails when the sweep itself fails (issue #27).
--
-- check_photo_sweep() (20261023000000_carenest_photo_sweep_hardening.sql) only looked at the
-- Storage responses of the requests the sweep queued. A sweep that raises before it queues one
-- (photo_cleanup_not_configured while the Vault secrets are missing, or any other error) leaves
-- nothing there, so the check job kept succeeding while every sweep run failed. In production
-- the sweep failed 48 runs out of 48 with photo_cleanup_not_configured while the check passed
-- 48 out of 48. The check now also reads pg_cron's own record of the sweep job and fails with
-- photo_cleanup_failed when:
--
--   * the sweep job's latest finished run of the last 2 hours failed. The message names the
--     sweep's own error, e.g. `photo_cleanup_failed: sweep run failed:
--     photo_cleanup_not_configured (run 123 at 2026-12-09 10:17:00+00)`. A newer successful run
--     clears it, so each failure shows in the checks until the sweep succeeds again;
--   * the sweep job is active but finished no run in the last 2 hours (it hangs, or pg_cron does
--     not start it). The check runs at :47, so 2 hours spans the sweep's runs at :17 of this hour
--     and the previous one: one missed run is tolerated, two are not. This needs evidence that
--     the jobs have existed for over 2 hours (a run of either job that started over 2 hours ago),
--     so a fresh deploy, or jobs re-created with cron.schedule (new job ids), get 2 hours of
--     grace instead of failing before the sweep has had its first turn.
--
-- The response checks are unchanged and come after the run check in the message. A paused
-- (inactive) or unscheduled sweep job is not an error by itself; README "Photo cleanup" pauses
-- both jobs together.
--
-- Security: pg_cron runs the check as postgres, and the function is SECURITY DEFINER owned by
-- postgres, which owns both jobs. cron.job and cron.job_run_details have row level security
-- (username = current_user), so the function sees exactly the jobs postgres scheduled.
-- `create or replace` with the same signature keeps the function's ACL (execute revoked from
-- public, anon, authenticated and service_role) and the cron command; the revoke is repeated
-- below anyway.
--
-- The child photo sweep (check_child_photo_sweep(), added by 20261207000000 in a separate PR)
-- had the same gap. When that function exists, the guarded block at the end gives it the same
-- run check. If 20261207000000 is pushed after this migration, its `create function` brings the
-- gap back: push it first.

create or replace function public.check_photo_sweep()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  sweep_job record;
  last_run record;
  problems text[] := array[]::text[];
  details text;
begin
  -- 1. The sweep job's own runs (pg_cron). Only finished runs count: a run still in progress
  --    is judged by the next check.
  select j.jobid, j.active into sweep_job
    from cron.job j
   where j.jobname = 'carenest-photo-cleanup'
   order by j.jobid desc
   limit 1;
  if found then
    select d.runid, d.status, d.return_message, d.start_time into last_run
      from cron.job_run_details d
     where d.jobid = sweep_job.jobid
       and d.status in ('succeeded', 'failed')
       and d.start_time > now() - interval '2 hours'
     order by d.start_time desc, d.runid desc
     limit 1;
    if found then
      if last_run.status = 'failed' then
        -- pg_cron stores libpq's message: 'ERROR:  <message>' then CONTEXT lines.
        problems := problems || format('sweep run failed: %s (run %s at %s)',
          coalesce(nullif(left(regexp_replace(split_part(last_run.return_message, E'\n', 1),
                                              '^(ERROR|FATAL|PANIC):\s*', ''), 200), ''),
                   'no message'),
          last_run.runid, date_trunc('second', last_run.start_time));
      end if;
    elsif sweep_job.active and exists (
      select 1
        from cron.job_run_details d
        join cron.job j on j.jobid = d.jobid
       where j.jobname in ('carenest-photo-cleanup', 'carenest-photo-cleanup-check')
         and d.start_time <= now() - interval '2 hours'
    ) then
      problems := problems || format('sweep has not finished a run since %s',
        coalesce((select date_trunc('second', max(d.start_time))::text
                    from cron.job_run_details d
                   where d.jobid = sweep_job.jobid and d.status in ('succeeded', 'failed')),
                 'it was scheduled'));
    end if;
  end if;

  -- 2. Storage's answers to the requests the sweep queued (unchanged from 20261023000000).
  select string_agg(
           format('request %s: %s %s', q.request_id,
                  coalesce(r.status_code::text, r.error_msg, 'no response'),
                  coalesce(left(r.content, 200), '')),
           '; ' order by q.request_id)
    into details
    from public.photo_sweep_requests q
    left join net._http_response r on r.id = q.request_id and r.created >= q.created_at
   where (r.id is not null and coalesce(r.status_code not between 200 and 299, true))
      or (r.id is null and q.created_at < now() - interval '10 minutes');
  if details is not null then
    problems := problems || details;
  end if;

  if cardinality(problems) > 0 then
    raise exception 'photo_cleanup_failed: %', array_to_string(problems, '; ');
  end if;
end;
$$;

-- Internal: only postgres (pg_cron) runs it. `create or replace` kept this; repeated for clarity.
revoke execute on function public.check_photo_sweep() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- The child photo check, when 20261207000000_carenest_child_photo_cleanup.sql is applied
-- ---------------------------------------------------------------------------

-- The same run check for carenest-child-photo-cleanup (:32) and its check job (:02, 30 minutes
-- later, so the 2 hour window means the same there). Its response checks are copied unchanged
-- from 20261207000000. Skipped where that migration is not applied.
do $guard$
begin
  if to_regprocedure('public.check_child_photo_sweep()') is null then
    return;
  end if;

  execute $ddl$
create or replace function public.check_child_photo_sweep()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  sweep_job record;
  last_run record;
  problems text[] := array[]::text[];
  details text;
begin
  -- 1. The sweep job's own runs (pg_cron). Only finished runs count: a run still in progress
  --    is judged by the next check.
  select j.jobid, j.active into sweep_job
    from cron.job j
   where j.jobname = 'carenest-child-photo-cleanup'
   order by j.jobid desc
   limit 1;
  if found then
    select d.runid, d.status, d.return_message, d.start_time into last_run
      from cron.job_run_details d
     where d.jobid = sweep_job.jobid
       and d.status in ('succeeded', 'failed')
       and d.start_time > now() - interval '2 hours'
     order by d.start_time desc, d.runid desc
     limit 1;
    if found then
      if last_run.status = 'failed' then
        -- pg_cron stores libpq's message: 'ERROR:  <message>' then CONTEXT lines.
        problems := problems || format('sweep run failed: %s (run %s at %s)',
          coalesce(nullif(left(regexp_replace(split_part(last_run.return_message, E'\n', 1),
                                              '^(ERROR|FATAL|PANIC):\s*', ''), 200), ''),
                   'no message'),
          last_run.runid, date_trunc('second', last_run.start_time));
      end if;
    elsif sweep_job.active and exists (
      select 1
        from cron.job_run_details d
        join cron.job j on j.jobid = d.jobid
       where j.jobname in ('carenest-child-photo-cleanup', 'carenest-child-photo-cleanup-check')
         and d.start_time <= now() - interval '2 hours'
    ) then
      problems := problems || format('sweep has not finished a run since %s',
        coalesce((select date_trunc('second', max(d.start_time))::text
                    from cron.job_run_details d
                   where d.jobid = sweep_job.jobid and d.status in ('succeeded', 'failed')),
                 'it was scheduled'));
    end if;
  end if;

  -- 2. Storage's answers to the requests the sweep queued (unchanged from 20261207000000).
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
    problems := problems || details;
  end if;

  if cardinality(problems) > 0 then
    raise exception 'child_photo_cleanup_failed: %', array_to_string(problems, '; ');
  end if;
end;
$$
$ddl$;

  execute 'revoke execute on function public.check_child_photo_sweep() from public, anon, authenticated, service_role';
end;
$guard$;
