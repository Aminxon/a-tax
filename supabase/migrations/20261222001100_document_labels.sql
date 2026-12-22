-- Your own document types (e.g. "Business license", "K-1") and names, chosen when uploading or editing.
-- Safe to run more than once.
alter table public.documents add column if not exists type_label text check (char_length(type_label) <= 60);

-- begin_document gains p_type_label; the old version is removed so calls stay unambiguous
drop function if exists public.begin_document(uuid, text, bigint, text, text, text, int, uuid);
create or replace function public.begin_document(p_household uuid, p_name text, p_size bigint, p_mime text, p_sha256 text,
  p_doc_type text default 'other', p_tax_year int default null, p_folder uuid default null, p_type_label text default null)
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
  insert into public.documents (id, household_id, folder_id, file_name, storage_path, size_bytes, mime_type, sha256, doc_type, tax_year, uploaded_by, type_label)
  values (v_id, p_household, p_folder, left(v_name, 255), v_path, p_size, coalesce(nullif(p_mime, ''), 'application/octet-stream'), lower(p_sha256),
          coalesce(nullif(p_doc_type, ''), 'other'), p_tax_year, auth.uid(), nullif(left(trim(coalesce(p_type_label, '')), 60), ''));
  return query select v_id, v_path;
end $$;


create or replace function public.update_document(p_doc uuid, p_patch jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare v public.documents; k text; v_folder uuid; v_before jsonb; v_after jsonb;
begin
  select * into v from public.documents where id = p_doc and deleted_at is null and status = 'ready';
  if v.id is null or not public.can_edit_document(p_doc) then raise exception 'Document not found' using errcode = '42501'; end if;
  for k in select jsonb_object_keys(p_patch) loop
    if k not in ('file_name', 'doc_type', 'tax_year', 'notes', 'folder_id', 'type_label') then raise exception 'Can’t change %', k using errcode = '22023'; end if;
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
    folder_id = case when p_patch ? 'folder_id' then v_folder else folder_id end,
    type_label = case when p_patch ? 'type_label' then nullif(left(trim(coalesce(p_patch ->> 'type_label', '')), 60), '') else type_label end
  where id = p_doc;
  -- log only what actually changed
  select coalesce(jsonb_object_agg(b.key, b.value), '{}'::jsonb), coalesce(jsonb_object_agg(b.key, a.value), '{}'::jsonb) into v_before, v_after
  from jsonb_each(jsonb_build_object('file_name', v.file_name, 'doc_type', v.doc_type, 'tax_year', v.tax_year, 'notes', v.notes, 'folder_id', v.folder_id, 'type_label', v.type_label)) b
  join jsonb_each((select jsonb_build_object('file_name', d.file_name, 'doc_type', d.doc_type, 'tax_year', d.tax_year, 'notes', d.notes, 'folder_id', d.folder_id, 'type_label', d.type_label)
                   from public.documents d where d.id = p_doc)) a on a.key = b.key
  where a.value is distinct from b.value;
  if v_after <> '{}'::jsonb then
    perform public.write_activity(v.household_id, 'document.updated', 'document', p_doc::text, coalesce(p_patch ->> 'file_name', v.file_name), v_before, v_after);
  end if;
end $$;


-- custom types the household already uses, for the type menus
create or replace function public.document_type_labels(p_household uuid)
returns table (label text, uses bigint) language sql stable security definer set search_path = '' as $$
  select d.type_label, count(*) from public.documents d
  where d.household_id = p_household and d.type_label is not null and d.deleted_at is null and public.is_member(p_household)
  group by d.type_label order by count(*) desc, d.type_label limit 100;
$$;

revoke all on function public.begin_document(uuid, text, bigint, text, text, text, int, uuid, text), public.update_document(uuid, jsonb), public.document_type_labels(uuid) from public, anon;
grant execute on function public.begin_document(uuid, text, bigint, text, text, text, int, uuid, text), public.update_document(uuid, jsonb), public.document_type_labels(uuid) to authenticated;
