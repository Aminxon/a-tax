import { fmtMonth, periodLabel, RANGE_LABELS } from './range'
import type { BuiltReport, DetailColumn, GroupKey, GroupNode, Lookups, ReportDef, ReportRow, SeriesPoint } from './types'

export const GROUP_LABELS: Record<GroupKey, string> = {
  category: 'Category', merchant: 'Merchant', month: 'Month', member: 'Member', account: 'Account', folder: 'Folder',
  business_use: 'Business or personal', tax_deductible: 'Tax-deductible', schedule_c: 'Schedule C line', household: 'Household',
}
export const COLUMN_LABELS: Record<DetailColumn, string> = {
  txn_date: 'Date', description: 'Description', merchant: 'Merchant', amount: 'Amount', category: 'Category', member: 'Member',
  account: 'Account', tags: 'Tags', notes: 'Notes', tax_deductible: 'Tax-deductible', business_use: 'Business or personal',
  reimbursable: 'Reimbursable', folder: 'Folder', statement: 'Statement', type: 'Type', posted_date: 'Posted', check_number: 'Check',
  source_page: 'Page', receipt: 'Receipt', household: 'Household',
}

/** IRS Schedule C (Form 1040) line names. */
export const SCHEDULE_C: Record<string, string> = {
  '1': 'Gross receipts or sales', '6': 'Other income', '8': 'Advertising', '9': 'Car and truck expenses', '10': 'Commissions and fees',
  '11': 'Contract labor', '12': 'Depletion', '13': 'Depreciation', '14': 'Employee benefit programs', '15': 'Insurance (other than health)',
  '16a': 'Interest: mortgage', '16b': 'Interest: other', '17': 'Legal and professional services', '18': 'Office expense',
  '19': 'Pension and profit-sharing plans', '20a': 'Rent or lease: vehicles, machinery, equipment', '20b': 'Rent or lease: other business property',
  '21': 'Repairs and maintenance', '22': 'Supplies', '23': 'Taxes and licenses', '24a': 'Travel', '24b': 'Deductible meals',
  '25': 'Utilities', '26': 'Wages', '27a': 'Other expenses', '30': 'Business use of home',
}
const lineOrder = (l: string) => { const n = parseFloat(l); return n * 10 + (l.endsWith('b') ? 1 : 0) }

export const money = (cents: number) => {
  const s = (Math.abs(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return `${cents < 0 ? '−' : ''}$${s}`
}

export interface Names {
  member: (id: string | null) => string
  account: (id: string | null) => string
  category: (id: string | null) => string
  folder: (id: string | null) => string
  scheduleLine: (categoryId: string | null) => string | null
  categoryKind: (id: string | null) => string | null
  household: (id: string | null | undefined) => string
}

export function names(lk: Lookups): Names {
  const mem = new Map(lk.members.map((x) => [x.id, x.name]))
  const acc = new Map(lk.accounts.map((a) => [a.id, a.nickname || [bankName(a.bank), a.kind === 'credit_card' ? 'card' : a.kind, a.last4 ? `••${a.last4}` : ''].filter(Boolean).join(' ')]))
  const cat = new Map(lk.categories.map((c) => [c.id, c]))
  const fol = new Map(lk.folders.map((f) => [f.id, f]))
  const hh = new Map((lk.households ?? []).map((h) => [h.id, h.name]))
  const path = (id: string): string => { const f = fol.get(id); if (!f) return 'Deleted folder'; return f.parent_id && fol.has(f.parent_id) ? `${path(f.parent_id)} › ${f.name}` : f.name }
  return {
    member: (id) => (id && mem.get(id)) || 'Former member',
    account: (id) => (id ? acc.get(id) ?? 'Unknown account' : 'No account'),
    category: (id) => (id ? cat.get(id)?.name ?? 'Deleted category' : 'Uncategorized'),
    folder: (id) => (id ? path(id) : 'No folder'),
    scheduleLine: (id) => (id ? cat.get(id)?.schedule_c_line ?? null : null),
    categoryKind: (id) => (id ? cat.get(id)?.kind ?? null : null),
    household: (id) => (id && hh.get(id)) || lk.household || 'This household',
  }
}

const BANKS: Record<string, string> = { bofa: 'Bank of America', chase: 'Chase', wells: 'Wells Fargo', citi: 'Citi', capitalone: 'Capital One', usbank: 'U.S. Bank', pnc: 'PNC', td: 'TD Bank', amex: 'American Express', discover: 'Discover' }
export const bankName = (b: string | null) => (b ? BANKS[b] ?? b : '')

function groupKey(g: GroupKey, r: ReportRow, n: Names): [string, string] {
  switch (g) {
    case 'category': return [r.category_id ?? '', n.category(r.category_id)]
    case 'merchant': { const v = (r.merchant || r.description || '').trim(); return [v.toUpperCase(), v || 'Unknown'] }
    case 'month': { const k = r.txn_date.slice(0, 7); return [k, fmtMonth(k)] }
    case 'member': return [r.owner_member_id, n.member(r.owner_member_id)]
    case 'account': return [r.account_id ?? '', n.account(r.account_id)]
    case 'folder': return [r.folder_id ?? '', n.folder(r.folder_id)]
    case 'business_use': return [r.business_use ?? '', r.business_use === 'business' ? 'Business' : r.business_use === 'personal' ? 'Personal' : 'Not marked']
    case 'tax_deductible': return [String(r.tax_deductible), r.tax_deductible ? 'Tax-deductible' : 'Not tax-deductible']
    case 'schedule_c': { const l = n.scheduleLine(r.category_id); return [l ?? '', l ? `Line ${l} · ${SCHEDULE_C[l] ?? ''}` : 'Not on Schedule C'] }
    case 'household': return [r.household_id ?? '', n.household(r.household_id)]
  }
}

function add(node: { count: number; inCents: number; outCents: number; netCents: number }, cents: number) {
  node.count++
  node.netCents += cents
  if (cents >= 0) node.inCents += cents
  else node.outCents -= cents
}

function groupRows(rows: ReportRow[], levels: GroupKey[], n: Names): GroupNode[] {
  if (!levels.length) return []
  const [g, ...rest] = levels as [GroupKey, ...GroupKey[]]
  const map = new Map<string, { node: GroupNode; rows: ReportRow[] }>()
  for (const r of rows) {
    const [key, label] = groupKey(g, r, n)
    let e = map.get(key)
    if (!e) map.set(key, e = { node: { key, label, count: 0, inCents: 0, outCents: 0, netCents: 0 }, rows: [] })
    add(e.node, r.amount_cents)
    e.rows.push(r)
  }
  const out = [...map.values()].map(({ node, rows }) => (rest.length ? { ...node, children: groupRows(rows, rest, n) } : node))
  if (g === 'month') out.sort((a, b) => a.key.localeCompare(b.key))
  else if (g === 'schedule_c') out.sort((a, b) => (a.key ? lineOrder(a.key) : 1e9) - (b.key ? lineOrder(b.key) : 1e9))
  else out.sort((a, b) => Math.abs(b.netCents) - Math.abs(a.netCents) || a.label.localeCompare(b.label))
  return out
}

function series(rows: ReportRow[], g: GroupKey, n: Names, top = 0): SeriesPoint[] {
  const nodes = groupRows(rows, [g], n).map((x) => ({ key: x.key, label: x.label, outCents: x.outCents, inCents: x.inCents }))
  if (g === 'month') return nodes
  nodes.sort((a, b) => b.outCents - a.outCents || b.inCents - a.inCents)
  if (!top || nodes.length <= top) return nodes
  const rest = nodes.slice(top - 1)
  return [...nodes.slice(0, top - 1), { key: '__other', label: `${rest.length} more`, outCents: rest.reduce((a, x) => a + x.outCents, 0), inCents: rest.reduce((a, x) => a + x.inCents, 0) }]
}

/** A time axis has every month in it, including months with nothing, so gaps read as zero. */
function fillMonths(pts: SeriesPoint[], from: string | null, to: string | null): SeriesPoint[] {
  if (!pts.length) return pts
  const start = (from ?? pts[0]!.key).slice(0, 7)
  const endKey = (to ?? pts[pts.length - 1]!.key).slice(0, 7)
  const lastData = pts[pts.length - 1]!.key
  // months that haven't happened yet are left off, but never months that have data
  const thisMonth = new Date().toISOString().slice(0, 7)
  const end = [endKey < thisMonth ? endKey : thisMonth, lastData].sort().pop()!
  const by = new Map(pts.map((p) => [p.key, p]))
  const out: SeriesPoint[] = []
  let [y, m] = start.split('-').map(Number) as [number, number]
  for (let i = 0; i < 240; i++) {
    const k = `${y}-${String(m).padStart(2, '0')}`
    if (k > end) break
    out.push(by.get(k) ?? { key: k, label: fmtMonth(k), outCents: 0, inCents: 0 })
    if (++m > 12) { m = 1; y++ }
  }
  return out
}

/** Describes the filters in words, for the report header and exports. */
export function describeFilters(def: ReportDef, lk: Lookups): string[] {
  const n = names(lk)
  const out: string[] = []
  const list = (ids: string[] | undefined, f: (id: string) => string, label: string) => {
    if (ids?.length) out.push(`${label}: ${ids.slice(0, 6).map(f).join(', ')}${ids.length > 6 ? ` and ${ids.length - 6} more` : ''}`)
  }
  if (def.flow === 'expenses') out.push('Money out only')
  if (def.flow === 'income') out.push('Money in only')
  if (!def.includeTransfers) out.push('Transfers between accounts left out')
  list(def.households, (id) => n.household(id), 'Includes data shared by')
  if (def.households?.length && (def.members?.length || def.accounts?.length || def.folders?.length)) out.push('Member, account and folder filters apply to this household only')
  list(def.members, n.member, 'Members')
  list(def.accounts, n.account, 'Accounts')
  list(def.categories, n.category, 'Categories')
  list(def.folders, n.folder, def.subfolders === false ? 'Folders' : 'Folders (and subfolders)')
  if (def.tags?.length) out.push(`Tagged: ${def.tags.join(', ')}`)
  if (def.taxDeductible === true) out.push('Tax-deductible only')
  if (def.taxDeductible === false) out.push('Not tax-deductible')
  if (def.businessUse) out.push(def.businessUse === 'business' ? 'Business only' : 'Personal only')
  if (def.reimbursable === true) out.push('Reimbursable only')
  if (def.reimbursable === false) out.push('Not reimbursable')
  out.push('Duplicates from overlapping statements left out')
  return out
}

export interface BuildInput { title: string; def: ReportDef; rows: ReportRow[]; lookups: Lookups; from: string | null; to: string | null; now?: Date }

/** Totals, groups with subtotals, chart series and extras for a report. Every row counts: nothing is sampled or capped. */
export function buildReport({ title, def, rows, lookups, from, to, now = new Date() }: BuildInput): BuiltReport {
  const n = names(lookups)
  const sorted = [...rows].sort((a, b) => a.txn_date.localeCompare(b.txn_date) || a.statement_id.localeCompare(b.statement_id))
  const totals = { count: 0, inCents: 0, outCents: 0, netCents: 0 }
  for (const r of sorted) add(totals, r.amount_cents)

  let scheduleC: BuiltReport['scheduleC'] = null
  if (def.scheduleC) {
    const lines = new Map<string, { line: string; label: string; categories: Set<string>; count: number; cents: number }>()
    for (const r of sorted) {
      const l = n.scheduleLine(r.category_id)
      if (!l) continue
      let e = lines.get(l)
      if (!e) lines.set(l, e = { line: l, label: SCHEDULE_C[l] ?? `Line ${l}`, categories: new Set(), count: 0, cents: 0 })
      e.categories.add(n.category(r.category_id)); e.count++; e.cents += r.amount_cents
    }
    scheduleC = [...lines.values()].sort((a, b) => lineOrder(a.line) - lineOrder(b.line)).map((e) => ({ ...e, categories: [...e.categories].sort() }))
  }

  let statements: BuiltReport['statements'] = null
  if (def.statementList) {
    const m = new Map<string, NonNullable<BuiltReport['statements']>[number]>()
    for (const r of sorted) {
      let e = m.get(r.statement_id)
      if (!e) m.set(r.statement_id, e = { id: r.statement_id, name: r.statement_name, account: n.account(r.account_id), periodStart: r.statement_period_start ?? null, periodEnd: r.statement_period_end ?? null, count: 0, netCents: 0 })
      e.count++; e.netCents += r.amount_cents
    }
    statements = [...m.values()].sort((a, b) => (a.periodStart ?? '').localeCompare(b.periodStart ?? '') || a.name.localeCompare(b.name))
  }

  return {
    title,
    household: lookups.household ?? null,
    from, to,
    periodLabel: def.range.preset === 'custom' || def.range.preset === 'all' ? periodLabel(from, to) : `${RANGE_LABELS[def.range.preset]} · ${periodLabel(from, to)}`,
    generatedAt: now.toISOString(),
    filters: describeFilters(def, lookups),
    totals,
    groupBy: def.groupBy,
    groups: def.groupBy.length ? groupRows(sorted, def.groupBy, n) : [],
    series: {
      byMonth: fillMonths(series(sorted, 'month', n), from, to),
      byCategory: series(sorted, 'category', n, 12),
      byMember: series(sorted, 'member', n, 10),
    },
    scheduleC,
    statements,
    columns: def.columns.map((id) => ({ id, label: COLUMN_LABELS[id] })),
    rows: sorted,
    charts: def.charts,
  }
}

/** A detail cell as text, the way every export shows it. Amounts stay numbers where the format allows. */
export function cellText(col: DetailColumn, r: ReportRow, n: Names): string {
  switch (col) {
    case 'txn_date': return r.txn_date
    case 'posted_date': return r.posted_date ?? ''
    case 'description': return r.description
    case 'merchant': return r.merchant ?? ''
    case 'amount': return (r.amount_cents / 100).toFixed(2)
    case 'category': return n.category(r.category_id)
    case 'member': return n.member(r.owner_member_id)
    case 'account': return n.account(r.account_id)
    case 'tags': return (r.tags ?? []).join(', ')
    case 'notes': return r.notes ?? ''
    case 'tax_deductible': return r.tax_deductible ? 'Yes' : 'No'
    case 'business_use': return r.business_use === 'business' ? 'Business' : r.business_use === 'personal' ? 'Personal' : ''
    case 'reimbursable': return r.reimbursable ? 'Yes' : 'No'
    case 'folder': return r.folder_id ? n.folder(r.folder_id) : ''
    case 'statement': return r.statement_name
    case 'type': return r.type
    case 'check_number': return r.check_number ?? ''
    case 'source_page': return r.source_page == null ? '' : String(r.source_page)
    case 'receipt': return r.receipt_path ? 'Attached' : ''
    case 'household': return n.household(r.household_id)
  }
}

/** Groups flattened for tables: one line per group, children indented, with subtotal lines. */
export function flattenGroups(groups: GroupNode[], depth = 0): { depth: number; label: string; count: number; inCents: number; outCents: number; netCents: number; isParent: boolean }[] {
  const out: ReturnType<typeof flattenGroups> = []
  for (const g of groups) {
    out.push({ depth, label: g.label, count: g.count, inCents: g.inCents, outCents: g.outCents, netCents: g.netCents, isParent: !!g.children })
    if (g.children) out.push(...flattenGroups(g.children, depth + 1))
  }
  return out
}

/** A safe file name for exports. */
export const fileBase = (r: BuiltReport) => `${r.title} ${r.from ?? ''} ${r.to ?? ''}`.trim().replace(/[^\w\- ]+/g, '').replace(/\s+/g, '-').slice(0, 80) || 'report'
