/**
 * The transactions grid's filtering, sorting, grouping and selection stats, as plain functions.
 * The same spec runs in the browser (households up to CLIENT_LIMIT rows) or in Postgres
 * (grid_page / grid_groups / grid_stats), so both modes give the same answers.
 */
import type { CategorySource, TxnType } from './types'

/** Above this many rows the grid stops loading everything and asks the database instead. */
export const CLIENT_LIMIT = 20_000

export interface GridRow {
  id: string
  household_id: string
  statement_id: string
  account_id: string | null
  seq: number
  txn_date: string
  posted_date: string | null
  amount_cents: number
  type: TxnType
  description_raw: string
  description: string
  merchant: string | null
  check_number: string | null
  source_page: number | null
  confidence: number
  category_id: string | null
  category_source: CategorySource
  notes: string | null
  tags: string[]
  tax_deductible: boolean
  business_use: 'business' | 'personal' | null
  reimbursable: boolean
  receipt_path: string | null
  duplicate_of: string | null
  manual: boolean
  edited_at: string | null
  created_at: string
  folder_id: string | null
  owner_member_id: string
  uploaded_by: string
  statement_name: string
  statement_status: string
}

export type FilterOp = 'eq' | 'neq' | 'in' | 'not_in' | 'contains' | 'has_tag' | 'gte' | 'lte' | 'is_null' | 'not_null'
export interface Filter { col: ColumnId; op: FilterOp; value?: unknown }
export interface Sort { col: ColumnId; desc: boolean }
export interface GridSpec { search?: string; filters?: Filter[]; sort?: Sort[]; ids?: string[] }

export type ColumnKind = 'date' | 'money' | 'number' | 'text' | 'ref' | 'bool' | 'tags' | 'enum'
export type ColumnId =
  | 'txn_date' | 'posted_date' | 'description' | 'merchant' | 'amount' | 'category_id' | 'type' | 'account_id'
  | 'owner_member_id' | 'uploaded_by' | 'folder_id' | 'statement_name' | 'tags' | 'notes' | 'tax_deductible' | 'business_use'
  | 'reimbursable' | 'receipt' | 'check_number' | 'confidence' | 'source_page' | 'description_raw' | 'month'

export interface ColumnMeta { id: ColumnId; label: string; kind: ColumnKind; width: number; groupable?: boolean; editable?: boolean; hidden?: boolean }

/** Every column the grid can show. Order here is the default order. */
export const COLUMNS: ColumnMeta[] = [
  { id: 'txn_date', label: 'Date', kind: 'date', width: 110 },
  { id: 'merchant', label: 'Merchant', kind: 'text', width: 180, groupable: true, editable: true },
  { id: 'description', label: 'Description', kind: 'text', width: 280 },
  { id: 'amount', label: 'Amount', kind: 'money', width: 120 },
  { id: 'category_id', label: 'Category', kind: 'ref', width: 200, groupable: true, editable: true },
  { id: 'type', label: 'Type', kind: 'enum', width: 90, groupable: true },
  { id: 'account_id', label: 'Account', kind: 'ref', width: 160, groupable: true },
  { id: 'owner_member_id', label: 'Member', kind: 'ref', width: 140, groupable: true },
  { id: 'folder_id', label: 'Folder', kind: 'ref', width: 180, groupable: true },
  { id: 'tags', label: 'Tags', kind: 'tags', width: 160, editable: true },
  { id: 'notes', label: 'Notes', kind: 'text', width: 200, editable: true },
  { id: 'tax_deductible', label: 'Tax-deductible', kind: 'bool', width: 120, groupable: true, editable: true },
  { id: 'business_use', label: 'Business / personal', kind: 'enum', width: 150, groupable: true, editable: true },
  { id: 'reimbursable', label: 'Reimbursable', kind: 'bool', width: 120, editable: true },
  { id: 'receipt', label: 'Receipt', kind: 'bool', width: 90, editable: true },
  { id: 'statement_name', label: 'Statement', kind: 'text', width: 200 },
  { id: 'uploaded_by', label: 'Uploaded by', kind: 'ref', width: 140, hidden: true },
  { id: 'posted_date', label: 'Posted', kind: 'date', width: 110, hidden: true },
  { id: 'check_number', label: 'Check #', kind: 'text', width: 90, hidden: true },
  { id: 'description_raw', label: 'Original text', kind: 'text', width: 300, hidden: true },
  { id: 'source_page', label: 'Page', kind: 'number', width: 70, hidden: true },
  { id: 'confidence', label: 'Confidence', kind: 'number', width: 100, hidden: true },
  { id: 'month', label: 'Month', kind: 'text', width: 90, groupable: true, hidden: true },
]
export const COLUMN = Object.fromEntries(COLUMNS.map((c) => [c.id, c])) as Record<ColumnId, ColumnMeta>
export const GROUPABLE = COLUMNS.filter((c) => c.groupable).map((c) => c.id)

/** The raw value of a column, as the database's grid_column() gives it. */
export function value(r: GridRow, col: ColumnId): string | number | boolean | string[] | null {
  switch (col) {
    case 'amount': return r.amount_cents
    case 'receipt': return r.receipt_path !== null
    case 'month': return r.txn_date.slice(0, 7)
    default: return (r as unknown as Record<string, string | number | boolean | string[] | null>)[col] ?? null
  }
}

const asText = (v: unknown) => (v === null || v === undefined ? null : Array.isArray(v) ? v.join(' ') : String(v))

export function matches(r: GridRow, spec: GridSpec): boolean {
  if (spec.ids && !spec.ids.includes(r.id)) return false
  const s = spec.search?.trim().toLowerCase()
  if (s && !`${r.merchant ?? ''} ${r.description} ${r.notes ?? ''} ${r.tags.join(' ')}`.toLowerCase().includes(s)) return false
  for (const f of spec.filters ?? []) {
    const raw = value(r, f.col)
    // money filters are written in dollars, like the server's grid_column('amount')
    const v = f.col === 'amount' && typeof raw === 'number' ? raw / 100 : raw
    const t = asText(v)
    const want = f.value
    switch (f.op) {
      case 'eq': if (want === null ? v !== null : t !== String(want)) return false; break
      case 'neq': if (t === String(want)) return false; break
      case 'in': if (t === null || !(want as unknown[]).map(String).includes(t)) return false; break
      case 'not_in': if (t !== null && (want as unknown[]).map(String).includes(t)) return false; break
      case 'contains': if (t === null || !t.toLowerCase().includes(String(want).toLowerCase())) return false; break
      case 'has_tag': if (!r.tags.includes(String(want))) return false; break
      case 'gte': if (v === null || compareValues(v, want) < 0) return false; break
      case 'lte': if (v === null || compareValues(v, want) > 0) return false; break
      case 'is_null': if (v !== null) return false; break
      case 'not_null': if (v === null) return false; break
    }
  }
  return true
}

function compareValues(a: unknown, b: unknown): number {
  if (typeof a === 'number') return a - Number(b)
  if (typeof a === 'boolean') return Number(a) - Number(b === true || b === 'true')
  return String(a).localeCompare(String(b))
}

export function sortRows(rows: GridRow[], sort: Sort[] = []): GridRow[] {
  const keys: Sort[] = [...sort, { col: 'txn_date', desc: true }]
  return rows.slice().sort((a, b) => {
    for (const k of keys) {
      const x = value(a, k.col), y = value(b, k.col)
      if (x === y) continue
      if (x === null) return 1 // nulls last either way, as in the database
      if (y === null) return -1
      const c = compareValues(Array.isArray(x) ? x.join(',') : x, Array.isArray(y) ? y.join(',') : y)
      if (c !== 0) return k.desc ? -c : c
    }
    return a.statement_id.localeCompare(b.statement_id) || a.seq - b.seq
  })
}

export interface ColumnStats { col: ColumnId; count: number; filled: number; distinct: number; sum: number | null; avg: number | null; min: string | number | null; max: string | number | null }

/** Live stats for the selection bar: numbers get sum/avg/min/max; text and dates get distinct and earliest/latest. */
export function columnStats(rows: GridRow[], col: ColumnId): ColumnStats {
  const meta = COLUMN[col]
  const numeric = meta.kind === 'money' || meta.kind === 'number'
  const vals = rows.map((r) => value(r, col)).filter((v) => v !== null && !(Array.isArray(v) && v.length === 0))
  const keyed = vals.map((v) => (Array.isArray(v) ? v.join(', ') : v))
  const distinct = new Set(keyed.map(String)).size
  if (numeric) {
    const nums = keyed as number[]
    const sum = nums.reduce((a, b) => a + b, 0)
    return { col, count: rows.length, filled: nums.length, distinct, sum, avg: nums.length ? sum / nums.length : null,
      min: nums.length ? Math.min(...nums) : null, max: nums.length ? Math.max(...nums) : null }
  }
  const strs = keyed.map(String).sort()
  return { col, count: rows.length, filled: strs.length, distinct, sum: null, avg: null, min: strs[0] ?? null, max: strs[strs.length - 1] ?? null }
}

/** Server stats arrive as text; turn them into the same shape. Money comes back in cents. */
export function fromServerStats(s: { col: string; count: string; filled: string; distinct_count: string; sum: string | null; avg: string | null; min: string | null; max: string | null }): ColumnStats {
  const col = s.col as ColumnId
  const numeric = COLUMN[col].kind === 'money' || COLUMN[col].kind === 'number'
  const n = (x: string | null) => (x === null ? null : Number(x))
  return { col, count: Number(s.count), filled: Number(s.filled), distinct: Number(s.distinct_count), sum: n(s.sum), avg: n(s.avg),
    min: numeric ? n(s.min) : s.min, max: numeric ? n(s.max) : s.max }
}

/** What a saved view stores. Anything missing falls back to the default layout. */
export interface ViewLayout {
  columnOrder?: ColumnId[]
  columnVisibility?: Partial<Record<ColumnId, boolean>>
  columnSizing?: Partial<Record<ColumnId, number>>
  columnPinning?: { left?: ColumnId[]; right?: ColumnId[] }
  sort?: Sort[]
  filters?: Filter[]
  search?: string
  groupBy?: ColumnId | null
}

export const DEFAULT_LAYOUT: Required<ViewLayout> = {
  columnOrder: COLUMNS.map((c) => c.id),
  columnVisibility: Object.fromEntries(COLUMNS.map((c) => [c.id, !c.hidden])),
  columnSizing: {},
  columnPinning: { left: ['txn_date'], right: [] },
  sort: [{ col: 'txn_date', desc: true }],
  filters: [],
  search: '',
  groupBy: null,
}

/** Fills in a saved layout, dropping columns that no longer exist and adding new ones at the end. */
export function normalizeLayout(l: ViewLayout | null | undefined): Required<ViewLayout> {
  const known = new Set(COLUMNS.map((c) => c.id))
  const order = (l?.columnOrder ?? []).filter((c) => known.has(c))
  for (const c of DEFAULT_LAYOUT.columnOrder) if (!order.includes(c)) order.push(c)
  return {
    columnOrder: order,
    columnVisibility: { ...DEFAULT_LAYOUT.columnVisibility, ...(l?.columnVisibility ?? {}) },
    columnSizing: { ...(l?.columnSizing ?? {}) },
    columnPinning: { left: (l?.columnPinning?.left ?? DEFAULT_LAYOUT.columnPinning.left!).filter((c) => known.has(c)), right: (l?.columnPinning?.right ?? []).filter((c) => known.has(c)) },
    sort: (l?.sort ?? DEFAULT_LAYOUT.sort).filter((s) => known.has(s.col)),
    filters: (l?.filters ?? []).filter((f) => known.has(f.col)),
    search: l?.search ?? '',
    groupBy: l?.groupBy && known.has(l.groupBy) ? l.groupBy : null,
  }
}
