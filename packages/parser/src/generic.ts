import { lineText, toLines, type ExtractedPage, type TextItem } from './lines'
import { detectStatement } from './detect'
import { longDate, shortDate, toCents } from './money'
import type { ParsedStatement, ParsedTxn, PrintedFigures } from './types'

/**
 * General reader for statements no bank parser knows yet.
 *
 * It reads every line that starts with a date and has an amount, and works out the sign in
 * the most reliable way the layout allows:
 *   1. a running balance on the row: the change in balance is the amount, sign included;
 *   2. the column the amount sits in, when the header names a money-in and a money-out column;
 *   3. a printed minus sign or "CR"/"DR";
 *   4. the nearest section heading (deposits, withdrawals, purchases, payments...).
 * Its result always goes to review: the checks still run, but a layout we haven't proven
 * against real statements is never marked done on its own.
 */

const AMOUNT = /^\(?-?\$?-?\d{1,3}(?:,\d{3})*\.\d{2}\)?-?(?:\s?(?:CR|DR))?$|^\(?-?\$?\d+\.\d{2}\)?-?(?:\s?(?:CR|DR))?$/i
const DATE_START = /^(\d{1,2}\/\d{1,2}(?:\/\d{2,4})?|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.? \d{1,2}(?:, \d{4})?)\b/i
const IN_WORDS = /\b(deposits?|credits?|additions?|payments? received|money in|refunds?)\b/i
const OUT_WORDS = /\b(withdrawals?|debits?|subtractions?|purchases?|checks? paid|fees?|charges?|money out|cash advances?)\b/i
const ROW_GAP = 15

interface Token { str: string; x: number; right: number }

function tokens(line: TextItem[]): Token[] {
  const out: Token[] = []
  for (const it of line) {
    const parts = it.str.split(/(\s+)/)
    let off = 0
    const cw = it.str.length ? it.w / it.str.length : 0
    for (const p of parts) {
      if (p.trim()) out.push({ str: p, x: it.x + off * cw, right: it.x + (off + p.length) * cw })
      off += p.length
    }
  }
  // "1,234.56 CR" arrives as two tokens
  for (let i = out.length - 1; i > 0; i--) {
    if (/^(CR|DR)$/i.test(out[i].str) && AMOUNT.test(out[i - 1].str)) { out[i - 1] = { ...out[i - 1], str: `${out[i - 1].str} ${out[i].str}`, right: out[i].right }; out.splice(i, 1) }
  }
  // "- 10,000.00": a minus sign printed apart from its amount
  for (let i = out.length - 2; i >= 0; i--) {
    if (/^[-–]$/.test(out[i].str) && AMOUNT.test(out[i + 1].str) && !out[i + 1].str.startsWith('-')) { out[i] = { ...out[i + 1], str: `-${out[i + 1].str}`, x: out[i].x }; out.splice(i + 1, 1) }
  }
  return out
}

function signedCents(s: string): { cents: number; explicit: boolean } | null {
  let t = s.trim(), explicit = false, neg = false
  if (/\s?CR$/i.test(t)) { t = t.replace(/\s?CR$/i, ''); explicit = true }
  if (/\s?DR$/i.test(t)) { t = t.replace(/\s?DR$/i, ''); explicit = true; neg = true }
  const c = toCents(t)
  if (c === null) return null
  if (c < 0 || /^\(|-$/.test(t)) explicit = true
  return { cents: neg ? -Math.abs(c) : c, explicit }
}

function findPeriod(all: string): { start: string | null; end: string | null } {
  let m = all.match(/(\d{1,2}\/\d{1,2}\/\d{2,4})\s*(?:-|–|to|through|thru)\s*(\d{1,2}\/\d{1,2}\/\d{2,4})/i)
  if (m) return { start: shortDate(m[1]), end: shortDate(m[2]) }
  m = all.match(/([A-Z][a-z]+ \d{1,2}, \d{4})\s*(?:-|–|to|through|thru)\s*([A-Z][a-z]+ \d{1,2}, \d{4})/)
  if (m) return { start: longDate(m[1]), end: longDate(m[2]) }
  return { start: null, end: null }
}

function toIso(raw: string, period: { start: string | null; end: string | null }): string | null {
  if (/^\d/.test(raw)) return shortDate(raw.replace(/\/(\d{4})$/, (_, y) => `/${y}`), period)
  const withYear = /\d{4}$/.test(raw) ? raw : `${raw}, ${(period.end ?? period.start ?? '').slice(0, 4)}`
  const iso = longDate(withYear.replace(/\.(?= )/, '').replace(/^Sept/i, 'Sep').replace(/^([A-Za-z]{3})[a-z]* /, (_m, a: string) => {
    const full = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
    return (full.find((f) => f.toLowerCase().startsWith(a.toLowerCase())) ?? a) + ' '
  }))
  if (!iso || !period.end || /\d{4}$/.test(raw)) return iso
  // a December row on a January statement belongs to the year before
  return Number(iso.slice(5, 7)) > Number(period.end.slice(5, 7)) ? `${Number(iso.slice(0, 4)) - 1}${iso.slice(4)}` : iso
}

export function parseGeneric(pages: ExtractedPage[]): ParsedStatement | null {
  const all = pages.map((p) => p.text).join('\n')
  const det = detectStatement(pages.slice(0, 2).map((p) => p.text).join('\n'))
  const card = det.type === 'credit_card'
  const period = findPeriod(all)
  const flip = (c: number) => (card ? -c : c) // card statements print purchases as positive

  const printed: PrintedFigures = {
    openingCents: null, closingCents: null, creditsCents: null, debitsCents: null, checksCents: null, feesCents: null,
    creditCount: null, debitCount: null, sectionTotals: [], subtotals: [], dailyBalances: [],
  }
  // dot leaders ("New Balance Total ........ $9,298.86") can be long; a card's balances are Previous/New
  // Balance (a rewards "Ending Balance" further down is not the account's)
  const BAL = String.raw`\s+Balance\b(?: Total)?(?:\s*\.{2,}\s*|[^\n]{0,40}?)(-?\$?-?[\d,]+\.\d{2})`
  const open = (card && all.match(new RegExp('Previous' + BAL, 'i'))) || all.match(new RegExp('(?:Beginning|Opening|Previous|Starting)' + BAL, 'i'))
  const close = (card && all.match(new RegExp('New' + BAL, 'i'))) || all.match(new RegExp('(?:Ending|Closing|New)' + BAL, 'i'))
  if (open) printed.openingCents = flip(toCents(open[1]) ?? 0)
  if (close) printed.closingCents = flip(toCents(close[1]) ?? 0)

  const transactions: ParsedTxn[] = []
  const leftovers: { page: number; text: string }[] = []
  let heading = ''
  let columns: { inX: number | null; outX: number | null; balX: number | null } = { inX: null, outX: null, balX: null }
  let prevBalance: number | null = printed.openingCents
  let last: { txn: ParsedTxn; y: number; page: number } | null = null

  for (const page of pages) {
    const lines = toLines(page.items)
    last = null
    lines.forEach((line, idx) => {
      const text = lineText(line).trim()
      const flat = text.replace(/\s+/g, ' ')
      if (!flat) return
      const toks = tokens(line)
      const dateM = flat.match(DATE_START)

      if (!dateM) {
        // column headers: remember where money in, money out and balance sit
        if (/\b(date)\b/i.test(flat) && /\b(amount|balance|deposits?|withdrawals?|debits?|credits?)\b/i.test(flat)) {
          const at = (re: RegExp) => { const t = toks.find((k) => re.test(k.str)); return t ? t.right : null }
          columns = { inX: at(/^(deposits?|credits?|additions?)$/i), outX: at(/^(withdrawals?|debits?|subtractions?|charges?)$/i), balX: at(/^balance/i) }
          last = null
          return
        }
        // a heading line (no amount) sets the context for signs
        if (!toks.some((t) => AMOUNT.test(t.str)) && flat.length < 80 && /[A-Za-z]/.test(flat)) {
          if (last && last.page === page.pageNo && last.y - line[0].y <= ROW_GAP && line[0].x > (last.txn as unknown as { x: number }).x + 5) {
            last.txn.descriptionRaw += ' ' + flat; last.txn.lineIds.push(`${page.pageNo}:${idx}`); last.y = line[0].y
            return
          }
          if (IN_WORDS.test(flat) || OUT_WORDS.test(flat)) heading = flat
          last = null
        }
        return
      }

      // a ledger of "date balance date balance" pairs, not transactions
      if ((flat.match(/\b\d{1,2}\/\d{1,2}\b/g) ?? []).length >= 2 && /^\S+\s+[-\d,.$]+\s+\d{1,2}\/\d{1,2}/.test(flat)) return

      const amounts = toks.filter((t, i) => i > 0 && AMOUNT.test(t.str))
      if (!amounts.length) { last = null; return }
      const date = toIso(dateM[1], period)
      if (!date) { leftovers.push({ page: page.pageNo, text: flat }); return }
      const firstAmount = toks.indexOf(amounts[0])
      const desc = toks.slice(dateM[1].split(' ').length, firstAmount).map((t) => t.str).join(' ').replace(/^\d{1,2}\/\d{1,2}(\/\d{2,4})?\s+/, '').trim()
      if (!desc) { leftovers.push({ page: page.pageNo, text: flat }); return }

      let amount: number | null = null
      let balance: number | null = null
      let confidence = 0.7
      const vals = amounts.map((a) => ({ tok: a, v: signedCents(a.str) }))
      const balTok = vals.length >= 2 ? vals[vals.length - 1] : columns.balX !== null && Math.abs(vals[vals.length - 1].tok.right - columns.balX) < 25 && vals.length >= 2 ? vals[vals.length - 1] : null
      if (balTok?.v) balance = flip(balTok.v.cents)
      const amt = vals[0].v!
      if (balance !== null && prevBalance !== null) {
        amount = balance - prevBalance // the running balance decides the sign
        confidence = Math.abs(amount) === Math.abs(flip(amt.cents)) ? 0.9 : 0.4
        if (confidence < 0.5) amount = null
      }
      if (amount === null) {
        const x = amt.cents !== 0 ? vals[0].tok.right : 0
        const near = (cx: number | null) => (cx === null ? Infinity : Math.abs(x - cx))
        if (amt.explicit) amount = flip(amt.cents)
        else if (columns.inX !== null && columns.outX !== null) amount = near(columns.inX) < near(columns.outX) ? Math.abs(amt.cents) : -Math.abs(amt.cents)
        else if (card) amount = -amt.cents
        else if (IN_WORDS.test(heading) && !OUT_WORDS.test(heading)) amount = Math.abs(amt.cents)
        else if (OUT_WORDS.test(heading)) amount = -Math.abs(amt.cents)
        else { amount = amt.cents; confidence = 0.4 }
      }
      if (!amount) { leftovers.push({ page: page.pageNo, text: flat }); return }
      if (balance !== null) prevBalance = balance
      else if (prevBalance !== null) prevBalance += amount

      const txn: ParsedTxn = {
        date, postedDate: date, descriptionRaw: desc, amountCents: amount,
        type: /\bfee\b/i.test(desc) ? (amount < 0 ? 'fee' : 'credit') : /\binterest\b/i.test(desc) && amount > 0 ? 'interest' : amount > 0 ? 'credit' : 'debit',
        balanceCents: balance, checkNumber: null, sourcePage: page.pageNo, section: heading || 'Transactions', group: null,
        lineIds: [`${page.pageNo}:${idx}`], confidence: page.ocrUsed ? Math.min(confidence, 0.6) : confidence,
      }
      ;(txn as unknown as { x: number }).x = line[0].x
      transactions.push(txn)
      last = { txn, y: line[0].y, page: page.pageNo }
    })
  }
  for (const t of transactions) delete (t as unknown as { x?: number }).x
  if (!transactions.length) return null

  return {
    bank: det.bank ?? 'unknown', accountType: det.type, last4: det.last4, periodStart: period.start, periodEnd: period.end,
    printed, transactions, leftovers, parser: 'generic-v1',
  }
}
