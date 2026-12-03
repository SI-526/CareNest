-- CareNest: editing a Checklist to-do's title and notes (SI-106).
--
-- Builds on 20261203100000_carenest_checklist_tasks.sql (frozen) and keeps its rules: explicit
-- minimal grants, functions with a fixed empty search_path, the database stamps who and when.
--
--   * Who may edit: a parent of the to-do's family edits any of its to-dos; a sitter edits only
--     the to-dos they added (created_by = auth.uid()). A to-do whose author's account was deleted
--     (created_by null) is editable by parents only. Anyone else, the service role included
--     (it has no auth.uid()), gets 42501 when the title or notes would change.
--   * Why a trigger and not a second UPDATE policy: policies for the same command OR together and
--     cannot tell columns apart, so "Members can check checklist tasks" would still let any
--     member (every sitter) through to title and notes. The guard trigger runs only when the
--     title or notes change, so checking and unchecking (`done`) works for every member as
--     before.
--   * Only title and notes become editable. The family, date, child, authorship, and check stamps
--     stay as stored (stamp_checklist_task still puts them back). Nobody deletes a to-do.
--   * The same checks as on insert apply to an edit: a visible title of at most 140 characters,
--     notes at most 500 (the table's check constraints).
--   * edited_at: when the title or notes last changed, set by the database (no client grant);
--     null for a to-do never edited.
--
-- Trigger order: Postgres fires BEFORE triggers on the same event in name order, so
-- checklist_tasks_edit_guard runs before checklist_tasks_stamp and sees the values the client
-- sent. The guard does not depend on that order: stamp_checklist_task no longer touches title or
-- notes, and it never changes household_id or created_by to anything the guard would trust more.
--
-- Locks: adding the column takes an access exclusive lock on checklist_tasks for a moment, and
-- creating the trigger a share row exclusive one. lock_timeout (2 seconds) makes the push give
-- up (55P03, nothing changed, safe to rerun) rather than queue the app's writes behind a long
-- transaction. `set local` keeps it inside this migration's transaction.
do $$
begin
  set local lock_timeout = '2s';
end;
$$;

alter table public.checklist_tasks add column edited_at timestamptz;

-- Who may change the title or notes. Security invoker: is_parent is security definer and
-- authenticated may execute it, so no extra rights are needed. Checked against the stored row
-- (old), never against what the client sent.
create function public.guard_checklist_task_edit()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (select auth.uid()) is not null
     and (old.created_by = (select auth.uid()) or public.is_parent(old.household_id)) then
    return new;
  end if;
  raise exception 'Only a parent or the person who added this to-do can edit it.'
    using errcode = '42501';
end;
$$;

revoke all on function public.guard_checklist_task_edit() from public;

create trigger checklist_tasks_edit_guard
  before update on public.checklist_tasks
  for each row
  when (new.title is distinct from old.title or new.notes is distinct from old.notes)
  execute function public.guard_checklist_task_edit();

-- As in 20261203100000, except that title and notes keep the new value (the guard above has
-- already allowed it) and a change to either stamps edited_at. Everything else on update is put
-- back: the family, date, child, authorship, creation time, and edited_at itself. A NULL
-- created_by or done_by is still let through for the `on delete set null` of a deleted account.
create or replace function public.stamp_checklist_task()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.created_by := auth.uid();
    new.created_at := now();
    new.edited_at := null;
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
  new.created_by := case when new.created_by is null then null else old.created_by end;
  new.created_at := old.created_at;
  if new.title is distinct from old.title or new.notes is distinct from old.notes then
    new.edited_at := now();
  else
    new.edited_at := old.edited_at;
  end if;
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

-- Neither trigger function needs an EXECUTE grant (Postgres checks it when the trigger is
-- created, not when it fires). Clients may now send title and notes on update; no grant on
-- edited_at.
grant update (title, notes) on public.checklist_tasks to authenticated;
