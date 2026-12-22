-- A Documents library and a duplicate re-check (part 2 of 2; needs part 1 for folder passwords).
-- Safe to run more than once.

-- ===========================================================================
-- 1. Duplicate re-check
-- ===========================================================================
-- Looks at every row again. 'confirmed': marked, and its twin (same account, day, amount and
-- words on another statement) is still there. 'cleared_needed': marked, but no twin any more.
-- 'new': not marked, but an earlier twin exists on another statement. Logs a summary.
create or replace function public.duplicate_sweep(p_household uuid)
returns table (kind text, txn_id uuid, twin_id uuid, txn_date date, amount_cents bigint, description text,
               statement_name text, twin_statement_name text)
language plpgsql security definer set search_path = '' as $$
declare v_c int; v_x int; v_n int;
begin
  if not public.has_role(p_household, array['owner','admin']::public.household_role[]) then
    raise exception 'Only owners and admins can check for duplicates' using errcode = '42501';
  end if;
  create temporary table if not exists pg_temp.sweep (kind text, txn_id uuid, twin_id uuid) on commit drop;
  truncate pg_temp.sweep;
  insert into pg_temp.sweep
  select case when tw.id is null then 'cleared_needed' else 'confirmed' end, t.id, tw.id
  from public.transactions t
  join public.statements s on s.id = t.statement_id and s.deleted_at is null
  left join lateral (
    select o.id from public.transactions o join public.statements os on os.id = o.statement_id and os.deleted_at is null
    where o.household_id = t.household_id and o.fingerprint = t.fingerprint and o.statement_id <> t.statement_id
      and o.deleted_at is null and o.duplicate_of is null
    order by (o.id = t.duplicate_of) desc, o.created_at limit 1) tw on true
  where t.household_id = p_household and t.deleted_at is null and t.duplicate_of is not null;
  insert into pg_temp.sweep
  select 'new', t.id, tw.id
  from public.transactions t
  join public.statements s on s.id = t.statement_id and s.deleted_at is null
  join lateral (
    select o.id from public.transactions o join public.statements os on os.id = o.statement_id and os.deleted_at is null
    where o.household_id = t.household_id and o.fingerprint = t.fingerprint and o.statement_id <> t.statement_id
      and o.deleted_at is null and o.duplicate_of is null and (o.created_at, o.id) < (t.created_at, t.id)
    order by o.created_at limit 1) tw on true
  where t.household_id = p_household and t.deleted_at is null and t.duplicate_of is null;
  select count(*) filter (where w.kind = 'confirmed'), count(*) filter (where w.kind = 'cleared_needed'), count(*) filter (where w.kind = 'new')
    into v_c, v_x, v_n from pg_temp.sweep w;
  perform public.write_activity(p_household, 'duplicates.checked', 'household', p_household::text, null, null,
    jsonb_build_object('confirmed', v_c, 'no_longer_duplicates', v_x, 'new', v_n));
  return query
  select w.kind, w.txn_id, w.twin_id, t.txn_date, t.amount_cents, t.description, s.file_name, os.file_name
  from pg_temp.sweep w
  join public.transactions t on t.id = w.txn_id join public.statements s on s.id = t.statement_id
  left join public.transactions o on o.id = w.twin_id left join public.statements os on os.id = o.statement_id
  order by w.kind, t.txn_date desc;
end $$;

-- Removes the duplicate label from these rows (owners and admins).
create or replace function public.clear_duplicate_marks(p_household uuid, p_ids uuid[])
returns int language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  if not public.has_role(p_household, array['owner','admin']::public.household_role[]) then raise exception 'Only owners and admins can do this' using errcode = '42501'; end if;
  if cardinality(p_ids) > 5000 then raise exception 'At most 5,000 rows at a time' using errcode = '22023'; end if;
  update public.transactions set duplicate_of = null, edited_by = auth.uid(), edited_at = now()
  where household_id = p_household and id = any (p_ids) and duplicate_of is not null;
  get diagnostics n = row_count;
  return n;
end $$;

-- Marks these rows as duplicates of their earlier twin, when one still exists.
create or replace function public.mark_duplicates(p_household uuid, p_ids uuid[])
returns int language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  if not public.has_role(p_household, array['owner','admin']::public.household_role[]) then raise exception 'Only owners and admins can do this' using errcode = '42501'; end if;
  if cardinality(p_ids) > 5000 then raise exception 'At most 5,000 rows at a time' using errcode = '22023'; end if;
  update public.transactions t set duplicate_of = tw.twin, edited_by = auth.uid(), edited_at = now()
  from (
    select x.id, (select o.id from public.transactions o join public.statements os on os.id = o.statement_id and os.deleted_at is null
                  where o.household_id = x.household_id and o.fingerprint = x.fingerprint and o.statement_id <> x.statement_id
                    and o.deleted_at is null and o.duplicate_of is null and (o.created_at, o.id) < (x.created_at, x.id)
                  order by o.created_at limit 1) as twin
    from public.transactions x where x.household_id = p_household and x.id = any (p_ids)) tw
  where t.id = tw.id and tw.twin is not null and t.duplicate_of is null and t.deleted_at is null;
  get diagnostics n = row_count;
  return n;
end $$;

-- ===========================================================================
-- 2. Documents: any financial paper kept for the record (tax returns, W-2s, 1099s, letters...)
-- ===========================================================================
create table if not exists public.documents (
  id           uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  folder_id    uuid references public.folders (id) on delete set null,
  file_name    text not null check (char_length(file_name) between 1 and 255),
  storage_path text not null unique,
  size_bytes   bigint not null check (size_bytes > 0 and size_bytes <= 52428800),
  mime_type    text not null,
  sha256       text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  doc_type     text not null default 'other' check (doc_type in ('tax_return', 'w2', '1099', 'receipt', 'invoice', 'bank_letter', 'loan', 'insurance', 'property', 'payroll', 'other')),
  tax_year     int check (tax_year between 1990 and 2100),
  notes        text check (char_length(notes) <= 2000),
  status       text not null default 'uploading' check (status in ('uploading', 'ready')),
  uploaded_by  uuid references auth.users (id) on delete set null,
  created_at   timestamptz not null default now(),
  deleted_at   timestamptz
);
create index if not exists documents_household on public.documents (household_id, created_at desc) where deleted_at is null;
create index if not exists documents_sha on public.documents (household_id, sha256) where deleted_at is null;
alter table public.documents enable row level security;
alter table public.documents force row level security;
revoke all on public.documents from anon, authenticated;
grant select on public.documents to authenticated;
grant select on public.documents to service_role;

create or replace function public.can_read_document(p_doc uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.documents d
    where d.id = p_doc and (d.status = 'ready' or d.uploaded_by = auth.uid())
      and not public.folder_locked_for_me(d.folder_id)
      and ( public.has_role(d.household_id, array['owner','admin','viewer']::public.household_role[])
         or (public.has_role(d.household_id, array['member']::public.household_role[])
             and (d.uploaded_by = auth.uid() or (d.folder_id is not null and public.folder_access(d.folder_id) is not null))) )
  );
$$;
create or replace function public.can_edit_document(p_doc uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.documents d
    where d.id = p_doc and not public.folder_locked_for_me(d.folder_id)
      and ( public.has_role(d.household_id, array['owner','admin']::public.household_role[])
         or (public.has_role(d.household_id, array['member']::public.household_role[])
             and (d.uploaded_by = auth.uid() or (d.folder_id is not null and coalesce(public.folder_access(d.folder_id) = 'write', false)))) )
  );
$$;
drop policy if exists documents_select on public.documents;
create policy documents_select on public.documents for select to authenticated using (public.can_read_document(id));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('documents', 'documents', false, 52428800, array[
  'application/pdf', 'image/jpeg', 'image/png', 'image/heic', 'image/webp', 'text/csv', 'text/plain',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/msword'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "documents: upload to reserved path" on storage.objects;
create policy "documents: upload to reserved path" on storage.objects for insert to authenticated
  with check (bucket_id = 'documents' and exists (
    select 1 from public.documents d where d.storage_path = name and d.uploaded_by = auth.uid() and d.status = 'uploading' and d.deleted_at is null));
drop policy if exists "documents: read if allowed" on storage.objects;
create policy "documents: read if allowed" on storage.objects for select to authenticated
  using (bucket_id = 'documents' and exists (
    select 1 from public.documents d where d.storage_path = name and d.deleted_at is null and public.can_read_document(d.id)));

create or replace function public.begin_document(p_household uuid, p_name text, p_size bigint, p_mime text, p_sha256 text,
  p_doc_type text default 'other', p_tax_year int default null, p_folder uuid default null)
returns table (document_id uuid, storage_path text) language plpgsql security definer set search_path = '' as $$
declare v_id uuid := gen_random_uuid(); v_path text; v_dup text; v_name text := trim(coalesce(p_name, ''));
begin
  if not public.has_role(p_household, array['owner','admin','member']::public.household_role[]) then
    raise exception 'Viewers can’t upload' using errcode = '42501';
  end if;
  if p_folder is not null and not exists (select 1 from public.folders where id = p_folder and household_id = p_household and deleted_at is null) then
    raise exception 'Folder not found' using errcode = '22023';
  end if;
  if p_folder is not null and (not public.can_write_folder(p_folder) or public.folder_locked_for_me(p_folder)) then
    raise exception 'You can’t add files to that folder' using errcode = '42501';
  end if;
  if p_size is null or p_size <= 0 or p_size > 52428800 then raise exception 'Files can be up to 50 MB' using errcode = '22023'; end if;
  select d.file_name into v_dup from public.documents d
  where d.household_id = p_household and d.sha256 = lower(p_sha256) and d.deleted_at is null and d.status = 'ready' limit 1;
  if v_dup is not null then raise exception 'This file is already saved as “%”', v_dup using errcode = '23505'; end if;
  v_path := p_household || '/' || v_id || '/' || coalesce(nullif(regexp_replace(v_name, '[^A-Za-z0-9._ -]+', '_', 'g'), ''), 'file');
  insert into public.documents (id, household_id, folder_id, file_name, storage_path, size_bytes, mime_type, sha256, doc_type, tax_year, uploaded_by)
  values (v_id, p_household, p_folder, left(v_name, 255), v_path, p_size, coalesce(nullif(p_mime, ''), 'application/octet-stream'), lower(p_sha256),
          coalesce(nullif(p_doc_type, ''), 'other'), p_tax_year, auth.uid());
  return query select v_id, v_path;
end $$;

create or replace function public.finish_document(p_doc uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v public.documents;
begin
  select * into v from public.documents where id = p_doc and uploaded_by = auth.uid() and status = 'uploading' and deleted_at is null;
  if v.id is null then raise exception 'Upload not found' using errcode = '42501'; end if;
  if not exists (select 1 from storage.objects o where o.bucket_id = 'documents' and o.name = v.storage_path) then
    raise exception 'The file didn’t arrive. Try again.' using errcode = '22023';
  end if;
  update public.documents set status = 'ready' where id = p_doc;
  perform public.write_activity(v.household_id, 'document.uploaded', 'document', p_doc::text, v.file_name, null,
    jsonb_build_object('doc_type', v.doc_type, 'tax_year', v.tax_year));
end $$;

create or replace function public.update_document(p_doc uuid, p_patch jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare v public.documents; k text; v_folder uuid; v_before jsonb; v_after jsonb;
begin
  select * into v from public.documents where id = p_doc and deleted_at is null and status = 'ready';
  if v.id is null or not public.can_edit_document(p_doc) then raise exception 'Document not found' using errcode = '42501'; end if;
  for k in select jsonb_object_keys(p_patch) loop
    if k not in ('file_name', 'doc_type', 'tax_year', 'notes', 'folder_id') then raise exception 'Can’t change %', k using errcode = '22023'; end if;
  end loop;
  if p_patch ? 'folder_id' then
    v_folder := nullif(p_patch ->> 'folder_id', '')::uuid;
    if v_folder is not null and (not exists (select 1 from public.folders where id = v_folder and household_id = v.household_id and deleted_at is null)
                                 or not public.can_write_folder(v_folder) or public.folder_locked_for_me(v_folder)) then
      raise exception 'You can’t move files to that folder' using errcode = '42501';
    end if;
  end if;
  update public.documents set
    file_name = case when p_patch ? 'file_name' then left(trim(p_patch ->> 'file_name'), 255) else file_name end,
    doc_type = case when p_patch ? 'doc_type' then p_patch ->> 'doc_type' else doc_type end,
    tax_year = case when p_patch ? 'tax_year' then nullif(p_patch ->> 'tax_year', '')::int else tax_year end,
    notes = case when p_patch ? 'notes' then nullif(trim(p_patch ->> 'notes'), '') else notes end,
    folder_id = case when p_patch ? 'folder_id' then v_folder else folder_id end
  where id = p_doc;
  -- log only what actually changed
  select coalesce(jsonb_object_agg(b.key, b.value), '{}'::jsonb), coalesce(jsonb_object_agg(b.key, a.value), '{}'::jsonb) into v_before, v_after
  from jsonb_each(jsonb_build_object('file_name', v.file_name, 'doc_type', v.doc_type, 'tax_year', v.tax_year, 'notes', v.notes, 'folder_id', v.folder_id)) b
  join jsonb_each((select jsonb_build_object('file_name', d.file_name, 'doc_type', d.doc_type, 'tax_year', d.tax_year, 'notes', d.notes, 'folder_id', d.folder_id)
                   from public.documents d where d.id = p_doc)) a on a.key = b.key
  where a.value is distinct from b.value;
  if v_after <> '{}'::jsonb then
    perform public.write_activity(v.household_id, 'document.updated', 'document', p_doc::text, coalesce(p_patch ->> 'file_name', v.file_name), v_before, v_after);
  end if;
end $$;

-- Deleting keeps the file for 30 days (restore from Recently deleted), then the daily cleanup erases it.
create or replace function public.delete_document(p_doc uuid, p_restore boolean default false)
returns void language plpgsql security definer set search_path = '' as $$
declare v public.documents;
begin
  select * into v from public.documents where id = p_doc and status = 'ready';
  if v.id is null or not public.can_edit_document(p_doc) then raise exception 'Document not found' using errcode = '42501'; end if;
  update public.documents set deleted_at = case when p_restore then null else now() end where id = p_doc;
  perform public.write_activity(v.household_id, case when p_restore then 'document.restored' else 'document.deleted' end, 'document', p_doc::text, v.file_name, null, null);
end $$;
-- Deleted documents the person could edit (owners/admins: all of them), newest first.
create or replace function public.deleted_documents(p_household uuid)
returns setof public.documents language sql stable security definer set search_path = '' as $$
  select d.* from public.documents d
  where d.household_id = p_household and d.deleted_at is not null and d.deleted_at > now() - interval '30 days'
    and public.can_edit_document(d.id)
  order by d.deleted_at desc;
$$;

-- The daily cleanup also erases documents deleted over 30 days ago, and every file of a household
-- erased 30 days after deletion; unfinished uploads older than a day go too.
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
  ), old_d as (
    delete from public.documents d
    where d.deleted_at < now() - interval '30 days' or d.household_id in (select id from old_h)
       or (d.status = 'uploading' and d.created_at < now() - interval '1 day')
    returning d.storage_path
  ), gone as (
    delete from public.statements s using old_s where s.id = old_s.id returning s.storage_path
  )
  select 'statements'::text, g.storage_path from gone g
  union all select 'receipts'::text, r.receipt_path from receipts r
  union all select 'documents'::text, d.storage_path from old_d d;
  delete from public.reports where deleted_at < now() - interval '30 days';
  delete from public.folders where deleted_at < now() - interval '30 days';
  delete from public.households where deleted_at < now() - interval '30 days';
  delete from public.folder_unlock_attempts where at < now() - interval '1 day';
  delete from public.folder_unlocks where expires_at < now();
end $$;

-- Account deletion returns the household's documents too.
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
  where t.household_id in (select id from pg_temp.erase_h) and t.receipt_path is not null
  union all
  select 'documents'::text, d.storage_path from public.documents d where d.household_id in (select id from pg_temp.erase_h);

  delete from public.households where id in (select id from pg_temp.erase_h);
end $$;

-- ===========================================================================
-- Function access (closed by default, as in the hardening migration)
-- ===========================================================================
revoke all on function
  public.duplicate_sweep(uuid), public.clear_duplicate_marks(uuid, uuid[]), public.mark_duplicates(uuid, uuid[]),
  public.can_read_document(uuid), public.can_edit_document(uuid), public.begin_document(uuid, text, bigint, text, text, text, int, uuid),
  public.finish_document(uuid), public.update_document(uuid, jsonb), public.delete_document(uuid, boolean), public.deleted_documents(uuid),
  public.purge_trash(), public.delete_account_data(uuid)
from public, anon;
grant execute on function
  public.duplicate_sweep(uuid), public.clear_duplicate_marks(uuid, uuid[]), public.mark_duplicates(uuid, uuid[]),
  public.begin_document(uuid, text, bigint, text, text, text, int, uuid),
  public.finish_document(uuid), public.update_document(uuid, jsonb), public.delete_document(uuid, boolean), public.deleted_documents(uuid)
to authenticated;
-- used inside policies, which run as the signed-in person
grant execute on function public.can_read_document(uuid), public.can_edit_document(uuid) to authenticated;
revoke all on function public.purge_trash(), public.delete_account_data(uuid) from authenticated;
grant execute on function public.purge_trash(), public.delete_account_data(uuid) to service_role;
