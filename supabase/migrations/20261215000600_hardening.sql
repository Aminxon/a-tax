-- Phase 6: hardening.
--   * People can leave, be removed, or delete their account without losing the household's data.
--   * Households deleted by their owner are erased for good after 30 days, files included.
--   * Function access is closed by default: signed-out visitors can call only get_invite.

-- ---------------------------------------------------------------------------
-- Statements outlive the person who uploaded them
-- ---------------------------------------------------------------------------
alter table public.statements alter column uploaded_by drop not null;
alter table public.statements drop constraint if exists statements_uploaded_by_fkey;
alter table public.statements add constraint statements_uploaded_by_fkey
  foreign key (uploaded_by) references auth.users (id) on delete set null;

-- When someone leaves or is removed, their statements and accounts move to the household
-- owner (or, failing that, an admin, then any remaining member), so no transaction is lost.
-- An account the new holder already has (same bank, type and last 4) is merged into theirs.
create or replace function public.reassign_member_data()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_to uuid; v_moved int; v_acct record; v_existing uuid;
begin
  -- The whole household is being erased: nothing to keep.
  if not exists (select 1 from public.households where id = old.household_id) then return old; end if;
  if not exists (select 1 from public.statements where owner_member_id = old.id)
     and not exists (select 1 from public.accounts where owner_member_id = old.id) then
    return old;
  end if;

  select m.id into v_to from public.household_members m
  where m.household_id = old.household_id and m.id <> old.id
  order by case m.role when 'owner' then 0 when 'admin' then 1 when 'member' then 2 else 3 end, m.joined_at
  limit 1;
  if v_to is null then
    raise exception 'This is the last person in the household. Delete the household instead.' using errcode = '22023';
  end if;

  for v_acct in select * from public.accounts where owner_member_id = old.id loop
    select a.id into v_existing from public.accounts a
    where a.household_id = v_acct.household_id and a.owner_member_id = v_to
      and a.bank = v_acct.bank and a.kind = v_acct.kind and coalesce(a.last4, '') = coalesce(v_acct.last4, '');
    if v_existing is null then
      update public.accounts set owner_member_id = v_to where id = v_acct.id;
    else
      update public.statements set account_id = v_existing where account_id = v_acct.id;
      update public.transactions set account_id = v_existing where account_id = v_acct.id;
      delete from public.accounts where id = v_acct.id;
    end if;
  end loop;

  update public.statements set owner_member_id = v_to where owner_member_id = old.id;
  get diagnostics v_moved = row_count;
  perform public.write_activity(old.household_id, 'member.data_reassigned', 'member', old.id::text,
    coalesce(public.actor_label(old.user_id), 'Former member'), jsonb_build_object('member_id', old.id),
    jsonb_build_object('member_id', v_to, 'statements', v_moved));
  return old;
end $$;
drop trigger if exists members_reassign on public.household_members;
create trigger members_reassign before delete on public.household_members
  for each row execute function public.reassign_member_data();

-- ---------------------------------------------------------------------------
-- The activity log stays append-only, with two exceptions that only the server can trigger:
-- it goes away with an erased household, and a deleted account's name is replaced.
-- ---------------------------------------------------------------------------
create or replace function public.activity_log_immutable()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' and not exists (select 1 from public.households where id = old.household_id) then
    return old;
  end if;
  if tg_op = 'UPDATE' and current_setting('atax.redacting', true) = 'on'
     and (to_jsonb(new) - 'actor_label' - 'actor_user_id') = (to_jsonb(old) - 'actor_label' - 'actor_user_id') then
    return new;
  end if;
  raise exception 'activity_log is append-only' using errcode = 'insufficient_privilege';
end $$;

-- Nothing to log about rows that go away with an erased household.
create or replace function public.write_activity(
  p_household uuid, p_action text, p_object_type text, p_object_id text,
  p_object_label text, p_before jsonb, p_after jsonb, p_actor uuid default auth.uid()
) returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_household is not null and not exists (select 1 from public.households where id = p_household) then return; end if;
  insert into public.activity_log (household_id, actor_user_id, actor_label, action, object_type,
                                   object_id, object_label, before, after)
  values (p_household, p_actor, coalesce(public.actor_label(p_actor), case when p_actor is null then 'System' end),
          p_action, p_object_type, p_object_id, p_object_label, p_before, p_after);
end $$;

-- ---------------------------------------------------------------------------
-- Erase households 30 days after the owner deleted them
-- ---------------------------------------------------------------------------
create or replace function public.purge_trash()
returns table (bucket text, storage_path text) language plpgsql security definer set search_path = '' as $$
begin
  return query
  with old_h as (
    select h.id from public.households h where h.deleted_at < now() - interval '30 days'
  ), old_s as (
    select s.id, s.storage_path from public.statements s
    where s.deleted_at < now() - interval '30 days' or s.household_id in (select id from old_h)
  ), receipts as (
    select t.receipt_path from public.transactions t
    where t.receipt_path is not null
      and (t.statement_id in (select id from old_s) or t.household_id in (select id from old_h))
  ), gone as (
    delete from public.statements s using old_s where s.id = old_s.id returning s.storage_path
  )
  select 'statements'::text, g.storage_path from gone g
  union all select 'receipts'::text, r.receipt_path from receipts r;
  delete from public.reports where deleted_at < now() - interval '30 days';
  delete from public.folders where deleted_at < now() - interval '30 days';
  delete from public.households where deleted_at < now() - interval '30 days';
end $$;
revoke all on function public.purge_trash() from public, anon, authenticated;
grant execute on function public.purge_trash() to service_role;

-- ---------------------------------------------------------------------------
-- Account deletion
-- ---------------------------------------------------------------------------
-- Households that stop you deleting your account: ones you own that still have other people.
create or replace function public.account_deletion_blockers()
returns table (household_id uuid, name text, other_people int)
language sql stable security definer set search_path = '' as $$
  select h.id, h.name, (select count(*)::int from public.household_members o where o.household_id = h.id and o.user_id <> auth.uid())
  from public.household_members m join public.households h on h.id = m.household_id
  where m.user_id = auth.uid() and m.role = 'owner' and h.deleted_at is null
    and exists (select 1 from public.household_members o where o.household_id = h.id and o.user_id <> auth.uid())
  order by h.name
$$;

-- Server only. Erases every household the person owns (once no one else is in it, or it was
-- already deleted) and returns the files to remove; their place in other households is handed
-- to the owner by members_reassign when the auth user is deleted. Their name in activity logs
-- becomes "Deleted user". Raises if they still own a household other people use.
create or replace function public.delete_account_data(p_user uuid)
returns table (bucket text, storage_path text) language plpgsql security definer set search_path = '' as $$
declare v_blocked text;
begin
  select string_agg(h.name, ', ') into v_blocked
  from public.household_members m join public.households h on h.id = m.household_id
  where m.user_id = p_user and m.role = 'owner' and h.deleted_at is null
    and exists (select 1 from public.household_members o where o.household_id = h.id and o.user_id <> p_user);
  if v_blocked is not null then
    raise exception 'Transfer ownership or delete these households first: %', v_blocked using errcode = '22023';
  end if;

  create temporary table if not exists pg_temp.erase_h (id uuid primary key) on commit drop;
  insert into pg_temp.erase_h
  select m.household_id from public.household_members m join public.households h on h.id = m.household_id
  where m.user_id = p_user and (m.role = 'owner'
     or not exists (select 1 from public.household_members o where o.household_id = h.id and o.user_id <> p_user))
  on conflict do nothing;

  perform set_config('atax.redacting', 'on', true);
  update public.activity_log set actor_label = 'Deleted user', actor_user_id = null where actor_user_id = p_user;
  perform set_config('atax.redacting', 'off', true);

  return query
  select 'statements'::text, s.storage_path from public.statements s where s.household_id in (select id from pg_temp.erase_h)
  union all
  select 'receipts'::text, t.receipt_path from public.transactions t
  where t.household_id in (select id from pg_temp.erase_h) and t.receipt_path is not null;

  delete from public.households where id in (select id from pg_temp.erase_h);
end $$;

-- ---------------------------------------------------------------------------
-- Function access, closed by default. Runs last so it covers every earlier migration.
-- PostgreSQL lets everyone (PUBLIC) execute a new function. Here that is replaced with
-- explicit grants: signed-in people and the server keep what they could already call,
-- helpers that only other functions use get no grant, and signed-out visitors get only
-- get_invite (to read an invitation before signing up).
-- ---------------------------------------------------------------------------
do $$
declare f record;
  internal text[] := array['actor_label', 'write_activity', 'jsonb_diff', 'activity_log_immutable',
                           'sha256_hex', 'delete_account_data', 'purge_trash'];
begin
  for f in
    select p.oid, p.oid::regprocedure::text as sig, p.proname, p.prorettype = 'trigger'::regtype as is_trigger
    from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'
  loop
    if not f.is_trigger and not (f.proname = any (internal)) then
      if has_function_privilege('authenticated', f.oid, 'execute') then
        execute format('grant execute on function %s to authenticated', f.sig);
      end if;
      if has_function_privilege('service_role', f.oid, 'execute') then
        execute format('grant execute on function %s to service_role', f.sig);
      end if;
    end if;
    execute format('revoke execute on function %s from public, anon', f.sig);
    if f.is_trigger or f.proname = any (internal) then
      execute format('revoke execute on function %s from authenticated', f.sig);
    end if;
  end loop;
end $$;
grant execute on function public.purge_trash(), public.delete_account_data(uuid) to service_role;
grant execute on function public.get_invite(text) to anon;
alter default privileges in schema public revoke execute on functions from public;
