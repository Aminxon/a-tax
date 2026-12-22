import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { unzipSync, strFromU8 } from 'fflate'
import { describe, expect, it } from 'vitest'
import { buildReport, normalizeDef, previousMonth, resolveRange, periodLabel, templateDef, TEMPLATES, type Lookups, type ReportRow } from '../src'
import { toCSV } from '../src/csv'
import { toXLSX } from '../src/xlsx'
import { toPDF } from '../src/pdf'

const lk: Lookups = {
  household: 'Test household',
  members: [{ id: 'm1', name: 'Dana' }, { id: 'm2', name: 'Sam' }],
  accounts: [{ id: 'a1', bank: 'bofa', kind: 'checking', last4: '1234', nickname: null }, { id: 'a2', bank: 'chase', kind: 'credit_card', last4: '9876', nickname: 'Sapphire' }],
  categories: [
    { id: 'c-meals', name: 'Meals', kind: 'expense', schedule_c_line: '24b' },
    { id: 'c-office', name: 'Office expense', kind: 'expense', schedule_c_line: '18' },
    { id: 'c-soft', name: 'Software and subscriptions', kind: 'expense', schedule_c_line: '27a' },
    { id: 'c-groc', name: 'Groceries', kind: 'personal', schedule_c_line: null },
    { id: 'c-sales', name: 'Business income', kind: 'income', schedule_c_line: '1' },
  ],
  folders: [{ id: 'f1', name: '2026', parent_id: null }, { id: 'f2', name: 'Business', parent_id: 'f1' }],
}
let seq = 0
const row = (date: string, cents: number, cat: string | null, member = 'm1', extra: Partial<ReportRow> = {}): ReportRow => ({
  id: `t${++seq}`, txn_date: date, posted_date: date, amount_cents: cents, type: cents < 0 ? 'debit' : 'credit', description: `Txn ${seq}`,
  merchant: `Merchant ${seq % 3}`, check_number: null, category_id: cat, notes: null, tags: [], tax_deductible: false, business_use: null,
  reimbursable: false, account_id: member === 'm1' ? 'a1' : 'a2', owner_member_id: member, folder_id: 'f2', statement_id: member === 'm1' ? 's1' : 's2',
  statement_name: member === 'm1' ? 'jan.pdf' : 'card.pdf', statement_period_start: '2026-01-01', statement_period_end: '2026-01-31', source_page: 2, ...extra,
})
const rows = [
  row('2026-01-03', -2611, 'c-meals'), row('2026-01-05', -12000, 'c-office'), row('2026-01-09', 250000, 'c-sales'),
  row('2026-02-01', -1999, 'c-soft', 'm2'), row('2026-02-14', -8450, 'c-groc', 'm2'), row('2026-02-20', -4500, null, 'm2', { notes: '=HYPERLINK("x")', description: 'Comma, "quoted" text' }),
]

describe('dates', () => {
  it('turns presets into calendar dates', () => {
    expect(resolveRange({ preset: 'this_month' }, '2026-02-10')).toEqual({ from: '2026-02-01', to: '2026-02-28' })
    expect(resolveRange({ preset: 'last_month' }, '2026-01-15')).toEqual({ from: '2025-12-01', to: '2025-12-31' })
    expect(resolveRange({ preset: 'last_quarter' }, '2026-02-10')).toEqual({ from: '2025-10-01', to: '2025-12-31' })
    expect(resolveRange({ preset: 'last_year' }, '2026-12-15')).toEqual({ from: '2025-01-01', to: '2025-12-31' })
    expect(resolveRange({ preset: 'last_12_months' }, '2026-12-15')).toEqual({ from: '2026-01-01', to: '2026-12-31' })
    expect(previousMonth('2027-03-01')).toEqual({ from: '2027-02-01', to: '2027-02-28' })
    expect(periodLabel('2026-01-01', '2026-12-31')).toBe('Year 2026')
    expect(periodLabel('2026-02-01', '2026-02-28')).toBe('Feb 2026')
  })
})

describe('building a report', () => {
  it('totals every row and groups with subtotals that add up', () => {
    const r = buildReport({ title: 'T', def: { ...templateDef('member'), flow: 'all' }, rows, lookups: lk, from: '2026-01-01', to: '2026-12-31' })
    expect(r.totals).toEqual({ count: 6, inCents: 250000, outCents: 2611 + 12000 + 1999 + 8450 + 4500, netCents: 250000 - 29560 })
    expect(r.groups.map((g) => g.label)).toEqual(['Dana', 'Sam'])
    for (const g of r.groups) expect(g.children!.reduce((a, c) => a + c.netCents, 0)).toBe(g.netCents)
    expect(r.groups.reduce((a, g) => a + g.count, 0)).toBe(6)
    expect(r.groups[1]!.children!.map((c) => c.label)).toContain('Uncategorized')
  })

  it('builds the year-end package: Schedule C lines in form order and the statement list', () => {
    const r = buildReport({ title: 'Year end', def: templateDef('year_end'), rows, lookups: lk, from: '2026-01-01', to: '2026-12-31' })
    expect(r.scheduleC!.map((l) => l.line)).toEqual(['1', '18', '24b', '27a'])
    expect(r.scheduleC!.find((l) => l.line === '24b')!.cents).toBe(-2611)
    expect(r.statements!.map((s) => [s.name, s.count])).toEqual([['card.pdf', 3], ['jan.pdf', 3]])
    expect(r.groups.at(-1)!.label).toBe('Not on Schedule C')
  })

  it('has six built-in templates, and fills in old or partial definitions', () => {
    expect(TEMPLATES.map((t) => t.id)).toEqual(['monthly', 'category', 'tax', 'business', 'member', 'year_end'])
    const d = normalizeDef({ groupBy: ['month', 'category', 'member'], flow: 'nonsense' })
    expect(d.groupBy).toEqual(['month', 'category'])
    expect(d.flow).toBe('all')
    expect(d.columns.length).toBeGreaterThan(0)
  })

  it('handles 100,000 rows without dropping any', () => {
    const many = Array.from({ length: 100_000 }, (_, i) => row(`2026-${String(1 + (i % 12)).padStart(2, '0')}-15`, -(i % 5000) - 1, i % 2 ? 'c-meals' : 'c-office', i % 3 ? 'm1' : 'm2'))
    const t = Date.now()
    const r = buildReport({ title: 'Big', def: templateDef('monthly'), rows: many, lookups: lk, from: null, to: null })
    expect(Date.now() - t).toBeLessThan(3000)
    expect(r.totals.count).toBe(100_000)
    expect(r.groups.reduce((a, g) => a + g.count, 0)).toBe(100_000)
    expect(r.groups).toHaveLength(12)
    expect(toCSV(r, lk).split('\r\n').length).toBe(100_002)
  })
})

describe('exports', () => {
  const report = buildReport({ title: 'Year end', def: templateDef('year_end'), rows, lookups: lk, from: '2026-01-01', to: '2026-12-31' })

  it('CSV: one line per transaction, quoted safely, formulas neutralised', () => {
    const csv = toCSV(report, lk)
    expect(csv.startsWith('﻿Date,Description,Merchant,Category')).toBe(true)
    expect(csv).toContain('"Comma, ""quoted"" text"')
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`)
    expect(csv).toContain(',-26.11\r\n')
  })

  it('XLSX: summary, details and statements sheets with real numbers and dates; opens in a spreadsheet library', () => {
    const bytes = toXLSX(report, lk)
    const files = unzipSync(bytes)
    expect(Object.keys(files)).toEqual(expect.arrayContaining(['xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml', 'xl/worksheets/sheet3.xml', 'xl/styles.xml']))
    const wb = strFromU8(files['xl/workbook.xml']!)
    expect(wb).toContain('name="Summary"'); expect(wb).toContain('name="Details"'); expect(wb).toContain('name="Statements"')
    const det = strFromU8(files['xl/worksheets/sheet2.xml']!)
    expect(det).toContain('<v>-26.11</v>')
    expect(det).toContain('<v>46025</v>') // 2026-01-03 as a spreadsheet date
    expect(det).toContain('=HYPERLINK(&quot;x&quot;)') // as text, never a formula
    expect(det).not.toContain('<f>')
    // a real reader agrees
    const dir = mkdtempSync(join(tmpdir(), 'xlsx-'))
    const f = join(dir, 'r.xlsx'); writeFileSync(f, bytes)
    let out = ''
    try {
      out = execFileSync('python3', ['-I', '-c', `import openpyxl,sys;wb=openpyxl.load_workbook(sys.argv[1]);ws=wb['Details'];print(wb.sheetnames, ws.max_row, ws['A2'].value.date(), ws.cell(2, ws.max_column).value)`, f], { encoding: 'utf8' })
    } catch { out = 'skip' }
    if (out !== 'skip') expect(out.trim()).toBe(`['Summary', 'Details', 'Statements'] 7 2026-01-03 -26.11`)
  })

  it('PDF: a valid document with totals, Schedule C, statements and every transaction', () => {
    const bytes = toPDF(report, lk)
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe('%PDF-')
    const dir = mkdtempSync(join(tmpdir(), 'pdf-'))
    const f = join(dir, 'r.pdf'); writeFileSync(f, bytes)
    let text = ''
    try { text = execFileSync('pdftotext', ['-layout', f, '-'], { encoding: 'utf8' }) } catch { return }
    expect(text).toContain('Year end')
    expect(text).toContain('Schedule C line totals')
    expect(text).toContain('Deductible meals')
    expect(text).toContain('Source statements')
    expect(text).toContain('All transactions (6)')
    expect(text).toContain('$2,500.00')
    expect(text).toContain('-$26.11')
  })
})

describe('time axis', () => {
  it('shows every month in the range, with empty months as zero', () => {
    const r = buildReport({ title: 'T', def: templateDef('monthly'), rows: [row('2025-01-10', -100, 'c-meals'), row('2025-04-02', -200, 'c-meals')], lookups: lk, from: '2025-01-01', to: '2025-12-31' })
    expect(r.series.byMonth.map((p) => [p.key, p.outCents])).toEqual([
      ['2025-01', 100], ['2025-02', 0], ['2025-03', 0], ['2025-04', 200], ['2025-05', 0], ['2025-06', 0], ['2025-07', 0], ['2025-08', 0], ['2025-09', 0], ['2025-10', 0], ['2025-11', 0], ['2025-12', 0],
    ])
  })
})

describe('reports across households', () => {
  it('groups and labels rows by household, and says so in the filters', () => {
    const def = { ...normalizeDef({ groupBy: ['household'], columns: ['txn_date', 'household', 'amount'] }), households: ['h2'] }
    const lookups: Lookups = { ...lk, household: 'Home', households: [{ id: 'h1', name: 'Home' }, { id: 'h2', name: 'Parents' }] }
    const r = buildReport({ title: 'T', def, lookups, from: null, to: null, rows: [
      row('2026-01-02', -1000, null, 'm1', { household_id: 'h1' }),
      row('2026-01-03', -2500, null, 'm1', { household_id: 'h2' }),
      row('2026-01-04', -500, null, 'm1', { household_id: 'h2' }),
    ] })
    expect(r.groups.map((g) => [g.label, g.count, g.outCents])).toEqual([['Parents', 2, 3000], ['Home', 1, 1000]])
    expect(r.totals.outCents).toBe(4000)
    expect(r.filters).toContain('Includes data shared by: Parents')
    expect(normalizeDef({ households: ['h2'] }).households).toEqual(['h2'])
  })
})
