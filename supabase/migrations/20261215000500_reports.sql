-- Phase 5: saved reports, report runs, monthly email schedules, read-only share links.
-- Safe to re-run.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table if not exists public.reports (
  id             uuid primary key default gen_random_uuid(),
  household_id   uuid not null references public.households (id) on delete cascade,
  owner_user_id  uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name           text not null check (char_length(trim(name)) between 1 and 120),
  template       text not null default 'custom'
                 check (template in ('custom', 'monthly', 'category', 'tax', 'business', 'member', 'year_end')),
  definition     jsonb not null default '{}'::jsonb check (jsonb_typeof(definition) = 'object' and pg_column_size(definition) < 65536),
  folder_id      uuid references public.folders (id) on delete set null,
  shared         boolean not null default false,
  trash_batch    uuid,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  deleted_at     timestamptz
);
create unique index if not exists reports_name on public.reports (household_id, owner_user_id, lower(name)) where deleted_at is null;
create index if not exists reports_household on public.reports (household_id) where deleted_at is null;

create table if not exists public.report_runs (
  id            bigint generated always as identity primary key,
  household_id  uuid not null references public.households (id) on delete cascade,
  report_id     uuid references public.reports (id) on delete set null,
  report_name   text not null,
  format        text not null check (format in ('view', 'csv', 'xlsx', 'pdf', 'email', 'link')),
  row_count     int not null default 0 check (row_count >= 0),
  params        jsonb not null default '{}'::jsonb check (pg_column_size(params) < 16384),
  run_by        uuid references auth.users (id) on delete set null,
  created_at    timestamptz not null default now()
);
create index if not exists report_runs_household on public.report_runs (household_id, created_at desc);

create table if not exists public.report_schedules (
  id            uuid primary key default gen_random_uuid(),
  household_id  uuid not null references public.households (id) on delete cascade,
  report_id     uuid not null unique references public.reports (id) on delete cascade,
  day_of_month  int not null default 1 check (day_of_month between 1 and 28),
  recipients    text[] not null check (cardinality(recipients) between 1 and 10),
  formats       text[] not null default array['xlsx', 'pdf'] check (cardinality(formats) between 1 and 3 and formats <@ array['csv', 'xlsx', 'pdf']),
  active        boolean not null default true,
  next_run_at   timestamptz,
  last_run_at   timestamptz,
  last_status   text check (last_status in ('sent', 'failed')),
  last_error    text,
  created_by    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists report_schedules_due on public.report_schedules (next_run_at) where active;

create table if not exists public.share_links (
  id              uuid primary key default gen_random_uuid(),
  household_id    uuid not null references public.households (id) on delete cascade,
  report_id       uuid not null references public.reports (id) on delete cascade,
  token_hash      text not null unique,
  date_from       date,
  date_to         date,
  expires_at      timestamptz not null,
  revoked_at      timestamptz,
  created_by      uuid not null references auth.users (id) on delete cascade,
  created_at      timestamptz not null default now(),
  last_viewed_at  timestamptz,
  view_count      int not null default 0
);
create index if not exists share_links_report on public.share_links (report_id);

drop trigger if exists reports_touch on public.reports;
create trigger reports_touch before update on public.reports for each row execute function public.touch_updated_at();
drop trigger if exists report_schedules_touch on public.report_schedules;
create trigger report_schedules_touch before update on public.report_schedules for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Who can do what
-- ---------------------------------------------------------------------------
alter table public.reports enable row level security;
alter table public.report_runs enable row level security;
alter table public.report_schedules enable row level security;
alter table public.share_links enable row level security;
alter table public.reports force row level security;
alter table public.report_runs force row level security;
alter table public.report_schedules force row level security;
alter table public.share_links force row level security;

-- A report can be shared with the household only while its creator is an owner or admin: a shared
-- report shows everything its filters match, which only owners and admins can see anyway.
create or replace function public.report_creator_is_admin(p_household uuid, p_user uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.household_members m where m.household_id = p_household and m.user_id = p_user
                   and m.role in ('owner', 'admin'));
$$;

drop policy if exists reports_select on public.reports;
create policy reports_select on public.reports for select to authenticated
  using (deleted_at is null and public.is_member(household_id) and (
           owner_user_id = auth.uid()
        or public.has_role(household_id, array['owner','admin']::public.household_role[])
        or (shared and public.report_creator_is_admin(household_id, owner_user_id))));
drop policy if exists reports_insert on public.reports;
create policy reports_insert on public.reports for insert to authenticated
  with check (owner_user_id = auth.uid() and deleted_at is null
    and public.has_role(household_id, array['owner','admin','member']::public.household_role[])
    and (not shared or public.has_role(household_id, array['owner','admin']::public.household_role[]))
    and (folder_id is null or public.can_write_folder(folder_id)));
drop policy if exists reports_update on public.reports;
create policy reports_update on public.reports for update to authenticated
  using (deleted_at is null and (
           (owner_user_id = auth.uid() and public.has_role(household_id, array['owner','admin','member']::public.household_role[]))
        or public.has_role(household_id, array['owner','admin']::public.household_role[])))
  with check (deleted_at is null
    and (not shared or public.has_role(household_id, array['owner','admin']::public.household_role[]))
    and (folder_id is null or public.can_write_folder(folder_id)));

revoke all on public.reports, public.report_runs, public.report_schedules, public.share_links from anon, authenticated;
grant select on public.reports, public.report_runs, public.report_schedules, public.share_links to authenticated;
grant insert (household_id, name, template, definition, folder_id, shared) on public.reports to authenticated;
grant update (name, template, definition, folder_id, shared) on public.reports to authenticated;
grant insert (household_id, report_id, day_of_month, recipients, formats, active) on public.report_schedules to authenticated;
grant update (day_of_month, recipients, formats, active) on public.report_schedules to authenticated;
grant delete on public.report_schedules to authenticated;

drop policy if exists report_runs_select on public.report_runs;
create policy report_runs_select on public.report_runs for select to authenticated
  using (public.has_role(household_id, array['owner','admin']::public.household_role[])
      or (run_by = auth.uid() and public.is_member(household_id)));

-- Schedules email data outside the app, so only owners and admins manage them.
drop policy if exists report_schedules_all on public.report_schedules;
create policy report_schedules_all on public.report_schedules for all to authenticated
  using (public.has_role(household_id, array['owner','admin']::public.household_role[]))
  with check (public.has_role(household_id, array['owner','admin']::public.household_role[]));

drop policy if exists share_links_select on public.share_links;
create policy share_links_select on public.share_links for select to authenticated
  using (public.has_role(household_id, array['owner','admin']::public.household_role[]));

-- ---------------------------------------------------------------------------
-- Report filters -> grid spec. One compiler for every path (builder, shared report, link, email).
-- definition: { members:[id], accounts:[id], categories:[id], tags:[text], folders:[id], subfolders:bool,
--               flow:'all'|'expenses'|'income', includeTransfers:bool, taxDeductible:bool|null,
--               businessUse:'business'|'personal'|null, reimbursable:bool|null, ... display options }
-- Duplicates from overlapping statements are always left out of reports.
-- ---------------------------------------------------------------------------
create or replace function public.report_spec(p_household uuid, p_def jsonb, p_from date, p_to date)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  f jsonb := '[{"col":"duplicate","op":"eq","value":"false"}]'::jsonb;
  d jsonb := coalesce(p_def, '{}'::jsonb);
  v_folders jsonb;
begin
  if p_from is not null then f := f || jsonb_build_array(jsonb_build_object('col', 'txn_date', 'op', 'gte', 'value', p_from)); end if;
  if p_to is not null then f := f || jsonb_build_array(jsonb_build_object('col', 'txn_date', 'op', 'lte', 'value', p_to)); end if;
  if jsonb_typeof(d -> 'members') = 'array' and jsonb_array_length(d -> 'members') > 0 then
    f := f || jsonb_build_array(jsonb_build_object('col', 'owner_member_id', 'op', 'in', 'value', d -> 'members'));
  end if;
  if jsonb_typeof(d -> 'accounts') = 'array' and jsonb_array_length(d -> 'accounts') > 0 then
    f := f || jsonb_build_array(jsonb_build_object('col', 'account_id', 'op', 'in', 'value', d -> 'accounts'));
  end if;
  if jsonb_typeof(d -> 'categories') = 'array' and jsonb_array_length(d -> 'categories') > 0 then
    f := f || jsonb_build_array(jsonb_build_object('col', 'category_id', 'op', 'in', 'value', d -> 'categories'));
  end if;
  if jsonb_typeof(d -> 'tags') = 'array' and jsonb_array_length(d -> 'tags') > 0 then
    f := f || jsonb_build_array(jsonb_build_object('col', 'tags', 'op', 'tags_any', 'value', d -> 'tags'));
  end if;
  if jsonb_typeof(d -> 'folders') = 'array' and jsonb_array_length(d -> 'folders') > 0 then
    if coalesce((d ->> 'subfolders')::boolean, true) then
      with recursive down as (
        select fo.id from public.folders fo
        where fo.household_id = p_household and fo.deleted_at is null
          and fo.id::text in (select jsonb_array_elements_text(d -> 'folders'))
        union
        select c.id from public.folders c join down on c.parent_id = down.id where c.deleted_at is null
      ) select coalesce(jsonb_agg(id::text), '[]'::jsonb) into v_folders from down;
    else
      v_folders := d -> 'folders';
    end if;
    -- a folder that no longer exists matches nothing, never everything
    if jsonb_array_length(v_folders) = 0 then v_folders := '["00000000-0000-0000-0000-000000000000"]'::jsonb; end if;
    f := f || jsonb_build_array(jsonb_build_object('col', 'folder_id', 'op', 'in', 'value', v_folders));
  end if;
  case coalesce(d ->> 'flow', 'all')
    when 'expenses' then f := f || '[{"col":"amount_cents","op":"lte","value":-1}]'::jsonb;
    when 'income' then f := f || '[{"col":"amount_cents","op":"gte","value":1}]'::jsonb;
    when 'all' then null;
    else raise exception 'Unknown flow' using errcode = '22023';
  end case;
  if not coalesce((d ->> 'includeTransfers')::boolean, false) then
    f := f || '[{"col":"type","op":"neq","value":"transfer"},{"col":"category_kind","op":"not_in","value":["transfer"]}]'::jsonb;
  end if;
  if jsonb_typeof(d -> 'taxDeductible') = 'boolean' then
    f := f || jsonb_build_array(jsonb_build_object('col', 'tax_deductible', 'op', 'eq', 'value', (d ->> 'taxDeductible')));
  end if;
  if d ->> 'businessUse' in ('business', 'personal') then
    f := f || jsonb_build_array(jsonb_build_object('col', 'business_use', 'op', 'eq', 'value', d ->> 'businessUse'));
  end if;
  if jsonb_typeof(d -> 'reimbursable') = 'boolean' then
    f := f || jsonb_build_array(jsonb_build_object('col', 'reimbursable', 'op', 'eq', 'value', (d ->> 'reimbursable')));
  end if;
  return jsonb_build_object('filters', f, 'sort', '[{"col":"txn_date","desc":false}]'::jsonb);
end $$;

-- The report's rows for whoever is asking, under their own access (RLS).
create or replace function public.report_count(p_household uuid, p_def jsonb, p_from date, p_to date)
returns table (rows bigint, total_cents numeric) language sql stable security invoker set search_path = '' as $$
  select * from public.grid_count(p_household, public.report_spec(p_household, p_def, p_from, p_to));
$$;
create or replace function public.report_page(p_household uuid, p_def jsonb, p_from date, p_to date, p_offset int, p_limit int)
returns setof public.transaction_rows language sql stable security invoker set search_path = '' as $$
  select * from public.grid_page(p_household, public.report_spec(p_household, p_def, p_from, p_to), p_offset, p_limit);
$$;

-- A report shared by an owner or admin, run by someone else in the household. Only the dates can
-- change; the filters always come from the saved report.
create or replace function public.shared_report(p_report uuid)
returns public.reports language plpgsql stable security definer set search_path = '' as $$
declare v public.reports;
begin
  select * into v from public.reports where id = p_report and deleted_at is null;
  if v.id is null or not public.is_member(v.household_id)
     or not (v.shared and public.report_creator_is_admin(v.household_id, v.owner_user_id)) then
    raise exception 'Report not found' using errcode = '42501';
  end if;
  return v;
end $$;
create or replace function public.shared_report_count(p_report uuid, p_from date, p_to date)
returns table (rows bigint, total_cents numeric) language plpgsql stable security definer set search_path = '' as $$
declare v public.reports := public.shared_report(p_report);
begin
  return query select * from public.grid_count(v.household_id, public.report_spec(v.household_id, v.definition, p_from, p_to));
end $$;
create or replace function public.shared_report_page(p_report uuid, p_from date, p_to date, p_offset int, p_limit int)
returns setof public.transaction_rows language plpgsql stable security definer set search_path = '' as $$
declare v public.reports := public.shared_report(p_report);
begin
  return query select * from public.grid_page(v.household_id, public.report_spec(v.household_id, v.definition, p_from, p_to), p_offset, p_limit);
end $$;
-- Names for a shared report's people, accounts, categories and folders, which the reader may not
-- otherwise be able to see.
create or replace function public.shared_report_lookups(p_report uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v public.reports := public.shared_report(p_report);
begin
  return public.report_lookups(v.household_id);
end $$;

create or replace function public.report_lookups(p_household uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'household', (select h.name from public.households h where h.id = p_household),
    'members', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'name', coalesce(nullif(m.display_name, ''), p.full_name, split_part(p.email::text, '@', 1))))
                         from public.household_members m left join public.profiles p on p.id = m.user_id where m.household_id = p_household), '[]'::jsonb),
    'accounts', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'bank', a.bank, 'kind', a.kind, 'last4', a.last4, 'nickname', a.nickname))
                          from public.accounts a where a.household_id = p_household), '[]'::jsonb),
    'categories', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'kind', c.kind, 'schedule_c_line', c.schedule_c_line))
                            from public.categories c where c.household_id is null or c.household_id = p_household), '[]'::jsonb),
    'folders', coalesce((select jsonb_agg(jsonb_build_object('id', f.id, 'name', f.name, 'parent_id', f.parent_id))
                         from public.folders f where f.household_id = p_household and f.deleted_at is null), '[]'::jsonb));

$$;

-- ---------------------------------------------------------------------------
-- Runs and exports: one row each, which the activity log picks up
-- ---------------------------------------------------------------------------
create or replace function public.log_report_run(p_household uuid, p_report uuid, p_name text, p_format text, p_rows int, p_params jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_member(p_household) then raise exception 'Not a member of this household' using errcode = '42501'; end if;
  if p_format not in ('view', 'csv', 'xlsx', 'pdf') then raise exception 'Unknown format' using errcode = '22023'; end if;
  if p_report is not null and not exists (select 1 from public.reports r where r.id = p_report and r.household_id = p_household) then
    raise exception 'Report not found' using errcode = '22023';
  end if;
  insert into public.report_runs (household_id, report_id, report_name, format, row_count, params, run_by)
  values (p_household, p_report, left(coalesce(nullif(trim(p_name), ''), 'Untitled report'), 120), p_format, greatest(coalesce(p_rows, 0), 0),
          coalesce(p_params, '{}'::jsonb), auth.uid());
end $$;

create or replace function public.log_report_run_activity()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform public.write_activity(new.household_id,
    case new.format when 'view' then 'report.ran' when 'email' then 'report.emailed' when 'link' then 'report.link_viewed' else 'report.exported' end,
    'report', new.report_id::text, new.report_name, null,
    jsonb_build_object('format', new.format, 'rows', new.row_count) || (new.params - 'definition'), new.run_by);
  return null;
end $$;
drop trigger if exists report_runs_log on public.report_runs;
create trigger report_runs_log after insert on public.report_runs for each row execute function public.log_report_run_activity();

create or replace function public.log_report_change()
returns trigger language plpgsql security definer set search_path = '' as $$
declare r public.reports := coalesce(new, old); v_action text;
begin
  if tg_op = 'INSERT' then v_action := 'report.created';
  elsif tg_op = 'DELETE' then return null; -- only the 30-day purge hard-deletes, and it was logged when trashed
  elsif old.deleted_at is null and new.deleted_at is not null then v_action := 'report.deleted';
  elsif old.deleted_at is not null and new.deleted_at is null then v_action := 'report.restored';
  elsif old.shared is distinct from new.shared then v_action := case when new.shared then 'report.shared' else 'report.unshared' end;
  elsif old.name is distinct from new.name or old.definition is distinct from new.definition or old.folder_id is distinct from new.folder_id
     or old.template is distinct from new.template then v_action := 'report.updated';
  else return null;
  end if;
  perform public.write_activity(r.household_id, v_action, 'report', r.id::text, r.name,
    case when tg_op = 'UPDATE' and old.name is distinct from new.name then jsonb_build_object('name', old.name) end,
    case when tg_op = 'UPDATE' and old.name is distinct from new.name then jsonb_build_object('name', new.name) end);
  return null;
end $$;
drop trigger if exists reports_log on public.reports;
create trigger reports_log after insert or update or delete on public.reports for each row execute function public.log_report_change();

-- ---------------------------------------------------------------------------
-- Monthly email schedules
-- ---------------------------------------------------------------------------
-- Next send time: the chosen day of the month at 13:00 UTC (8 AM Eastern in winter), after p_after.
create or replace function public.next_report_run(p_day int, p_after timestamptz)
returns timestamptz language sql immutable set search_path = '' as $$
  select case when t > p_after then t else t + interval '1 month' end
  from (select (date_trunc('month', p_after at time zone 'UTC') + make_interval(days => p_day - 1, hours => 13)) at time zone 'UTC' as t) x;
$$;

create or replace function public.prepare_schedule()
returns trigger language plpgsql security definer set search_path = '' as $$
declare e text;
begin
  if not exists (select 1 from public.reports r where r.id = new.report_id and r.household_id = new.household_id and r.deleted_at is null) then
    raise exception 'Report not found' using errcode = '22023';
  end if;
  new.recipients := (select array_agg(distinct lower(trim(x))) from unnest(new.recipients) x where trim(x) <> '');
  if new.recipients is null or cardinality(new.recipients) > 10 then raise exception 'Add 1 to 10 email addresses' using errcode = '22023'; end if;
  foreach e in array new.recipients loop
    if e !~ '^[^@\s<>,;]+@[^@\s<>,;]+\.[a-z]{2,}$' or char_length(e) > 254 then
      raise exception '"%" isn’t a valid email address', e using errcode = '22023';
    end if;
  end loop;
  if tg_op = 'INSERT' or new.day_of_month is distinct from old.day_of_month or (new.active and not old.active) then
    new.next_run_at := public.next_report_run(new.day_of_month, now());
  end if;
  return new;
end $$;
drop trigger if exists report_schedules_prepare on public.report_schedules;
create trigger report_schedules_prepare before insert or update on public.report_schedules for each row execute function public.prepare_schedule();

create or replace function public.log_schedule_change()
returns trigger language plpgsql security definer set search_path = '' as $$
declare s public.report_schedules := coalesce(new, old); v_name text;
begin
  if tg_op = 'UPDATE' and old.day_of_month = new.day_of_month and old.recipients = new.recipients
     and old.formats = new.formats and old.active = new.active then return null; end if; -- send bookkeeping only
  select name into v_name from public.reports where id = s.report_id;
  perform public.write_activity(s.household_id,
    'report.' || case tg_op when 'INSERT' then 'scheduled' when 'DELETE' then 'unscheduled' else 'schedule_changed' end,
    'report', s.report_id::text, v_name,
    case when tg_op <> 'INSERT' then jsonb_build_object('day_of_month', old.day_of_month, 'recipients', old.recipients, 'active', old.active) end,
    case when tg_op <> 'DELETE' then jsonb_build_object('day_of_month', new.day_of_month, 'recipients', new.recipients, 'active', new.active) end);
  return null;
end $$;
drop trigger if exists report_schedules_log on public.report_schedules;
create trigger report_schedules_log after insert or update or delete on public.report_schedules for each row execute function public.log_schedule_change();

-- Service role: takes the schedules that are due and moves them to next month, so a send is
-- never repeated even if two sweeps overlap.
create or replace function public.claim_due_schedules(p_limit int default 20)
returns setof public.report_schedules language sql security definer set search_path = '' as $$
  update public.report_schedules s set next_run_at = public.next_report_run(s.day_of_month, now()), last_run_at = now()
  where s.id in (
    select x.id from public.report_schedules x join public.reports r on r.id = x.report_id
    where x.active and x.next_run_at <= now() and r.deleted_at is null
    order by x.next_run_at limit greatest(p_limit, 1) for update of x skip locked)
  returning s.*;
$$;
create or replace function public.finish_schedule(p_schedule uuid, p_ok boolean, p_error text, p_rows int, p_from date, p_to date)
returns void language plpgsql security definer set search_path = '' as $$
declare s public.report_schedules; v_name text;
begin
  update public.report_schedules set last_status = case when p_ok then 'sent' else 'failed' end, last_error = left(p_error, 500)
  where id = p_schedule returning * into s;
  if s.id is null then return; end if;
  select name into v_name from public.reports where id = s.report_id;
  if p_ok then
    insert into public.report_runs (household_id, report_id, report_name, format, row_count, params, run_by)
    values (s.household_id, s.report_id, coalesce(v_name, 'Report'), 'email', coalesce(p_rows, 0),
            jsonb_build_object('from', p_from, 'to', p_to, 'recipients', s.recipients), null);
  else
    perform public.write_activity(s.household_id, 'report.email_failed', 'report', s.report_id::text, v_name, null,
      jsonb_build_object('error', left(p_error, 200)), null);
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Read-only links (no sign-in). Only a SHA-256 of the token is stored.
-- ---------------------------------------------------------------------------
create or replace function public.create_share_link(p_report uuid, p_from date, p_to date, p_days int)
returns table (link_id uuid, token text) language plpgsql security definer set search_path = '' as $$
declare v public.reports; v_token text := encode(extensions.gen_random_bytes(32), 'hex'); v_id uuid;
begin
  select * into v from public.reports where id = p_report and deleted_at is null;
  if v.id is null or not public.has_role(v.household_id, array['owner','admin']::public.household_role[]) then
    raise exception 'Only owners and admins can create links' using errcode = '42501';
  end if;
  if p_days is null or p_days not between 1 and 90 then raise exception 'Links last 1 to 90 days' using errcode = '22023'; end if;
  if p_from is not null and p_to is not null and p_from > p_to then raise exception 'The start date is after the end date' using errcode = '22023'; end if;
  insert into public.share_links (household_id, report_id, token_hash, date_from, date_to, expires_at, created_by)
  values (v.household_id, v.id, public.sha256_hex(v_token), p_from, p_to, now() + make_interval(days => p_days), auth.uid())
  returning id into v_id;
  perform public.write_activity(v.household_id, 'report.link_created', 'report', v.id::text, v.name, null,
    jsonb_build_object('from', p_from, 'to', p_to, 'expires_at', now() + make_interval(days => p_days)));
  return query select v_id, v_token;
end $$;

create or replace function public.revoke_share_link(p_link uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare l public.share_links; v_name text;
begin
  select * into l from public.share_links where id = p_link;
  if l.id is null or not public.has_role(l.household_id, array['owner','admin']::public.household_role[]) then
    raise exception 'Link not found' using errcode = '42501';
  end if;
  if l.revoked_at is not null then return; end if;
  update public.share_links set revoked_at = now() where id = p_link;
  select name into v_name from public.reports where id = l.report_id;
  perform public.write_activity(l.household_id, 'report.link_revoked', 'report', l.report_id::text, v_name, null, null);
end $$;

-- Service role only (the share-report function): checks a token and returns what the link shows.
create or replace function public.resolve_share_link(p_token text, p_count_view boolean)
returns table (link_id uuid, household_id uuid, report_id uuid, report_name text, template text, definition jsonb,
               date_from date, date_to date, expires_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare l public.share_links; r public.reports;
begin
  if p_token !~ '^[0-9a-f]{64}$' then return; end if;
  select * into l from public.share_links s where s.token_hash = public.sha256_hex(p_token);
  if l.id is null or l.revoked_at is not null or l.expires_at <= now() then return; end if;
  select * into r from public.reports x where x.id = l.report_id and x.deleted_at is null;
  -- a link stops working if its report is deleted or its creator is no longer an owner or admin
  if r.id is null or not public.report_creator_is_admin(l.household_id, l.created_by) then return; end if;
  if p_count_view then
    update public.share_links set view_count = view_count + 1, last_viewed_at = now() where id = l.id;
    insert into public.report_runs (household_id, report_id, report_name, format, row_count, params, run_by)
    values (l.household_id, r.id, r.name, 'link', 0, jsonb_build_object('from', l.date_from, 'to', l.date_to), null);
  end if;
  return query select l.id, l.household_id, r.id, r.name, r.template, r.definition, l.date_from, l.date_to, l.expires_at;
end $$;

create or replace function public.share_link_page(p_token text, p_offset int, p_limit int)
returns setof public.transaction_rows language plpgsql stable security definer set search_path = '' as $$
declare l record;
begin
  select * into l from public.resolve_share_link(p_token, false);
  if l.link_id is null then raise exception 'Link not found' using errcode = '42501'; end if;
  return query select * from public.grid_page(l.household_id, public.report_spec(l.household_id, l.definition, l.date_from, l.date_to), p_offset, p_limit);
end $$;
create or replace function public.share_link_count(p_token text)
returns table (rows bigint, total_cents numeric) language plpgsql stable security definer set search_path = '' as $$
declare l record;
begin
  select * into l from public.resolve_share_link(p_token, false);
  if l.link_id is null then raise exception 'Link not found' using errcode = '42501'; end if;
  return query select * from public.grid_count(l.household_id, public.report_spec(l.household_id, l.definition, l.date_from, l.date_to));
end $$;

-- ---------------------------------------------------------------------------
-- Trash: reports go to the same 30-day trash as folders and statements
-- ---------------------------------------------------------------------------
create or replace function public.delete_report(p_report uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v public.reports;
begin
  select * into v from public.reports where id = p_report and deleted_at is null;
  if v.id is null or not (
       (v.owner_user_id = auth.uid() and public.is_member(v.household_id))
    or public.has_role(v.household_id, array['owner','admin']::public.household_role[])) then
    raise exception 'Report not found' using errcode = '42501';
  end if;
  update public.reports set deleted_at = now(), trash_batch = gen_random_uuid() where id = p_report;
  update public.report_schedules set active = false where report_id = p_report;
end $$;

-- A deleted folder takes its reports to the trash with it, in the same batch.
create or replace function public.folder_trash_reports()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.deleted_at is null and new.deleted_at is not null then
    update public.reports set deleted_at = new.deleted_at, trash_batch = new.trash_batch where folder_id = new.id and deleted_at is null;
  end if;
  return null;
end $$;
drop trigger if exists folders_trash_reports on public.folders;
create trigger folders_trash_reports after update of deleted_at on public.folders for each row execute function public.folder_trash_reports();

drop function if exists public.trash(uuid);
create or replace function public.trash(p_household uuid)
returns table (kind text, id uuid, name text, batch uuid, deleted_at timestamptz, purge_at timestamptz, deleted_by text, items int)
language sql stable security definer set search_path = '' as $$
  with mine as (
    select a.object_id, a.actor_label from public.activity_log a
    where a.household_id = p_household and a.action in ('folder.deleted', 'statement.deleted', 'report.deleted')
      and a.created_at > now() - interval '31 days'
  )
  select 'folder', f.id, f.name, f.trash_batch, f.deleted_at, f.deleted_at + interval '30 days',
         (select m.actor_label from mine m where m.object_id = f.id::text limit 1),
         (select count(*)::int from public.statements s where s.trash_batch = f.trash_batch)
  from public.folders f
  where f.household_id = p_household and f.deleted_at is not null and f.trash_batch is not null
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
  union all
  select 'report', r.id, r.name, r.trash_batch, r.deleted_at, r.deleted_at + interval '30 days',
         (select m.actor_label from mine m where m.object_id = r.id::text limit 1), 0
  from public.reports r
  where r.household_id = p_household and r.deleted_at is not null and r.trash_batch is not null
    and not exists (select 1 from public.folders f where f.trash_batch = r.trash_batch)
    and (public.has_role(p_household, array['owner','admin']::public.household_role[]) or r.owner_user_id = auth.uid())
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
    update public.folders f set parent_id = null
    where f.household_id = p_household and f.deleted_at is null and f.parent_id is not null
      and exists (select 1 from public.folders p where p.id = f.parent_id and p.deleted_at is not null);
    update public.statements set deleted_at = null, trash_batch = null where household_id = p_household and trash_batch = p_batch;
    update public.statements s set folder_id = null
    where s.household_id = p_household and s.deleted_at is null and s.folder_id is not null
      and exists (select 1 from public.folders f where f.id = s.folder_id and f.deleted_at is not null);
    update public.reports set deleted_at = null, trash_batch = null where household_id = p_household and trash_batch = p_batch;
    update public.reports r set folder_id = null
    where r.household_id = p_household and r.deleted_at is null and r.folder_id is not null
      and exists (select 1 from public.folders f where f.id = r.folder_id and f.deleted_at is not null);
  exception when unique_violation then
    raise exception 'Something with the same name or the same file is already there. Rename or remove it, then restore.' using errcode = '23505';
  end;
end $$;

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
  delete from public.reports where deleted_at < now() - interval '30 days';
  delete from public.folders where deleted_at < now() - interval '30 days';
end $$;
revoke all on function public.purge_trash() from public, anon, authenticated;
grant execute on function public.purge_trash() to service_role;
grant delete on public.reports to service_role;

-- Members and viewers see activity on reports they can open.
drop policy if exists activity_select_reports on public.activity_log;
create policy activity_select_reports on public.activity_log for select to authenticated
  using (object_type = 'report' and public.is_member(household_id)
         and exists (select 1 from public.reports r where r.id::text = activity_log.object_id));

-- ---------------------------------------------------------------------------
-- Function access
-- ---------------------------------------------------------------------------
revoke all on function public.report_creator_is_admin(uuid, uuid), public.report_spec(uuid, jsonb, date, date),
  public.report_count(uuid, jsonb, date, date), public.report_page(uuid, jsonb, date, date, int, int),
  public.shared_report(uuid), public.shared_report_count(uuid, date, date), public.shared_report_page(uuid, date, date, int, int),
  public.shared_report_lookups(uuid), public.report_lookups(uuid),
  public.log_report_run(uuid, uuid, text, text, int, jsonb), public.log_report_run_activity(), public.log_report_change(),
  public.next_report_run(int, timestamptz), public.prepare_schedule(), public.log_schedule_change(),
  public.claim_due_schedules(int), public.finish_schedule(uuid, boolean, text, int, date, date),
  public.create_share_link(uuid, date, date, int), public.revoke_share_link(uuid),
  public.resolve_share_link(text, boolean), public.share_link_page(text, int, int), public.share_link_count(text),
  public.delete_report(uuid), public.folder_trash_reports(), public.trash(uuid), public.restore_from_trash(uuid, uuid)
  from public, anon;
grant execute on function public.report_creator_is_admin(uuid, uuid), public.report_spec(uuid, jsonb, date, date),
  public.report_count(uuid, jsonb, date, date), public.report_page(uuid, jsonb, date, date, int, int),
  public.shared_report_count(uuid, date, date), public.shared_report_page(uuid, date, date, int, int),
  public.shared_report_lookups(uuid), public.log_report_run(uuid, uuid, text, text, int, jsonb),
  public.next_report_run(int, timestamptz), public.create_share_link(uuid, date, date, int), public.revoke_share_link(uuid),
  public.delete_report(uuid), public.trash(uuid), public.restore_from_trash(uuid, uuid)
  to authenticated;
-- report_lookups for a household is only for the signed-in builder when the person is a member
revoke execute on function public.report_lookups(uuid) from authenticated;
grant execute on function public.report_lookups(uuid), public.claim_due_schedules(int), public.finish_schedule(uuid, boolean, text, int, date, date),
  public.resolve_share_link(text, boolean), public.share_link_page(text, int, int), public.share_link_count(text),
  public.report_spec(uuid, jsonb, date, date), public.report_page(uuid, jsonb, date, date, int, int), public.report_count(uuid, jsonb, date, date)
  to service_role;

-- The monthly email sender runs as the service role and reads reports and their rows directly.
grant select on public.reports, public.transaction_rows, public.report_schedules to service_role;
grant execute on function public.grid_count(uuid, jsonb), public.grid_page(uuid, jsonb, int, int), public.grid_where(uuid, jsonb), public.grid_column(text) to service_role;
