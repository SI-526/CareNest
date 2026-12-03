-- CareNest: the database refuses double-booked sessions (SI-82).
--
-- Until now only the browser checked overlaps (js/schedule-dates.js sessionsOverlap), so two
-- parents saving at the same moment could both book the same evening. 20261026000000 and
-- 20261109100000 are already pushed and stay frozen; this migration adds the database rule.
--
--   * Same rule as the app: two sessions on one plan overlap when one starts before the other
--     ends, as half-open ranges [start, end). Touching ends (one ends at 1:00 AM, the next starts
--     at 1:00 AM) are fine. An end earlier than the start ends the next day (SI-80), so Friday's
--     7:00 PM to 1:00 AM clashes with Saturday's 12:30 AM. Sessions are under 24 hours
--     (appointments_end_differs_from_start), so only the day before, the same day, and the day
--     after can clash; the check reads just those three days through the
--     unique (plan_id, appointment_date, start_time) index.
--   * Why a trigger and not an exclusion constraint (EXCLUDE USING gist with btree_gist, the
--     usual Postgres answer): an exclusion constraint cannot be added NOT VALID, so it would make
--     this push fail if production already holds an overlapping pair, and there is no way to
--     check that before pushing without touching production. The trigger checks new writes only.
--   * Existing overlaps (if any) are left as they are. A session already overlapping another
--     can still be edited as long as its date and times stay the same; moving it, or booking a
--     new session, must not overlap anything, old rows included.
--   * Concurrency: the check first locks the plan's row (FOR NO KEY UPDATE, which does not block
--     the foreign-key checks of other appointment writes), so two writes to one plan take turns.
--     It runs AFTER the row is written, and under read committed (PostgREST's level) the query
--     after the lock sees whatever the other write committed, so the second of two clashing
--     saves is refused. Writes to different plans never wait for each other. A transaction at
--     repeatable read or serializable would keep its old snapshot after the wait and could miss
--     that write, so the check refuses to run there (0A000, appointment_overlap_isolation):
--     appointments are written at read committed, which every current path uses.
--   * Deadlock (accepted): deleting a household or plan cascades into its appointments while a
--     concurrent time edit of one of them holds that appointment and waits for the plan row, so
--     Postgres may abort one of the two with 40P01. It is rare, nothing is half-done, and a
--     retry succeeds.
--   * Error: 23P01 (exclusion_violation, what an exclusion constraint would raise) with message
--     appointment_overlap and, in detail, the other session as JSON
--     {"date","start_time","end_time"}, so the app shows the same "This overlaps the ... session"
--     message as its own check. The caller can already read that session (members read
--     appointments, and only parents of the plan's family can write).
--   * Security definer with an empty search_path so the check sees every session of the plan,
--     whatever a future read policy hides, and so the row lock does not need an UPDATE grant on
--     plans. RLS, grants, and policies on appointments are unchanged.
--
-- Locks: creating the trigger takes a share row exclusive lock on appointments for a moment.
-- lock_timeout (2 seconds) makes the push give up (55P03, nothing changed, safe to rerun) rather
-- than queue the app's writes behind a long transaction. `set local` keeps it inside this
-- migration's transaction.
do $$
begin
  set local lock_timeout = '2s';
end;
$$;

create function public.check_appointment_overlap()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  span tsrange;
  clash record;
begin
  -- An edit that keeps the date and times cannot create an overlap (and leaves an old one alone).
  if tg_op = 'UPDATE'
     and (new.plan_id, new.appointment_date, new.start_time, new.end_time)
         is not distinct from (old.plan_id, old.appointment_date, old.start_time, old.end_time) then
    return null;
  end if;

  -- Read committed only: the select below must see a session another transaction committed
  -- while this one waited for the plan lock, and a repeatable read or serializable snapshot would
  -- not. Checked after the unchanged-update return, which reads nothing and needs no snapshot,
  -- so an edit that keeps the times never fails on this.
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'appointment_overlap_isolation'
      using errcode = '0A000',
            hint = 'Write appointments at read committed.';
  end if;

  -- One writer per plan at a time; the select below then sees the other's committed session.
  perform 1 from public.plans p where p.id = new.plan_id for no key update;

  span := tsrange(
    new.appointment_date + new.start_time,
    new.appointment_date + new.end_time
      + case when new.end_time < new.start_time then interval '1 day' else interval '0' end,
    '[)'
  );

  select a.appointment_date, a.start_time, a.end_time
    into clash
    from public.appointments a
   where a.plan_id = new.plan_id
     and a.id <> new.id
     and a.appointment_date between new.appointment_date - 1 and new.appointment_date + 1
     and tsrange(
           a.appointment_date + a.start_time,
           a.appointment_date + a.end_time
             + case when a.end_time < a.start_time then interval '1 day' else interval '0' end,
           '[)'
         ) && span
   order by a.appointment_date, a.start_time
   limit 1;

  if found then
    raise exception 'appointment_overlap'
      using errcode = '23P01',
            detail = json_build_object(
              'date', clash.appointment_date,
              'start_time', clash.start_time,
              'end_time', clash.end_time
            )::text;
  end if;
  return null;
end;
$$;

revoke all on function public.check_appointment_overlap() from public, anon, authenticated;

create trigger appointments_no_overlap
  after insert or update of plan_id, appointment_date, start_time, end_time on public.appointments
  for each row
  execute function public.check_appointment_overlap();
