-- Folder passwords and reports across households (part 1 of 2; part 2 adds documents and the duplicate re-check).
-- Safe to run more than once.

-- ===========================================================================
-- 1. Folder passwords
-- ===========================================================================
-- A locked folder's statements, transactions and documents (and those of its subfolders) stay
-- hidden from everyone, owners included, until that person enters the password. An unlock lasts
-- 30 minutes for that person only. Five wrong tries lock them out of that folder for 15 minutes.
-- An owner who forgot the password can remove the lock after confirming with their authenticator.
create table if not exists public.folder_locks (
  folder_id    uuid primary key references public.folders (id) on delete cascade,
  household_id uuid not null references public.households (id) on delete cascade,
  pass_hash    text not null,
  hint         text check (char_length(hint) <= 100),
  created_by   uuid references auth.users (id) on delete set null,
  created_at   timestamptz not null default now()
);
create table if not exists public.folder_unlocks (
  user_id    uuid not null references auth.users (id) on delete cascade,
  folder_id  uuid not null references public.folder_locks (folder_id) on delete cascade,
  expires_at timestamptz not null,
  primary key (user_id, folder_id)
);
create table if not exists public.folder_unlock_attempts (
  id        bigint generated always as identity primary key,
  user_id   uuid not null references auth.users (id) on delete cascade,
  folder_id uuid not null references public.folders (id) on delete cascade,
  ok        boolean not null,
  at        timestamptz not null default now()
);
create index if not exists folder_unlock_attempts_recent on public.folder_unlock_attempts (user_id, folder_id, at);
alter table public.folder_locks enable row level security;
alter table public.folder_locks force row level security;
alter table public.folder_unlocks enable row level security;
alter table public.folder_unlocks force row level security;
alter table public.folder_unlock_attempts enable row level security;
alter table public.folder_unlock_attempts force row level security;

-- Everyone in the household can see that a folder is locked (and its hint), never the hash.
revoke all on public.folder_locks, public.folder_unlocks, public.folder_unlock_attempts from anon, authenticated;
grant select (folder_id, household_id, hint, created_at) on public.folder_locks to authenticated;
grant select on public.folder_unlocks to authenticated;
drop policy if exists folder_locks_select on public.folder_locks;
create policy folder_locks_select on public.folder_locks for select to authenticated using (public.is_member(household_id));
drop policy if exists folder_unlocks_select on public.folder_unlocks;
create policy folder_unlocks_select on public.folder_unlocks for select to authenticated using (user_id = auth.uid());

-- True when this folder, or a folder above it, is locked and the person hasn't unlocked it.
create or replace function public.folder_locked_for_me(p_folder uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_folder is not null and exists (
    select 1 from public.folder_chain(p_folder) c
    join public.folder_locks l on l.folder_id = c.id
    where not exists (select 1 from public.folder_unlocks u
                      where u.folder_id = l.folder_id and u.user_id = auth.uid() and u.expires_at > now()));
$$;
-- True when this folder or one above it is locked at all (for people outside the household).
create or replace function public.folder_is_locked(p_folder uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_folder is not null and exists (select 1 from public.folder_chain(p_folder) c join public.folder_locks l on l.folder_id = c.id);
$$;

create or replace function public.lock_folder(p_folder uuid, p_password text, p_hint text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v_h uuid; v_name text;
begin
  select household_id, name into v_h, v_name from public.folders where id = p_folder and deleted_at is null;
  if v_h is null or not public.has_role(v_h, array['owner','admin']::public.household_role[]) then
    raise exception 'Only owners and admins can lock folders' using errcode = '42501';
  end if;
  if char_length(coalesce(p_password, '')) < 6 then raise exception 'Use a password of at least 6 characters' using errcode = '22023'; end if;
  if exists (select 1 from public.folder_locks where folder_id = p_folder) then raise exception 'This folder is already locked' using errcode = '23505'; end if;
  insert into public.folder_locks (folder_id, household_id, pass_hash, hint, created_by)
  values (p_folder, v_h, extensions.crypt(p_password, extensions.gen_salt('bf', 10)), nullif(trim(p_hint), ''), auth.uid());
  -- the person who locked it stays in for now
  insert into public.folder_unlocks (user_id, folder_id, expires_at) values (auth.uid(), p_folder, now() + interval '30 minutes')
  on conflict (user_id, folder_id) do update set expires_at = excluded.expires_at;
  perform public.write_activity(v_h, 'folder.locked', 'folder', p_folder::text, v_name, null, null);
end $$;

-- Returns true when the password is right. A wrong password returns false (and is counted).
create or replace function public.unlock_folder(p_folder uuid, p_password text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_l public.folder_locks; v_name text; v_ok boolean;
begin
  select l.* into v_l from public.folder_locks l where l.folder_id = p_folder;
  if v_l.folder_id is null or not public.is_member(v_l.household_id) then raise exception 'Folder not found' using errcode = '42501'; end if;
  if (select count(*) from public.folder_unlock_attempts a
      where a.user_id = auth.uid() and a.folder_id = p_folder and not a.ok and a.at > now() - interval '15 minutes') >= 5 then
    raise exception 'Too many wrong passwords. Try again in 15 minutes.' using errcode = '54000';
  end if;
  v_ok := v_l.pass_hash = extensions.crypt(coalesce(p_password, ''), v_l.pass_hash);
  insert into public.folder_unlock_attempts (user_id, folder_id, ok) values (auth.uid(), p_folder, v_ok);
  select name into v_name from public.folders where id = p_folder;
  if v_ok then
    insert into public.folder_unlocks (user_id, folder_id, expires_at) values (auth.uid(), p_folder, now() + interval '30 minutes')
    on conflict (user_id, folder_id) do update set expires_at = excluded.expires_at;
    perform public.write_activity(v_l.household_id, 'folder.unlocked', 'folder', p_folder::text, v_name, null, null);
  else
    perform public.write_activity(v_l.household_id, 'folder.unlock_failed', 'folder', p_folder::text, v_name, null, null);
  end if;
  return v_ok;
end $$;

create or replace function public.relock_folder(p_folder uuid)
returns void language sql security definer set search_path = '' as $$
  delete from public.folder_unlocks where user_id = auth.uid() and folder_id = p_folder;
$$;

-- Removes the lock: with the password, or by an owner confirmed with their authenticator app.
create or replace function public.remove_folder_lock(p_folder uuid, p_password text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v_l public.folder_locks; v_name text;
begin
  select l.* into v_l from public.folder_locks l where l.folder_id = p_folder;
  if v_l.folder_id is null or not public.has_role(v_l.household_id, array['owner','admin']::public.household_role[]) then
    raise exception 'Only owners and admins can remove a lock' using errcode = '42501';
  end if;
  if p_password is not null then
    if v_l.pass_hash <> extensions.crypt(p_password, v_l.pass_hash) then raise exception 'Wrong password' using errcode = '28P01'; end if;
  elsif not (public.has_role(v_l.household_id, array['owner']::public.household_role[]) and public.is_aal2()) then
    raise exception 'Enter the password, or confirm with your authenticator app as the owner' using errcode = '42501';
  end if;
  delete from public.folder_locks where folder_id = p_folder;
  select name into v_name from public.folders where id = p_folder;
  perform public.write_activity(v_l.household_id, 'folder.lock_removed', 'folder', p_folder::text, v_name, null, null);
end $$;

-- Statements: as before (viewers read all; members own and shared), and never inside a folder
-- that is locked for the person.
create or replace function public.can_read_statement(p_statement uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.statements s
    where s.id = p_statement and s.deleted_at is null
      and not public.folder_locked_for_me(s.folder_id)
      and ( public.has_role(s.household_id, array['owner','admin','viewer']::public.household_role[])
         or (public.has_role(s.household_id, array['member']::public.household_role[])
             and (s.uploaded_by = auth.uid() or s.owner_member_id = public.my_member_id(s.household_id)))
         or (s.folder_id is not null and public.folder_access(s.folder_id) is not null) )
  );
$$;
create or replace function public.can_edit_statement(p_statement uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.statements s
    where s.id = p_statement and s.deleted_at is null
      and not public.folder_locked_for_me(s.folder_id)
      and ( public.has_role(s.household_id, array['owner','admin']::public.household_role[])
         or (public.has_role(s.household_id, array['member']::public.household_role[])
             and ( s.uploaded_by = auth.uid() or s.owner_member_id = public.my_member_id(s.household_id)
                or (s.folder_id is not null and coalesce(public.folder_access(s.folder_id) = 'write', false)))) )
  );
$$;

-- ===========================================================================
-- 2. Reports across households (each data owner agrees, and can stop any time)
-- ===========================================================================
-- The owner of household A offers A's data to someone by email. That person accepts it into a
-- household they own (B). From then on B's owners, admins and viewers can include A's rows in
-- B's reports (never A's PDFs, never anything in a locked folder, and nothing can be changed).
-- Either owner can end it at any moment; it stops at once.
create table if not exists public.household_shares (
  id             uuid primary key default gen_random_uuid(),
  from_household uuid not null references public.households (id) on delete cascade,
  to_household   uuid references public.households (id) on delete cascade,
  invite_email   extensions.citext not null,
  status         text not null default 'pending' check (status in ('pending', 'active', 'ended', 'declined')),
  created_by     uuid references auth.users (id) on delete set null,
  created_at     timestamptz not null default now(),
  accepted_by    uuid references auth.users (id) on delete set null,
  accepted_at    timestamptz,
  ended_by       uuid references auth.users (id) on delete set null,
  ended_at       timestamptz,
  check (to_household is null or to_household <> from_household)
);
create unique index if not exists household_shares_open on public.household_shares (from_household, invite_email) where status = 'pending';
create unique index if not exists household_shares_active on public.household_shares (from_household, to_household) where status = 'active';
alter table public.household_shares enable row level security;
alter table public.household_shares force row level security;
revoke all on public.household_shares from anon, authenticated;
grant select on public.household_shares to authenticated;
drop policy if exists household_shares_select on public.household_shares;
create policy household_shares_select on public.household_shares for select to authenticated
  using (public.has_role(from_household, array['owner','admin']::public.household_role[])
      or (to_household is not null and public.has_role(to_household, array['owner','admin','viewer']::public.household_role[])));

create or replace function public.my_email()
returns text language sql stable security definer set search_path = '' as $$
  select lower(email::text) from auth.users where id = auth.uid();
$$;

create or replace function public.offer_household_share(p_from uuid, p_email text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_email text := lower(trim(coalesce(p_email, '')));
begin
  if not public.has_role(p_from, array['owner']::public.household_role[]) then
    raise exception 'Only the household owner can share its data' using errcode = '42501';
  end if;
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception '% isn’t a valid email', p_email using errcode = '22023'; end if;
  if exists (select 1 from public.household_shares where from_household = p_from and invite_email = v_email and status = 'pending') then
    raise exception 'There is already a waiting offer for %', v_email using errcode = '23505';
  end if;
  insert into public.household_shares (from_household, invite_email, created_by) values (p_from, v_email, auth.uid()) returning id into v_id;
  perform public.write_activity(p_from, 'household_share.offered', 'household', p_from::text, v_email, null, jsonb_build_object('email', v_email));
  return v_id;
end $$;

-- Offers waiting for the signed-in person.
create or replace function public.my_share_offers()
returns table (id uuid, from_household uuid, household_name text, offered_by text, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select s.id, s.from_household, h.name, public.actor_label(s.created_by), s.created_at
  from public.household_shares s join public.households h on h.id = s.from_household and h.deleted_at is null
  where s.status = 'pending' and s.invite_email = public.my_email()
  order by s.created_at desc;
$$;

create or replace function public.accept_household_share(p_id uuid, p_to uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v public.household_shares; v_from_name text; v_to_name text;
begin
  select * into v from public.household_shares where id = p_id and status = 'pending' and invite_email = public.my_email();
  if v.id is null then raise exception 'Offer not found' using errcode = '42501'; end if;
  if not public.has_role(p_to, array['owner']::public.household_role[]) then raise exception 'Choose a household you own' using errcode = '42501'; end if;
  if p_to = v.from_household then raise exception 'Choose a different household' using errcode = '22023'; end if;
  if exists (select 1 from public.household_shares where from_household = v.from_household and to_household = p_to and status = 'active') then
    raise exception 'That household already has this data' using errcode = '23505';
  end if;
  update public.household_shares set status = 'active', to_household = p_to, accepted_by = auth.uid(), accepted_at = now() where id = p_id;
  select name into v_from_name from public.households where id = v.from_household;
  select name into v_to_name from public.households where id = p_to;
  perform public.write_activity(v.from_household, 'household_share.started', 'household', p_to::text, v_to_name, null, null);
  perform public.write_activity(p_to, 'household_share.received', 'household', v.from_household::text, v_from_name, null, null);
end $$;

create or replace function public.decline_household_share(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.household_shares set status = 'declined', ended_by = auth.uid(), ended_at = now()
  where id = p_id and status = 'pending' and invite_email = public.my_email();
  if not found then raise exception 'Offer not found' using errcode = '42501'; end if;
end $$;

-- Either side's owner ends it (or the giving owner cancels a waiting offer).
create or replace function public.end_household_share(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v public.household_shares; v_name text;
begin
  select * into v from public.household_shares where id = p_id and status in ('pending', 'active');
  if v.id is null or not (public.has_role(v.from_household, array['owner']::public.household_role[])
                          or (v.to_household is not null and public.has_role(v.to_household, array['owner']::public.household_role[]))) then
    raise exception 'Share not found' using errcode = '42501';
  end if;
  update public.household_shares set status = 'ended', ended_by = auth.uid(), ended_at = now() where id = p_id;
  if v.to_household is not null then
    select name into v_name from public.households where id = v.to_household;
    perform public.write_activity(v.from_household, 'household_share.ended', 'household', v.to_household::text, v_name, null, null);
    select name into v_name from public.households where id = v.from_household;
    perform public.write_activity(v.to_household, 'household_share.ended', 'household', v.from_household::text, v_name, null, null);
  end if;
end $$;

-- Households whose data this household may report on, with names (for the report picker).
create or replace function public.incoming_shares(p_household uuid)
returns table (share_id uuid, household_id uuid, name text, since timestamptz)
language sql stable security definer set search_path = '' as $$
  select s.id, s.from_household, h.name, s.accepted_at
  from public.household_shares s join public.households h on h.id = s.from_household and h.deleted_at is null
  where s.to_household = p_household and s.status = 'active'
    and public.has_role(p_household, array['owner','admin','viewer']::public.household_role[])
  order by h.name;
$$;
-- Both directions, with the other household's name, for the settings page.
create or replace function public.household_share_list(p_household uuid)
returns table (id uuid, direction text, other_household uuid, other_name text, invite_email text, status text, created_at timestamptz, accepted_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select s.id, 'out', s.to_household, h.name, s.invite_email::text, s.status, s.created_at, s.accepted_at
  from public.household_shares s left join public.households h on h.id = s.to_household
  where s.from_household = p_household and s.status in ('pending', 'active')
    and public.has_role(p_household, array['owner','admin']::public.household_role[])
  union all
  select s.id, 'in', s.from_household, h.name, s.invite_email::text, s.status, s.created_at, s.accepted_at
  from public.household_shares s join public.households h on h.id = s.from_household
  where s.to_household = p_household and s.status = 'active'
    and public.has_role(p_household, array['owner','admin','viewer']::public.household_role[]);
$$;

-- Statements the person may read through an active share: the giving household's live
-- statements, outside any locked folder.
create or replace function public.shared_statements()
returns setof uuid language sql stable security definer set search_path = '' as $$
  select st.id from public.household_shares sh
  join public.statements st on st.household_id = sh.from_household and st.deleted_at is null
  where sh.status = 'active'
    and sh.to_household in (select m.household_id from public.household_members m
                            where m.user_id = auth.uid() and m.role in ('owner', 'admin', 'viewer'))
    and not public.folder_is_locked(st.folder_id);
$$;

-- Names (people, accounts, categories, folders) for a household whose data is shared with you.
create or replace function public.shared_household_lookups(p_household uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.household_shares sh
                 where sh.from_household = p_household and sh.status = 'active'
                   and sh.to_household in (select m.household_id from public.household_members m
                                           where m.user_id = auth.uid() and m.role in ('owner', 'admin', 'viewer'))) then
    raise exception 'Household not shared with you' using errcode = '42501';
  end if;
  return public.report_lookups(p_household);
end $$;

-- Rows: your own readable statements, plus shared ones; a row moved into a folder that is locked
-- for you is hidden too.
drop policy if exists transactions_select on public.transactions;
create policy transactions_select on public.transactions for select to authenticated
  using ((statement_id in (select public.readable_statements()) or statement_id in (select public.shared_statements()))
         and not (folder_override and folder_id is not null and public.folder_locked_for_me(folder_id)));
drop policy if exists statements_select on public.statements;
create policy statements_select on public.statements for select to authenticated
  using (public.can_read_statement(id) or id in (select public.shared_statements()));
-- PDFs stay private to the household: the storage policy still uses can_read_statement.
-- The giving household's own categories, so its transfers are left out of totals the same way.
create or replace function public.shared_households()
returns setof uuid language sql stable security definer set search_path = '' as $$
  select sh.from_household from public.household_shares sh
  where sh.status = 'active'
    and sh.to_household in (select m.household_id from public.household_members m
                            where m.user_id = auth.uid() and m.role in ('owner', 'admin', 'viewer'));
$$;
drop policy if exists categories_select on public.categories;
create policy categories_select on public.categories for select to authenticated
  using (household_id is null or public.is_member(household_id) or household_id in (select public.shared_households()));

-- ===========================================================================
-- Function access (closed by default, as in the hardening migration)
-- ===========================================================================
revoke all on function
  public.folder_locked_for_me(uuid), public.folder_is_locked(uuid), public.lock_folder(uuid, text, text), public.unlock_folder(uuid, text),
  public.relock_folder(uuid), public.remove_folder_lock(uuid, text), public.my_email(), public.offer_household_share(uuid, text),
  public.my_share_offers(), public.accept_household_share(uuid, uuid), public.decline_household_share(uuid), public.end_household_share(uuid),
  public.incoming_shares(uuid), public.household_share_list(uuid), public.shared_statements(), public.shared_households(), public.shared_household_lookups(uuid)
from public, anon;
grant execute on function
  public.folder_locked_for_me(uuid), public.lock_folder(uuid, text, text), public.unlock_folder(uuid, text),
  public.relock_folder(uuid), public.remove_folder_lock(uuid, text), public.offer_household_share(uuid, text),
  public.my_share_offers(), public.accept_household_share(uuid, uuid), public.decline_household_share(uuid), public.end_household_share(uuid),
  public.incoming_shares(uuid), public.household_share_list(uuid), public.shared_household_lookups(uuid)
to authenticated;
-- used inside policies, which run as the signed-in person
grant execute on function public.shared_statements(), public.shared_households(), public.folder_is_locked(uuid), public.my_email() to authenticated;
