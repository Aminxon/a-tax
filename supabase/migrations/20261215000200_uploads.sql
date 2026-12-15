-- A Tax · Phase 2 · storage, uploads, processing queue
-- PDFs go straight from the browser to a private bucket, using the person's own
-- session. Storage RLS only accepts a file at the exact path that begin_upload()
-- reserved for that person. Parsing runs later in a background worker that claims
-- jobs from parse_jobs.

do $$ begin
  create type public.statement_status as enum ('uploading', 'uploaded', 'parsing', 'needs_review', 'done', 'failed');
exception when duplicate_object then null; end $$;
do $$ begin
  create type public.job_state as enum ('queued', 'running', 'done', 'failed');
exception when duplicate_object then null; end $$;

-- ---------------------------------------------------------------------------
-- Folders (basic; permissions, trash and copy arrive in Phase 4)
-- ---------------------------------------------------------------------------
create table if not exists public.folders (
  id            uuid primary key default gen_random_uuid(),
  household_id  uuid not null references public.households (id) on delete cascade,
  parent_id     uuid references public.folders (id) on delete cascade,
  name          text not null check (char_length(trim(name)) between 1 and 80 and name !~ '[/\\]'),
  created_by    uuid references auth.users (id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  deleted_at    timestamptz
);
create unique index if not exists folders_unique_name
  on public.folders (household_id, coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name))
  where deleted_at is null;
create index if not exists folders_household_idx on public.folders (household_id);

-- ---------------------------------------------------------------------------
-- Statements, pages and the job queue
-- ---------------------------------------------------------------------------
create table if not exists public.statements (
  id               uuid primary key default gen_random_uuid(),
  household_id     uuid not null references public.households (id) on delete cascade,
  owner_member_id  uuid not null references public.household_members (id),
  uploaded_by      uuid not null references auth.users (id),
  folder_id        uuid references public.folders (id) on delete set null,
  file_name        text not null check (char_length(file_name) between 1 and 255),
  file_size        bigint not null check (file_size > 0 and file_size <= 52428800),
  file_sha256      text not null check (file_sha256 ~ '^[0-9a-f]{64}$'),
  storage_path     text not null unique,
  page_count       int,
  bank_hint        text,
  last4_hint       text check (last4_hint ~ '^\d{4}$'),
  status           public.statement_status not null default 'uploading',
  status_reason    text,
  uploaded_at      timestamptz,
  parsed_at        timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  deleted_at       timestamptz
);
create unique index if not exists statements_unique_file
  on public.statements (household_id, file_sha256) where deleted_at is null;
create index if not exists statements_household_idx on public.statements (household_id, created_at desc);
create index if not exists statements_owner_idx on public.statements (owner_member_id);
create index if not exists statements_hint_idx on public.statements (household_id, bank_hint, last4_hint) where deleted_at is null;

create table if not exists public.statement_pages (
  statement_id  uuid not null references public.statements (id) on delete cascade,
  page_no       int not null check (page_no >= 1),
  width         real,
  height        real,
  has_text      boolean not null,
  ocr_used      boolean not null default false,
  text          text not null default '',
  items         jsonb not null default '[]'::jsonb,
  primary key (statement_id, page_no)
);

create table if not exists public.parse_jobs (
  id            uuid primary key default gen_random_uuid(),
  statement_id  uuid not null references public.statements (id) on delete cascade,
  household_id  uuid not null references public.households (id) on delete cascade,
  state         public.job_state not null default 'queued',
  attempts      int not null default 0,
  max_attempts  int not null default 3,
  run_after     timestamptz not null default now(),
  locked_at     timestamptz,
  locked_by     text,
  last_error    text,
  created_at    timestamptz not null default now(),
  started_at    timestamptz,
  finished_at   timestamptz
);
create index if not exists parse_jobs_queue_idx on public.parse_jobs (run_after) where state = 'queued';
create unique index if not exists parse_jobs_one_open on public.parse_jobs (statement_id) where state in ('queued', 'running');

drop trigger if exists folders_touch on public.folders;
create trigger folders_touch before update on public.folders for each row execute function public.touch_updated_at();
drop trigger if exists statements_touch on public.statements;
create trigger statements_touch before update on public.statements for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
create or replace function public.my_member_id(p_household uuid)
returns uuid language sql stable security definer set search_path = '' as $$
  select id from public.household_members where household_id = p_household and user_id = auth.uid();
$$;

-- Who can see a statement. Phase 4 adds folder grants for members and viewers.
create or replace function public.can_read_statement(p_statement uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.statements s
    where s.id = p_statement and s.deleted_at is null
      and ( public.has_role(s.household_id, array['owner','admin']::public.household_role[])
         or (public.has_role(s.household_id, array['member']::public.household_role[])
             and (s.uploaded_by = auth.uid() or s.owner_member_id = public.my_member_id(s.household_id))) )
  );
$$;

-- ---------------------------------------------------------------------------
-- Activity log for folders and statements
-- ---------------------------------------------------------------------------
create or replace function public.log_statement_change()
returns trigger language plpgsql security definer set search_path = '' as $$
declare d record; v_action text;
begin
  if tg_op = 'INSERT' then return null; end if; -- logged when the upload finishes
  if tg_op = 'DELETE' then
    perform public.write_activity(old.household_id, 'statement.deleted', 'statement', old.id::text, old.file_name, null, null);
    return null;
  end if;
  select * into d from public.jsonb_diff(
    jsonb_build_object('status', old.status, 'status_reason', old.status_reason, 'owner_member_id', old.owner_member_id, 'folder_id', old.folder_id, 'file_name', old.file_name, 'deleted_at', old.deleted_at),
    jsonb_build_object('status', new.status, 'status_reason', new.status_reason, 'owner_member_id', new.owner_member_id, 'folder_id', new.folder_id, 'file_name', new.file_name, 'deleted_at', new.deleted_at));
  if d.o_after = '{}'::jsonb then return null; end if;
  v_action := case
    when d.o_after ? 'deleted_at' and new.deleted_at is not null then 'statement.deleted'
    when d.o_after ? 'deleted_at' then 'statement.restored'
    when d.o_after ? 'status' then 'statement.' || new.status::text
    else 'statement.updated' end;
  perform public.write_activity(new.household_id, v_action, 'statement', new.id::text, new.file_name, d.o_before, d.o_after);
  return null;
end $$;

drop trigger if exists statements_log on public.statements;
create trigger statements_log after update or delete on public.statements
  for each row execute function public.log_statement_change();
drop trigger if exists folders_log on public.folders;
create trigger folders_log after insert or update or delete on public.folders
  for each row execute function public.log_change();

-- log_change() names object types after tables; teach it the new ones.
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
    when 'household_members' then coalesce(v_row ->> 'display_name', public.actor_label((v_row ->> 'user_id')::uuid))
    else null end;

  perform public.write_activity(
    v_household, v_action, v_type, v_row ->> 'id', v_label,
    case when tg_op = 'INSERT' then null when tg_op = 'DELETE' then v_old - 'token_hash' else d.o_before end,
    case when tg_op = 'DELETE' then null when tg_op = 'INSERT' then v_new - 'token_hash' else d.o_after end);
  return null;
end $$;

-- ---------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------
alter table public.folders enable row level security;
alter table public.statements enable row level security;
alter table public.statement_pages enable row level security;
alter table public.parse_jobs enable row level security;
alter table public.folders force row level security;
alter table public.statements force row level security;
alter table public.statement_pages force row level security;
alter table public.parse_jobs force row level security;

drop policy if exists folders_select on public.folders;
create policy folders_select on public.folders for select to authenticated
  using (deleted_at is null and public.has_role(household_id, array['owner','admin','member']::public.household_role[]));

drop policy if exists statements_select on public.statements;
create policy statements_select on public.statements for select to authenticated
  using (public.can_read_statement(id));

drop policy if exists statement_pages_select on public.statement_pages;
create policy statement_pages_select on public.statement_pages for select to authenticated
  using (public.can_read_statement(statement_id));

drop policy if exists parse_jobs_select on public.parse_jobs;
create policy parse_jobs_select on public.parse_jobs for select to authenticated
  using (public.can_read_statement(statement_id));

revoke all on public.folders, public.statements, public.statement_pages, public.parse_jobs from anon, authenticated;
grant select on public.folders, public.statements, public.statement_pages, public.parse_jobs to authenticated;
-- the background worker uses the service role
grant select, insert, update, delete on public.statements, public.statement_pages, public.parse_jobs to service_role;
grant select on public.folders, public.household_members, public.households to service_role;

-- ---------------------------------------------------------------------------
-- Storage: private bucket, uploads only to reserved paths
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('statements', 'statements', false, 52428800, array['application/pdf'])
on conflict (id) do update set public = false, file_size_limit = 52428800, allowed_mime_types = array['application/pdf'];

create or replace function public.can_upload_object(p_name text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.statements s
    where s.storage_path = p_name and s.uploaded_by = auth.uid() and s.status = 'uploading'
      and s.deleted_at is null and public.is_member(s.household_id)
  );
$$;

create or replace function public.can_read_object(p_name text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.statements s where s.storage_path = p_name and public.can_read_statement(s.id));
$$;

drop policy if exists "statements: upload to reserved path" on storage.objects;
create policy "statements: upload to reserved path" on storage.objects for insert to authenticated
  with check (bucket_id = 'statements' and public.can_upload_object(name));
drop policy if exists "statements: resume own upload" on storage.objects;
create policy "statements: resume own upload" on storage.objects for update to authenticated
  using (bucket_id = 'statements' and public.can_upload_object(name))
  with check (bucket_id = 'statements' and public.can_upload_object(name));
drop policy if exists "statements: read if allowed" on storage.objects;
create policy "statements: read if allowed" on storage.objects for select to authenticated
  using (bucket_id = 'statements' and public.can_read_object(name));
-- no delete policy: originals are kept permanently

-- ---------------------------------------------------------------------------
-- Functions the app calls
-- ---------------------------------------------------------------------------
create or replace function public.create_folder(p_household uuid, p_name text, p_parent uuid default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if not public.has_role(p_household, array['owner','admin','member']::public.household_role[]) then
    raise exception 'You can’t create folders in this household' using errcode = '42501';
  end if;
  if p_parent is not null and not exists (select 1 from public.folders where id = p_parent and household_id = p_household and deleted_at is null) then
    raise exception 'Parent folder not found' using errcode = '22023';
  end if;
  begin
    insert into public.folders (household_id, parent_id, name, created_by) values (p_household, p_parent, trim(p_name), auth.uid()) returning id into v_id;
  exception when unique_violation then
    raise exception 'A folder with that name already exists here' using errcode = '23505';
  end;
  return v_id;
end $$;

-- Reserves a storage path for one PDF. Returns the existing statement instead when the
-- same file (same SHA-256) is already in the household, so nothing is stored twice.
create or replace function public.begin_upload(
  p_household uuid, p_owner_member uuid, p_folder uuid, p_file_name text, p_size bigint, p_sha256 text,
  p_bank_hint text default null, p_last4_hint text default null, p_page_count int default null
) returns table (statement_id uuid, storage_path text, duplicate boolean, duplicate_name text, duplicate_status public.statement_status)
language plpgsql security definer set search_path = '' as $$
declare v_role public.household_role := public.role_in(p_household); v_existing public.statements; v_id uuid := gen_random_uuid(); v_path text;
begin
  if v_role is null or v_role = 'viewer' then
    raise exception 'You can’t upload statements in this household' using errcode = '42501';
  end if;
  if not exists (select 1 from public.household_members where id = p_owner_member and household_id = p_household) then
    raise exception 'That person isn’t in this household' using errcode = '22023';
  end if;
  if v_role = 'member' and p_owner_member <> public.my_member_id(p_household) then
    raise exception 'Members can only upload their own statements' using errcode = '42501';
  end if;
  if p_folder is not null and not exists (select 1 from public.folders where id = p_folder and household_id = p_household and deleted_at is null) then
    raise exception 'Folder not found' using errcode = '22023';
  end if;
  -- folder permissions arrive in the Phase 4 migration (resolved when this runs, not when it's created)
  if p_folder is not null and not public.can_write_folder(p_folder) then
    raise exception 'You can’t upload into that folder' using errcode = '42501';
  end if;
  if lower(p_file_name) !~ '\.pdf$' then raise exception 'Only PDF files can be uploaded' using errcode = '22023'; end if;
  if p_size is null or p_size <= 0 then raise exception 'The file is empty' using errcode = '22023'; end if;
  if p_size > 52428800 then raise exception 'Files must be 50 MB or smaller' using errcode = '22023'; end if;
  if p_sha256 !~ '^[0-9a-f]{64}$' then raise exception 'Invalid file fingerprint' using errcode = '22023'; end if;
  if (select count(*) from public.statements where uploaded_by = auth.uid() and created_at > now() - interval '1 hour') >= 1000 then
    raise exception 'Upload limit reached (1,000 files per hour). Try again later.' using errcode = 'P0001';
  end if;

  select * into v_existing from public.statements s
   where s.household_id = p_household and s.file_sha256 = p_sha256 and s.deleted_at is null;
  if v_existing.id is not null then
    -- the same person resuming an unfinished upload gets the same path back
    if v_existing.status = 'uploading' and v_existing.uploaded_by = auth.uid() then
      return query select v_existing.id, v_existing.storage_path, false, null::text, null::public.statement_status;
    else
      return query select v_existing.id, null::text, true, v_existing.file_name, v_existing.status;
    end if;
    return;
  end if;

  v_path := p_household::text || '/' || v_id::text || '.pdf';
  insert into public.statements (id, household_id, owner_member_id, uploaded_by, folder_id, file_name, file_size, file_sha256,
                                 storage_path, bank_hint, last4_hint, page_count)
  values (v_id, p_household, p_owner_member, auth.uid(), p_folder, p_file_name, p_size, p_sha256, v_path,
          nullif(p_bank_hint, ''), case when p_last4_hint ~ '^\d{4}$' then p_last4_hint end, p_page_count);
  return query select v_id, v_path, false, null::text, null::public.statement_status;
end $$;

-- Called after the browser finishes uploading. Confirms the file really is in storage,
-- then queues it for parsing.
create or replace function public.finish_upload(p_statement uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_s public.statements; v_size bigint; v_job uuid;
begin
  select * into v_s from public.statements where id = p_statement for update;
  if v_s.id is null or v_s.uploaded_by <> auth.uid() then raise exception 'Upload not found' using errcode = '42501'; end if;
  if v_s.status <> 'uploading' then
    select id into v_job from public.parse_jobs where statement_id = p_statement order by created_at desc limit 1;
    return v_job;
  end if;
  select (o.metadata ->> 'size')::bigint into v_size from storage.objects o where o.bucket_id = 'statements' and o.name = v_s.storage_path;
  if not found then raise exception 'The file didn’t reach storage. Retry the upload.' using errcode = 'P0002'; end if;
  if v_size is not null and v_size <> v_s.file_size then
    raise exception 'The stored file is a different size than the one you picked. Retry the upload.' using errcode = 'P0001';
  end if;
  update public.statements set status = 'uploaded', uploaded_at = now() where id = p_statement;
  insert into public.parse_jobs (statement_id, household_id) values (p_statement, v_s.household_id) returning id into v_job;
  return v_job;
end $$;

-- Puts a failed or reviewed statement back in the queue.
create or replace function public.retry_statement(p_statement uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_s public.statements; v_job uuid;
begin
  select * into v_s from public.statements where id = p_statement;
  if v_s.id is null or not public.can_read_statement(p_statement)
     or not (public.has_role(v_s.household_id, array['owner','admin']::public.household_role[]) or v_s.uploaded_by = auth.uid()) then
    raise exception 'Statement not found' using errcode = '42501';
  end if;
  if v_s.status not in ('failed', 'needs_review') then raise exception 'Only failed or flagged statements can be retried' using errcode = '22023'; end if;
  update public.statements set status = 'uploaded', status_reason = null where id = p_statement;
  insert into public.parse_jobs (statement_id, household_id) values (p_statement, v_s.household_id) returning id into v_job;
  return v_job;
end $$;

-- Moves a statement to another person or folder (owners/admins, or the uploader for their own).
create or replace function public.assign_statement(p_statement uuid, p_owner_member uuid, p_folder uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_s public.statements; v_role public.household_role;
begin
  select * into v_s from public.statements where id = p_statement and deleted_at is null;
  if v_s.id is null or not public.can_read_statement(p_statement) then raise exception 'Statement not found' using errcode = '42501'; end if;
  v_role := public.role_in(v_s.household_id);
  if v_role = 'member' and p_owner_member <> public.my_member_id(v_s.household_id) then
    raise exception 'Members can only assign statements to themselves' using errcode = '42501';
  end if;
  if not exists (select 1 from public.household_members where id = p_owner_member and household_id = v_s.household_id) then
    raise exception 'That person isn’t in this household' using errcode = '22023';
  end if;
  if p_folder is not null and not exists (select 1 from public.folders where id = p_folder and household_id = v_s.household_id and deleted_at is null) then
    raise exception 'Folder not found' using errcode = '22023';
  end if;
  update public.statements set owner_member_id = p_owner_member, folder_id = p_folder where id = p_statement;
end $$;

-- Worker side (service role only) -------------------------------------------

-- Claims one job: a specific one if given, otherwise the oldest due job. SKIP LOCKED
-- means two workers never get the same job.
create or replace function public.claim_parse_job(p_worker text, p_job uuid default null)
returns setof public.parse_jobs language plpgsql security definer set search_path = '' as $$
begin
  return query
  with next as (
    select j.id from public.parse_jobs j
    where j.state = 'queued' and j.run_after <= now() and (p_job is null or j.id = p_job)
    order by j.run_after, j.created_at
    for update skip locked limit 1
  )
  update public.parse_jobs j set state = 'running', attempts = j.attempts + 1, locked_at = now(), locked_by = p_worker,
         started_at = coalesce(j.started_at, now())
  from next where j.id = next.id
  returning j.*;
end $$;

-- Finishes a job. On error, retries with backoff until max_attempts, then fails the statement
-- with a readable reason.
create or replace function public.finish_parse_job(p_job uuid, p_ok boolean, p_error text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v_j public.parse_jobs;
begin
  select * into v_j from public.parse_jobs where id = p_job for update;
  if v_j.id is null then return; end if;
  if p_ok then
    update public.parse_jobs set state = 'done', finished_at = now(), locked_at = null, last_error = null where id = p_job;
  elsif v_j.attempts < v_j.max_attempts then
    update public.parse_jobs set state = 'queued', locked_at = null, last_error = p_error,
           run_after = now() + (interval '1 minute' * power(2, v_j.attempts)) where id = p_job;
    update public.statements set status = 'uploaded', status_reason = 'Retrying: ' || left(coalesce(p_error, 'unknown error'), 300)
     where id = v_j.statement_id and status in ('uploaded', 'parsing');
  else
    update public.parse_jobs set state = 'failed', finished_at = now(), locked_at = null, last_error = p_error where id = p_job;
    update public.statements set status = 'failed', status_reason = left(coalesce(p_error, 'Processing failed'), 500)
     where id = v_j.statement_id;
  end if;
end $$;

-- Requeues jobs whose worker vanished, and fails uploads that never finished.
create or replace function public.sweep_jobs()
returns table (requeued int, abandoned int) language plpgsql security definer set search_path = '' as $$
declare r int; a int;
begin
  with stuck as (
    update public.parse_jobs set state = 'queued', locked_at = null, last_error = 'Worker stopped responding'
    where state = 'running' and locked_at < now() - interval '16 minutes' and attempts < max_attempts returning 1
  ) select count(*) into r from stuck;
  with dead as (
    update public.parse_jobs set state = 'failed', finished_at = now(), last_error = 'Worker stopped responding'
    where state = 'running' and locked_at < now() - interval '16 minutes' and attempts >= max_attempts returning statement_id
  ) update public.statements s set status = 'failed', status_reason = 'Processing timed out repeatedly. Try again, or contact support if it keeps happening.'
    from dead where s.id = dead.statement_id;
  with gone as (
    update public.statements set status = 'failed', status_reason = 'The upload never finished. Upload the file again.'
    where status = 'uploading' and created_at < now() - interval '24 hours' returning 1
  ) select count(*) into a from gone;
  return query select r, a;
end $$;

revoke all on function public.claim_parse_job(text, uuid), public.finish_parse_job(uuid, boolean, text), public.sweep_jobs()
  from public, anon, authenticated;
grant execute on function public.claim_parse_job(text, uuid), public.finish_parse_job(uuid, boolean, text), public.sweep_jobs()
  to service_role;

revoke all on function public.create_folder(uuid, text, uuid),
  public.begin_upload(uuid, uuid, uuid, text, bigint, text, text, text, int),
  public.finish_upload(uuid), public.retry_statement(uuid), public.assign_statement(uuid, uuid, uuid) from public, anon;
grant execute on function public.create_folder(uuid, text, uuid),
  public.begin_upload(uuid, uuid, uuid, text, bigint, text, text, text, int),
  public.finish_upload(uuid), public.retry_statement(uuid), public.assign_statement(uuid, uuid, uuid) to authenticated;

-- Live status on the processing queue
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin alter publication supabase_realtime add table public.statements; exception when duplicate_object then null; end;
  end if;
end $$;
