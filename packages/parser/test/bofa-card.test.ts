import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { extractPdf } from '../src/extract'
import { parseStatement } from '../src/parse'

const fixture = join(import.meta.dirname, '../../../fixtures/bofa/bofa-business-card-2026-11.pdf')

describe('Bank of America business credit card (real statement, redacted)', () => {
  it('reads every row with the right sign and proves it against the bank’s figures', async () => {
    const ex = await extractPdf(new Uint8Array(readFileSync(fixture)))
    const r = parseStatement(ex.pages)!
    const st = r.statement
    expect(st).toMatchObject({ bank: 'bofa', accountType: 'credit_card', parser: 'bofa-card-v1', last4: '8386', periodStart: '2026-10-12', periodEnd: '2026-11-11' })
    expect(st.printed).toMatchObject({ openingCents: -1436576, closingCents: -929886, creditsCents: 1000000, debitsCents: 466021, feesCents: 27289 })
    const t = st.transactions
    expect(t).toHaveLength(28)
    // the $10,000 card payment is money in, not a purchase
    expect(t[0]).toMatchObject({ date: '2026-11-05', postedDate: '2026-11-05', amountCents: 1000000, type: 'transfer', section: 'Payments and other credits' })
    expect(t[1]).toMatchObject({ date: '2026-11-11', amountCents: -27289, type: 'fee', section: 'Finance charge' })
    expect(t[2]).toMatchObject({ date: '2026-10-09', postedDate: '2026-10-12', amountCents: -4999, type: 'debit', group: 'Card ••3068', descriptionRaw: 'NUMEO AI RENTON WA' })
    expect(t[27]).toMatchObject({ date: '2026-11-09', amountCents: -4999 })
    expect(t.filter((x) => x.amountCents > 0)).toHaveLength(1)
    expect(t.reduce((a, x) => a + x.amountCents, 0)).toBe(-929886 + 1436576)
    for (const c of r.checks) expect(c, c.detail).toMatchObject({ ok: true })
    expect(r.checks.map((c) => c.id)).toEqual(expect.arrayContaining(['balance', 'summary', 'section_totals', 'subtotals', 'leftovers', 'signs']))
    expect(r.complete).toBe(true)
  })
})

describe('the general reader on the same card statement', () => {
  it('reads the card payment as money in and the card balances, not the rewards balance', async () => {
    const { parseGeneric } = await import('../src/generic')
    const { reconcile } = await import('../src/reconcile')
    const ex = await extractPdf(new Uint8Array(readFileSync(fixture)))
    const st = parseGeneric(ex.pages)!
    expect(st.printed).toMatchObject({ openingCents: -1436576, closingCents: -929886 })
    const pay = st.transactions.find((t) => /PAYMENT FROM/.test(t.descriptionRaw))!
    expect(pay.amountCents).toBe(1000000)
    expect(st.transactions.filter((t) => t.amountCents > 0)).toHaveLength(1)
    expect(reconcile(st).checks.find((c) => c.id === 'balance')!.ok).toBe(true)
  })
})

describe('a missing row is caught', () => {
  it('fails the balance and section checks when the payment line is lost', async () => {
    const ex = await extractPdf(new Uint8Array(readFileSync(fixture)))
    const pages = ex.pages.map((p) => ({ ...p, items: p.items.filter((i) => !/PAYMENT FROM|10,000\.00$/.test(i.str) || /TOTAL|\$/.test(i.str)) }))
    const r = parseStatement(pages)!
    expect(r.statement.parser).toBe('bofa-card-v1')
    expect(r.statement.transactions).toHaveLength(27)
    expect(r.complete).toBe(false)
    expect(r.checks.find((c) => c.id === 'balance')!.ok).toBe(false)
  })
})
