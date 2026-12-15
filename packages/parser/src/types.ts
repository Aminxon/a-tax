import type { ExtractedPage } from './lines'
import type { BankId, StatementType } from './detect'

export type TxnType = 'debit' | 'credit' | 'fee' | 'transfer' | 'interest'

/** One transaction exactly as found. Amounts are integer cents, debits negative. */
export interface ParsedTxn {
  date: string                  // YYYY-MM-DD (transaction date when the bank prints one, else posted)
  postedDate: string | null     // YYYY-MM-DD
  descriptionRaw: string        // every line of the row, joined, masked
  amountCents: number
  type: TxnType
  balanceCents: number | null
  checkNumber: string | null
  sourcePage: number
  section: string               // e.g. "Deposits and other credits"
  group: string | null          // e.g. "Card account ••6998", for printed subtotals
  lineIds: string[]             // "page:lineIndex" of every line used, for completeness and the review screen
  confidence: number            // 0..1
}

export interface PrintedFigures {
  openingCents: number | null
  closingCents: number | null
  creditsCents: number | null   // total deposits/credits (positive)
  debitsCents: number | null    // total withdrawals/debits (positive; excludes checks and fees when printed separately)
  checksCents: number | null
  feesCents: number | null
  creditCount: number | null
  debitCount: number | null     // as printed (for Bank of America this includes fees and checks)
  sectionTotals: { section: string; cents: number; sign: 1 | -1 }[]
  subtotals: { label: string; cents: number; group: string }[]
  dailyBalances: { date: string; cents: number }[]
}

export interface ParsedStatement {
  bank: BankId | 'unknown'
  accountType: StatementType
  last4: string | null
  periodStart: string | null
  periodEnd: string | null
  printed: PrintedFigures
  transactions: ParsedTxn[]
  /** Lines that look like transactions (date + amount) but weren't used. Never silently dropped. */
  leftovers: { page: number; text: string }[]
  parser: string
}

export interface CheckResult {
  id: 'balance' | 'summary' | 'section_totals' | 'subtotals' | 'counts' | 'daily_balances' | 'leftovers' | 'signs'
  label: string
  ok: boolean
  skipped?: boolean
  detail: string
  /** Indexes into transactions that most likely cause a failure. */
  suspects: number[]
}

export interface ParseResult {
  statement: ParsedStatement
  checks: CheckResult[]
  complete: boolean
}

export interface BankParser {
  id: BankId
  /** Returns null when this statement's layout isn't one this parser knows. */
  parse(pages: ExtractedPage[]): ParsedStatement | null
}
