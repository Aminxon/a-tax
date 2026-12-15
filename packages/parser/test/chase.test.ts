import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { extractPdf } from '../src/extract'
import { parseStatement } from '../src/parse'
import type { ExtractedPage, TextItem } from '../src/lines'

const fixture = join(import.meta.dirname, '../../../fixtures/chase/chase-credit-card-2026-11.pdf')

describe('Chase credit card (real statement, redacted)', () => {
  it('reads every row and proves it against the account summary', async () => {
    const ex = await extractPdf(new Uint8Array(readFileSync(fixture)))
    const r = parseStatement(ex.pages)!
    const st = r.statement
    expect(st).toMatchObject({ bank: 'chase', accountType: 'credit_card', last4: '6802', periodStart: '2026-10-20', periodEnd: '2026-11-19' })
    expect(st.printed).toMatchObject({ openingCents: -1418078, closingCents: -1401605, creditsCents: 50000, debitsCents: 0, feesCents: 33527 })
    expect(st.transactions.map((t) => [t.date, t.amountCents, t.type, t.descriptionRaw])).toEqual([
      ['2026-11-13', 50000, 'transfer', 'Payment Thank You-Mobile'],
      ['2026-11-19', -33527, 'fee', 'PURCHASE INTEREST CHARGE'],
    ])
    for (const c of r.checks) expect(c, c.detail).toMatchObject({ ok: true })
    expect(r.complete).toBe(true)
  })
})

/** Builds pages from lines of text, laid out like a Chase statement (one item per column). */
function page(pageNo: number, rows: (string | [string, string, string])[]): ExtractedPage {
  const items: TextItem[] = []
  let y = 760
  for (const r of rows) {
    if (typeof r === 'string') items.push({ str: r, x: r.startsWith('  ') ? 60 : 26, y, w: r.length * 4, h: 8 })
    else {
      items.push({ str: r[0], x: 27, y, w: 20, h: 8 })
      items.push({ str: r[1], x: 80, y, w: r[1].length * 4, h: 8 })
      items.push({ str: r[2], x: 560, y, w: 30, h: 8 })
    }
    y -= 10
  }
  return { pageNo, width: 612, height: 792, hasText: true, text: rows.map((r) => (typeof r === 'string' ? r : r.join(' '))).join('\n'), items }
}

describe('Chase credit card layout: purchases across a year end, detail lines, refunds', () => {
  const summary = page(1, [
    'Manage your account online at: www.chase.com/cardhelp',
    'ACCOUNT SUMMARY', 'Account Number: XXXX XXXX XXXX 1234',
    'Previous Balance $1,000.00', 'Payment, Credits -$530.00', 'Purchases +$262.15', 'Cash Advances $0.00',
    'Balance Transfers $0.00', 'Fees Charged +$5.00', 'Interest Charged +$0.00', 'New Balance $737.15',
    'Opening/Closing Date 12/14/25 - 01/13/26',
  ])
  const activity = page(2, [
    'ACCOUNT ACTIVITY',
    'PAYMENTS AND OTHER CREDITS',
    ['12/20', 'Payment Thank You-Mobile', '-500.00'],
    ['01/05', 'AMAZON MKTPL*AB12CD3 Amzn.com/bill WA', '-30.00'],
    'PURCHASE',
    ['12/15', 'SHELL OIL 57444 LEVITTOWN PA', '45.10'],
    ['12/31', 'AMAZON MKTPL*ZZ99YY8 Amzn.com/bill WA', '187.05'],
    '  Order Number 112-1234567-7654321',
    ['01/10', 'SPOTIFY USA 877-778-1161 NY', '30.00'],
    'FEES CHARGED',
    ['01/13', 'LATE FEE', '5.00'],
    'TOTAL FEES FOR THIS PERIOD $5.00',
    'INTEREST CHARGES',
  ])

  it('gets every year right and attaches detail lines to their row', () => {
    const r = parseStatement([summary, activity])!
    const t = r.statement.transactions
    expect(t.map((x) => [x.date, x.amountCents, x.type])).toEqual([
      ['2025-12-20', 50000, 'transfer'], ['2026-01-05', 3000, 'credit'],
      ['2025-12-15', -4510, 'debit'], ['2025-12-31', -18705, 'debit'], ['2026-01-10', -3000, 'debit'],
      ['2026-01-13', -500, 'fee'],
    ])
    expect(t[3].descriptionRaw).toContain('Order Number')
    for (const c of r.checks) expect(c, c.detail).toMatchObject({ ok: true })
    expect(r.complete).toBe(true)
  })

  it('a missing purchase fails both the balance and the Purchases total', () => {
    const broken = page(2, [
      'ACCOUNT ACTIVITY', 'PAYMENTS AND OTHER CREDITS', ['12/20', 'Payment Thank You-Mobile', '-500.00'],
      ['01/05', 'AMAZON MKTPL*AB12CD3 Amzn.com/bill WA', '-30.00'], 'PURCHASE', ['12/15', 'SHELL OIL 57444 LEVITTOWN PA', '45.10'],
      ['12/31', 'AMAZON MKTPL*ZZ99YY8 Amzn.com/bill WA', '187.05'], 'FEES CHARGED', ['01/13', 'LATE FEE', '5.00'], 'INTEREST CHARGES',
    ]) // the Spotify purchase is missing
    const r = parseStatement([summary, broken])!
    expect(r.complete).toBe(false)
    const bad = r.checks.filter((c) => !c.ok).map((c) => c.id)
    expect(bad).toEqual(expect.arrayContaining(['balance', 'section_totals']))
    expect(r.checks.find((c) => c.id === 'section_totals')!.detail).toMatch(/Purchases/)
  })
})
