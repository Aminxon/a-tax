import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { extractPdf, type Extracted } from '../src/extract'
import { parseStatement } from '../src/parse'
import { reconcile } from '../src/reconcile'

const dir = join(import.meta.dirname, '../../../fixtures/bofa')
const load = async (f: string) => extractPdf(new Uint8Array(readFileSync(join(dir, f))))

/** Each fixture with the figures printed on it, typed in by hand from the PDF. */
const CASES = [
  { file: 'bofa-business-checking-2026-01.pdf', rows: 75, credits: 9, debits: 66, fees: 3, opening: 240064, closing: 448557, creditsCents: 1346959, debitsCents: 1136216, feesCents: 2250, card: -224379, start: '2026-01-01', end: '2026-01-31', ledger: 18 },
  { file: 'bofa-business-checking-2026-02.pdf', rows: 57, credits: 7, debits: 50, fees: 3, opening: 448557, closing: 488560, creditsCents: 1233514, debitsCents: 1190511, feesCents: 3000, card: -111976, start: '2026-02-01', end: '2026-02-28', ledger: 18 },
]

for (const c of CASES) {
  describe(`Bank of America ${c.file}`, () => {
    let ex: Extracted
    beforeAll(async () => { ex = await load(c.file) })

    it('reads every transaction and proves it with every check', () => {
      const r = parseStatement(ex.pages)!
      const st = r.statement
      expect(st.bank).toBe('bofa')
      expect(st.periodStart).toBe(c.start)
      expect(st.periodEnd).toBe(c.end)
      expect(st.transactions).toHaveLength(c.rows)
      expect(st.transactions.filter((t) => t.amountCents > 0)).toHaveLength(c.credits)
      expect(st.transactions.filter((t) => t.amountCents < 0)).toHaveLength(c.debits)
      expect(st.transactions.filter((t) => t.type === 'fee')).toHaveLength(c.fees)
      expect(st.printed).toMatchObject({ openingCents: c.opening, closingCents: c.closing, creditsCents: c.creditsCents, debitsCents: c.debitsCents, feesCents: c.feesCents, creditCount: c.credits, debitCount: c.debits })
      expect(st.printed.subtotals).toEqual([{ label: 'Card ••6998', cents: c.card, group: 'Card account ••6998' }])
      expect(st.printed.dailyBalances).toHaveLength(c.ledger)
      expect(st.leftovers).toEqual([])
      for (const check of r.checks) expect(check, check.detail).toMatchObject({ ok: true })
      expect(r.checks.map((x) => x.id).sort()).toEqual(['balance', 'counts', 'daily_balances', 'leftovers', 'section_totals', 'signs', 'subtotals', 'summary'])
      expect(r.complete).toBe(true)
      // every row sits within the statement period
      for (const t of st.transactions) expect(t.date >= c.start && t.date <= c.end, t.descriptionRaw).toBe(true)
    })

    it('matches the reviewed snapshot row for row', () => {
      const rows = parseStatement(ex.pages)!.statement.transactions.map((t) => [t.date, t.amountCents, t.type, t.section, t.group, t.descriptionRaw])
      const golden = join(import.meta.dirname, 'golden', c.file.replace('.pdf', '.json'))
      if (!existsSync(golden) || process.env.UPDATE_GOLDEN) writeFileSync(golden, JSON.stringify(rows, null, 1) + '\n')
      expect(rows).toEqual(JSON.parse(readFileSync(golden, 'utf8')))
    })

    it('flags a statement with one row missing, and points at the day it happened', () => {
      const r = parseStatement(ex.pages)!
      const victim = 10
      const dropped = r.statement.transactions[victim]
      const broken = reconcile({ ...r.statement, transactions: r.statement.transactions.filter((_, i) => i !== victim) })
      expect(broken.complete).toBe(false)
      const bal = broken.checks.find((x) => x.id === 'balance')!
      expect(bal.ok).toBe(false)
      expect(bal.detail).toContain('A missing or misread row')
      const daily = broken.checks.find((x) => x.id === 'daily_balances')!
      expect(daily.ok).toBe(false)
      expect(daily.detail).toContain(dropped.date)
    })

    it('flags a misread amount (one cent off) on a single row', () => {
      const r = parseStatement(ex.pages)!
      const tx = r.statement.transactions.map((t, i) => (i === 3 ? { ...t, amountCents: t.amountCents - 1 } : t))
      const broken = reconcile({ ...r.statement, transactions: tx })
      expect(broken.complete).toBe(false)
      expect(broken.checks.find((x) => x.id === 'balance')!.ok).toBe(false)
    })

    it('reports a transaction line it could not read instead of dropping it', () => {
      // Remove the amount from one row's text items; the line must come back as a leftover.
      const pages = structuredClone(ex.pages)
      const page = pages.find((p) => p.pageNo === 4)!
      const amountItem = page.items.find((it) => /^-\d{1,3}(,\d{3})*\.\d{2}$/.test(it.str.trim()))!
      amountItem.str = 'N/A'
      const r = parseStatement(pages)!
      expect(r.complete).toBe(false)
      expect(r.statement.leftovers.length).toBeGreaterThan(0)
      expect(r.checks.find((x) => x.id === 'leftovers')!.ok).toBe(false)
    })
  })
}

describe('non-Bank of America text', () => {
  it('is not claimed by the Bank of America parser', () => {
    const page = { pageNo: 1, width: 612, height: 792, hasText: true, text: 'Wells Fargo Everyday Checking', items: [{ str: 'Wells Fargo Everyday Checking', x: 36, y: 700, w: 100, h: 10 }] }
    expect(parseStatement([page])).toBeNull()
  })
})
