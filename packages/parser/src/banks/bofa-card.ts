import { lineText, toLines, type ExtractedPage } from '../lines'
import { longDate, shortDate, toCents } from '../money'
import type { ParsedStatement, ParsedTxn, PrintedFigures, TxnType } from '../types'

/**
 * Bank of America credit cards (business and consumer).
 *
 * The bank prints amounts from its own side: a charge is positive, a payment or refund is
 * negative ("- 10,000.00"). Like every account in the app, rows are stored from the
 * cardholder's side, so each printed amount is flipped: a payment is money in (positive), a
 * purchase is money out (negative). The sign always comes from the printed amount itself,
 * never from the section, so a refund inside "Purchases" still comes out positive.
 *
 * The card balance is a debt, so opening and closing are stored as negatives:
 *   −previous balance + rows = −new balance.
 * Proven by: that equation; the Account Summary lines (payments, purchases, fees, finance
 * charge, cash, balance transfers); each section's printed "TOTAL … FOR THIS PERIOD"; and each
 * cardholder's printed total activity.
 */

interface Sec { re: RegExp; name: string; summary: RegExp; kind: 'credit' | 'debit' | 'fee' | 'interest' }
const SECTIONS: Sec[] = [
  { re: /^Payments and Other Credits$/i, name: 'Payments and other credits', summary: /Payments and Other Credits/i, kind: 'credit' },
  { re: /^Balance Transfers?( Activity)?$/i, name: 'Balance transfers', summary: /Balance Transfer Activity/i, kind: 'debit' },
  { re: /^Cash Advances?( Activity)?$/i, name: 'Cash advances', summary: /Cash Advance Activity/i, kind: 'debit' },
  { re: /^Purchases and (Other )?(Charges|Adjustments)$/i, name: 'Purchases and other charges', summary: /Purchases and Other Charges/i, kind: 'debit' },
  { re: /^Fees( Charged)?$/i, name: 'Fees charged', summary: /Fees Charged/i, kind: 'fee' },
  { re: /^(Finance|Interest) Charged?s?$/i, name: 'Finance charge', summary: /(Finance|Interest) Charged?\b/i, kind: 'interest' },
]
// posting date, transaction date, description, optional reference number, amount (maybe "- 1,234.56")
const ROW = /^(\d{2}\/\d{2})\s+(\d{2}\/\d{2})\s+(.*?)\s*(-\s?)?\$?(\d{1,3}(?:,\d{3})*\.\d{2}|\d+\.\d{2})(\s?CR)?\s*$/
const DATED = /^\d{2}\/\d{2}\s+\d{2}\/\d{2}\b/
const TOTAL = /^TOTAL (.+?) FOR THIS PERIOD\s+(-?\s?\$?-?[\d,]+\.\d{2})$/i
const SUMMARY_AMT = (label: RegExp) => new RegExp("(?:" + label.source + ")" + String.raw`\s*\.{2,}\s*(-?\$?-?[\d,]+\.\d{2})`, 'i')
const END = /^(Finance Charge Calculation|Interest Charge Calculation|Important Messages|Reward Summary)\b/i
const ROW_GAP = 12

const cents = (s: string) => toCents(s.replace(/\s+/g, ''))

function typeFor(kind: Sec['kind'], cardholderCents: number, desc: string): TxnType {
  if (kind === 'interest' || /\*?FINANCE CHARGE\*?|INTEREST CHARGE/i.test(desc)) return 'fee'
  if (kind === 'fee') return 'fee'
  if (cardholderCents > 0) return /^PAYMENT\b|\bPAYMENT (FROM|THANK YOU|RECEIVED)\b|\bAUTOPAY\b|\bONLINE PAYMENT\b/i.test(desc) ? 'transfer' : 'credit'
  return 'debit'
}

export function parseBofaCard(pages: ExtractedPage[]): ParsedStatement | null {
  const all = pages.map((p) => p.text).join('\n')
  if (!/bankofamerica\.com|Bank of America/i.test(all)) return null
  if (!/New Balance Total|New Balance\b/i.test(all) || !/Previous Balance/i.test(all) || !/Purchases and Other Charges/i.test(all)) return null

  const pm = all.match(/([A-Z][a-z]+ \d{1,2}, \d{4})\s*-\s*([A-Z][a-z]+ \d{1,2}, \d{4})/)
  const period = { start: pm ? longDate(pm[1]) : null, end: pm ? longDate(pm[2]) : null }
  const last4 = all.match(/Account Number:\s*(?:[\d•X*]{4}\s+){0,3}([\d]{4})\b/i)?.[1] ?? null

  const printed: PrintedFigures = {
    openingCents: null, closingCents: null, creditsCents: null, debitsCents: null, checksCents: null, feesCents: null,
    creditCount: null, debitCount: null, sectionTotals: [], subtotals: [], dailyBalances: [],
  }
  const summary = new Map<string, number>() // section name → printed amount, cardholder sign
  const transactions: ParsedTxn[] = []
  const leftovers: { page: number; text: string }[] = []

  let inTxns = false
  let section: Sec | null = null
  let card: string | null = null
  let inCardholders = false
  let pendingCard: string | null = null
  let last: { txn: ParsedTxn; y: number; page: number } | null = null

  for (const page of pages) {
    const lines = toLines(page.items)
    last = null
    lines.forEach((line, idx) => {
      const text = lineText(line).trim()
      const flat = text.replace(/\s+/g, ' ')
      const y = line[0].y
      const id = `${page.pageNo}:${idx}`
      if (!flat) return

      // ---- Account Summary (two columns share a line, so match each label anywhere)
      const prev = flat.match(SUMMARY_AMT(/Previous Balance/))
      if (prev && printed.openingCents === null) printed.openingCents = -(cents(prev[prev.length - 1]) ?? 0)
      const nb = flat.match(SUMMARY_AMT(/New Balance Total|New Balance/))
      if (nb && printed.closingCents === null) printed.closingCents = -(cents(nb[nb.length - 1]) ?? 0)
      for (const s of SECTIONS) {
        const m = flat.match(SUMMARY_AMT(s.summary))
        if (m && !summary.has(s.name)) { const c = cents(m[m.length - 1]); if (c !== null) summary.set(s.name, -c) }
      }

      // ---- Cardholder Activity Summary: a card's last 4, then a row of 7 figures
      if (/^Cardholder Activity Summary$/i.test(flat)) { inCardholders = true; return }
      if (inCardholders) {
        if (/^Transactions$/i.test(flat)) { inCardholders = false }
        else {
          const four = flat.match(/^(?:[\d•X*]{4}\s+){0,3}(\d{4})$/)
          if (four) { pendingCard = four[1]; return }
          const nums = flat.match(/^[\d,]+(?:\.\d{2})?(?:\s+[\d,]+\.\d{2}){6}$/)
          if (nums && pendingCard) {
            const v = flat.split(' ')
            const total = cents(v[1])
            if (total !== null) printed.subtotals.push({ label: `Card ••${pendingCard} total activity`, cents: -total, group: `Card ••${pendingCard}` })
            pendingCard = null
          }
          return
        }
      }

      // ---- Transactions
      if (/^Transactions$/i.test(flat)) { inTxns = true; last = null; return }
      if (!inTxns) return
      if (END.test(flat)) { inTxns = false; section = null; last = null; return }
      const acct = flat.match(/^Account Number:\s*(?:[\d•X*]{4}\s+){0,3}(\d{4})$/i)
      if (acct) { card = acct[1] === last4 ? null : `Card ••${acct[1]}`; last = null; return }
      const sec = SECTIONS.find((s) => s.re.test(flat.replace(/\s*\(continued\)$/i, '')))
      if (sec) { section = sec; last = null; return }
      const tot = flat.match(TOTAL)
      if (tot) {
        const name = SECTIONS.find((s) => s.summary.test(tot[1]) || s.re.test(tot[1]))?.name
        const c = cents(tot[2])
        if (name && c !== null) {
          const existing = printed.sectionTotals.find((s) => s.section === name)
          if (existing) existing.cents += -c
          else printed.sectionTotals.push({ section: name, cents: -c, sign: 1 })
        } else leftovers.push({ page: page.pageNo, text })
        last = null; return
      }
      if (/^(Posting|Date\b|Page \d+ of \d+|[A-Z][a-z]+ \d{1,2}, \d{4} - )/i.test(flat)) return

      const row = flat.match(ROW)
      if (row) {
        if (!section) { leftovers.push({ page: page.pageNo, text }); last = null; return }
        const posted = shortDate(row[1], period)
        const date = shortDate(row[2], period)
        const bankCents = cents(row[5])
        if (!posted || !date || bankCents === null) { leftovers.push({ page: page.pageNo, text }); last = null; return }
        const credit = Boolean(row[4]) || Boolean(row[6])
        const amountCents = credit ? bankCents : -bankCents
        const desc = row[3].replace(/\s+\d{15,}$/, '').trim()
        const txn: ParsedTxn = {
          date, postedDate: posted, descriptionRaw: desc, amountCents, type: typeFor(section.kind, amountCents, desc),
          balanceCents: null, checkNumber: null, sourcePage: page.pageNo, section: section.name, group: card,
          lineIds: [id], confidence: page.ocrUsed ? 0.85 : 1,
        }
        transactions.push(txn)
        last = { txn, y, page: page.pageNo }
        return
      }
      // a second description line sits right under its row
      if (last && last.page === page.pageNo && last.y - y <= ROW_GAP && !/\d\.\d{2}$/.test(flat) && !/^Account Number/i.test(flat)) {
        last.txn.descriptionRaw += ' ' + flat
        last.txn.lineIds.push(id)
        last.y = y
        return
      }
      last = null
      if (DATED.test(flat) || /^\d{2}\/\d{2}\b.*\d\.\d{2}$/.test(flat)) leftovers.push({ page: page.pageNo, text })
    })
  }

  // Every summary line must be matched by its section's rows (a section with no rows must print $0.00)
  for (const s of SECTIONS) {
    const c = summary.get(s.name)
    if (c === undefined) continue
    if (!printed.sectionTotals.some((t) => t.section === s.name)) printed.sectionTotals.push({ section: s.name, cents: c, sign: 1 })
    else if (printed.sectionTotals.find((t) => t.section === s.name)!.cents !== c) {
      // the section's own total and the summary disagree: keep both so the check fails loudly
      printed.sectionTotals.push({ section: s.name, cents: c, sign: 1 })
    }
  }
  const get = (n: string) => summary.get(n) ?? 0
  if (summary.size) {
    printed.creditsCents = get('Payments and other credits')
    printed.debitsCents = -(get('Purchases and other charges') + get('Cash advances') + get('Balance transfers'))
    printed.feesCents = -(get('Fees charged') + get('Finance charge'))
  }

  return {
    bank: 'bofa', accountType: 'credit_card', last4, periodStart: period.start, periodEnd: period.end,
    printed, transactions, leftovers, parser: 'bofa-card-v1',
  }
}
