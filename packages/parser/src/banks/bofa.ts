import { parseBofaCard } from './bofa-card'
import { lineText, toLines, type ExtractedPage, type TextItem } from '../lines'
import { detectStatement } from '../detect'
import { AMOUNT_AT_END, longDate, shortDate, toCents } from '../money'
import type { BankParser, ParsedStatement, ParsedTxn, PrintedFigures, TxnType } from '../types'

/**
 * Bank of America checking and savings statements (business and personal).
 *
 * Reads the statement as lines, top to bottom, with a small state machine: section headers
 * switch the section, dated lines start a row, indented lines continue the row above, and
 * totals, subtotals and the daily ledger are kept as the bank's own figures for checking.
 * Any dated line with an amount that isn't used becomes a leftover, so nothing is dropped silently.
 */

type Kind = 'credit' | 'debit' | 'check' | 'fee'
interface SectionDef { re: RegExp; name: string; kind: Kind }

const SECTIONS: SectionDef[] = [
  { re: /^Deposits and other credits$/i, name: 'Deposits and other credits', kind: 'credit' },
  { re: /^Deposits and other additions$/i, name: 'Deposits and other additions', kind: 'credit' },
  { re: /^Withdrawals and other debits$/i, name: 'Withdrawals and other debits', kind: 'debit' },
  { re: /^Withdrawals and other subtractions$/i, name: 'Withdrawals and other subtractions', kind: 'debit' },
  { re: /^ATM and debit card subtractions$/i, name: 'ATM and debit card subtractions', kind: 'debit' },
  { re: /^Other subtractions$/i, name: 'Other subtractions', kind: 'debit' },
  { re: /^Checks$/i, name: 'Checks', kind: 'check' },
  { re: /^Service fees$/i, name: 'Service fees', kind: 'fee' },
]

const TOTAL = /^Total (deposits and other credits|deposits and other additions|withdrawals and other debits|withdrawals and other subtractions|ATM and debit card subtractions|other subtractions|checks|service fees)\s+(-?\$?-?[\d,]+\.\d{2})\s*$/i
const ROW = /^(\d{2}\/\d{2}\/\d{2})\s+(.*\S)\s*$/
const DATED = /^\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/
const CHECK_ENTRY = /(\d{2}\/\d{2}\/\d{2})\s+(\d+)\s*\*?\s+(-?\$?[\d,]+\.\d{2})/g
const LEDGER_PAIR = /(\d{2}\/\d{2})\s+(-?[\d,]+\.\d{2})/g
const NOISE = /^(continued on the next page|Page \d+ of \d+|Date (Description|Transaction description|Check #)\b.*|Your checking account|Your savings account)$/i
const ROW_GAP = 15 // points; a continuation sits directly under its row

/** "-838" at the end of an OCR'd row or in a ledger pair → "-8.38". */
function repairOcrAmounts(s: string): string {
  return s.replace(/(^|\s)(-?\$?)(\d{1,3}(?:,\d{3})*|\d+)(\d{2})(?=\s|$)/g, (m, pre, sign, whole, cents, off, all: string) => {
    // only numbers sitting in an amount column: at the end, or right after a ledger date
    const before = all.slice(0, off).trimEnd()
    const atEnd = all.slice(off + m.length).trim() === ''
    if (!atEnd && !/\d{2}\/\d{2}$/.test(before)) return m
    if (/\d{2}\/\d{2}$/.test(before) || atEnd) return `${pre}${sign}${whole}.${cents}`
    return m
  })
}

function sectionFor(text: string): SectionDef | null {
  const base = text.replace(/\s+-\s+continued$/i, '').trim()
  return SECTIONS.find((s) => s.re.test(base)) ?? null
}

function typeFor(kind: Kind, description: string): TxnType {
  if (kind === 'fee') return 'fee'
  if (kind === 'check') return 'debit'
  if (/\binterest (earned|paid)\b/i.test(description)) return kind === 'credit' ? 'interest' : 'debit'
  if (/^(Online|Mobile) Banking transfer (to|from)\b/i.test(description)) return 'transfer'
  return kind === 'credit' ? 'credit' : 'debit'
}

export function parseBofa(pages: ExtractedPage[]): ParsedStatement | null {
  const all = pages.map((p) => p.text).join('\n')
  if (!/Bank of America|bankofamerica\.com/i.test(all)) return null
  if (!/(Deposits and other (credits|additions))|(Withdrawals and other (debits|subtractions))/i.test(all)) return null

  const det = detectStatement(pages.slice(0, 2).map((p) => p.text).join('\n'))
  const periodMatch = all.match(/for\s+([A-Z][a-z]+ \d{1,2}, \d{4})\s+to\s+([A-Z][a-z]+ \d{1,2}, \d{4})/)
  const period = { start: periodMatch ? longDate(periodMatch[1]) : null, end: periodMatch ? longDate(periodMatch[2]) : null }

  const printed: PrintedFigures = {
    openingCents: null, closingCents: null, creditsCents: null, debitsCents: null, checksCents: null, feesCents: null,
    creditCount: null, debitCount: null, sectionTotals: [], subtotals: [], dailyBalances: [],
  }
  const transactions: ParsedTxn[] = []
  const leftovers: { page: number; text: string }[] = []

  let section: SectionDef | null = null
  let inSummary = false
  let inLedger = false
  let feeRows = false             // service-fee rows start after their own column header
  let group: string | null = null
  let last: { txn: ParsedTxn; y: number; page: number } | null = null
  let summaryDebits: number | null = null

  for (const page of pages) {
    const lines = toLines(page.items)
    // A section carries over a page only through an explicit "- continued" header.
    // The card group carries over too, until its subtotal or a new (non-continued) section.
    section = null; last = null; inLedger = false
    lines.forEach((line: TextItem[], idx) => {
      // OCR spacing varies: match headers and totals on single-spaced text, read rows from the original
      const text = lineText(line).trim().replace(/\s{2,}/g, (m) => (page.ocrUsed ? '   ' : m))
      const flat = text.replace(/\s+/g, ' ')
      const x = line[0].x
      const y = line[0].y
      const id = `${page.pageNo}:${idx}`
      if (!text) return

      // ---- account summary (first page)
      if (/^Account summary$/i.test(flat)) { inSummary = true; return }
      if (inSummary) {
        let m: RegExpMatchArray | null
        // two columns can arrive as one line (OCR): read counts wherever they are
        if ((m = flat.match(/# of deposits\/credits:\s*(\d+)/i))) printed.creditCount = Number(m[1])
        if ((m = flat.match(/# of withdrawals\/debits:\s*(\d+)/i))) printed.debitCount = Number(m[1])
        if ((m = flat.match(/^Beginning balance on .+?\s(-?\$?-?[\d,]+\.\d{2})/i))) printed.openingCents = toCents(m[1])
        else if ((m = flat.match(/^Ending balance on .+?\s(-?\$?-?[\d,]+\.\d{2})/i))) { printed.closingCents = toCents(m[1]); inSummary = false }
        else if ((m = flat.match(/^Deposits and other (?:credits|additions)\s+(-?\$?[\d,]+\.\d{2})/i))) printed.creditsCents = Math.abs(toCents(m[1]) ?? 0)
        else if ((m = flat.match(/^(?:Withdrawals and other (?:debits|subtractions)|ATM and debit card subtractions|Other subtractions)\s+(-?\$?[\d,]+\.\d{2})/i))) summaryDebits = (summaryDebits ?? 0) + Math.abs(toCents(m[1]) ?? 0)
        else if ((m = flat.match(/^Checks\s+(-?\$?[\d,]+\.\d{2})/i))) printed.checksCents = Math.abs(toCents(m[1]) ?? 0)
        else if ((m = flat.match(/^Service fees\s+(-?\$?[\d,]+\.\d{2})/i))) printed.feesCents = Math.abs(toCents(m[1]) ?? 0)
        return
      }

      // ---- daily ledger balances
      if (/^Daily (ledger )?balances$/i.test(flat)) { inLedger = true; section = null; last = null; return }
      if (inLedger) {
        if (/^Date Balance/i.test(flat)) return
        const pairs = [...(page.ocrUsed ? repairOcrAmounts(flat) : flat).matchAll(LEDGER_PAIR)]
        if (pairs.length && DATED.test(flat)) {
          for (const p of pairs) {
            const d = shortDate(p[1], period), c = toCents(p[2])
            if (d && c !== null) printed.dailyBalances.push({ date: d, cents: c })
          }
          return
        }
        if (!/^Page \d+ of/i.test(flat)) inLedger = false
        else return
      }

      // ---- section headers, totals and subtotals
      const sec = sectionFor(flat)
      if (sec && x < 60) { if (!/continued/i.test(text)) group = null; section = sec; last = null; feeRows = sec.kind !== 'fee' || /continued/i.test(text) && feeRows; return }

      const tot = flat.match(TOTAL)
      if (tot) {
        const name = SECTIONS.find((s) => s.name.toLowerCase() === tot[1].toLowerCase() || s.re.test(tot[1]))
        const cents = toCents(tot[2])
        if (name && cents !== null) printed.sectionTotals.push({ section: name.name, cents: Math.abs(cents), sign: name.kind === 'credit' ? 1 : -1 })
        section = null; group = null; last = null; feeRows = false
        return
      }

      const cardHdr = flat.match(/^Card account #\s*(?:[X•*\d]{4}\s*){3}(\d{4})$/i)
      if (cardHdr && section) { group = `Card account ••${cardHdr[1]}`; last = null; return }

      const sub = flat.match(/^Subtotal for card account #\s*(?:[X•*\d]{4}\s*){3}(\d{4})\s+(-?\$?-?[\d,]+\.\d{2})$/i)
      if (sub) {
        const cents = toCents(sub[2])
        if (cents !== null) printed.subtotals.push({ label: `Card ••${sub[1]}`, cents, group: `Card account ••${sub[1]}` })
        group = null; last = null
        return
      }

      if (/^continued on the next page$/i.test(flat)) { section = null; last = null; return }
      if (section?.kind === 'fee' && /^Date Transaction description\b/i.test(flat)) { feeRows = true; return }
      if (NOISE.test(flat)) return

      // ---- rows
      if (section && (section.kind !== 'fee' || feeRows)) {
        if (section.kind === 'check') {
          const entries = [...text.matchAll(CHECK_ENTRY)]
          if (entries.length) {
            for (const e of entries) {
              const amt = toCents(e[3])
              const date = shortDate(e[1], period)
              if (amt === null || !date) { leftovers.push({ page: page.pageNo, text }); continue }
              transactions.push({
                date, postedDate: date, descriptionRaw: `Check ${e[2]}`, amountCents: -Math.abs(amt), type: 'debit', balanceCents: null,
                checkNumber: e[2], sourcePage: page.pageNo, section: section.name, group, lineIds: [id], confidence: 1,
              })
            }
            last = null
            return
          }
        }
        const row = text.match(ROW)
        if (row) {
          let rest = row[2]
          let repaired = false
          if (page.ocrUsed && !AMOUNT_AT_END.test(rest)) {
            // OCR sometimes drops the decimal point ("-838" for "-8.38"). Restore it, mark the row for a
            // look, and let the bank's totals decide: a wrong guess can't pass the balance checks.
            const fixed = repairOcrAmounts(rest)
            if (fixed !== rest) { rest = fixed; repaired = true }
          }
          const am = rest.match(AMOUNT_AT_END)
          const amt = am ? toCents(am[1]) : null
          const date = shortDate(row[1], period)
          if (amt === null || !date || !am) { leftovers.push({ page: page.pageNo, text }); last = null; return }
          const desc = rest.slice(0, am.index).trim()
          const signed = section.kind === 'credit' ? amt : (amt > 0 && !/^-/.test(am[1]) ? -amt : amt)
          const txn: ParsedTxn = {
            date, postedDate: date, descriptionRaw: desc, amountCents: section.kind === 'credit' ? amt : signed,
            type: typeFor(section.kind, desc), balanceCents: null, checkNumber: null, sourcePage: page.pageNo,
            section: section.name, group, lineIds: [id], confidence: repaired ? 0.5 : page.ocrUsed ? 0.85 : 1,
          }
          transactions.push(txn)
          last = { txn, y, page: page.pageNo }
          return
        }
        // A continuation line: indented, directly under the row it belongs to.
        if (last && last.page === page.pageNo && x > 60 && last.y - y <= ROW_GAP && !DATED.test(text)) {
          last.txn.descriptionRaw += ' ' + text
          last.txn.lineIds.push(id)
          last.y = y
          return
        }
        last = null
      }

      // ---- anything that still looks like a transaction is a leftover
      if (DATED.test(text) && AMOUNT_AT_END.test(text)) leftovers.push({ page: page.pageNo, text })
    })
  }

  printed.debitsCents = summaryDebits
  // Recompute the type once the full description is known (continuations can carry the telling words).
  for (const t of transactions) {
    const kind: Kind = t.type === 'fee' ? 'fee' : t.checkNumber ? 'check' : t.amountCents > 0 ? 'credit' : 'debit'
    t.type = typeFor(kind, t.descriptionRaw)
  }

  return {
    bank: 'bofa',
    accountType: det.type === 'unknown' ? 'checking' : det.type,
    last4: det.last4,
    periodStart: period.start,
    periodEnd: period.end,
    printed,
    transactions,
    leftovers,
    parser: 'bofa-v1',
  }
}

export const bofa: BankParser = {
  id: 'bofa',
  parse: (pages) => {
    const checking = parseBofa(pages)
    return checking && checking.transactions.length ? checking : parseBofaCard(pages)
  },
}
