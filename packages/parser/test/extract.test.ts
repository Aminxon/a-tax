import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { extractPdf, ExtractError } from '../src/extract'
import { detectStatement } from '../src/detect'
import { maskAccountNumbers, maskRanges } from '../src/mask'

const fixture = (f: string) => new Uint8Array(readFileSync(join(import.meta.dirname, '../../../fixtures/bofa', f)))

describe('masking', () => {
  it('masks grouped and plain account and card numbers, keeping the last 4', () => {
    expect(maskAccountNumbers('Account number: 1234 5678 9012')).toBe('Account number: ••••9012')
    expect(maskAccountNumbers('Card 4111-1111-1111-1111 used')).toBe('Card ••••1111 used')
    expect(maskAccountNumbers('INDN:0000000012345678901234')).toBe('INDN:0000000012345678901234') // 22 digits: a reference, not an account
    expect(maskAccountNumbers('ID:5550001234 WEB')).toBe('ID:••••1234 WEB')
  })
  it('leaves amounts, dates, phone numbers and short numbers alone', () => {
    const s = '01/02/26 PAYROLL 1,750.00 -11,362.16 $2,400.64 call 800-922-0204 CKCD 5942 #000820319'
    expect(maskAccountNumbers(s)).toBe(s)
  })
})

describe('detection', () => {
  it('recognizes common banks and statement types', () => {
    expect(detectStatement('JPMorgan Chase Bank, N.A. ... New Balance $1,200.00 Minimum Payment Due').bank).toBe('chase')
    expect(detectStatement('JPMorgan Chase Bank, N.A. ... New Balance $1,200.00 Minimum Payment Due').type).toBe('credit_card')
    expect(detectStatement('Wells Fargo Everyday Checking').bank).toBe('wells')
    expect(detectStatement('nothing recognisable').bank).toBeNull()
  })
})

describe('extraction on real Bank of America statements (redacted)', () => {
  for (const [file, pages, last4] of [['bofa-business-checking-2026-01.pdf', 8, null], ['bofa-business-checking-2026-02.pdf', 6, null]] as const) {
    it(`${file}: every page has a text layer, bank detected, nothing unmasked`, async () => {
      const r = await extractPdf(fixture(file))
      expect(r.pageCount).toBe(pages)
      expect(r.pages).toHaveLength(pages)
      // the 2 "intentionally left blank" pages in January still have a little text
      expect(r.pages.filter((p) => p.hasText).length).toBe(pages)
      const all = r.pages.map((p) => p.text).join('\n')
      const d = detectStatement(r.pages.slice(0, 2).map((p) => p.text).join('\n'))
      expect(d.bank).toBe('bofa')
      expect(d.type).toBe('checking')
      expect(d.last4).toBe(last4) // the account number was redacted out of the fixture
      // the text keeps the figures the parser needs
      expect(all).toMatch(/Total deposits and other credits\s+\$1[23],\d{3}\.\d{2}/)
      expect(all).toMatch(/Daily ledger balances/)
      // positions are present for layout parsing
      expect(r.pages[2].items.length).toBeGreaterThan(50)
      expect(r.pages[2].items.every((i) => Number.isFinite(i.x) && Number.isFinite(i.y))).toBe(true)
      // masking is complete: running it again finds nothing more to mask
      const offenders = all.split('\n').filter((l) => maskRanges(l).length > 0)
      expect(offenders).toEqual([])
    })
  }

  it('reads 75 and 57 dated transaction lines, matching the printed counts', async () => {
    for (const [file, n] of [['bofa-business-checking-2026-01.pdf', 75], ['bofa-business-checking-2026-02.pdf', 57]] as const) {
      const r = await extractPdf(fixture(file))
      const rows = r.pages.flatMap((p) => p.text.split('\n')).filter((l) => /^\d{2}\/\d{2}\/\d{2}\s/.test(l.trim()))
      expect(rows.length, file).toBe(n)
    }
  })

  it('explains broken and non-PDF files', async () => {
    await expect(extractPdf(new TextEncoder().encode('not a pdf at all'))).rejects.toBeInstanceOf(ExtractError)
    await expect(extractPdf(new TextEncoder().encode('not a pdf at all'))).rejects.toThrow(/isn’t a readable PDF/)
  })
})

describe('masking edge cases', () => {
  it('keeps ZIP+4 codes and 8-digit store numbers, but masks 8 digits next to "account"', async () => {
    const { maskAccountNumbers: m } = await import('../src/mask')
    expect(m('Tampa, FL 33622-5118')).toBe('Tampa, FL 33622-5118')
    expect(m('STAPLES 00112565 NEWTOWN')).toBe('STAPLES 00112565 NEWTOWN')
    expect(m('Account number 12345678')).toBe('Account number ••••5678')
  })
})
