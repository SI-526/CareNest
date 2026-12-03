-- CareNest: double-booked sessions are refused by a built-in rule (SI-82 follow-up).
--
-- 20261204000000 added a row trigger (appointments_no_overlap, check_appointment_overlap) that
-- refuses overlapping sessions on one plan. It is pushed and stays frozen; this migration swaps it
-- for the standard Postgres tool for the job, an exclusion constraint.
--
--   * Decision: EXCLUDE USING gist (plan_id WITH =, <session span> WITH &&), with btree_gist so a
--     uuid can sit in a gist index next to the range. This is the canonical no-overlap pattern in
--     the PostgreSQL manual (the room reservation example under "Exclusion Constraints" and in the
--     btree_gist docs). The index enforces it under every isolation level and any amount of
--     concurrency, so it removes three things the trigger had to work around: the plan row lock
--     that made writes take turns, the read committed only guard (0A000,
--     appointment_overlap_isolation), and the accepted deadlock between a cascade delete and a
--     time edit (40P01).
--   * Rejected: keeping the trigger. It works, but it is hand-rolled locking with two documented
--     caveats. It was chosen because an exclusion constraint cannot be added NOT VALID, so an old
--     overlap in production would have failed the push. Kelvin's read-only check on production
--     (Dec 3, 2026) found no overlapping sessions, and the trigger has refused new ones since it
--     shipped, so the constraint can be added now. The trigger stays in place until this same
--     transaction has added the constraint.
--   * Same rule as before and as the app (js/schedule-dates.js sessionsOverlap): a session is the
--     half-open range [start, end); an end earlier than the start ends the next day (SI-80), so
--     Friday's 7:00 PM to 1:00 AM clashes with Saturday's 12:30 AM; touching ends (one ends at
--     1:00 AM, the next starts at 1:00 AM) are fine. Sessions on different plans never clash. An
--     edit that keeps a session's date and times never clashes with itself.
--   * Difference from the trigger: the trigger left an overlap saved before it alone. The
--     constraint holds for every row, so if an overlap appeared anyway the push fails with 23P01,
--     changes nothing (one transaction), and can be rerun after fixing that row.
--   * Error: still 23P01 (exclusion_violation). The message now names the constraint
--     (appointments_no_overlap). appointments has RLS on, so Postgres leaves both keys out of the
--     detail ("Key conflicts with existing key."): it no longer says which session clashed. The
--     app reads the plan's sessions from the day before to the day after to name the other
--     session in its message (js/secondary.js), as members can already read them.
--   * RLS, grants, and policies on appointments are unchanged.
--
-- Locks: adding the constraint builds its index under an access exclusive lock on appointments
-- (reads and writes wait), which takes a moment on a table this size. lock_timeout (2 seconds)
-- makes the push give up (55P03, nothing changed, safe to rerun) rather than queue the app's
-- reads and writes behind a long transaction. `set local` keeps it inside this migration's
-- transaction.
--
-- Reversal: a later migration drops the constraint (alter table public.appointments drop
-- constraint appointments_no_overlap) and recreates the function and trigger from
-- 20261204000000. btree_gist can stay installed.
do $$
begin
  set local lock_timeout = '2s';
end;
$$;

-- In the extensions schema, as with pgcrypto (20261014000000). gist_uuid_ops is btree_gist's
-- default operator class for uuid, found by type whatever the search_path.
create extension if not exists btree_gist with schema extensions;

alter table public.appointments
  add constraint appointments_no_overlap
  exclude using gist (
    plan_id with =,
    (tsrange(
      appointment_date + start_time,
      appointment_date + end_time
        + case when end_time < start_time then interval '1 day' else interval '0' end,
      '[)'
    )) with &&
  );

-- The constraint now does the trigger's job. A trigger and a constraint do not share names, so
-- the order does not matter for the name; dropping after keeps the rule in force throughout.
drop trigger appointments_no_overlap on public.appointments;
drop function public.check_appointment_overlap();
