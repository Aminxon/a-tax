import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { extractPdf } from '../src/extract'
import { parseGeneric } from '../src/generic'
import { reconcile } from '../src/reconcile'
import type { ExtractedPage, TextItem } from '../src/lines'

const fx = (p: string) => join(import.meta.dirname, '../../../fixtures', p)

describe('general reader on real statements (as if their bank were unknown)', () => {
  for (const [file, rows] of [['bofa/bofa-business-checking-2026-01.pdf', 75], ['bofa/bofa-business-checking-2026-02.pdf', 57], ['chase/chase-credit-card-2026-11.pdf', 2]] as const) {
    it(`${file}: every row, balance proven, nothing left over`, async () => {
      const ex = await extractPdf(new Uint8Array(readFileSync(fx(file))))
      const st = parseGeneric(ex.pages)!
      expect(st.parser).toBe('generic-v1')
      expect(st.transactions).toHaveLength(rows)
      const r = reconcile(st)
      expect(r.checks.find((c) => c.id === 'balance')).toMatchObject({ ok: true })
      expect(st.leftovers).toEqual([])
    })
  }
})

/** Lays out columns like a statement with Deposits / Withdrawals / Balance columns. */
function page(rows: (string | (string | null)[])[]): ExtractedPage {
  const items: TextItem[] = []
  const cols = [30, 90, 400, 470, 540]
  let y = 760
  for (const r of rows) {
    if (typeof r === 'string') items.push({ str: r, x: 30, y, w: r.length * 4, h: 8 })
    else r.forEach((c, i) => { if (c) items.push({ str: c, x: i >= 2 ? cols[i] + 40 - c.length * 4 : cols[i], y, w: i >= 2 ? c.length * 4 : c.length * 4, h: 8 }) })
    y -= 10
  }
  return { pageNo: 1, width: 612, height: 792, hasText: true, text: rows.map((r) => (typeof r === 'string' ? r : r.filter(Boolean).join(' '))).join('\n'), items }
}

describe('general reader on an unseen layout', () => {
  const header = ['Date', 'Description', 'Deposits', 'Withdrawals', 'Balance']
  const base = [
    'Statement period 03/01/2026 - 03/31/2026',
    'Beginning balance on 3/1 $1,000.00',
    'Ending balance on 3/31 $1,170.50',
    header,
  ]
  it('uses the running balance for the sign, and the column when there is no balance on the row', () => {
    const st = parseGeneric([page([...base,
      ['3/2', 'PAYROLL ACME CORP', '500.00', null, null],
      ['3/2', 'GROCERY STORE 123', null, '79.50', '1,420.50'],
      ['3/9', 'ELECTRIC CO', null, '250.00', '1,170.50'],
    ])])!
    expect(st.transactions.map((t) => [t.date, t.amountCents])).toEqual([['2026-03-02', 50000], ['2026-03-02', -7950], ['2026-03-09', -25000]])
    expect(reconcile(st).checks.find((c) => c.id === 'balance')!.ok).toBe(true)
  })
  it('a missing row is caught by the balance check', () => {
    const st = parseGeneric([page([...base,
      ['3/2', 'PAYROLL ACME CORP', '500.00', null, null],
      ['3/9', 'ELECTRIC CO', null, '250.00', '1,170.50'],
    ])])!
    expect(reconcile(st).complete).toBe(false)
  })
})
