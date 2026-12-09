-- CareNest: end the SI-45 grace period (SI-526/CareNest#48). Children live only in public.children.
--
-- 20261102000000 added three transitional triggers so a tab still running the client from before
-- SI-45 kept writing correctly; 20261106000000 dropped the first and kept two for a grace period.
-- The client stopped reading and writing households.child_name and child_age_label in the PR before
-- this one, so nothing the app sends needs them. This file removes the rest, in the order the issue
-- gives:
--
--   1. households_sync_first_child (copied a household child column to the first child) and
--      care_items_default_child (filed a food, preferences, or instructions item saved with no
--      child under the first child), with their trigger functions sync_first_child() and
--      default_care_item_child(), which nothing else calls.
--   2. public.ensure_first_child(uuid), which only those two trigger functions called.
--   3. The columns households.child_name and households.child_age_label. Dropping a column drops
--      its column grants (authenticated's update grant from 20261014000000), so no revoke is
--      needed; the update grants on name and home_address stay.
--
-- Nothing is recreated, so no grant changes: create_household, accept_invite, and every other
-- function keep their bodies and ACLs (none of them names these columns or functions). With the
-- default-child trigger gone, care_items_per_child_has_child (validated by 20261106000100) is what
-- refuses a per-child item with no child (23514), and nothing creates a child as a side effect.
--
-- After this, a tab still open on the pre-SI-45 client gets a visible error when it saves the
-- child's name or age on the household (PostgREST: unknown column) or a per-child item with no
-- child (23514). It cannot write the wrong place silently. Reloading fixes it.
--
-- Plain DROP (no IF EXISTS) on purpose: if the hosted schema is not what this file expects, the push
-- fails with nothing changed instead of half applying.
--
-- Locks: as in 20261106000000, care_items first, then households, each with a 2 second lock
-- timeout, so the push waits at most about 4 seconds and a client query queued behind it stays
-- under the client role's 8 second statement timeout. If a lock is not free in time the push fails
-- cleanly (55P03) with nothing changed; rerun it. Nothing here scans or rewrites a table: dropping a
-- column only marks it dropped in the catalog.

do $$
begin
  set local lock_timeout = '2s';
  lock table public.care_items, public.households in access exclusive mode;
end;
$$;

-- 1. The two transitional triggers, then the functions only they ran.
drop trigger households_sync_first_child on public.households;
drop trigger care_items_default_child on public.care_items;
drop function public.sync_first_child();
drop function public.default_care_item_child();

-- 2. The helper both trigger functions used.
drop function public.ensure_first_child(uuid);

-- 3. The household's old single-child columns.
alter table public.households
  drop column child_name,
  drop column child_age_label;
