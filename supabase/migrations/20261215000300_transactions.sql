-- A Tax · Phase 3 · accounts, transactions, categories, review
-- The worker saves a parse in one call (save_parse_result). A statement whose rows the
-- bank's own printed figures fully prove is marked done; anything else goes to review.
-- People fix rows through RPCs; every fix is logged, and the original parser value is
-- kept on the row so a change can always be traced and undone.

do $$ begin
  create type public.txn_type as enum ('debit', 'credit', 'fee', 'transfer', 'interest');
exception when duplicate_object then null; end $$;
do $$ begin
  create type public.category_kind as enum ('income', 'expense', 'transfer', 'personal');
exception when duplicate_object then null; end $$;
do $$ begin
  create type public.category_source as enum ('none', 'default', 'mcc', 'rule', 'user');
exception when duplicate_object then null; end $$;

-- ---------------------------------------------------------------------------
-- Accounts: one per bank account a statement belongs to (last 4 digits only)
-- ---------------------------------------------------------------------------
create table if not exists public.accounts (
  id               uuid primary key default gen_random_uuid(),
  household_id     uuid not null references public.households (id) on delete cascade,
  owner_member_id  uuid not null references public.household_members (id),
  bank             text not null,
  kind             text not null default 'checking' check (kind in ('checking', 'savings', 'credit_card', 'unknown')),
  last4            text check (last4 ~ '^\d{4}$'),
  nickname         text check (char_length(nickname) <= 60),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create unique index if not exists accounts_unique
  on public.accounts (household_id, owner_member_id, bank, kind, coalesce(last4, ''));

alter table public.statements add column if not exists account_id     uuid references public.accounts (id) on delete set null;
alter table public.statements add column if not exists period_start   date;
alter table public.statements add column if not exists period_end     date;
alter table public.statements add column if not exists opening_cents  bigint;
alter table public.statements add column if not exists closing_cents  bigint;
alter table public.statements add column if not exists checks         jsonb not null default '[]'::jsonb;
alter table public.statements add column if not exists printed        jsonb;
alter table public.statements add column if not exists leftovers      jsonb not null default '[]'::jsonb;
alter table public.statements add column if not exists complete       boolean not null default false;
alter table public.statements add column if not exists parser         text;
alter table public.statements add column if not exists txn_count      int not null default 0;
alter table public.statements add column if not exists reviewed_by    uuid references auth.users (id) on delete set null;
alter table public.statements add column if not exists reviewed_at    timestamptz;
alter table public.statements add column if not exists review_note    text check (char_length(review_note) <= 500);

-- ---------------------------------------------------------------------------
-- Categories (system ones have household_id null) and rules
-- ---------------------------------------------------------------------------
create table if not exists public.categories (
  id              uuid primary key default gen_random_uuid(),
  household_id    uuid references public.households (id) on delete cascade,
  key             text,               -- stable id for system categories
  name            text not null check (char_length(trim(name)) between 1 and 60),
  kind            public.category_kind not null,
  schedule_c_line text,               -- e.g. '24b'; null when not a Schedule C line
  sort            int not null default 100,
  archived        boolean not null default false,
  created_at      timestamptz not null default now()
);
create unique index if not exists categories_system_key on public.categories (key) where household_id is null;
create unique index if not exists categories_unique_name on public.categories (coalesce(household_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name));

create table if not exists public.category_rules (
  id            uuid primary key default gen_random_uuid(),
  household_id  uuid references public.households (id) on delete cascade, -- null = built-in default
  match         text not null check (match in ('merchant', 'contains', 'mcc')),
  pattern       text not null check (char_length(pattern) between 1 and 120),
  category_id   uuid not null references public.categories (id) on delete cascade,
  priority      int not null default 100,
  created_by    uuid references auth.users (id) on delete set null,
  created_at    timestamptz not null default now()
);
create unique index if not exists category_rules_unique
  on public.category_rules (coalesce(household_id, '00000000-0000-0000-0000-000000000000'::uuid), match, lower(pattern));

-- ---------------------------------------------------------------------------
-- Transactions
-- ---------------------------------------------------------------------------
create table if not exists public.transactions (
  id               uuid primary key default gen_random_uuid(),
  household_id     uuid not null references public.households (id) on delete cascade,
  statement_id     uuid not null references public.statements (id) on delete cascade,
  account_id       uuid references public.accounts (id) on delete set null,
  seq              int not null,                 -- order on the statement
  txn_date         date not null,
  posted_date      date,
  amount_cents     bigint not null check (amount_cents <> 0),
  type             public.txn_type not null,
  description_raw  text not null,
  description      text not null,
  merchant         text,
  mcc              text check (mcc ~ '^\d{4}$'),
  check_number     text,
  section          text,
  grp              text,
  source_page      int,
  line_ids         text[] not null default '{}',
  confidence       real not null default 1,
  category_id      uuid references public.categories (id) on delete set null,
  category_source  public.category_source not null default 'none',
  notes            text check (char_length(notes) <= 1000),
  fingerprint      text not null,
  duplicate_of     uuid references public.transactions (id) on delete set null,
  manual           boolean not null default false, -- added by a person, not read from the PDF
  original         jsonb,                          -- parser values before the first edit
  edited_by        uuid references auth.users (id) on delete set null,
  edited_at        timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  deleted_at       timestamptz
);
create index if not exists transactions_statement_idx on public.transactions (statement_id, seq);
create index if not exists transactions_household_date_idx on public.transactions (household_id, txn_date desc) where deleted_at is null;
create index if not exists transactions_fingerprint_idx on public.transactions (household_id, fingerprint) where deleted_at is null;
create index if not exists transactions_merchant_idx on public.transactions (household_id, lower(merchant)) where deleted_at is null;

drop trigger if exists accounts_touch on public.accounts;
create trigger accounts_touch before update on public.accounts for each row execute function public.touch_updated_at();
drop trigger if exists transactions_touch on public.transactions;
create trigger transactions_touch before update on public.transactions for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Seed: categories that map to IRS Schedule C lines, plus income, transfers, personal
-- ---------------------------------------------------------------------------
insert into public.categories (household_id, key, name, kind, schedule_c_line, sort) values
  (null, 'income_sales',     'Business income',                         'income',   '1',   10),
  (null, 'income_wages',     'Wages and salary',                        'income',   null,  11),
  (null, 'income_refund',    'Refunds and returns',                     'income',   null,  12),
  (null, 'income_interest',  'Interest earned',                         'income',   null,  13),
  (null, 'income_other',     'Other income',                            'income',   '6',   14),
  (null, 'advertising',      'Advertising',                             'expense',  '8',   20),
  (null, 'car_truck',        'Car and truck expenses',                  'expense',  '9',   21),
  (null, 'commissions',      'Commissions and fees',                    'expense',  '10',  22),
  (null, 'contract_labor',   'Contract labor',                          'expense',  '11',  23),
  (null, 'depreciation',     'Depreciation',                            'expense',  '13',  24),
  (null, 'employee_benefits','Employee benefit programs',               'expense',  '14',  25),
  (null, 'insurance',        'Insurance (other than health)',           'expense',  '15',  26),
  (null, 'interest_mortgage','Mortgage interest (business)',            'expense',  '16a', 27),
  (null, 'interest_other',   'Other interest',                          'expense',  '16b', 28),
  (null, 'legal_prof',       'Legal and professional services',         'expense',  '17',  29),
  (null, 'office',           'Office expense',                          'expense',  '18',  30),
  (null, 'rent_vehicles',    'Rent or lease: vehicles and equipment',   'expense',  '20a', 31),
  (null, 'rent_property',    'Rent or lease: other business property',  'expense',  '20b', 32),
  (null, 'repairs',          'Repairs and maintenance',                 'expense',  '21',  33),
  (null, 'supplies',         'Supplies',                                'expense',  '22',  34),
  (null, 'taxes_licenses',   'Taxes and licenses',                      'expense',  '23',  35),
  (null, 'travel',           'Travel',                                  'expense',  '24a', 36),
  (null, 'meals',            'Meals',                                   'expense',  '24b', 37),
  (null, 'utilities',        'Utilities',                               'expense',  '25',  38),
  (null, 'wages_paid',       'Wages paid',                              'expense',  '26',  39),
  (null, 'bank_fees',        'Bank fees',                               'expense',  '27a', 40),
  (null, 'software',         'Software and subscriptions',              'expense',  '27a', 41),
  (null, 'phone_internet',   'Phone and internet',                      'expense',  '25',  42),
  (null, 'education',        'Education and training',                  'expense',  '27a', 43),
  (null, 'other_expense',    'Other business expense',                  'expense',  '27a', 49),
  (null, 'transfer',         'Transfer between accounts',               'transfer', null,  60),
  (null, 'card_payment',     'Credit card payment',                     'transfer', null,  61),
  (null, 'owner_draw',       'Owner draw or contribution',              'transfer', null,  62),
  (null, 'groceries',        'Groceries',                               'personal', null,  80),
  (null, 'personal',         'Personal',                                'personal', null,  81),
  (null, 'medical',          'Medical and health',                      'personal', null,  82),
  (null, 'housing',          'Housing and mortgage',                    'personal', null,  83),
  (null, 'charity',          'Charitable donations',                    'personal', null,  84)
on conflict do nothing;

-- Built-in rules: card category codes (MCC) first, then wording. People's own rules always win.
insert into public.category_rules (household_id, match, pattern, category_id, priority)
select null, r.match, r.pattern, c.id, r.priority
from (values
  ('mcc', '5411', 'groceries', 300), ('mcc', '5422', 'groceries', 300), ('mcc', '5499', 'groceries', 300),
  ('mcc', '5812', 'meals', 300), ('mcc', '5813', 'meals', 300), ('mcc', '5814', 'meals', 300),
  ('mcc', '5541', 'car_truck', 300), ('mcc', '5542', 'car_truck', 300), ('mcc', '7538', 'car_truck', 300),
  ('mcc', '4784', 'car_truck', 300), ('mcc', '7523', 'car_truck', 300), ('mcc', '5533', 'car_truck', 300),
  ('mcc', '4814', 'phone_internet', 300), ('mcc', '4899', 'phone_internet', 300),
  ('mcc', '4900', 'utilities', 300),
  ('mcc', '5734', 'software', 300), ('mcc', '5817', 'software', 300), ('mcc', '5818', 'software', 300),
  ('mcc', '5943', 'office', 300), ('mcc', '5111', 'office', 300),
  ('mcc', '8011', 'medical', 300), ('mcc', '8062', 'medical', 300), ('mcc', '8099', 'medical', 300), ('mcc', '5912', 'medical', 300),
  ('mcc', '8220', 'education', 300), ('mcc', '8241', 'education', 300), ('mcc', '8299', 'education', 300),
  ('mcc', '3000', 'travel', 300), ('mcc', '4511', 'travel', 300), ('mcc', '7011', 'travel', 300),
  ('mcc', '9311', 'taxes_licenses', 300), ('mcc', '9399', 'taxes_licenses', 300),
  ('mcc', '8398', 'charity', 300),
  ('contains', 'OVERDRAFT ITEM FEE', 'bank_fees', 400), ('contains', 'MONTHLY FEE', 'bank_fees', 400),
  ('contains', 'WITHDRWL EFT', 'other_expense', 450),
  ('contains', 'FEE CKCD', 'bank_fees', 390),
  ('contains', 'DES:PAYROLL', 'income_wages', 400),
  ('contains', 'PURCHASE REFUND', 'income_refund', 390),
  ('contains', 'INTEREST EARNED', 'income_interest', 400), ('contains', 'INTEREST PAYMENT', 'income_interest', 400),
  ('contains', 'Banking payment to CRD', 'card_payment', 400), ('contains', 'CREDIT CRD DES:EPAY', 'card_payment', 400),
  ('contains', 'APPLECARD GSBANK', 'card_payment', 400), ('contains', 'AMEX EPAYMENT', 'card_payment', 400),
  ('contains', 'CAPITAL ONE DES:MOBILE PMT', 'card_payment', 400), ('contains', 'DISCOVER DES:E-PAYMENT', 'card_payment', 400),
  ('contains', 'Online Banking transfer', 'transfer', 400), ('contains', 'Acorns DES:Transfer', 'transfer', 400),
  ('contains', 'COMCAST', 'phone_internet', 420), ('contains', 'VERIZON', 'phone_internet', 420),
  ('contains', 'PECO ENERGY', 'utilities', 420), ('contains', 'PSE&G', 'utilities', 420),
  ('contains', 'IRS DES:USATAXPYMT', 'taxes_licenses', 400),
  ('contains', 'Payment Thank You', 'card_payment', 400), ('contains', 'AUTOMATIC PAYMENT - THANK', 'card_payment', 400),
  ('contains', 'PURCHASE INTEREST CHARGE', 'interest_other', 400), ('contains', 'CASH ADVANCE INTEREST CHARGE', 'interest_other', 400),
  ('contains', 'LATE FEE', 'bank_fees', 400), ('contains', 'ANNUAL MEMBERSHIP FEE', 'bank_fees', 400)
) as r(match, pattern, key, priority)
join public.categories c on c.key = r.key and c.household_id is null
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
create or replace function public.txn_fingerprint(p_account uuid, p_date date, p_amount bigint, p_desc text)
returns text language sql immutable set search_path = '' as $$
  select coalesce(p_account::text, '-') || '|' || p_date::text || '|' || p_amount::text || '|' ||
         lower(regexp_replace(coalesce(p_desc, ''), '[^A-Za-z]+', '', 'g'));
$$;

-- Best category for a row: the household's rules, then built-in wording, then card codes.
create or replace function public.suggest_category(p_household uuid, p_merchant text, p_description_raw text, p_mcc text, out o_category uuid, out o_source public.category_source)
language sql stable security definer set search_path = '' as $$
  select r.category_id, (case when r.household_id is null then case when r.match = 'mcc' then 'mcc' else 'default' end else 'rule' end)::public.category_source
  from public.category_rules r
  join public.categories c on c.id = r.category_id and not c.archived
  where (r.household_id = p_household or r.household_id is null)
    and ( (r.match = 'merchant' and p_merchant is not null and lower(p_merchant) = lower(r.pattern))
       or (r.match = 'contains' and strpos(lower(p_description_raw), lower(r.pattern)) > 0)
       or (r.match = 'mcc' and p_mcc = r.pattern) )
  order by (r.household_id is null), r.priority, r.created_at desc
  limit 1;
$$;

-- What the review screen and approval use: does opening + rows = closing right now?
create or replace function public.statement_balance(p_statement uuid,
  out o_opening bigint, out o_closing bigint, out o_rows bigint, out o_sum bigint, out o_diff bigint)
language sql stable security definer set search_path = '' as $$
  select s.opening_cents, s.closing_cents,
         (select count(*) from public.transactions t where t.statement_id = s.id and t.deleted_at is null),
         coalesce((select sum(amount_cents) from public.transactions t where t.statement_id = s.id and t.deleted_at is null), 0),
         case when s.opening_cents is null or s.closing_cents is null then null
              else coalesce((select sum(amount_cents) from public.transactions t where t.statement_id = s.id and t.deleted_at is null), 0)
                   - (s.closing_cents - s.opening_cents) end
  from public.statements s where s.id = p_statement and public.can_read_statement(s.id);
$$;

create or replace function public.can_edit_statement(p_statement uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.statements s
    where s.id = p_statement and s.deleted_at is null and public.can_read_statement(s.id)
      and ( public.has_role(s.household_id, array['owner','admin']::public.household_role[])
         or (public.has_role(s.household_id, array['member']::public.household_role[])
             and (s.uploaded_by = auth.uid() or s.owner_member_id = public.my_member_id(s.household_id))) )
  );
$$;

-- ---------------------------------------------------------------------------
-- Activity log for transaction edits (inserts by the parser are summarised on the statement)
-- ---------------------------------------------------------------------------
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
    jsonb_build_object('txn_date', old.txn_date, 'amount_cents', old.amount_cents, 'type', old.type, 'description', old.description, 'merchant', old.merchant, 'category_id', old.category_id, 'notes', old.notes, 'deleted_at', old.deleted_at, 'duplicate_of', old.duplicate_of),
    jsonb_build_object('txn_date', new.txn_date, 'amount_cents', new.amount_cents, 'type', new.type, 'description', new.description, 'merchant', new.merchant, 'category_id', new.category_id, 'notes', new.notes, 'deleted_at', new.deleted_at, 'duplicate_of', new.duplicate_of));
  if d.o_after = '{}'::jsonb then return null; end if;
  v_action := case
    when d.o_after ? 'deleted_at' then case when new.deleted_at is null then 'transaction.restored' else 'transaction.removed' end
    when d.o_after ? 'category_id' and (select count(*) from jsonb_object_keys(d.o_after)) = 1 then 'transaction.categorized'
    else 'transaction.edited' end;
  perform public.write_activity(new.household_id, v_action, 'transaction', new.id::text, v_label, d.o_before, d.o_after);
  return null;
end $$;
drop trigger if exists transactions_log on public.transactions;
create trigger transactions_log after insert or update on public.transactions
  for each row execute function public.log_transaction_change();

drop trigger if exists category_rules_log on public.category_rules;
drop trigger if exists category_rules_log_ins on public.category_rules;
create trigger category_rules_log_ins after insert or update on public.category_rules
  for each row when (new.household_id is not null) execute function public.log_change();
drop trigger if exists category_rules_log_del on public.category_rules;
create trigger category_rules_log_del after delete on public.category_rules
  for each row when (old.household_id is not null) execute function public.log_change();
drop trigger if exists categories_log on public.categories;
create trigger categories_log after insert or update on public.categories
  for each row when (new.household_id is not null) execute function public.log_change();

-- ---------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------
alter table public.accounts enable row level security;
alter table public.accounts force row level security;
alter table public.categories enable row level security;
alter table public.categories force row level security;
alter table public.category_rules enable row level security;
alter table public.category_rules force row level security;
alter table public.transactions enable row level security;
alter table public.transactions force row level security;

drop policy if exists accounts_select on public.accounts;
create policy accounts_select on public.accounts for select to authenticated
  using (public.has_role(household_id, array['owner','admin']::public.household_role[])
      or owner_member_id = public.my_member_id(household_id)
      or exists (select 1 from public.statements s where s.account_id = accounts.id and public.can_read_statement(s.id)));
drop policy if exists categories_select on public.categories;
create policy categories_select on public.categories for select to authenticated
  using (household_id is null or public.is_member(household_id));
drop policy if exists category_rules_select on public.category_rules;
create policy category_rules_select on public.category_rules for select to authenticated
  using (household_id is null or public.is_member(household_id));
drop policy if exists transactions_select on public.transactions;
create policy transactions_select on public.transactions for select to authenticated
  using (public.can_read_statement(statement_id));

revoke all on public.accounts, public.categories, public.category_rules, public.transactions from anon, authenticated;
grant select on public.accounts, public.categories, public.category_rules, public.transactions to authenticated;
grant update (nickname) on public.accounts to authenticated;
drop policy if exists accounts_update on public.accounts;
create policy accounts_update on public.accounts for update to authenticated
  using (public.has_role(household_id, array['owner','admin']::public.household_role[]))
  with check (public.has_role(household_id, array['owner','admin']::public.household_role[]));
grant select, insert, update, delete on public.accounts, public.transactions to service_role;
grant select on public.categories, public.category_rules to service_role;

-- ---------------------------------------------------------------------------
-- Worker: save a parse (service role only)
-- p_result = { bank, accountType, last4, periodStart, periodEnd, printed, leftovers, parser,
--              complete, checks: [...], transactions: [{ date, postedDate, amountCents, type,
--              descriptionRaw, description, merchant, mcc, checkNumber, section, group,
--              sourcePage, lineIds, confidence }] }
-- ---------------------------------------------------------------------------
create or replace function public.save_parse_result(p_statement uuid, p_result jsonb)
returns table (o_status public.statement_status, o_rows int, o_duplicates int)
language plpgsql security definer set search_path = '' as $$
declare
  v_s public.statements; v_account uuid; v_t jsonb; v_seq int := 0; v_cat record;
  v_complete boolean := coalesce((p_result ->> 'complete')::boolean, false);
  v_ocr boolean := coalesce((p_result ->> 'ocr')::boolean, false);
  v_generic boolean := coalesce(p_result ->> 'parser', '') like 'generic%';
  v_llm boolean := coalesce(p_result ->> 'parser', '') like 'llm%';
  v_status public.statement_status; v_reason text; v_dups int; v_fp text; v_date date; v_amount bigint;
  v_desc text; v_failed text;
begin
  select * into v_s from public.statements where id = p_statement for update;
  if v_s.id is null or v_s.deleted_at is not null then raise exception 'Statement not found' using errcode = 'P0002'; end if;

  -- Account: per household, owner, bank, kind and last 4
  insert into public.accounts (household_id, owner_member_id, bank, kind, last4)
  values (v_s.household_id, v_s.owner_member_id, p_result ->> 'bank',
          coalesce(nullif(p_result ->> 'accountType', ''), 'unknown'), nullif(p_result ->> 'last4', ''))
  on conflict (household_id, owner_member_id, bank, kind, coalesce(last4, '')) do update set updated_at = now()
  returning id into v_account;

  -- A re-parse replaces what the parser wrote before (rows people added by hand stay).
  delete from public.transactions where statement_id = p_statement and not manual;

  for v_t in select * from jsonb_array_elements(coalesce(p_result -> 'transactions', '[]'::jsonb)) loop
    v_seq := v_seq + 1;
    v_date := (v_t ->> 'date')::date;
    v_amount := (v_t ->> 'amountCents')::bigint;
    v_desc := coalesce(nullif(v_t ->> 'description', ''), v_t ->> 'descriptionRaw');
    select * into v_cat from public.suggest_category(v_s.household_id, v_t ->> 'merchant', v_t ->> 'descriptionRaw', v_t ->> 'mcc');
    v_fp := public.txn_fingerprint(v_account, v_date, v_amount, v_t ->> 'descriptionRaw');
    insert into public.transactions (household_id, statement_id, account_id, seq, txn_date, posted_date, amount_cents, type,
      description_raw, description, merchant, mcc, check_number, section, grp, source_page, line_ids, confidence,
      category_id, category_source, fingerprint)
    values (v_s.household_id, p_statement, v_account, v_seq, v_date, (v_t ->> 'postedDate')::date, v_amount,
      (v_t ->> 'type')::public.txn_type, v_t ->> 'descriptionRaw', v_desc, nullif(v_t ->> 'merchant', ''), nullif(v_t ->> 'mcc', ''),
      nullif(v_t ->> 'checkNumber', ''), v_t ->> 'section', nullif(v_t ->> 'group', ''), (v_t ->> 'sourcePage')::int,
      coalesce(array(select jsonb_array_elements_text(v_t -> 'lineIds')), '{}'), coalesce((v_t ->> 'confidence')::real, 1),
      v_cat.o_category, coalesce(v_cat.o_source, 'none'), v_fp);
  end loop;

  -- Same account, same day, same amount, same words, in a different statement: a duplicate
  -- (overlapping statements, or the same month downloaded twice). Kept, but marked.
  with d as (
    update public.transactions t set duplicate_of = (
      select o.id from public.transactions o
      where o.household_id = t.household_id and o.fingerprint = t.fingerprint and o.statement_id <> t.statement_id
        and o.deleted_at is null and o.duplicate_of is null
      order by o.created_at limit 1)
    where t.statement_id = p_statement and t.deleted_at is null
      and exists (select 1 from public.transactions o where o.household_id = t.household_id and o.fingerprint = t.fingerprint
                  and o.statement_id <> t.statement_id and o.deleted_at is null and o.duplicate_of is null)
    returning 1)
  select count(*) into v_dups from d;

  select string_agg(c ->> 'label', ', ') into v_failed
  from jsonb_array_elements(coalesce(p_result -> 'checks', '[]'::jsonb)) c
  where not coalesce((c ->> 'ok')::boolean, false) and not coalesce((c ->> 'skipped')::boolean, false);

  if v_seq = 0 then
    v_status := 'needs_review';
    v_reason := 'No transactions were found on this statement. Check the PDF and add rows by hand if it has any.';
  elsif v_llm then
    -- read by the AI reader: never trusted without a person, whatever the checks say
    v_status := 'needs_review';
    v_reason := format('Read by the AI reader, because no built-in reader knows this layout. %s rows found%s. Compare every row with the PDF before approving.',
                       v_seq, case when v_complete then ' and they add up to the statement’s balances' else ', but not every check passed' || coalesce(' (' || v_failed || ')', '') end);
  elsif v_complete and v_dups = 0 and v_generic then
    -- a layout no bank parser knows yet: the totals agree, but a person confirms the rows
    v_status := 'needs_review';
    v_reason := format('Read with the general reader, because this bank’s layout isn’t built in yet. All %s rows add up to the statement’s balances; compare them with the PDF before approving.', v_seq);
  elsif v_complete and v_dups = 0 and v_ocr then
    -- amounts are proven by the bank's totals, but names and descriptions came from OCR
    v_status := 'needs_review';
    v_reason := format('This statement was scanned. All %s amounts were read and proven against the bank’s own totals; glance over the descriptions, which were read from the image.', v_seq);
  elsif v_complete and v_dups = 0 then
    v_status := 'done';
    v_reason := format('All %s transactions read and proven against the bank’s own totals.', v_seq);
  elsif v_complete then
    v_status := 'needs_review';
    v_reason := format('All %s transactions read and proven, but %s also appear on another statement. Confirm they are duplicates.', v_seq, v_dups);
  else
    v_status := 'needs_review';
    v_reason := format('%s%s transactions read, but not every check passed%s. Compare with the PDF before using these numbers.',
                       case when v_ocr then 'This statement was scanned and read with OCR. ' else '' end
                         || case when v_generic then 'Read with the general reader (this bank’s layout isn’t built in yet). ' else '' end,
                       v_seq, case when v_failed is not null then ' (' || v_failed || ')' else '' end);
  end if;

  update public.statements set
    account_id = v_account, bank_hint = coalesce(p_result ->> 'bank', bank_hint),
    last4_hint = coalesce(nullif(p_result ->> 'last4', ''), last4_hint),
    period_start = (p_result ->> 'periodStart')::date, period_end = (p_result ->> 'periodEnd')::date,
    opening_cents = (p_result -> 'printed' ->> 'openingCents')::bigint, closing_cents = (p_result -> 'printed' ->> 'closingCents')::bigint,
    printed = p_result -> 'printed', checks = coalesce(p_result -> 'checks', '[]'::jsonb),
    leftovers = coalesce(p_result -> 'leftovers', '[]'::jsonb), complete = v_complete, parser = p_result ->> 'parser',
    txn_count = v_seq, status = v_status, status_reason = v_reason, parsed_at = now(),
    reviewed_by = null, reviewed_at = null
  where id = p_statement;

  return query select v_status, v_seq, v_dups;
end $$;

-- ---------------------------------------------------------------------------
-- People: fix rows, add a missed row, remove a row, categorize, approve
-- ---------------------------------------------------------------------------
create or replace function public.update_transaction(p_id uuid, p_patch jsonb)
returns public.transactions language plpgsql security definer set search_path = '' as $$
declare v_t public.transactions; k text;
begin
  select * into v_t from public.transactions where id = p_id and deleted_at is null for update;
  if v_t.id is null or not public.can_edit_statement(v_t.statement_id) then raise exception 'Transaction not found' using errcode = '42501'; end if;
  for k in select jsonb_object_keys(p_patch) loop
    if k not in ('txn_date', 'amount_cents', 'type', 'description', 'merchant', 'notes', 'category_id', 'duplicate_of') then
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
    edited_by = auth.uid(), edited_at = now()
  where id = p_id returning * into v_t;
  return v_t;
end $$;

create or replace function public.add_transaction(p_statement uuid, p_date date, p_amount_cents bigint, p_description text,
  p_type public.txn_type default null, p_category uuid default null)
returns public.transactions language plpgsql security definer set search_path = '' as $$
declare v_s public.statements; v_t public.transactions; v_seq int;
begin
  select * into v_s from public.statements where id = p_statement;
  if v_s.id is null or not public.can_edit_statement(p_statement) then raise exception 'Statement not found' using errcode = '42501'; end if;
  if coalesce(p_amount_cents, 0) = 0 then raise exception 'Amount can’t be zero' using errcode = '22023'; end if;
  if char_length(trim(coalesce(p_description, ''))) = 0 then raise exception 'Description can’t be empty' using errcode = '22023'; end if;
  if v_s.period_start is not null and (p_date < v_s.period_start - 7 or p_date > v_s.period_end + 7) then
    raise exception 'That date is outside this statement’s period' using errcode = '22023';
  end if;
  select coalesce(max(seq), 0) + 1 into v_seq from public.transactions where statement_id = p_statement;
  insert into public.transactions (household_id, statement_id, account_id, seq, txn_date, posted_date, amount_cents, type,
    description_raw, description, category_id, category_source, fingerprint, manual, edited_by, edited_at)
  values (v_s.household_id, p_statement, v_s.account_id, v_seq, p_date, p_date, p_amount_cents,
    coalesce(p_type, case when p_amount_cents > 0 then 'credit' else 'debit' end::public.txn_type),
    trim(p_description), trim(p_description), p_category, case when p_category is null then 'none' else 'user' end::public.category_source,
    public.txn_fingerprint(v_s.account_id, p_date, p_amount_cents, p_description), true, auth.uid(), now())
  returning * into v_t;
  return v_t;
end $$;

create or replace function public.remove_transaction(p_id uuid, p_restore boolean default false)
returns void language plpgsql security definer set search_path = '' as $$
declare v_t public.transactions;
begin
  select * into v_t from public.transactions where id = p_id;
  if v_t.id is null or not public.can_edit_statement(v_t.statement_id) then raise exception 'Transaction not found' using errcode = '42501'; end if;
  update public.transactions set deleted_at = case when p_restore then null else now() end, edited_by = auth.uid(), edited_at = now() where id = p_id;
end $$;

-- Sets a category, and optionally remembers it for this merchant: the rule is applied to every
-- other row from the same merchant that a person hasn't categorized by hand.
create or replace function public.categorize_transaction(p_id uuid, p_category uuid, p_remember boolean default false)
returns int language plpgsql security definer set search_path = '' as $$
declare v_t public.transactions; v_n int := 0;
begin
  select * into v_t from public.transactions where id = p_id and deleted_at is null;
  if v_t.id is null or not public.can_edit_statement(v_t.statement_id) then raise exception 'Transaction not found' using errcode = '42501'; end if;
  perform public.update_transaction(p_id, jsonb_build_object('category_id', p_category));
  if p_remember and p_category is not null and v_t.merchant is not null then
    insert into public.category_rules (household_id, match, pattern, category_id, priority, created_by)
    values (v_t.household_id, 'merchant', v_t.merchant, p_category, 100, auth.uid())
    on conflict (coalesce(household_id, '00000000-0000-0000-0000-000000000000'::uuid), match, lower(pattern))
    do update set category_id = excluded.category_id, created_by = excluded.created_by, created_at = now();
    update public.transactions t set category_id = p_category, category_source = 'rule'
    where t.household_id = v_t.household_id and t.id <> p_id and t.deleted_at is null
      and lower(t.merchant) = lower(v_t.merchant) and t.category_source <> 'user'
      and public.can_edit_statement(t.statement_id);
    get diagnostics v_n = row_count;
  end if;
  return v_n;
end $$;

-- Approves a statement. If its rows don't add up to the bank's balances, an owner or admin
-- must say why; that note is kept on the statement and in the activity log.
create or replace function public.approve_statement(p_statement uuid, p_note text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v_s public.statements; b record;
begin
  select * into v_s from public.statements where id = p_statement and deleted_at is null for update;
  if v_s.id is null or not public.can_edit_statement(p_statement) then raise exception 'Statement not found' using errcode = '42501'; end if;
  if v_s.status not in ('needs_review', 'done') then raise exception 'This statement isn’t ready for review yet' using errcode = '22023'; end if;
  select * into b from public.statement_balance(p_statement);
  if b.o_diff is distinct from 0 then
    if not public.has_role(v_s.household_id, array['owner','admin']::public.household_role[]) then
      raise exception 'The rows don’t add up to the statement’s balances yet. Fix them, or ask an owner or admin to approve with a note.' using errcode = '22023';
    end if;
    if char_length(trim(coalesce(p_note, ''))) < 5 then
      raise exception 'Say why you’re approving a statement whose rows don’t add up' using errcode = '22023';
    end if;
  end if;
  update public.statements set status = 'done', reviewed_by = auth.uid(), reviewed_at = now(),
    review_note = nullif(trim(coalesce(p_note, '')), ''),
    status_reason = case when b.o_diff = 0 then 'Reviewed and approved.'
                         when b.o_diff is null then 'Approved without printed balances to check against: ' || trim(p_note)
                         else 'Approved with a difference of ' || to_char(b.o_diff::numeric / 100, 'FM999,999,990.00') || ': ' || trim(p_note) end
  where id = p_statement;
end $$;

create or replace function public.create_category(p_household uuid, p_name text, p_kind public.category_kind, p_schedule_c_line text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if not public.has_role(p_household, array['owner','admin']::public.household_role[]) then raise exception 'Only owners and admins can add categories' using errcode = '42501'; end if;
  if (select count(*) from public.categories where household_id = p_household) >= 200 then raise exception 'Too many categories' using errcode = '54000'; end if;
  insert into public.categories (household_id, name, kind, schedule_c_line, sort) values (p_household, trim(p_name), p_kind, nullif(trim(p_schedule_c_line), ''), 500)
  returning id into v_id;
  return v_id;
end $$;

-- retry_statement re-parses; tell people that hand edits to parsed rows are replaced.
revoke all on function public.save_parse_result(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.save_parse_result(uuid, jsonb) to service_role;
revoke all on function public.suggest_category(uuid, text, text, text), public.txn_fingerprint(uuid, date, bigint, text) from public, anon;
grant execute on function public.suggest_category(uuid, text, text, text), public.txn_fingerprint(uuid, date, bigint, text) to authenticated, service_role;
revoke all on function public.statement_balance(uuid), public.can_edit_statement(uuid),
  public.update_transaction(uuid, jsonb), public.add_transaction(uuid, date, bigint, text, public.txn_type, uuid),
  public.remove_transaction(uuid, boolean), public.categorize_transaction(uuid, uuid, boolean),
  public.approve_statement(uuid, text), public.create_category(uuid, text, public.category_kind, text) from public, anon;
grant execute on function public.statement_balance(uuid), public.can_edit_statement(uuid),
  public.update_transaction(uuid, jsonb), public.add_transaction(uuid, date, bigint, text, public.txn_type, uuid),
  public.remove_transaction(uuid, boolean), public.categorize_transaction(uuid, uuid, boolean),
  public.approve_statement(uuid, text), public.create_category(uuid, text, public.category_kind, text) to authenticated;

do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin alter publication supabase_realtime add table public.transactions; exception when duplicate_object then null; end;
  end if;
end $$;
