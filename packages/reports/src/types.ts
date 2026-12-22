/** What a report covers and how it looks. Stored as `reports.definition`; filters are compiled by
 * the database (`report_spec`), so the same definition gives the same rows everywhere. */
export type RangePreset = 'this_month' | 'last_month' | 'this_quarter' | 'last_quarter' | 'this_year' | 'last_year' | 'last_12_months' | 'all' | 'custom'
export type GroupKey = 'category' | 'merchant' | 'month' | 'member' | 'account' | 'folder' | 'business_use' | 'tax_deductible' | 'schedule_c' | 'household'
export type DetailColumn =
  | 'txn_date' | 'description' | 'merchant' | 'amount' | 'category' | 'member' | 'account' | 'tags' | 'notes'
  | 'tax_deductible' | 'business_use' | 'reimbursable' | 'folder' | 'statement' | 'type' | 'posted_date' | 'check_number' | 'source_page' | 'receipt' | 'household'
export type TemplateId = 'custom' | 'monthly' | 'category' | 'tax' | 'business' | 'member' | 'year_end'

export interface ReportDef {
  range: { preset: RangePreset; from?: string | null; to?: string | null }
  /** Other households whose owners share their data with this one, added to the report.
   * The members, accounts and folders filters apply to this household only. */
  households?: string[]
  members?: string[]
  accounts?: string[]
  categories?: string[]
  tags?: string[]
  folders?: string[]
  subfolders?: boolean
  flow?: 'all' | 'expenses' | 'income'
  includeTransfers?: boolean
  taxDeductible?: boolean | null
  businessUse?: 'business' | 'personal' | null
  reimbursable?: boolean | null
  /** Up to two levels, e.g. member then category. */
  groupBy: GroupKey[]
  columns: DetailColumn[]
  subtotals: boolean
  charts: boolean
  /** Year-end package extras. */
  scheduleC?: boolean
  statementList?: boolean
}

/** One row as `transaction_rows` returns it. */
export interface ReportRow {
  id: string
  household_id?: string
  txn_date: string
  posted_date: string | null
  amount_cents: number
  type: string
  description: string
  description_raw?: string
  merchant: string | null
  check_number: string | null
  category_id: string | null
  notes: string | null
  tags: string[] | null
  tax_deductible: boolean
  business_use: 'business' | 'personal' | null
  reimbursable: boolean
  receipt_path?: string | null
  account_id: string | null
  owner_member_id: string
  folder_id: string | null
  statement_id: string
  statement_name: string
  statement_period_start?: string | null
  statement_period_end?: string | null
  source_page: number | null
}

/** Names for ids, as `report_lookups` returns them. */
export interface Lookups {
  household?: string | null
  /** This household and every shared one in the report, for the Household group and column. */
  households?: { id: string; name: string }[]
  members: { id: string; name: string }[]
  accounts: { id: string; bank: string | null; kind: string | null; last4: string | null; nickname: string | null }[]
  categories: { id: string; name: string; kind: string; schedule_c_line: string | null }[]
  folders: { id: string; name: string; parent_id: string | null }[]
}

export interface GroupNode {
  key: string
  label: string
  count: number
  inCents: number
  outCents: number
  netCents: number
  children?: GroupNode[]
}

export interface SeriesPoint { key: string; label: string; outCents: number; inCents: number }

export interface BuiltReport {
  title: string
  household: string | null
  from: string | null
  to: string | null
  periodLabel: string
  generatedAt: string
  filters: string[]
  totals: { count: number; inCents: number; outCents: number; netCents: number }
  groupBy: GroupKey[]
  groups: GroupNode[]
  series: { byMonth: SeriesPoint[]; byCategory: SeriesPoint[]; byMember: SeriesPoint[] }
  scheduleC: { line: string; label: string; categories: string[]; count: number; cents: number }[] | null
  statements: { id: string; name: string; account: string; periodStart: string | null; periodEnd: string | null; count: number; netCents: number }[] | null
  columns: { id: DetailColumn; label: string }[]
  rows: ReportRow[]
  charts?: boolean
}
