-- CareNest: the Checklist, free-form to-dos for a care day (Figma 2090:1167, 2097:2132).
--
-- Builds on 20261016100000_carenest_day_notes.sql and 20261102000000_carenest_children.sql and
-- keeps their rules: RLS on every table, explicit minimal grants (new tables and functions start
-- closed), functions with a fixed empty search_path.
--
--   * checklist_tasks: untimed to-dos ("Pack Jack's school bag") for one local calendar date of a
--     family space, separate from the timed schedule (tasks, task_checks). task_date is the
--     client's local date, like day_notes.note_date. Shown on the sitter's Home and on the
--     Schedule page for both roles.
--   * Every member (parents and sitters) reads, adds, and checks or unchecks a to-do. The only
--     column a client can update is `done`. Nobody deletes one (the Figma has no delete; see
--     docs/figma-gaps.md); a to-do goes away with its family or with the child it is for.
--   * child_id is optional (null = All children) and must be a child of the same family: the
--     composite foreign key to children (id, household_id) refuses another family's child, and
--     deleting the child deletes its to-dos.
--   * Who added a to-do and when, and who checked it and when, are set by the database
--     (trigger), never by the client.
--   * A title has a visible character and at most 140 characters in all (not just after a trim);
--     what counts as blank is spelled out below rather than left to the database locale.
--
-- Locks: the foreign keys take share row exclusive locks on households, children, and auth.users,
-- and adding the table to the Realtime publication takes a lock too. lock_timeout (2 seconds)
-- makes the push give up (55P03, nothing changed, safe to rerun) rather than queue the app's
-- writes behind a long transaction. `set local` keeps the timeout inside this migration's
-- transaction, so it does not carry into later migrations or the seed.
do $$
begin
  set local lock_timeout = '2s';
end;
$$;

create table public.checklist_tasks (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  task_date date not null
    constraint checklist_tasks_task_date_range check (task_date between date '2000-01-01' and date '2100-12-31'),
  child_id uuid,
  -- At most 140 characters as stored, and not blank. Blank is checked with an explicit list
  -- (ASCII whitespace, NEL, no-break and other Unicode spaces, line and paragraph separators,
  -- zero-width space, BOM) because whether `\s` or [[:space:]] matches U+00A0 depends on the
  -- database locale. Note: E'' strings have no \v, hence \x0b.
  title text not null
    constraint checklist_tasks_title_check check (
      char_length(title) <= 140
      and btrim(title, E' \t\n\x0b\f\r\u0085\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u200b\u2028\u2029\u202f\u205f\u3000\ufeff') <> ''
    ),
  notes text not null default '' check (char_length(notes) <= 500),
  done boolean not null default false,
  done_by uuid references auth.users (id) on delete set null,
  done_at timestamptz,
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint checklist_tasks_child_fkey foreign key (child_id, household_id)
    references public.children (id, household_id) on delete cascade,
  -- An open to-do carries no check stamp.
  constraint checklist_tasks_open_unstamped check (done or (done_by is null and done_at is null)),
  -- A checked one always has its time (the trigger sets it). Not done_by: that goes null when the
  -- checker's account is deleted (on delete set null) and the to-do stays checked.
  constraint checklist_tasks_done_stamped check (not done or done_at is not null)
);

create index checklist_tasks_household_date_idx on public.checklist_tasks (household_id, task_date);
create index checklist_tasks_child_id_idx on public.checklist_tasks (child_id) where child_id is not null;

alter table public.checklist_tasks enable row level security;

-- Members read, add, and check. No delete policy.
create policy "Members can read checklist tasks"
  on public.checklist_tasks for select to authenticated
  using (public.is_member(household_id));

create policy "Members can add checklist tasks"
  on public.checklist_tasks for insert to authenticated
  with check (public.is_member(household_id));

create policy "Members can check checklist tasks"
  on public.checklist_tasks for update to authenticated
  using (public.is_member(household_id))
  with check (public.is_member(household_id));

-- Stamps authorship and the check, whatever the client sends. On insert the adder and time are
-- set here. On update everything but `done` keeps its stored value; `done` turning true stamps
-- who checked it and when, turning false clears both, and an unchanged `done` keeps the stamp.
-- A NULL created_by or done_by is let through on update: that is the `on delete set null` FK
-- action when the auth user is deleted (writing the old id back would violate the FK and fail
-- the account deletion). Clients cannot send it: authenticated has no UPDATE grant on those columns.
-- Editing a to-do later (title, notes, child, date) needs this trigger changed as well as an
-- UPDATE grant: as written it puts the stored values back on every update.
-- If child_id ever moves to `on delete set null`, `new.child_id := old.child_id` would write the
-- deleted child's id back and make deleting a child fail (FK violation); let a NULL through, as
-- for created_by.
create function public.stamp_checklist_task()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.created_by := auth.uid();
    new.created_at := now();
    if new.done then
      new.done_by := auth.uid();
      new.done_at := now();
    else
      new.done_by := null;
      new.done_at := null;
    end if;
    return new;
  end if;

  new.household_id := old.household_id;
  new.task_date := old.task_date;
  new.child_id := old.child_id;
  new.title := old.title;
  new.notes := old.notes;
  new.created_by := case when new.created_by is null then null else old.created_by end;
  new.created_at := old.created_at;
  if new.done is distinct from old.done then
    if new.done then
      new.done_by := auth.uid();
      new.done_at := now();
    else
      new.done_by := null;
      new.done_at := null;
    end if;
  else
    new.done_by := case when new.done_by is null then null else old.done_by end;
    new.done_at := old.done_at;
  end if;
  return new;
end;
$$;

create trigger checklist_tasks_stamp
  before insert or update on public.checklist_tasks
  for each row execute function public.stamp_checklist_task();

-- Grants: the table starts closed (default privileges); give authenticated only what the app
-- needs. The trigger function needs no EXECUTE grant: Postgres checks EXECUTE on a trigger
-- function when the trigger is created, not when it fires.
grant select on public.checklist_tasks to authenticated;
grant insert (household_id, task_date, child_id, title, notes) on public.checklist_tasks to authenticated;
grant update (done) on public.checklist_tasks to authenticated;

-- Realtime: a check on one phone shows on the other (RLS applies to INSERT and UPDATE events;
-- DELETE events, from a child or family being deleted, are not filtered: see README).
alter publication supabase_realtime add table public.checklist_tasks;
