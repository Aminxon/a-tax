-- Statements can contain $0.00 lines (e.g. a waived fee or a zero-dollar card check). Every printed
-- row is stored, so zero is a valid amount. People still can't edit a row's amount to zero.
alter table public.transactions drop constraint if exists transactions_amount_cents_check;

-- ---------------------------------------------------------------------------
-- A transaction can sit in a different folder from its statement.
-- folder_override = false: the row follows its statement's folder (the default).
-- folder_override = true:  the row's own folder_id applies; null means "no folder".
-- Who can see a row still follows its statement; folders here are for organising.
-- ---------------------------------------------------------------------------
alter table public.transactions add column if not exists folder_id uuid references public.folders (id) on delete set null;
alter table public.transactions add column if not exists folder_override boolean not null default false;
create index if not exists transactions_folder_idx on public.transactions (folder_id) where folder_override;

create or replace view public.transaction_rows with (security_invoker = true) as
  select t.id, t.household_id, t.statement_id, t.account_id, t.seq, t.txn_date, t.posted_date, t.amount_cents, t.type,
         t.description_raw, t.description, t.merchant, t.check_number, t.source_page, t.confidence,
         t.category_id, t.category_source, t.notes, t.tags, t.tax_deductible, t.business_use, t.reimbursable, t.receipt_path,
         t.duplicate_of, t.manual, t.edited_at, t.created_at,
         case when t.folder_override then t.folder_id else s.folder_id end as folder_id,
         s.owner_member_id, s.uploaded_by, s.file_name as statement_name, s.status as statement_status,
         s.period_start as statement_period_start, s.period_end as statement_period_end
  from public.transactions t
  join public.statements s on s.id = t.statement_id
  where t.deleted_at is null and s.deleted_at is null;
revoke all on public.transaction_rows from anon, authenticated;
grant select on public.transaction_rows to authenticated;
grant select on public.transaction_rows to service_role;

-- Moves rows into a folder (p_mode 'move'), out of any folder ('none'), or back to following
-- their statement ('statement'). All or nothing; at most 5,000 rows per call.
create or replace function public.set_transactions_folder(p_ids uuid[], p_folder uuid, p_mode text)
returns int language plpgsql security definer set search_path = '' as $$
declare v_hh uuid; n int; v_name text;
begin
  if cardinality(p_ids) > 5000 then raise exception 'Move at most 5,000 rows at a time' using errcode = '22023'; end if;
  if p_mode not in ('move', 'none', 'statement') then raise exception 'Unknown move' using errcode = '22023'; end if;
  if p_mode = 'move' then
    select f.household_id, f.name into v_hh, v_name from public.folders f where f.id = p_folder and f.deleted_at is null;
    if v_hh is null or not public.can_write_folder(p_folder) then
      raise exception 'You can’t put transactions in that folder' using errcode = '42501';
    end if;
  end if;
  if exists (select 1 from public.transactions t where t.id = any (p_ids)
             and (t.deleted_at is not null or not public.can_edit_statement(t.statement_id) or (v_hh is not null and t.household_id <> v_hh))) then
    raise exception 'Some of those transactions can’t be changed by you' using errcode = '42501';
  end if;

  update public.transactions t set
    folder_id = case when p_mode = 'move' then p_folder else null end,
    folder_override = p_mode <> 'statement',
    edited_by = auth.uid(), edited_at = now()
  where t.id = any (p_ids);
  get diagnostics n = row_count;

  select t.household_id into v_hh from public.transactions t where t.id = p_ids[1];
  if n > 0 then
    perform public.write_activity(v_hh,
      case p_mode when 'move' then 'transactions.moved' when 'none' then 'transactions.unfiled' else 'transactions.refiled' end,
      case when p_mode = 'move' then 'folder' else 'transactions' end, coalesce(p_folder::text, v_hh::text),
      coalesce(v_name, case p_mode when 'none' then 'No folder' else 'Statement folders' end),
      null, jsonb_build_object('rows', n));
  end if;
  return n;
end $$;
revoke all on function public.set_transactions_folder(uuid[], uuid, text) from public, anon;
grant execute on function public.set_transactions_folder(uuid[], uuid, text) to authenticated;
