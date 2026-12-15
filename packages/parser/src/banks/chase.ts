import { lineText, toLines, type ExtractedPage } from '../lines'
import { AMOUNT_AT_END, shortDate, toCents } from '../money'
import type { BankParser, ParsedStatement, ParsedTxn, PrintedFigures, TxnType } from '../types'

/**
 * Chase credit card statements.
 *
 * Signs follow the cardholder, like every other account in the app: a purchase is money
 * out (negative), a payment or refund is money in (positive). The card balance is a debt,
 * so the opening and closing balances are stored as negatives:
 *   −previous balance + rows = −new balance.
 * Each section of ACCOUNT ACTIVITY is checked against its own line in ACCOUNT SUMMARY.
 */

interface Sec { re: RegExp; name: string; summary: RegExp; kind: 'credit' | 'debit' | 'fee' }
const SECTIONS: Sec[] = [
  { re: /^PAYMENTS AND OTHER CREDITS$/, name: 'Payments and other credits', summary: /^Payment,? Credits/i, kind: 'credit' },
  { re: /^PURCHASES?( AND REDEMPTIONS)?$/, name: 'Purchases', summary: /^Purchases/i, kind: 'debit' },
  { re: /^CASH ADVANCES?$/, name: 'Cash advances', summary: /^Cash Advances/i, kind: 'debit' },
  { re: /^BALANCE TRANSFERS?$/, name: 'Balance transfers', summary: /^Balance Transfers/i, kind: 'debit' },
  { re: /^FEES CHARGED$/, name: 'Fees charged', summary: /^Fees Charged/i, kind: 'fee' },
  { re: /^INTEREST CHARGED$/, name: 'Interest charged', summary: /^Interest Charged/i, kind: 'fee' },
]
const ROW = /^(\d{2}\/\d{2})\s+(.*\S)\s*$/
const DATED = /^\d{1,2}\/\d{1,2}\b/
const MONEY = /(-?\+?\$?-?[\d,]+\.\d{2})\s*$/
const END_OF_ACTIVITY = /^(INTEREST CHARGES|\d{4} Totals Year-to-Date|YOUR ACCOUNT MESSAGES)\b/i
const ROW_GAP = 15

function typeFor(kind: Sec['kind'], desc: string): TxnType {
  if (kind === 'fee') return 'fee'
  if (kind === 'credit') return /\b(payment thank you|automatic payment|autopay|payment received)\b/i.test(desc) ? 'transfer' : 'credit'
  return 'debit'
}

export function parseChaseCard(pages: ExtractedPage[]): ParsedStatement | null {
  const all = pages.map((p) => p.text).join('\n')
  if (!/chase\.com|JPMorgan Chase|Chase Card Services/i.test(all)) return null
  if (!/ACCOUNT SUMMARY/.test(all) || !/ACCOUNT ACTIVITY/.test(all) || !/Previous Balance/i.test(all)) return null

  const periodM = all.match(/Opening\/Closing Date\s+(\d{2}\/\d{2}\/\d{2})\s*-\s*(\d{2}\/\d{2}\/\d{2})/i)
  const period = { start: periodM ? shortDate(periodM[1]) : null, end: periodM ? shortDate(periodM[2]) : null }
  const last4 = all.match(/Account Number:\s*(?:[X•*\d]{4}\s*){3}(\d{4})/i)?.[1] ?? null

  const printed: PrintedFigures = {
    openingCents: null, closingCents: null, creditsCents: null, debitsCents: null, checksCents: null, feesCents: null,
    creditCount: null, debitCount: null, sectionTotals: [], subtotals: [], dailyBalances: [],
  }
  const summary = new Map<string, number>() // section name → printed amount, cardholder sign
  const transactions: ParsedTxn[] = []
  const leftovers: { page: number; text: string }[] = []

  let inSummary = false
  let inActivity = false
  let section: Sec | null = null
  let last: { txn: ParsedTxn; y: number; page: number } | null = null

  for (const page of pages) {
    const lines = toLines(page.items)
    section = null; last = null
    lines.forEach((line, idx) => {
      const text = lineText(line).trim()
      const flat = text.replace(/\s+/g, ' ').replace(/`/g, '')
      const y = line[0].y
      const id = `${page.pageNo}:${idx}`
      if (!flat) return

      // ---- ACCOUNT SUMMARY
      if (/^ACCOUNT SUMMARY$/i.test(flat)) { inSummary = true; return }
      if (inSummary) {
        const amt = flat.match(MONEY)
        const cents = amt ? toCents(amt[1].replace('+', '')) : null
        if (/^Previous Balance/i.test(flat) && cents !== null) printed.openingCents = -cents
        else if (/^New Balance/i.test(flat) && cents !== null) printed.closingCents = -cents
        else if (cents !== null) {
          const sec = SECTIONS.find((s) => s.summary.test(flat))
          if (sec) summary.set(sec.name, -cents)
        }
        if (/^Opening\/Closing Date/i.test(flat)) inSummary = false
        return
      }

      // ---- ACCOUNT ACTIVITY
      if (/^ACCOUNT ACTIVITY\b/i.test(flat)) { inActivity = true; section = null; last = null; return }
      if (!inActivity) return
      if (END_OF_ACTIVITY.test(flat)) { inActivity = false; section = null; last = null; return }

      const sec = SECTIONS.find((s) => s.re.test(flat.replace(/\s*\(CONTINUED\)$/i, '')))
      if (sec) { section = sec; last = null; return }
      if (/^TOTAL (FEES|INTEREST) FOR THIS PERIOD\b/i.test(flat) || /^TRANSACTIONS THIS CYCLE\b/i.test(flat)) { last = null; return }
      if (/^(Date of|Transaction Merchant Name|Merchant Name or Transaction Description)/i.test(flat)) return

      if (section) {
        const row = text.match(ROW)
        if (row) {
          const am = row[2].match(AMOUNT_AT_END)
          const printedAmt = am ? toCents(am[1]) : null
          const date = shortDate(row[1], period)
          if (!am || printedAmt === null || !date) { leftovers.push({ page: page.pageNo, text }); last = null; return }
          const desc = row[2].slice(0, am.index).trim()
          const txn: ParsedTxn = {
            date, postedDate: date, descriptionRaw: desc, amountCents: -printedAmt, type: typeFor(section.kind, desc),
            balanceCents: null, checkNumber: null, sourcePage: page.pageNo, section: section.name, group: null,
            lineIds: [id], confidence: page.ocrUsed ? 0.85 : 1,
          }
          transactions.push(txn)
          last = { txn, y, page: page.pageNo }
          return
        }
        // order numbers, exchange rates and similar detail lines sit right under their row
        if (last && last.page === page.pageNo && last.y - y <= ROW_GAP && !DATED.test(flat) && !MONEY.test(flat)) {
          last.txn.descriptionRaw += ' ' + flat
          last.txn.lineIds.push(id)
          last.y = y
          return
        }
        last = null
      }
      if (DATED.test(flat) && AMOUNT_AT_END.test(flat)) leftovers.push({ page: page.pageNo, text })
    })
  }

  // Each section must add up to its own line in the summary; a section with no rows must print $0.00.
  for (const s of SECTIONS) {
    const cents = summary.get(s.name)
    if (cents !== undefined) printed.sectionTotals.push({ section: s.name, cents, sign: 1 })
  }
  const get = (n: string) => summary.get(n) ?? 0
  if (summary.size) {
    printed.creditsCents = get('Payments and other credits')
    printed.debitsCents = -(get('Purchases') + get('Cash advances') + get('Balance transfers'))
    printed.feesCents = -(get('Fees charged') + get('Interest charged'))
  }

  return {
    bank: 'chase', accountType: 'credit_card', last4, periodStart: period.start, periodEnd: period.end,
    printed, transactions, leftovers, parser: 'chase-card-v1',
  }
}

export const chase: BankParser = { id: 'chase', parse: parseChaseCard }
