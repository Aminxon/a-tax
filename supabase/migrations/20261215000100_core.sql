-- A Tax · Phase 1 · core schema
-- Profiles, households, roles, invites and the append-only activity log.
-- Every table has Row Level Security on. Writes that need cross-row rules
-- (create household, invite, change role, transfer ownership) go through
-- SECURITY DEFINER functions that check the caller's role themselves.

create extension if not exists pgcrypto with schema extensions;
create extension if not exists citext with schema extensions;

-- ---------------------------------------------------------------------------
-- Types
-- ---------------------------------------------------------------------------
do $$ begin
  create type public.household_role as enum ('owner', 'admin', 'member', 'viewer');
exception when duplicate_object then null; end $$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table if not exists public.profiles (
  id            uuid primary key references auth.users (id) on delete cascade,
  email         extensions.citext,
  full_name     text check (char_length(full_name) <= 120),
  phone         text check (char_length(phone) <= 32),
  timezone      text not null default 'America/New_York',
  currency      char(3) not null default 'USD',
  onboarded_at  timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create table if not exists public.households (
  id                uuid primary key default gen_random_uuid(),
  name              text not null check (char_length(name) between 1 and 80),
  default_currency  char(3) not null default 'USD',
  created_by        uuid references auth.users (id) on delete set null,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  deleted_at        timestamptz
);

create table if not exists public.household_members (
  id            uuid primary key default gen_random_uuid(),
  household_id  uuid not null references public.households (id) on delete cascade,
  user_id       uuid not null references auth.users (id) on delete cascade,
  role          public.household_role not null,
  display_name  text check (char_length(display_name) <= 120),
  joined_at     timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (household_id, user_id)
);
-- exactly one owner per household
create unique index if not exists household_members_one_owner
  on public.household_members (household_id) where role = 'owner';
create index if not exists household_members_user_idx on public.household_members (user_id);

create table if not exists public.invites (
  id            uuid primary key default gen_random_uuid(),
  household_id  uuid not null references public.households (id) on delete cascade,
  email         extensions.citext not null,
  role          public.household_role not null check (role <> 'owner'),
  token_hash    text not null unique,
  expires_at    timestamptz not null default now() + interval '7 days',
  invited_by    uuid references auth.users (id) on delete set null,
  send_count    int not null default 1,
  last_sent_at  timestamptz not null default now(),
  accepted_at   timestamptz,
  accepted_by   uuid references auth.users (id) on delete set null,
  revoked_at    timestamptz,
  created_at    timestamptz not null default now()
);
create index if not exists invites_household_idx on public.invites (household_id, created_at desc);
-- one open invite per email per household
create unique index if not exists invites_open_unique
  on public.invites (household_id, email) where accepted_at is null and revoked_at is null;

create table if not exists public.activity_log (
  id             bigint generated always as identity primary key,
  household_id   uuid references public.households (id) on delete cascade,
  actor_user_id  uuid,
  actor_label    text,
  action         text not null,
  object_type    text not null,
  object_id      text,
  object_label   text,
  before         jsonb,
  after          jsonb,
  created_at     timestamptz not null default now()
);
create index if not exists activity_log_household_time_idx on public.activity_log (household_id, created_at desc);
create index if not exists activity_log_object_idx on public.activity_log (object_type, object_id);
create index if not exists activity_log_actor_idx on public.activity_log (household_id, actor_user_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Helper functions (used by policies; SECURITY DEFINER avoids policy recursion)
-- ---------------------------------------------------------------------------
create or replace function public.is_member(p_household uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.household_members m
    join public.households h on h.id = m.household_id
    where m.household_id = p_household and m.user_id = auth.uid() and h.deleted_at is null
  );
$$;

create or replace function public.role_in(p_household uuid)
returns public.household_role language sql stable security definer set search_path = '' as $$
  select m.role from public.household_members m
  join public.households h on h.id = m.household_id
  where m.household_id = p_household and m.user_id = auth.uid() and h.deleted_at is null;
$$;

create or replace function public.has_role(p_household uuid, p_roles public.household_role[])
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(public.role_in(p_household) = any (p_roles), false);
$$;

create or replace function public.is_aal2()
returns boolean language sql stable set search_path = '' as $$
  select coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2';
$$;

create or replace function public.shares_household(p_user uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.household_members a
    join public.household_members b on b.household_id = a.household_id
    join public.households h on h.id = a.household_id and h.deleted_at is null
    where a.user_id = auth.uid() and b.user_id = p_user
  );
$$;

create or replace function public.sha256_hex(p text)
returns text language sql immutable set search_path = '' as $$
  select encode(extensions.digest(p, 'sha256'), 'hex');
$$;

create or replace function public.touch_updated_at()
returns trigger language plpgsql set search_path = '' as $$
begin new.updated_at := now(); return new; end $$;

drop trigger if exists profiles_touch on public.profiles;
create trigger profiles_touch before update on public.profiles for each row execute function public.touch_updated_at();
drop trigger if exists households_touch on public.households;
create trigger households_touch before update on public.households for each row execute function public.touch_updated_at();
drop trigger if exists members_touch on public.household_members;
create trigger members_touch before update on public.household_members for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Activity log: written only by triggers, never edited
-- ---------------------------------------------------------------------------
create or replace function public.actor_label(p_user uuid)
returns text language sql stable security definer set search_path = '' as $$
  select coalesce(nullif(p.full_name, ''), p.email::text, 'System')
  from public.profiles p where p.id = p_user;
$$;

create or replace function public.write_activity(
  p_household uuid, p_action text, p_object_type text, p_object_id text,
  p_object_label text, p_before jsonb, p_after jsonb, p_actor uuid default auth.uid()
) returns void language plpgsql security definer set search_path = '' as $$
begin
  insert into public.activity_log (household_id, actor_user_id, actor_label, action, object_type,
                                   object_id, object_label, before, after)
  values (p_household, p_actor, coalesce(public.actor_label(p_actor), case when p_actor is null then 'System' end),
          p_action, p_object_type, p_object_id, p_object_label, p_before, p_after);
end $$;
revoke all on function public.write_activity(uuid, text, text, text, text, jsonb, jsonb, uuid) from public, anon, authenticated;

-- Returns only the keys whose values changed, minus secrets.
create or replace function public.jsonb_diff(p_old jsonb, p_new jsonb, out o_before jsonb, out o_after jsonb)
language plpgsql immutable set search_path = '' as $$
declare k text; hidden text[] := array['token_hash', 'updated_at', 'trash_batch'];
begin
  o_before := '{}'::jsonb; o_after := '{}'::jsonb;
  for k in select jsonb_object_keys(coalesce(p_new, '{}'::jsonb) || coalesce(p_old, '{}'::jsonb)) loop
    continue when k = any (hidden);
    if (p_old -> k) is distinct from (p_new -> k) then
      o_before := o_before || jsonb_build_object(k, p_old -> k);
      o_after  := o_after  || jsonb_build_object(k, p_new -> k);
    end if;
  end loop;
end $$;

create or replace function public.log_change()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_old jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  v_new jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  v_row jsonb := coalesce(v_new, v_old);
  v_type text; v_action text; v_household uuid; v_label text; d record;
begin
  select * into d from public.jsonb_diff(v_old, v_new);
  if tg_op = 'UPDATE' and d.o_after = '{}'::jsonb then return null; end if;

  v_type := case tg_table_name
    when 'households' then 'household' when 'household_members' then 'member'
    when 'invites' then 'invite' else tg_table_name end;
  v_household := case when tg_table_name = 'households' then (v_row ->> 'id')::uuid
                      else (v_row ->> 'household_id')::uuid end;
  v_action := v_type || '.' || case tg_op when 'INSERT' then 'created' when 'UPDATE' then 'updated' else 'deleted' end;

  if tg_table_name = 'households' and tg_op = 'UPDATE' and d.o_after ? 'deleted_at' then
    v_action := case when v_new ->> 'deleted_at' is null then 'household.restored' else 'household.deleted' end;
  elsif tg_table_name = 'household_members' then
    if tg_op = 'INSERT' then v_action := 'member.joined';
    elsif tg_op = 'DELETE' then v_action := 'member.removed';
    elsif d.o_after ? 'role' then v_action := 'member.role_changed'; end if;
  elsif tg_table_name = 'invites' and tg_op = 'UPDATE' then
    if d.o_after ? 'accepted_at' then v_action := 'invite.accepted';
    elsif d.o_after ? 'revoked_at' then v_action := 'invite.revoked';
    elsif d.o_after ? 'last_sent_at' then v_action := 'invite.resent'; end if;
  end if;

  v_label := case tg_table_name
    when 'households' then v_row ->> 'name'
    when 'invites' then v_row ->> 'email'
    when 'household_members' then coalesce(v_row ->> 'display_name', public.actor_label((v_row ->> 'user_id')::uuid))
    else null end;

  perform public.write_activity(
    v_household, v_action, v_type, v_row ->> 'id', v_label,
    case when tg_op = 'INSERT' then null when tg_op = 'DELETE' then v_old - 'token_hash' else d.o_before end,
    case when tg_op = 'DELETE' then null when tg_op = 'INSERT' then v_new - 'token_hash' else d.o_after end);
  return null;
end $$;

-- Profiles have no household: log the change once into each household the user is in.
create or replace function public.log_profile_change()
returns trigger language plpgsql security definer set search_path = '' as $$
declare d record; h uuid;
begin
  select * into d from public.jsonb_diff(to_jsonb(old), to_jsonb(new));
  if d.o_after = '{}'::jsonb then return null; end if;
  for h in select household_id from public.household_members where user_id = new.id loop
    perform public.write_activity(h, 'profile.updated', 'profile', new.id::text,
      coalesce(new.full_name, new.email::text), d.o_before, d.o_after);
  end loop;
  return null;
end $$;

drop trigger if exists households_log on public.households;
create trigger households_log after insert or update or delete on public.households
  for each row execute function public.log_change();
drop trigger if exists members_log on public.household_members;
create trigger members_log after insert or update or delete on public.household_members
  for each row execute function public.log_change();
drop trigger if exists invites_log on public.invites;
create trigger invites_log after insert or update or delete on public.invites
  for each row execute function public.log_change();
drop trigger if exists profiles_log on public.profiles;
create trigger profiles_log after update on public.profiles
  for each row execute function public.log_profile_change();

-- Block edits and deletes on the log for everyone, including table owners.
create or replace function public.activity_log_immutable()
returns trigger language plpgsql set search_path = '' as $$
begin
  raise exception 'activity_log is append-only' using errcode = 'insufficient_privilege';
end $$;
drop trigger if exists activity_log_no_update on public.activity_log;
create trigger activity_log_no_update before update or delete on public.activity_log
  for each row execute function public.activity_log_immutable();
drop trigger if exists activity_log_no_truncate on public.activity_log;
create trigger activity_log_no_truncate before truncate on public.activity_log
  for each statement execute function public.activity_log_immutable();

-- ---------------------------------------------------------------------------
-- Auth hooks: profile on sign-up, log entry on every sign-in
-- ---------------------------------------------------------------------------
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, email, full_name)
  values (new.id, new.email, nullif(new.raw_user_meta_data ->> 'full_name', ''))
  on conflict (id) do nothing;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.handle_user_sign_in()
returns trigger language plpgsql security definer set search_path = '' as $$
declare h uuid;
begin
  if new.last_sign_in_at is distinct from old.last_sign_in_at and new.last_sign_in_at is not null then
    for h in select m.household_id from public.household_members m where m.user_id = new.id loop
      perform public.write_activity(h, 'auth.login', 'user', new.id::text, new.email, null, null, new.id);
    end loop;
  end if;
  if new.email is distinct from old.email then
    update public.profiles set email = new.email where id = new.id;
  end if;
  return new;
end $$;
drop trigger if exists on_auth_user_signed_in on auth.users;
create trigger on_auth_user_signed_in after update on auth.users
  for each row execute function public.handle_user_sign_in();

-- ---------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------
alter table public.profiles          enable row level security;
alter table public.households        enable row level security;
alter table public.household_members enable row level security;
alter table public.invites           enable row level security;
alter table public.activity_log      enable row level security;

alter table public.profiles          force row level security;
alter table public.households        force row level security;
alter table public.household_members force row level security;
alter table public.invites           force row level security;
alter table public.activity_log      force row level security;

-- profiles: see yourself and people you share a household with; edit only yourself
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles for select to authenticated
  using (id = auth.uid() or public.shares_household(id));
drop policy if exists profiles_update on public.profiles;
create policy profiles_update on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

-- households: members read; owner/admin rename; creation and deletion via functions
drop policy if exists households_select on public.households;
create policy households_select on public.households for select to authenticated
  using (deleted_at is null and public.is_member(id));
drop policy if exists households_update on public.households;
create policy households_update on public.households for update to authenticated
  using (public.has_role(id, array['owner','admin']::public.household_role[]))
  with check (public.has_role(id, array['owner','admin']::public.household_role[]) and deleted_at is null);

-- household_members: members see each other; changes only via functions
drop policy if exists members_select on public.household_members;
create policy members_select on public.household_members for select to authenticated
  using (public.is_member(household_id));

-- invites: only owner/admin can see them; changes only via functions
drop policy if exists invites_select on public.invites;
create policy invites_select on public.invites for select to authenticated
  using (public.has_role(household_id, array['owner','admin']::public.household_role[]));

-- activity_log: owner/admin see the whole household; others see their own actions
-- and changes made to them. Later phases widen this to items shared with them.
drop policy if exists activity_select on public.activity_log;
create policy activity_select on public.activity_log for select to authenticated
  using (
    public.has_role(household_id, array['owner','admin']::public.household_role[])
    or (public.is_member(household_id) and (
          actor_user_id = auth.uid()
       or (object_type = 'user' and object_id = auth.uid()::text)
       or (object_type = 'profile' and object_id = auth.uid()::text)
       or (object_type = 'member' and object_id in (
             select m.id::text from public.household_members m where m.user_id = auth.uid()))
    ))
  );

-- Table privileges: read through RLS; no direct writes except what policies allow.
revoke all on public.profiles, public.households, public.household_members, public.invites, public.activity_log
  from anon, authenticated;
grant select, update (full_name, phone, timezone, currency, onboarded_at) on public.profiles to authenticated;
grant select, update (name, default_currency) on public.households to authenticated;
grant select on public.household_members, public.invites, public.activity_log to authenticated;
revoke insert, update, delete, truncate on public.activity_log from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Functions the app calls (RPC)
-- ---------------------------------------------------------------------------
create or replace function public.create_household(p_name text, p_currency text default 'USD')
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'Not signed in' using errcode = '28000'; end if;
  if (select count(*) from public.household_members where user_id = v_uid and role = 'owner') >= 5 then
    raise exception 'You already own 5 households' using errcode = 'P0001';
  end if;
  insert into public.households (name, default_currency, created_by)
  values (trim(p_name), upper(coalesce(p_currency, 'USD')), v_uid) returning id into v_id;
  insert into public.household_members (household_id, user_id, role, display_name)
  values (v_id, v_uid, 'owner', (select full_name from public.profiles where id = v_uid));
  return v_id;
end $$;

create or replace function public.create_invite(p_household uuid, p_email text, p_role public.household_role)
returns table (invite_id uuid, token text) language plpgsql security definer set search_path = '' as $$
declare v_token text := encode(extensions.gen_random_bytes(32), 'hex'); v_id uuid;
begin
  if not public.has_role(p_household, array['owner','admin']::public.household_role[]) then
    raise exception 'Only owners and admins can invite people' using errcode = '42501';
  end if;
  if p_role = 'owner' then raise exception 'Use transfer ownership instead' using errcode = '22023'; end if;
  if p_email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'That email address looks wrong' using errcode = '22023'; end if;
  if exists (select 1 from public.household_members m join public.profiles p on p.id = m.user_id
             where m.household_id = p_household and p.email = p_email::extensions.citext) then
    raise exception 'That person is already in this household' using errcode = '23505';
  end if;
  if (select count(*) from public.invites where invited_by = auth.uid() and created_at > now() - interval '1 hour') >= 20 then
    raise exception 'Too many invites in the last hour. Try again later.' using errcode = 'P0001';
  end if;
  insert into public.invites (household_id, email, role, token_hash, invited_by)
  values (p_household, lower(trim(p_email)), p_role, public.sha256_hex(v_token), auth.uid())
  returning id into v_id;
  return query select v_id, v_token;
end $$;

create or replace function public.resend_invite(p_invite uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare v_token text := encode(extensions.gen_random_bytes(32), 'hex'); v_inv public.invites;
begin
  select * into v_inv from public.invites where id = p_invite;
  if v_inv.id is null or not public.has_role(v_inv.household_id, array['owner','admin']::public.household_role[]) then
    raise exception 'Invite not found' using errcode = '42501';
  end if;
  if v_inv.accepted_at is not null or v_inv.revoked_at is not null then
    raise exception 'This invite is no longer open' using errcode = '22023';
  end if;
  if v_inv.last_sent_at > now() - interval '1 minute' then
    raise exception 'Wait a minute before resending' using errcode = 'P0001';
  end if;
  update public.invites set token_hash = public.sha256_hex(v_token), expires_at = now() + interval '7 days',
         last_sent_at = now(), send_count = send_count + 1
   where id = p_invite;
  return v_token;
end $$;

create or replace function public.revoke_invite(p_invite uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_inv public.invites;
begin
  select * into v_inv from public.invites where id = p_invite;
  if v_inv.id is null or not public.has_role(v_inv.household_id, array['owner','admin']::public.household_role[]) then
    raise exception 'Invite not found' using errcode = '42501';
  end if;
  update public.invites set revoked_at = now() where id = p_invite and accepted_at is null and revoked_at is null;
end $$;

-- What an invite link shows before the person signs in. Reveals nothing without the token.
create or replace function public.get_invite(p_token text)
returns table (household_name text, role public.household_role, email text, inviter text, status text, expires_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select h.name, i.role, i.email::text, public.actor_label(i.invited_by),
         case when i.revoked_at is not null then 'revoked'
              when i.accepted_at is not null then 'accepted'
              when i.expires_at < now() then 'expired' else 'open' end,
         i.expires_at
  from public.invites i join public.households h on h.id = i.household_id and h.deleted_at is null
  where i.token_hash = public.sha256_hex(p_token);
$$;

create or replace function public.accept_invite(p_token text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_inv public.invites; v_user auth.users;
begin
  select * into v_user from auth.users where id = auth.uid();
  if v_user.id is null then raise exception 'Sign in to accept this invite' using errcode = '28000'; end if;
  if v_user.email_confirmed_at is null then raise exception 'Verify your email first' using errcode = '28000'; end if;
  select * into v_inv from public.invites where token_hash = public.sha256_hex(p_token) for update;
  if v_inv.id is null then raise exception 'This invite link is not valid' using errcode = '22023'; end if;
  if v_inv.revoked_at is not null then raise exception 'This invite was cancelled' using errcode = '22023'; end if;
  if v_inv.accepted_at is not null then raise exception 'This invite was already used' using errcode = '22023'; end if;
  if v_inv.expires_at < now() then raise exception 'This invite has expired. Ask for a new one.' using errcode = '22023'; end if;
  if lower(v_user.email) <> lower(v_inv.email::text) then
    raise exception 'This invite was sent to a different email address' using errcode = '42501';
  end if;
  insert into public.household_members (household_id, user_id, role, display_name)
  values (v_inv.household_id, v_user.id, v_inv.role, (select full_name from public.profiles where id = v_user.id))
  on conflict (household_id, user_id) do nothing;
  update public.invites set accepted_at = now(), accepted_by = v_user.id where id = v_inv.id;
  return v_inv.household_id;
end $$;

create or replace function public.change_member_role(p_member uuid, p_role public.household_role)
returns void language plpgsql security definer set search_path = '' as $$
declare v_m public.household_members; v_my public.household_role;
begin
  select * into v_m from public.household_members where id = p_member;
  if v_m.id is null then raise exception 'Member not found' using errcode = '42501'; end if;
  v_my := public.role_in(v_m.household_id);
  if v_my is null or v_my not in ('owner', 'admin') then
    raise exception 'Only owners and admins can change roles' using errcode = '42501';
  end if;
  if p_role = 'owner' or v_m.role = 'owner' then
    raise exception 'Use transfer ownership to change the owner' using errcode = '42501';
  end if;
  if v_m.user_id = auth.uid() then raise exception 'You cannot change your own role' using errcode = '42501'; end if;
  if v_my = 'admin' and v_m.role = 'admin' then
    raise exception 'Admins cannot change another admin' using errcode = '42501';
  end if;
  update public.household_members set role = p_role where id = p_member;
end $$;

create or replace function public.remove_member(p_member uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_m public.household_members; v_my public.household_role;
begin
  select * into v_m from public.household_members where id = p_member;
  if v_m.id is null then raise exception 'Member not found' using errcode = '42501'; end if;
  v_my := public.role_in(v_m.household_id);
  if v_my is null then raise exception 'Member not found' using errcode = '42501'; end if;
  if v_m.role = 'owner' then raise exception 'The owner cannot be removed. Transfer ownership first.' using errcode = '42501'; end if;
  if v_m.user_id <> auth.uid() then
    if v_my not in ('owner', 'admin') then raise exception 'Only owners and admins can remove people' using errcode = '42501'; end if;
    if v_my = 'admin' and v_m.role = 'admin' then raise exception 'Admins cannot remove another admin' using errcode = '42501'; end if;
  end if;
  delete from public.household_members where id = p_member;
end $$;

create or replace function public.transfer_ownership(p_household uuid, p_new_owner_member uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_target public.household_members;
begin
  if not public.has_role(p_household, array['owner']::public.household_role[]) then
    raise exception 'Only the owner can transfer ownership' using errcode = '42501';
  end if;
  if not public.is_aal2() then raise exception 'Confirm with your authenticator app first' using errcode = '42501'; end if;
  select * into v_target from public.household_members where id = p_new_owner_member and household_id = p_household;
  if v_target.id is null then raise exception 'That person is not in this household' using errcode = '22023'; end if;
  if v_target.user_id = auth.uid() then raise exception 'You already own this household' using errcode = '22023'; end if;
  update public.household_members set role = 'admin' where household_id = p_household and user_id = auth.uid();
  update public.household_members set role = 'owner' where id = p_new_owner_member;
end $$;

create or replace function public.delete_household(p_household uuid, p_confirm_name text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.has_role(p_household, array['owner']::public.household_role[]) then
    raise exception 'Only the owner can delete the household' using errcode = '42501';
  end if;
  if not public.is_aal2() then raise exception 'Confirm with your authenticator app first' using errcode = '42501'; end if;
  if (select name from public.households where id = p_household) is distinct from p_confirm_name then
    raise exception 'Type the household name exactly to confirm' using errcode = '22023';
  end if;
  update public.households set deleted_at = now() where id = p_household;
end $$;

revoke all on function public.create_household(text, text), public.create_invite(uuid, text, public.household_role),
  public.resend_invite(uuid), public.revoke_invite(uuid), public.accept_invite(text),
  public.change_member_role(uuid, public.household_role), public.remove_member(uuid),
  public.transfer_ownership(uuid, uuid), public.delete_household(uuid, text), public.get_invite(text)
  from public, anon;
grant execute on function public.create_household(text, text), public.create_invite(uuid, text, public.household_role),
  public.resend_invite(uuid), public.revoke_invite(uuid), public.accept_invite(text),
  public.change_member_role(uuid, public.household_role), public.remove_member(uuid),
  public.transfer_ownership(uuid, uuid), public.delete_household(uuid, text)
  to authenticated;
grant execute on function public.get_invite(text) to anon, authenticated;

-- Live activity feed
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin
      alter publication supabase_realtime add table public.activity_log;
    exception when duplicate_object then null; end;
  end if;
end $$;
