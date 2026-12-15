-- A Tax · Phase 4 · folder permissions, trash, saved views, grid queries
-- Folder grants give members and viewers access to statements outside their own, and are
-- inherited by subfolders. Deletes go to a 30-day trash. The grid asks the database for
-- totals and stats, so large households never load every row to get a number.

-- ---------------------------------------------------------------------------
-- Folder grants
-- ---------------------------------------------------------------------------
create table if not exists public.folder_grants (
  id            uuid primary key default gen_random_uuid(),
  household_id  uuid not null references public.households (id) on delete cascade,
  folder_id     uuid not null references public.folders (id) on delete cascade,
  member_id     uuid references public.household_members (id) on delete cascade,
  role          public.household_role check (role in ('member', 'viewer')),
  access        text not null check (access in ('read', 'write')),
  created_by    uuid references auth.users (id) on delete set null,
  created_at    timestamptz not null default now(),
  check ((member_id is null) <> (role is null))
);
create unique index if not exists folder_grants_member on public.folder_grants (folder_id, member_id) where member_id is not null;
create unique index if not exists folder_grants_role on public.folder_grants (folder_id, role) where role is not null;
create index if not exists folder_grants_household on public.folder_grants (household_id);

alter table public.folders add column if not exists trash_batch uuid;
alter table public.statements add column if not exists trash_batch uuid;
create index if not exists folders_parent_idx on public.folders (parent_id);
create index if not exists statements_folder_idx on public.statements (folder_id) where deleted_at is null;

-- The folder and every folder above it (live ones only).
create or replace function public.folder_chain(p_folder uuid)
returns table (id uuid, depth int) language sql stable security definer set search_path = '' as $$
  with recursive up as (
    select f.id, f.parent_id, 0 as depth from public.folders f where f.id = p_folder and f.deleted_at is null
    union all
    select f.id, f.parent_id, up.depth + 1 from public.folders f join up on f.id = up.parent_id
    where f.deleted_at is null and up.depth < 50
  )
  select up.id, up.depth from up;
$$;

-- What the signed-in person may do in a folder: 'write', 'read' or null.
-- Owners and admins: write everywhere. Members: write in folders they created; otherwise the
-- strongest grant on the folder or any folder above it. Viewers: read through grants only.
create or replace function public.folder_access(p_folder uuid)
returns text language plpgsql stable security definer set search_path = '' as $$
declare v_h uuid; v_role public.household_role; v_me uuid; v_best text;
begin
  select household_id into v_h from public.folders where id = p_folder and deleted_at is null;
  if v_h is null then return null; end if;
  v_role := public.role_in(v_h);
  if v_role is null then return null; end if;
  if v_role in ('owner', 'admin') then return 'write'; end if;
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

create or replace function public.can_read_folder(p_folder uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.folder_access(p_folder) is not null;
$$;
create or replace function public.can_write_folder(p_folder uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(public.folder_access(p_folder) = 'write', false);
$$;

-- Statements: own ones as before, plus anything in a folder granted to the person.
create or replace function public.can_read_statement(p_statement uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.statements s
    where s.id = p_statement and s.deleted_at is null
      and ( public.has_role(s.household_id, array['owner','admin']::public.household_role[])
         or (public.has_role(s.household_id, array['member']::public.household_role[])
             and (s.uploaded_by = auth.uid() or s.owner_member_id = public.my_member_id(s.household_id)))
         or (s.folder_id is not null and public.folder_access(s.folder_id) is not null) )
  );
$$;

-- Every statement the person can read, worked out once per query. The transactions policy
-- checks membership in this set instead of calling can_read_statement for each row, which
-- took 10 seconds at 120,000 rows and now takes a fraction of a second.
create or replace function public.readable_statements()
returns setof uuid language sql stable security definer set search_path = '' as $$
  select s.id from public.statements s
  where s.deleted_at is null
    and s.household_id in (select m.household_id from public.household_members m where m.user_id = auth.uid())
    and public.can_read_statement(s.id);
$$;
revoke all on function public.readable_statements() from public, anon;
grant execute on function public.readable_statements() to authenticated;

drop policy if exists transactions_select on public.transactions;
create policy transactions_select on public.transactions for select to authenticated
  using (statement_id in (select public.readable_statements()));

create or replace function public.can_edit_statement(p_statement uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.statements s
    where s.id = p_statement and s.deleted_at is null
      and ( public.has_role(s.household_id, array['owner','admin']::public.household_role[])
         or (public.has_role(s.household_id, array['member']::public.household_role[])
             and ( s.uploaded_by = auth.uid() or s.owner_member_id = public.my_member_id(s.household_id)
                or (s.folder_id is not null and coalesce(public.folder_access(s.folder_id) = 'write', false)))) )
  );
$$;

-- Folders: owners/admins see all; others see folders they can open, plus the folders above
-- them (names only), so the path makes sense.
create or replace function public.can_see_folder(p_folder uuid)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare v_h uuid;
begin
  select household_id into v_h from public.folders where id = p_folder and deleted_at is null;
  if v_h is null or not public.is_member(v_h) then return false; end if;
  if public.has_role(v_h, array['owner','admin']::public.household_role[]) or public.can_read_folder(p_folder) then return true; end if;
  -- an ancestor of a folder they can open
  return exists (
    with recursive down as (
      select f.id, 1 as depth from public.folders f where f.parent_id = p_folder and f.deleted_at is null
      union all
      select f.id, down.depth + 1 from public.folders f join down on f.parent_id = down.id where f.deleted_at is null and down.depth < 50
    ) select 1 from down where public.can_read_folder(down.id));
end $$;

drop policy if exists folders_select on public.folders;
create policy folders_select on public.folders for select to authenticated
  using (deleted_at is null and public.can_see_folder(id));

alter table public.folder_grants enable row level security;
alter table public.folder_grants force row level security;
drop policy if exists folder_grants_select on public.folder_grants;
create policy folder_grants_select on public.folder_grants for select to authenticated
  using (public.has_role(household_id, array['owner','admin']::public.household_role[])
         or public.can_write_folder(folder_id)
         or member_id = public.my_member_id(household_id));
revoke all on public.folder_grants from anon, authenticated;
grant select on public.folder_grants to authenticated;
grant select on public.folder_grants to service_role;

-- Activity: members and viewers also see entries about folders and statements they can open.
drop policy if exists activity_select_shared on public.activity_log;
create policy activity_select_shared on public.activity_log for select to authenticated
  using (public.is_member(household_id) and (
       (object_type = 'folder' and public.can_read_folder(object_id::uuid))
    or (object_type = 'statement' and public.can_read_statement(object_id::uuid))
    or (object_type = 'transaction' and exists (
          select 1 from public.transactions t where t.id::text = activity_log.object_id and public.can_read_statement(t.statement_id)))
  ));

-- Grants are logged like any other change.
create or replace function public.log_grant_change()
returns trigger language plpgsql security definer set search_path = '' as $$
declare r public.folder_grants := coalesce(new, old); v_folder text; v_who text;
begin
  select name into v_folder from public.folders where id = r.folder_id;
  v_who := coalesce((select coalesce(m.display_name, public.actor_label(m.user_id)) from public.household_members m where m.id = r.member_id),
                    'Every ' || r.role::text);
  perform public.write_activity(r.household_id,
    case tg_op when 'INSERT' then 'folder.shared' when 'UPDATE' then 'folder.share_changed' else 'folder.unshared' end,
    'folder', r.folder_id::text, v_folder,
    case when tg_op <> 'INSERT' then jsonb_build_object('who', v_who, 'access', old.access) end,
    case when tg_op <> 'DELETE' then jsonb_build_object('who', v_who, 'access', new.access) end);
  return null;
end $$;
drop trigger if exists folder_grants_log on public.folder_grants;
create trigger folder_grants_log after insert or update or delete on public.folder_grants
  for each row execute function public.log_grant_change();

-- ---------------------------------------------------------------------------
-- Folder actions
-- ---------------------------------------------------------------------------
create or replace function public.create_folder(p_household uuid, p_name text, p_parent uuid default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if not public.has_role(p_household, array['owner','admin','member']::public.household_role[]) then
    raise exception 'You can’t create folders in this household' using errcode = '42501';
  end if;
  if p_parent is not null then
    if not exists (select 1 from public.folders where id = p_parent and household_id = p_household and deleted_at is null) then
      raise exception 'Parent folder not found' using errcode = '22023';
    end if;
    if not public.can_write_folder(p_parent) then
      raise exception 'You can’t add folders inside this one' using errcode = '42501';
    end if;
  end if;
  begin
    insert into public.folders (household_id, parent_id, name, created_by) values (p_household, p_parent, trim(p_name), auth.uid()) returning id into v_id;
  exception when unique_violation then
    raise exception 'A folder with that name already exists here' using errcode = '23505';
  end;
  return v_id;
end $$;

create or replace function public.rename_folder(p_folder uuid, p_name text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.can_write_folder(p_folder) then raise exception 'Folder not found' using errcode = '42501'; end if;
  begin
    update public.folders set name = trim(p_name) where id = p_folder;
  exception when unique_violation then
    raise exception 'A folder with that name already exists here' using errcode = '23505';
  end;
end $$;

create or replace function public.move_folder(p_folder uuid, p_parent uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_f public.folders;
begin
  select * into v_f from public.folders where id = p_folder and deleted_at is null;
  if v_f.id is null or not public.can_write_folder(p_folder) then raise exception 'Folder not found' using errcode = '42501'; end if;
  if p_parent is not null then
    if not exists (select 1 from public.folders where id = p_parent and household_id = v_f.household_id and deleted_at is null) then
      raise exception 'Destination folder not found' using errcode = '22023';
    end if;
    if not public.can_write_folder(p_parent) then raise exception 'You can’t move folders into that one' using errcode = '42501'; end if;
    if exists (select 1 from public.folder_chain(p_parent) c where c.id = p_folder) then
      raise exception 'A folder can’t go inside itself' using errcode = '22023';
    end if;
  elsif not public.has_role(v_f.household_id, array['owner','admin','member']::public.household_role[]) then
    raise exception 'Folder not found' using errcode = '42501';
  end if;
  begin
    update public.folders set parent_id = p_parent where id = p_folder;
  exception when unique_violation then
    raise exception 'A folder with that name already exists there' using errcode = '23505';
  end;
end $$;

-- Copies a folder and its subfolders (names and sharing). Statements stay where they are:
-- one PDF lives in one folder, so a copy never duplicates financial rows.
create or replace function public.copy_folder(p_folder uuid, p_parent uuid, p_name text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_f public.folders; v_new uuid; v_map jsonb := '{}'::jsonb; r record; v_name text;
begin
  select * into v_f from public.folders where id = p_folder and deleted_at is null;
  if v_f.id is null or not public.can_read_folder(p_folder) then raise exception 'Folder not found' using errcode = '42501'; end if;
  v_name := coalesce(nullif(trim(p_name), ''), v_f.name || ' (copy)');
  v_new := public.create_folder(v_f.household_id, v_name, p_parent);
  v_map := jsonb_build_object(p_folder::text, v_new);
  for r in
    with recursive down as (
      select f.id, f.parent_id, f.name, 1 as depth from public.folders f where f.parent_id = p_folder and f.deleted_at is null
      union all
      select f.id, f.parent_id, f.name, down.depth + 1 from public.folders f join down on f.parent_id = down.id
      where f.deleted_at is null and down.depth < 50
    ) select * from down order by depth
  loop
    v_map := v_map || jsonb_build_object(r.id::text,
      public.create_folder(v_f.household_id, r.name, (v_map ->> r.parent_id::text)::uuid));
  end loop;
  if public.has_role(v_f.household_id, array['owner','admin']::public.household_role[]) then
    insert into public.folder_grants (household_id, folder_id, member_id, role, access, created_by)
    select g.household_id, (v_map ->> g.folder_id::text)::uuid, g.member_id, g.role, g.access, auth.uid()
    from public.folder_grants g where v_map ? g.folder_id::text;
  end if;
  return v_new;
end $$;

-- Sends a folder, its subfolders and every statement in them to the trash in one batch,
-- so restoring brings back exactly what was deleted together.
create or replace function public.delete_folder(p_folder uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_batch uuid := gen_random_uuid(); v_ids uuid[];
begin
  if not public.can_write_folder(p_folder) then raise exception 'Folder not found' using errcode = '42501'; end if;
  with recursive down as (
    select id from public.folders where id = p_folder and deleted_at is null
    union all
    select f.id from public.folders f join down on f.parent_id = down.id where f.deleted_at is null
  ) select array_agg(id) into v_ids from down;
  if exists (select 1 from public.statements s where s.folder_id = any (v_ids) and s.deleted_at is null and not public.can_edit_statement(s.id)) then
    raise exception 'This folder holds statements you can’t delete. Ask an owner or admin.' using errcode = '42501';
  end if;
  update public.statements set deleted_at = now(), trash_batch = v_batch where folder_id = any (v_ids) and deleted_at is null;
  update public.folders set deleted_at = now(), trash_batch = v_batch where id = any (v_ids);
  return v_batch;
end $$;

create or replace function public.delete_statement(p_statement uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.can_edit_statement(p_statement) then raise exception 'Statement not found' using errcode = '42501'; end if;
  update public.statements set deleted_at = now(), trash_batch = gen_random_uuid() where id = p_statement;
end $$;

-- Who may see and restore a trashed item: the person who deleted it, or an owner/admin.
create or replace function public.trash(p_household uuid)
returns table (kind text, id uuid, name text, batch uuid, deleted_at timestamptz, purge_at timestamptz, deleted_by text, items int)
language sql stable security definer set search_path = '' as $$
  with mine as (
    select a.object_id, a.actor_label from public.activity_log a
    where a.household_id = p_household and a.action in ('folder.deleted', 'statement.deleted')
      and a.created_at > now() - interval '31 days'
  )
  select 'folder', f.id, f.name, f.trash_batch, f.deleted_at, f.deleted_at + interval '30 days',
         (select m.actor_label from mine m where m.object_id = f.id::text limit 1),
         (select count(*)::int from public.statements s where s.trash_batch = f.trash_batch)
  from public.folders f
  where f.household_id = p_household and f.deleted_at is not null and f.trash_batch is not null
    -- only the top folder of each batch
    and not exists (select 1 from public.folders p where p.id = f.parent_id and p.trash_batch = f.trash_batch)
    and (public.has_role(p_household, array['owner','admin']::public.household_role[])
         or exists (select 1 from public.activity_log a where a.object_type = 'folder' and a.object_id = f.id::text
                      and a.action = 'folder.deleted' and a.actor_user_id = auth.uid()))
  union all
  select 'statement', s.id, s.file_name, s.trash_batch, s.deleted_at, s.deleted_at + interval '30 days',
         (select m.actor_label from mine m where m.object_id = s.id::text limit 1), s.txn_count
  from public.statements s
  where s.household_id = p_household and s.deleted_at is not null and s.trash_batch is not null
    and not exists (select 1 from public.folders f where f.trash_batch = s.trash_batch)
    and (public.has_role(p_household, array['owner','admin']::public.household_role[])
         or exists (select 1 from public.activity_log a where a.object_type = 'statement' and a.object_id = s.id::text
                      and a.action = 'statement.deleted' and a.actor_user_id = auth.uid()))
  order by 5 desc;
$$;

create or replace function public.restore_from_trash(p_household uuid, p_batch uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.trash(p_household) t where t.batch = p_batch) then
    raise exception 'Nothing to restore' using errcode = '42501';
  end if;
  begin
    update public.folders set deleted_at = null, trash_batch = null where household_id = p_household and trash_batch = p_batch;
    -- a parent deleted separately: put the restored folder at the top level
    update public.folders f set parent_id = null
    where f.household_id = p_household and f.deleted_at is null and f.parent_id is not null
      and exists (select 1 from public.folders p where p.id = f.parent_id and p.deleted_at is not null);
    update public.statements set deleted_at = null, trash_batch = null where household_id = p_household and trash_batch = p_batch;
    update public.statements s set folder_id = null
    where s.household_id = p_household and s.deleted_at is null and s.folder_id is not null
      and exists (select 1 from public.folders f where f.id = s.folder_id and f.deleted_at is not null);
  exception when unique_violation then
    raise exception 'Something with the same name or the same file is already there. Rename or remove it, then restore.' using errcode = '23505';
  end;
end $$;

-- Service role: permanently removes items trashed more than 30 days ago. Returns the storage
-- paths so the caller can remove the PDFs (Storage files can only be removed through its API).
drop function if exists public.purge_trash();
create or replace function public.purge_trash()
returns table (bucket text, storage_path text) language plpgsql security definer set search_path = '' as $$
begin
  return query
  with old_s as (
    select s.id, s.storage_path from public.statements s where s.deleted_at < now() - interval '30 days'
  ), receipts as (
    select t.receipt_path from public.transactions t join old_s on old_s.id = t.statement_id where t.receipt_path is not null
  ), gone as (
    delete from public.statements s using old_s where s.id = old_s.id returning s.storage_path
  )
  select 'statements'::text, g.storage_path from gone g
  union all select 'receipts'::text, r.receipt_path from receipts r;
  delete from public.folders where deleted_at < now() - interval '30 days';
end $$;
revoke all on function public.purge_trash() from public, anon, authenticated;
grant execute on function public.purge_trash() to service_role;
grant delete on public.folders to service_role;

-- Moves a statement to another person or folder. Needs edit rights on the statement and
-- write access to the destination folder.
create or replace function public.assign_statement(p_statement uuid, p_owner_member uuid, p_folder uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_s public.statements; v_role public.household_role;
begin
  select * into v_s from public.statements where id = p_statement and deleted_at is null;
  if v_s.id is null or not public.can_edit_statement(p_statement) then raise exception 'Statement not found' using errcode = '42501'; end if;
  v_role := public.role_in(v_s.household_id);
  if v_role = 'member' and p_owner_member <> v_s.owner_member_id and p_owner_member <> public.my_member_id(v_s.household_id) then
    raise exception 'Members can only assign statements to themselves' using errcode = '42501';
  end if;
  if not exists (select 1 from public.household_members where id = p_owner_member and household_id = v_s.household_id) then
    raise exception 'That person isn’t in this household' using errcode = '22023';
  end if;
  if p_folder is not null and p_folder is distinct from v_s.folder_id then
    if not exists (select 1 from public.folders where id = p_folder and household_id = v_s.household_id and deleted_at is null) then
      raise exception 'Folder not found' using errcode = '22023';
    end if;
    if not public.can_write_folder(p_folder) then raise exception 'You can’t put statements in that folder' using errcode = '42501'; end if;
  end if;
  update public.statements set owner_member_id = p_owner_member, folder_id = p_folder where id = p_statement;
end $$;

-- Sharing. Owners, admins and anyone with write access to the folder may share it; viewers only
-- ever get read access.
create or replace function public.share_folder(p_folder uuid, p_member uuid, p_role public.household_role, p_access text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_h uuid; v_target_role public.household_role;
begin
  select household_id into v_h from public.folders where id = p_folder and deleted_at is null;
  if v_h is null or not public.can_write_folder(p_folder) then raise exception 'Folder not found' using errcode = '42501'; end if;
  if (p_member is null) = (p_role is null) then raise exception 'Share with one person or one role' using errcode = '22023'; end if;
  if p_access not in ('read', 'write') then raise exception 'Access must be read or write' using errcode = '22023'; end if;
  if p_member is not null then
    select role into v_target_role from public.household_members where id = p_member and household_id = v_h;
    if v_target_role is null then raise exception 'That person isn’t in this household' using errcode = '22023'; end if;
    if v_target_role in ('owner', 'admin') then raise exception 'Owners and admins already see every folder' using errcode = '22023'; end if;
  else
    if p_role not in ('member', 'viewer') then raise exception 'Owners and admins already see every folder' using errcode = '22023'; end if;
    v_target_role := p_role;
  end if;
  if v_target_role = 'viewer' and p_access = 'write' then raise exception 'Viewers have read-only access' using errcode = '22023'; end if;
  if p_member is not null then
    insert into public.folder_grants (household_id, folder_id, member_id, access, created_by) values (v_h, p_folder, p_member, p_access, auth.uid())
    on conflict (folder_id, member_id) where member_id is not null do update set access = excluded.access;
  else
    insert into public.folder_grants (household_id, folder_id, role, access, created_by) values (v_h, p_folder, p_role, p_access, auth.uid())
    on conflict (folder_id, role) where role is not null do update set access = excluded.access;
  end if;
end $$;

create or replace function public.unshare_folder(p_grant uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_g public.folder_grants;
begin
  select * into v_g from public.folder_grants where id = p_grant;
  if v_g.id is null or not public.can_write_folder(v_g.folder_id) then raise exception 'Not found' using errcode = '42501'; end if;
  delete from public.folder_grants where id = p_grant;
end $$;

-- ---------------------------------------------------------------------------
-- Transactions: the extra fields people fill in
-- ---------------------------------------------------------------------------
alter table public.transactions add column if not exists tags           text[] not null default '{}';
alter table public.transactions add column if not exists tax_deductible boolean not null default false;
alter table public.transactions add column if not exists business_use   text check (business_use in ('business', 'personal'));
alter table public.transactions add column if not exists reimbursable   boolean not null default false;
alter table public.transactions add column if not exists receipt_path   text;
create index if not exists transactions_tags_idx on public.transactions using gin (tags);
create index if not exists transactions_category_idx on public.transactions (household_id, category_id) where deleted_at is null;
create schema if not exists extensions;
create extension if not exists pg_trgm with schema extensions;
create index if not exists transactions_search_idx on public.transactions
  using gin ((coalesce(merchant, '') || ' ' || description) extensions.gin_trgm_ops) where deleted_at is null;

create or replace function public.update_transaction(p_id uuid, p_patch jsonb)
returns public.transactions language plpgsql security definer set search_path = '' as $$
declare v_t public.transactions; k text; v_tags text[];
begin
  select * into v_t from public.transactions where id = p_id and deleted_at is null for update;
  if v_t.id is null or not public.can_edit_statement(v_t.statement_id) then raise exception 'Transaction not found' using errcode = '42501'; end if;
  for k in select jsonb_object_keys(p_patch) loop
    if k not in ('txn_date', 'amount_cents', 'type', 'description', 'merchant', 'notes', 'category_id', 'duplicate_of',
                 'tags', 'tax_deductible', 'business_use', 'reimbursable') then
      raise exception 'Can’t change %', k using errcode = '22023';
    end if;
  end loop;
  if p_patch ? 'amount_cents' and coalesce((p_patch ->> 'amount_cents')::bigint, 0) = 0 then
    raise exception 'Amount can’t be zero' using errcode = '22023';
  end if;
  if p_patch ? 'description' and char_length(trim(coalesce(p_patch ->> 'description', ''))) = 0 then
    raise exception 'Description can’t be empty' using errcode = '22023';
  end if;
  if p_patch ? 'category_id' and p_patch ->> 'category_id' is not null and not exists (
       select 1 from public.categories c where c.id = (p_patch ->> 'category_id')::uuid and (c.household_id is null or c.household_id = v_t.household_id)) then
    raise exception 'Category not found' using errcode = '22023';
  end if;
  if p_patch ? 'duplicate_of' and p_patch ->> 'duplicate_of' is not null then
    raise exception 'Only clearing a duplicate mark is allowed' using errcode = '22023';
  end if;
  if p_patch ? 'tags' then
    if jsonb_typeof(p_patch -> 'tags') <> 'array' then raise exception 'Tags must be a list' using errcode = '22023'; end if;
    select coalesce(array_agg(distinct t order by t), '{}') into v_tags
    from (select left(trim(x), 40) t from jsonb_array_elements_text(p_patch -> 'tags') x) s where t <> '';
    if cardinality(v_tags) > 20 then raise exception 'At most 20 tags' using errcode = '22023'; end if;
  end if;
  if p_patch ? 'business_use' and p_patch ->> 'business_use' is not null and p_patch ->> 'business_use' not in ('business', 'personal') then
    raise exception 'Business use must be business or personal' using errcode = '22023';
  end if;

  update public.transactions set
    original     = coalesce(original, case when p_patch ?| array['txn_date','amount_cents','type','description'] then
                     jsonb_build_object('txn_date', txn_date, 'amount_cents', amount_cents, 'type', type, 'description', description) end),
    txn_date     = coalesce((p_patch ->> 'txn_date')::date, txn_date),
    amount_cents = coalesce((p_patch ->> 'amount_cents')::bigint, amount_cents),
    type         = coalesce((p_patch ->> 'type')::public.txn_type, type),
    description  = coalesce(trim(p_patch ->> 'description'), description),
    merchant     = case when p_patch ? 'merchant' then nullif(trim(p_patch ->> 'merchant'), '') else merchant end,
    notes        = case when p_patch ? 'notes' then nullif(trim(p_patch ->> 'notes'), '') else notes end,
    category_id  = case when p_patch ? 'category_id' then (p_patch ->> 'category_id')::uuid else category_id end,
    category_source = case when p_patch ? 'category_id' then (case when p_patch ->> 'category_id' is null then 'none' else 'user' end)::public.category_source else category_source end,
    duplicate_of = case when p_patch ? 'duplicate_of' then null else duplicate_of end,
    tags         = case when p_patch ? 'tags' then v_tags else tags end,
    tax_deductible = coalesce((p_patch ->> 'tax_deductible')::boolean, tax_deductible),
    business_use = case when p_patch ? 'business_use' then p_patch ->> 'business_use' else business_use end,
    reimbursable = coalesce((p_patch ->> 'reimbursable')::boolean, reimbursable),
    edited_by = auth.uid(), edited_at = now()
  where id = p_id returning * into v_t;
  return v_t;
end $$;

-- Bulk edit: the same change on many rows, all or nothing. Only the fields that make sense in
-- bulk; amounts, dates and descriptions are edited one row at a time.
create or replace function public.bulk_update_transactions(p_ids uuid[], p_patch jsonb)
returns int language plpgsql security definer set search_path = '' as $$
declare k text; v_id uuid; n int := 0; v_tags text[];
begin
  if cardinality(p_ids) > 5000 then raise exception 'Edit at most 5,000 rows at a time' using errcode = '22023'; end if;
  for k in select jsonb_object_keys(p_patch) loop
    if k not in ('category_id', 'notes', 'tags', 'tax_deductible', 'business_use', 'reimbursable', 'merchant', 'add_tags', 'remove_tags') then
      raise exception 'Can’t bulk-change %', k using errcode = '22023';
    end if;
  end loop;
  foreach v_id in array p_ids loop
    if p_patch ?| array['add_tags', 'remove_tags'] then
      select coalesce(array_agg(x), '{}') into v_tags from (
        select unnest(tr.tags) x from public.transactions tr where tr.id = v_id
        union select jsonb_array_elements_text(coalesce(p_patch -> 'add_tags', '[]'::jsonb))
        except select jsonb_array_elements_text(coalesce(p_patch -> 'remove_tags', '[]'::jsonb))) q;
      perform public.update_transaction(v_id, (p_patch - 'add_tags' - 'remove_tags') || jsonb_build_object('tags', to_jsonb(v_tags)));
    else
      perform public.update_transaction(v_id, p_patch);
    end if;
    n := n + 1;
  end loop;
  return n;
end $$;

-- Log the new fields too.
create or replace function public.log_transaction_change()
returns trigger language plpgsql security definer set search_path = '' as $$
declare d record; v_action text; v_label text;
begin
  if auth.uid() is null then return null; end if; -- the worker's own writes
  v_label := coalesce(coalesce(new.merchant, old.merchant), left(coalesce(new.description, old.description), 60));
  if tg_op = 'INSERT' then
    perform public.write_activity(new.household_id, 'transaction.added', 'transaction', new.id::text, v_label, null,
      jsonb_build_object('date', new.txn_date, 'amount_cents', new.amount_cents, 'description', new.description));
    return null;
  end if;
  select * into d from public.jsonb_diff(
    jsonb_build_object('txn_date', old.txn_date, 'amount_cents', old.amount_cents, 'type', old.type, 'description', old.description, 'merchant', old.merchant,
      'category_id', old.category_id, 'notes', old.notes, 'deleted_at', old.deleted_at, 'duplicate_of', old.duplicate_of, 'tags', old.tags,
      'tax_deductible', old.tax_deductible, 'business_use', old.business_use, 'reimbursable', old.reimbursable, 'receipt_path', old.receipt_path),
    jsonb_build_object('txn_date', new.txn_date, 'amount_cents', new.amount_cents, 'type', new.type, 'description', new.description, 'merchant', new.merchant,
      'category_id', new.category_id, 'notes', new.notes, 'deleted_at', new.deleted_at, 'duplicate_of', new.duplicate_of, 'tags', new.tags,
      'tax_deductible', new.tax_deductible, 'business_use', new.business_use, 'reimbursable', new.reimbursable, 'receipt_path', new.receipt_path));
  if d.o_after = '{}'::jsonb then return null; end if;
  v_action := case
    when d.o_after ? 'deleted_at' then case when new.deleted_at is null then 'transaction.restored' else 'transaction.removed' end
    when d.o_after ? 'receipt_path' and (select count(*) from jsonb_object_keys(d.o_after)) = 1 then
      case when new.receipt_path is null then 'transaction.receipt_removed' else 'transaction.receipt_added' end
    when d.o_after ? 'category_id' and (select count(*) from jsonb_object_keys(d.o_after)) = 1 then 'transaction.categorized'
    else 'transaction.edited' end;
  perform public.write_activity(new.household_id, v_action, 'transaction', new.id::text, v_label, d.o_before, d.o_after);
  return null;
end $$;

-- ---------------------------------------------------------------------------
-- Receipts: private bucket, path {household}/{transaction}/{random}.{ext}
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('receipts', 'receipts', false, 10485760, array['application/pdf', 'image/jpeg', 'image/png', 'image/heic', 'image/webp'])
on conflict (id) do update set public = false, file_size_limit = 10485760,
  allowed_mime_types = array['application/pdf', 'image/jpeg', 'image/png', 'image/heic', 'image/webp'];

create or replace function public.receipt_txn(p_name text)
returns uuid language sql immutable set search_path = '' as $$
  select case when p_name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}\.(pdf|jpg|jpeg|png|heic|webp)$'
              then (split_part(p_name, '/', 2))::uuid end;
$$;
create or replace function public.can_edit_receipt(p_name text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.transactions t where t.id = public.receipt_txn(p_name)
                 and t.household_id::text = split_part(p_name, '/', 1) and t.deleted_at is null
                 and public.can_edit_statement(t.statement_id));
$$;
create or replace function public.can_read_receipt(p_name text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.transactions t where t.id = public.receipt_txn(p_name)
                 and t.household_id::text = split_part(p_name, '/', 1) and public.can_read_statement(t.statement_id));
$$;
drop policy if exists "receipts: upload" on storage.objects;
create policy "receipts: upload" on storage.objects for insert to authenticated
  with check (bucket_id = 'receipts' and public.can_edit_receipt(name));
drop policy if exists "receipts: read" on storage.objects;
create policy "receipts: read" on storage.objects for select to authenticated
  using (bucket_id = 'receipts' and public.can_read_receipt(name));

create or replace function public.set_receipt(p_txn uuid, p_path text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_t public.transactions;
begin
  select * into v_t from public.transactions where id = p_txn and deleted_at is null;
  if v_t.id is null or not public.can_edit_statement(v_t.statement_id) then raise exception 'Transaction not found' using errcode = '42501'; end if;
  if p_path is not null then
    if public.receipt_txn(p_path) is distinct from p_txn or split_part(p_path, '/', 1) <> v_t.household_id::text then
      raise exception 'That file doesn’t belong to this transaction' using errcode = '22023';
    end if;
    if not exists (select 1 from storage.objects o where o.bucket_id = 'receipts' and o.name = p_path) then
      raise exception 'Upload the receipt first' using errcode = '22023';
    end if;
  end if;
  update public.transactions set receipt_path = p_path, edited_by = auth.uid(), edited_at = now() where id = p_txn;
end $$;

-- ---------------------------------------------------------------------------
-- Saved views
-- ---------------------------------------------------------------------------
create table if not exists public.saved_views (
  id            uuid primary key default gen_random_uuid(),
  household_id  uuid not null references public.households (id) on delete cascade,
  user_id       uuid not null references auth.users (id) on delete cascade,
  entity        text not null default 'transactions' check (entity in ('transactions')),
  name          text not null check (char_length(trim(name)) between 1 and 60),
  layout        jsonb not null default '{}'::jsonb check (pg_column_size(layout) < 65536),
  shared        boolean not null default false,
  is_default    boolean not null default false,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create unique index if not exists saved_views_name on public.saved_views (household_id, user_id, entity, lower(name));
create unique index if not exists saved_views_one_default on public.saved_views (household_id, user_id, entity) where is_default;
-- someone may pick a view a family member shared as their own default
create table if not exists public.view_defaults (
  household_id  uuid not null references public.households (id) on delete cascade,
  user_id       uuid not null references auth.users (id) on delete cascade,
  entity        text not null default 'transactions',
  view_id       uuid not null references public.saved_views (id) on delete cascade,
  primary key (household_id, user_id, entity)
);
drop trigger if exists saved_views_touch on public.saved_views;
create trigger saved_views_touch before update on public.saved_views for each row execute function public.touch_updated_at();

alter table public.saved_views enable row level security;
alter table public.saved_views force row level security;
alter table public.view_defaults enable row level security;
alter table public.view_defaults force row level security;
drop policy if exists saved_views_select on public.saved_views;
create policy saved_views_select on public.saved_views for select to authenticated
  using (public.is_member(household_id) and (user_id = auth.uid() or shared));
drop policy if exists saved_views_insert on public.saved_views;
create policy saved_views_insert on public.saved_views for insert to authenticated
  with check (public.is_member(household_id) and user_id = auth.uid() and not is_default);
drop policy if exists saved_views_update on public.saved_views;
create policy saved_views_update on public.saved_views for update to authenticated
  using (user_id = auth.uid() and public.is_member(household_id))
  with check (user_id = auth.uid() and public.is_member(household_id));
drop policy if exists saved_views_delete on public.saved_views;
create policy saved_views_delete on public.saved_views for delete to authenticated
  using (user_id = auth.uid());
drop policy if exists view_defaults_select on public.view_defaults;
create policy view_defaults_select on public.view_defaults for select to authenticated using (user_id = auth.uid());
revoke all on public.saved_views, public.view_defaults from anon, authenticated;
grant select, delete on public.saved_views to authenticated;
grant insert (household_id, user_id, entity, name, layout, shared) on public.saved_views to authenticated;
grant update (name, layout, shared) on public.saved_views to authenticated;
grant select on public.view_defaults to authenticated;

-- Sets (or clears, with null) the person's default view. Any view they can see qualifies.
create or replace function public.set_default_view(p_household uuid, p_view uuid, p_entity text default 'transactions')
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_member(p_household) then raise exception 'Not found' using errcode = '42501'; end if;
  if p_view is null then
    delete from public.view_defaults where household_id = p_household and user_id = auth.uid() and entity = p_entity;
    return;
  end if;
  if not exists (select 1 from public.saved_views v where v.id = p_view and v.household_id = p_household and v.entity = p_entity
                 and (v.user_id = auth.uid() or v.shared)) then
    raise exception 'View not found' using errcode = '42501';
  end if;
  insert into public.view_defaults (household_id, user_id, entity, view_id) values (p_household, auth.uid(), p_entity, p_view)
  on conflict (household_id, user_id, entity) do update set view_id = excluded.view_id;
end $$;

create or replace function public.log_view_change()
returns trigger language plpgsql security definer set search_path = '' as $$
declare r public.saved_views := coalesce(new, old);
begin
  perform public.write_activity(r.household_id,
    'view.' || case tg_op when 'INSERT' then 'created' when 'DELETE' then 'deleted'
                 else case when old.shared is distinct from new.shared then case when new.shared then 'shared' else 'unshared' end else 'updated' end end,
    'view', r.id::text, r.name, null, null);
  return null;
end $$;
drop trigger if exists saved_views_log on public.saved_views;
create trigger saved_views_log after insert or update or delete on public.saved_views
  for each row execute function public.log_view_change();

-- ---------------------------------------------------------------------------
-- Grid: one row per transaction with the statement's folder and owner, under the reader's RLS
-- ---------------------------------------------------------------------------
create or replace view public.transaction_rows with (security_invoker = true) as
  select t.id, t.household_id, t.statement_id, t.account_id, t.seq, t.txn_date, t.posted_date, t.amount_cents, t.type,
         t.description_raw, t.description, t.merchant, t.check_number, t.source_page, t.confidence,
         t.category_id, t.category_source, t.notes, t.tags, t.tax_deductible, t.business_use, t.reimbursable, t.receipt_path,
         t.duplicate_of, t.manual, t.edited_at, t.created_at,
         s.folder_id, s.owner_member_id, s.uploaded_by, s.file_name as statement_name, s.status as statement_status,
         s.period_start as statement_period_start, s.period_end as statement_period_end
  from public.transactions t
  join public.statements s on s.id = t.statement_id
  where t.deleted_at is null and s.deleted_at is null;
revoke all on public.transaction_rows from anon, authenticated;
grant select on public.transaction_rows to authenticated;

-- Column name -> SQL expression, for the server-side grid. Only these can be filtered, sorted,
-- grouped or summarised, so the query text never comes from the browser.
create or replace function public.grid_column(p_col text)
returns text language sql immutable set search_path = '' as $$
  select case p_col
    when 'txn_date' then 'r.txn_date' when 'posted_date' then 'r.posted_date' when 'amount' then '(r.amount_cents / 100.0)'
    when 'amount_cents' then 'r.amount_cents' when 'type' then 'r.type::text' when 'description' then 'r.description'
    when 'description_raw' then 'r.description_raw' when 'merchant' then 'r.merchant' when 'check_number' then 'r.check_number'
    when 'category_id' then 'r.category_id::text' when 'account_id' then 'r.account_id::text' when 'folder_id' then 'r.folder_id::text'
    when 'owner_member_id' then 'r.owner_member_id::text' when 'uploaded_by' then 'r.uploaded_by::text'
    when 'statement_id' then 'r.statement_id::text' when 'statement_name' then 'r.statement_name' when 'notes' then 'r.notes'
    when 'tax_deductible' then 'r.tax_deductible' when 'business_use' then 'r.business_use' when 'reimbursable' then 'r.reimbursable'
    when 'confidence' then 'r.confidence' when 'source_page' then 'r.source_page' when 'tags' then 'r.tags'
    when 'month' then 'to_char(r.txn_date, ''YYYY-MM'')' when 'receipt' then '(r.receipt_path is not null)'
    when 'duplicate' then '(r.duplicate_of is not null)'
    when 'category_kind' then '(select c.kind::text from public.categories c where c.id = r.category_id)'
    else null end;
$$;

-- Builds the WHERE clause for a grid spec:
-- { "search": "text", "filters": [{ "col": "amount", "op": "lte", "value": -100 }, ...], "ids": [uuid...] }
create or replace function public.grid_where(p_household uuid, p_spec jsonb)
returns text language plpgsql immutable set search_path = '' as $$
declare f jsonb; v_col text; v_op text; v_parts text[] := array[format('r.household_id = %L', p_household)]; v_val jsonb;
begin
  if coalesce(trim(p_spec ->> 'search'), '') <> '' then
    v_parts := v_parts || format('(coalesce(r.merchant, '''') || '' '' || r.description || '' '' || coalesce(r.notes, '''') || '' '' || array_to_string(r.tags, '' '')) ilike %L',
      '%' || replace(replace(replace(trim(p_spec ->> 'search'), '\', '\\'), '%', '\%'), '_', '\_') || '%');
  end if;
  if jsonb_typeof(p_spec -> 'ids') = 'array' then
    v_parts := v_parts || format('r.id = any (%L::uuid[])', (select array_agg(x) from jsonb_array_elements_text(p_spec -> 'ids') x));
  end if;
  for f in select * from jsonb_array_elements(coalesce(p_spec -> 'filters', '[]'::jsonb)) loop
    v_col := public.grid_column(f ->> 'col');
    if v_col is null then raise exception 'Unknown column %', f ->> 'col' using errcode = '22023'; end if;
    v_op := f ->> 'op'; v_val := f -> 'value';
    v_parts := v_parts || case v_op
      when 'eq' then case when v_val = 'null'::jsonb then format('%s is null', v_col) else format('%s::text = %L', v_col, v_val #>> '{}') end
      when 'neq' then format('%s::text is distinct from %L', v_col, v_val #>> '{}')
      when 'in' then format('%s::text = any (%L::text[])', v_col, (select array_agg(x) from jsonb_array_elements_text(v_val) x))
      when 'not_in' then format('(%s is null or %s::text <> all (%L::text[]))', v_col, v_col, (select array_agg(x) from jsonb_array_elements_text(v_val) x))
      when 'contains' then format('%s::text ilike %L', v_col, '%' || replace(replace(v_val #>> '{}', '%', '\%'), '_', '\_') || '%')
      when 'has_tag' then format('r.tags @> array[%L]::text[]', v_val #>> '{}')
      when 'tags_any' then format('r.tags && %L::text[]', (select array_agg(x) from jsonb_array_elements_text(v_val) x))
      when 'gte' then format('%s >= %L', v_col, v_val #>> '{}')
      when 'lte' then format('%s <= %L', v_col, v_val #>> '{}')
      when 'is_null' then format('%s is null', v_col)
      when 'not_null' then format('%s is not null', v_col)
      else null end;
    if v_parts[array_length(v_parts, 1)] is null then raise exception 'Unknown filter %', v_op using errcode = '22023'; end if;
  end loop;
  return array_to_string(v_parts, ' and ');
end $$;

-- Count and amount total for a spec: tells the grid whether to load rows or page them.
create or replace function public.grid_count(p_household uuid, p_spec jsonb default '{}'::jsonb)
returns table (rows bigint, total_cents numeric) language plpgsql stable security invoker set search_path = '' as $$
begin
  return query execute format('select count(*), coalesce(sum(r.amount_cents), 0)::numeric from public.transaction_rows r where %s',
                              public.grid_where(p_household, p_spec));
end $$;

-- One page of rows, sorted on the server: { ...spec, "sort": [{ "col": "txn_date", "desc": true }] }
create or replace function public.grid_page(p_household uuid, p_spec jsonb, p_offset int, p_limit int)
returns setof public.transaction_rows language plpgsql stable security invoker set search_path = '' as $$
declare s jsonb; v_order text[] := '{}'; v_col text;
begin
  for s in select * from jsonb_array_elements(coalesce(p_spec -> 'sort', '[]'::jsonb)) loop
    v_col := public.grid_column(s ->> 'col');
    if v_col is null then raise exception 'Unknown column %', s ->> 'col' using errcode = '22023'; end if;
    v_order := v_order || (v_col || case when (s ->> 'desc')::boolean then ' desc nulls last' else ' asc nulls last' end);
  end loop;
  v_order := v_order || array['r.txn_date desc', 'r.statement_id', 'r.seq'];
  return query execute format('select r.* from public.transaction_rows r where %s order by %s offset %s limit %s',
    public.grid_where(p_household, p_spec), array_to_string(v_order, ', '), greatest(p_offset, 0), least(greatest(p_limit, 1), 1000));
end $$;

-- Groups for the server-side grid: key, row count and amount total per group.
create or replace function public.grid_groups(p_household uuid, p_spec jsonb, p_group text)
returns table (key text, rows bigint, total_cents numeric) language plpgsql stable security invoker set search_path = '' as $$
declare v_col text := public.grid_column(p_group);
begin
  if v_col is null or p_group not in ('category_id', 'merchant', 'month', 'owner_member_id', 'account_id', 'folder_id', 'type', 'business_use', 'tax_deductible', 'statement_id') then
    raise exception 'Can’t group by %', p_group using errcode = '22023';
  end if;
  return query execute format('select %s::text, count(*), coalesce(sum(r.amount_cents), 0)::numeric from public.transaction_rows r where %s group by 1 order by 1 nulls last',
                              v_col, public.grid_where(p_household, p_spec));
end $$;

-- Selection stats computed by the database, for "select all" on any number of rows.
-- Numbers: count, sum, average, min, max, distinct. Text and dates: count, distinct, earliest, latest.
create or replace function public.grid_stats(p_household uuid, p_spec jsonb, p_cols text[])
returns table (col text, count bigint, filled bigint, distinct_count bigint, sum numeric, avg numeric, min text, max text)
language plpgsql stable security invoker set search_path = '' as $$
declare c text; v_col text; v_where text := public.grid_where(p_household, p_spec);
begin
  foreach c in array p_cols loop
    -- money is summed in exact cents; the app formats it
    v_col := case when c = 'amount' then 'r.amount_cents' else public.grid_column(c) end;
    if v_col is null or c = 'tags' then raise exception 'Unknown column %', c using errcode = '22023'; end if;
    if c in ('amount', 'amount_cents', 'confidence', 'source_page') then
      return query execute format('select %L, count(*), count(%2$s), count(distinct %2$s), sum(%2$s)::numeric, round(avg(%2$s)::numeric, 4), min(%2$s)::text, max(%2$s)::text from public.transaction_rows r where %3$s', c, v_col, v_where);
    else
      return query execute format('select %L, count(*), count(%2$s), count(distinct %2$s), null::numeric, null::numeric, min(%2$s::text), max(%2$s::text) from public.transaction_rows r where %3$s', c, v_col, v_where);
    end if;
  end loop;
end $$;

grant execute on function public.grid_count(uuid, jsonb), public.grid_page(uuid, jsonb, int, int),
  public.grid_groups(uuid, jsonb, text), public.grid_stats(uuid, jsonb, text[]) to authenticated;
revoke all on function public.grid_where(uuid, jsonb), public.grid_column(text) from public, anon;
grant execute on function public.grid_where(uuid, jsonb), public.grid_column(text) to authenticated;

-- Which statements the person may edit, so the grid only offers editors where a save would work.
create or replace function public.editable_statements(p_household uuid)
returns setof uuid language sql stable security definer set search_path = '' as $$
  select s.id from public.statements s
  where s.household_id = p_household and s.deleted_at is null and public.can_edit_statement(s.id);
$$;

-- Nothing here is for signed-out visitors.
revoke all on function public.folder_chain(uuid), public.folder_access(uuid), public.can_read_folder(uuid), public.can_write_folder(uuid),
  public.can_see_folder(uuid), public.create_folder(uuid, text, uuid), public.rename_folder(uuid, text), public.move_folder(uuid, uuid),
  public.copy_folder(uuid, uuid, text), public.delete_folder(uuid), public.delete_statement(uuid), public.trash(uuid),
  public.restore_from_trash(uuid, uuid), public.assign_statement(uuid, uuid, uuid),
  public.share_folder(uuid, uuid, public.household_role, text), public.unshare_folder(uuid),
  public.update_transaction(uuid, jsonb), public.bulk_update_transactions(uuid[], jsonb), public.set_receipt(uuid, text),
  public.can_edit_receipt(text), public.can_read_receipt(text), public.set_default_view(uuid, uuid, text),
  public.grid_count(uuid, jsonb), public.grid_page(uuid, jsonb, int, int), public.grid_groups(uuid, jsonb, text),
  public.grid_stats(uuid, jsonb, text[]), public.log_grant_change(), public.log_view_change(), public.editable_statements(uuid) from public, anon;
grant execute on function public.folder_chain(uuid), public.folder_access(uuid), public.can_read_folder(uuid), public.can_write_folder(uuid),
  public.can_see_folder(uuid), public.create_folder(uuid, text, uuid), public.rename_folder(uuid, text), public.move_folder(uuid, uuid),
  public.copy_folder(uuid, uuid, text), public.delete_folder(uuid), public.delete_statement(uuid), public.trash(uuid),
  public.restore_from_trash(uuid, uuid), public.assign_statement(uuid, uuid, uuid),
  public.share_folder(uuid, uuid, public.household_role, text), public.unshare_folder(uuid),
  public.update_transaction(uuid, jsonb), public.bulk_update_transactions(uuid[], jsonb), public.set_receipt(uuid, text),
  public.can_edit_receipt(text), public.can_read_receipt(text), public.set_default_view(uuid, uuid, text),
  public.grid_count(uuid, jsonb), public.grid_page(uuid, jsonb, int, int), public.grid_groups(uuid, jsonb, text),
  public.grid_stats(uuid, jsonb, text[]), public.editable_statements(uuid) to authenticated;
-- the worker reads statements through these helpers' callers
grant execute on function public.folder_access(uuid), public.folder_chain(uuid), public.can_write_folder(uuid) to service_role;
