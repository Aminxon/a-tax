-- Viewers (e.g. an accountant) read everything in the household and change nothing.
-- Custom categories: owners and admins add, rename and archive them (the categories audit trigger logs each change).
-- Safe to run more than once.

-- What the signed-in person may do in a folder: 'write', 'read' or null.
-- Owners and admins: write everywhere. Members: write in folders they created; otherwise the
-- strongest grant on the folder or any folder above it. Viewers: read everywhere, write nowhere.
create or replace function public.folder_access(p_folder uuid)
returns text language plpgsql stable security definer set search_path = '' as $$
declare v_h uuid; v_role public.household_role; v_me uuid; v_best text;
begin
  select household_id into v_h from public.folders where id = p_folder and deleted_at is null;
  if v_h is null then return null; end if;
  v_role := public.role_in(v_h);
  if v_role is null then return null; end if;
  if v_role in ('owner', 'admin') then return 'write'; end if;
  if v_role = 'viewer' then return 'read'; end if;
  v_me := public.my_member_id(v_h);
  if v_role = 'member' and exists (select 1 from public.folder_chain(p_folder) c join public.folders f on f.id = c.id where f.created_by = auth.uid()) then
    return 'write';
  end if;
  select max(g.access) into v_best -- 'write' > 'read'
  from public.folder_chain(p_folder) c
  join public.folder_grants g on g.folder_id = c.id
  where g.member_id = v_me or g.role = v_role;
  if v_role = 'viewer' and v_best is not null then return 'read'; end if;
  return v_best;
end $$;

-- Statements: viewers read every statement in the household.
create or replace function public.can_read_statement(p_statement uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.statements s
    where s.id = p_statement and s.deleted_at is null
      and ( public.has_role(s.household_id, array['owner','admin','viewer']::public.household_role[])
         or (public.has_role(s.household_id, array['member']::public.household_role[])
             and (s.uploaded_by = auth.uid() or s.owner_member_id = public.my_member_id(s.household_id)))
         or (s.folder_id is not null and public.folder_access(s.folder_id) is not null) )
  );
$$;

-- Accounts: viewers see every account.
drop policy if exists accounts_select on public.accounts;
create policy accounts_select on public.accounts for select to authenticated
  using (public.has_role(household_id, array['owner','admin','viewer']::public.household_role[])
      or owner_member_id = public.my_member_id(household_id)
      or exists (select 1 from public.statements s where s.account_id = accounts.id and public.can_read_statement(s.id)));

-- Reports: viewers open every saved report (read-only) to view and export it.
drop policy if exists reports_select on public.reports;
create policy reports_select on public.reports for select to authenticated
  using (deleted_at is null and public.is_member(household_id) and (
           owner_user_id = auth.uid()
        or public.has_role(household_id, array['owner','admin','viewer']::public.household_role[])
        or (shared and public.report_creator_is_admin(household_id, owner_user_id))));

-- ---------------------------------------------------------------------------
-- Custom categories
-- ---------------------------------------------------------------------------
create or replace function public.create_category(p_household uuid, p_name text, p_kind public.category_kind, p_schedule_c_line text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_name text := trim(coalesce(p_name, ''));
begin
  if not public.has_role(p_household, array['owner','admin']::public.household_role[]) then
    raise exception 'Only owners and admins can add categories' using errcode = '42501';
  end if;
  if (select count(*) from public.categories where household_id = p_household) >= 200 then raise exception 'Too many categories' using errcode = '54000'; end if;
  if char_length(v_name) not between 1 and 60 then raise exception 'Give the category a name (up to 60 characters)' using errcode = '22023'; end if;
  if exists (select 1 from public.categories c where (c.household_id is null or c.household_id = p_household) and lower(c.name) = lower(v_name) and not c.archived) then
    raise exception 'There is already a category called %', v_name using errcode = '23505';
  end if;
  -- an archived one with the same name comes back instead of making a second
  update public.categories set archived = false, kind = p_kind, schedule_c_line = nullif(trim(p_schedule_c_line), '')
    where household_id = p_household and lower(name) = lower(v_name) returning id into v_id;
  if v_id is null then
    insert into public.categories (household_id, name, kind, schedule_c_line, sort)
    values (p_household, v_name, p_kind, nullif(trim(p_schedule_c_line), ''), 500) returning id into v_id;
  end if;
  return v_id;
end $$;

create or replace function public.update_category(p_id uuid, p_name text, p_kind public.category_kind, p_schedule_c_line text, p_archived boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare v_c public.categories; v_name text := trim(coalesce(p_name, ''));
begin
  select * into v_c from public.categories where id = p_id;
  if v_c.id is null or v_c.household_id is null then raise exception 'Built-in categories can’t be changed' using errcode = '42501'; end if;
  if not public.has_role(v_c.household_id, array['owner','admin']::public.household_role[]) then
    raise exception 'Only owners and admins can change categories' using errcode = '42501';
  end if;
  if char_length(v_name) not between 1 and 60 then raise exception 'Give the category a name (up to 60 characters)' using errcode = '22023'; end if;
  if exists (select 1 from public.categories c where c.id <> p_id and (c.household_id is null or c.household_id = v_c.household_id) and lower(c.name) = lower(v_name)) then
    raise exception 'There is already a category called %', v_name using errcode = '23505';
  end if;
  update public.categories set name = v_name, kind = p_kind, schedule_c_line = nullif(trim(p_schedule_c_line), ''), archived = coalesce(p_archived, false)
    where id = p_id;
end $$;

revoke all on function public.create_category(uuid, text, public.category_kind, text), public.update_category(uuid, text, public.category_kind, text, boolean) from public, anon;
grant execute on function public.create_category(uuid, text, public.category_kind, text), public.update_category(uuid, text, public.category_kind, text, boolean) to authenticated;

-- Activity entries for categories carry the category's name.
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
    when 'invites' then 'invite' when 'folders' then 'folder' else tg_table_name end;
  v_household := case when tg_table_name = 'households' then (v_row ->> 'id')::uuid
                      else (v_row ->> 'household_id')::uuid end;
  v_action := v_type || '.' || case tg_op when 'INSERT' then 'created' when 'UPDATE' then 'updated' else 'deleted' end;

  if tg_table_name = 'households' and tg_op = 'UPDATE' and d.o_after ? 'deleted_at' then
    v_action := case when v_new ->> 'deleted_at' is null then 'household.restored' else 'household.deleted' end;
  elsif tg_table_name = 'folders' and tg_op = 'UPDATE' then
    if d.o_after ? 'deleted_at' then v_action := case when v_new ->> 'deleted_at' is null then 'folder.restored' else 'folder.deleted' end;
    elsif d.o_after ? 'name' then v_action := 'folder.renamed';
    elsif d.o_after ? 'parent_id' then v_action := 'folder.moved'; end if;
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
    when 'folders' then v_row ->> 'name'
    when 'categories' then v_row ->> 'name'
    when 'household_members' then coalesce(v_row ->> 'display_name', public.actor_label((v_row ->> 'user_id')::uuid))
    else null end;

  perform public.write_activity(
    v_household, v_action, v_type, v_row ->> 'id', v_label,
    case when tg_op = 'INSERT' then null when tg_op = 'DELETE' then v_old - 'token_hash' else d.o_before end,
    case when tg_op = 'DELETE' then null when tg_op = 'INSERT' then v_new - 'token_hash' else d.o_after end);
  return null;
end $$;
