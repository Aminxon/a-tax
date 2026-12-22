import type { DetailColumn, ReportDef, TemplateId } from './types'

const BASE_COLUMNS: DetailColumn[] = ['txn_date', 'description', 'category', 'member', 'account', 'amount']

export interface Template { id: TemplateId; name: string; blurb: string; def: ReportDef }

/** The built-in starting points. Every one can be changed and saved as a new report. */
export const TEMPLATES: Template[] = [
  {
    id: 'monthly', name: 'Monthly expense summary', blurb: 'Spending per month, split by category.',
    def: { range: { preset: 'this_year' }, flow: 'expenses', groupBy: ['month', 'category'], columns: BASE_COLUMNS, subtotals: true, charts: true },
  },
  {
    id: 'category', name: 'Category breakdown', blurb: 'Where the money went, largest category first.',
    def: { range: { preset: 'this_year' }, flow: 'expenses', groupBy: ['category'], columns: BASE_COLUMNS, subtotals: true, charts: true },
  },
  {
    id: 'tax', name: 'Tax-deductible expenses', blurb: 'Everything marked tax-deductible, by category.',
    def: { range: { preset: 'last_year' }, flow: 'expenses', taxDeductible: true, groupBy: ['category'], columns: [...BASE_COLUMNS, 'notes', 'receipt'], subtotals: true, charts: true },
  },
  {
    id: 'business', name: 'Business vs personal', blurb: 'Business and personal spending side by side.',
    def: { range: { preset: 'this_year' }, flow: 'expenses', groupBy: ['business_use', 'category'], columns: [...BASE_COLUMNS, 'business_use'], subtotals: true, charts: true },
  },
  {
    id: 'member', name: 'Per-member spending', blurb: 'What each person spent, by category.',
    def: { range: { preset: 'this_year' }, flow: 'expenses', groupBy: ['member', 'category'], columns: BASE_COLUMNS, subtotals: true, charts: true },
  },
  {
    id: 'year_end', name: 'Year-end accountant package',
    blurb: 'Schedule C line totals, every transaction, and the list of source statements.',
    def: {
      range: { preset: 'last_year' }, flow: 'all', groupBy: ['schedule_c'],
      columns: ['txn_date', 'description', 'merchant', 'category', 'member', 'account', 'tax_deductible', 'business_use', 'notes', 'statement', 'amount'],
      subtotals: true, charts: false, scheduleC: true, statementList: true,
    },
  },
]

export const CUSTOM_DEF: ReportDef = { range: { preset: 'this_month' }, flow: 'all', groupBy: ['category'], columns: BASE_COLUMNS, subtotals: true, charts: true }

export function templateDef(id: TemplateId): ReportDef {
  const t = TEMPLATES.find((x) => x.id === id)
  return structuredClone(t ? t.def : CUSTOM_DEF)
}

/** Fills in anything missing from a stored definition, so older saved reports keep working. */
export function normalizeDef(raw: unknown): ReportDef {
  const d = (raw && typeof raw === 'object' ? raw : {}) as Partial<ReportDef>
  const arr = (v: unknown) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, 500) as string[] : [])
  return {
    range: d.range && typeof d.range === 'object' ? { preset: d.range.preset ?? 'this_month', from: d.range.from ?? null, to: d.range.to ?? null } : { preset: 'this_month' },
    households: arr(d.households).slice(0, 20), members: arr(d.members), accounts: arr(d.accounts), categories: arr(d.categories), tags: arr(d.tags), folders: arr(d.folders),
    subfolders: d.subfolders ?? true,
    flow: d.flow === 'expenses' || d.flow === 'income' ? d.flow : 'all',
    includeTransfers: d.includeTransfers ?? false,
    taxDeductible: typeof d.taxDeductible === 'boolean' ? d.taxDeductible : null,
    businessUse: d.businessUse === 'business' || d.businessUse === 'personal' ? d.businessUse : null,
    reimbursable: typeof d.reimbursable === 'boolean' ? d.reimbursable : null,
    groupBy: arr(d.groupBy).slice(0, 2) as ReportDef['groupBy'],
    columns: (arr(d.columns).length ? arr(d.columns) : BASE_COLUMNS) as DetailColumn[],
    subtotals: d.subtotals ?? true,
    charts: d.charts ?? true,
    scheduleC: d.scheduleC ?? false,
    statementList: d.statementList ?? false,
  }
}
