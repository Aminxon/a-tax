/**
 * Last-resort reader for statement layouts that neither a bank parser nor the general reader can
 * read. Node only (it calls the Claude API from the background worker).
 *
 * Safety rules, all enforced here and not left to the model:
 *  - Only masked page text is sent: account numbers are masked when a page is extracted, and are
 *    masked again here before anything leaves the server. Never the PDF, never images.
 *  - Every amount the model returns must appear, character for character, on the line it cites.
 *    A balance or total that can't be found on its line is thrown away, so the model can never
 *    invent figures that make the completeness checks pass.
 *  - Every date-and-amount line the model didn't use is kept as a leftover, so nothing is
 *    silently dropped.
 *  - The result always goes to a person for review (see save_parse_result), whatever the checks say.
 */
import Anthropic from '@anthropic-ai/sdk'
import { z } from 'zod'
import { detectStatement } from './detect'
import { toLines, lineText, type ExtractedPage } from './lines'
import { maskAccountNumbers } from './mask'
import { toCents } from './money'
import type { ParsedStatement, ParsedTxn, PrintedFigures, TxnType } from './types'

export const LLM_MODEL = 'claude-opus-5-5'
export const LLM_PARSER_ID = 'llm-v1'
/** Pages per request. Every page is read; long statements just take more requests. */
export const PAGES_PER_CALL = 3

const Figure = z.object({ amount: z.string(), line: z.string() }).nullable()
const Row = z.object({
  date: z.string().describe('YYYY-MM-DD'),
  description: z.string(),
  amount: z.string().describe('The amount exactly as printed on the cited line, e.g. "1,234.56"'),
  direction: z.enum(['in', 'out']).describe('in = money into the account / payment or refund on a card; out = money out / purchase, fee or interest on a card'),
  balance: z.string().nullable().describe('Running balance exactly as printed on the row, if any'),
  section: z.string(),
  lines: z.array(z.string()).min(1).describe('Ids of every line that makes up this row, e.g. ["2:14","2:15"]'),
})
export const ChunkSchema = z.object({
  account_type: z.enum(['checking', 'savings', 'credit_card', 'unknown']),
  period_start: z.string().nullable(),
  period_end: z.string().nullable(),
  opening_balance: Figure,
  closing_balance: Figure,
  transactions: z.array(Row),
})
export type Chunk = z.infer<typeof ChunkSchema>

const SYSTEM = `You read bank and credit card statements for a bookkeeping app. People's taxes depend on this, so completeness matters more than anything: list every transaction row on the pages you are given, and nothing that isn't a transaction.

Input: lines of one statement, each prefixed with its id "page:line" and a tab. Account numbers are masked with •.

Rules:
- One entry per transaction. Include deposits, withdrawals, checks, card purchases, payments, refunds, fees and interest.
- Do not include balances, subtotals, totals, summary lines, headings or messages as transactions.
- amount: copy the number exactly as it appears on one of the cited lines (keep commas; leave out $ and signs). Never compute it.
- direction: "in" if money comes into the account (or, on a credit card, a payment, credit or refund); "out" otherwise.
- lines: every line id that belongs to the row, including wrapped description lines. The amount must appear on one of them.
- date: the transaction date as YYYY-MM-DD, using the statement period to pick the year.
- opening_balance / closing_balance: only if printed on these pages; amount copied exactly, line is the id where it appears. For a credit card these are the previous balance and new balance.
- If something is unreadable, still list the row with your best reading; a person checks every row.`

/** Minimal client surface, so tests can pass a fake. */
export interface LlmClient {
  readChunk(text: string): Promise<Chunk>
}

export function anthropicClient(apiKey = process.env.ANTHROPIC_API_KEY): LlmClient | null {
  if (!apiKey) return null
  const client = new Anthropic({ apiKey, maxRetries: 3 })
  return {
    async readChunk(text) {
      const stream = client.beta.messages.stream({
        model: LLM_MODEL,
        max_tokens: 64000,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        output_config: { effort: 'high', format: { type: 'json_schema', schema: jsonSchema() } },
        system: SYSTEM,
        messages: [{ role: 'user', content: text }],
      })
      const msg = await stream.finalMessage()
      if (msg.stop_reason === 'refusal') throw new Error('The AI reader declined this statement.')
      if (msg.stop_reason === 'max_tokens') throw new Error('The AI reader ran out of room on these pages.')
      const out = msg.content.find((b) => b.type === 'text')
      if (!out || out.type !== 'text') throw new Error('The AI reader returned nothing.')
      return ChunkSchema.parse(JSON.parse(out.text))
    },
  }
}

/** JSON Schema for ChunkSchema (structured outputs need additionalProperties: false everywhere). */
function jsonSchema(): Record<string, unknown> {
  const str = { type: 'string' }
  const nstr = { type: ['string', 'null'] }
  const figure = { anyOf: [{ type: 'object', properties: { amount: str, line: str }, required: ['amount', 'line'], additionalProperties: false }, { type: 'null' }] }
  return {
    type: 'object', additionalProperties: false,
    required: ['account_type', 'period_start', 'period_end', 'opening_balance', 'closing_balance', 'transactions'],
    properties: {
      account_type: { type: 'string', enum: ['checking', 'savings', 'credit_card', 'unknown'] },
      period_start: nstr, period_end: nstr, opening_balance: figure, closing_balance: figure,
      transactions: { type: 'array', items: {
        type: 'object', additionalProperties: false,
        required: ['date', 'description', 'amount', 'direction', 'balance', 'section', 'lines'],
        properties: {
          date: str, description: str, amount: str, direction: { type: 'string', enum: ['in', 'out'] },
          balance: nstr, section: str, lines: { type: 'array', items: str },
        },
      } },
    },
  }
}

/** Masked as on every page, plus long reference numbers (card network ids), which the reader doesn't need. */
const scrub = (t: string) => maskAccountNumbers(t).replace(/\d{12,}/g, (m) => `••••${m.slice(-4)}`)

const ISO = /^\d{4}-\d{2}-\d{2}$/
const LOOKS_LIKE_ROW = /^(\d{1,2}\/\d{1,2}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.? \d{1,2})\b.*\d\.\d{2}/i

/** Does `amount` appear on the line as a whole number token (so "8.38" doesn't match inside "18.38")? */
function onLine(amount: string, line: string | undefined): boolean {
  if (!line) return false
  const a = amount.replace(/[$\s]/g, '').replace(/^[-(]+|[)-]+$/g, '')
  if (!/^\d{1,3}(,\d{3})*\.\d{2}$|^\d+\.\d{2}$/.test(a)) return false
  const esc = a.replace(/[.,]/g, (c) => `\\${c}`)
  return new RegExp(`(?<![\\d.,])${esc}(?![\\d]|[.,]\\d)`).test(line.replace(/\s+/g, ' '))
}

export async function parseWithLlm(pages: ExtractedPage[], client: LlmClient): Promise<ParsedStatement | null> {
  const det = detectStatement(pages.slice(0, 2).map((p) => p.text).join('\n'))
  // id -> masked line text, built exactly like the other readers so the review screen can highlight rows
  const lines = new Map<string, string>()
  const blocks: string[][] = []
  for (const page of pages) {
    const out: string[] = []
    toLines(page.items).forEach((l, i) => {
      const text = scrub(lineText(l))
      if (!text.trim()) return
      lines.set(`${page.pageNo}:${i}`, text)
      out.push(`${page.pageNo}:${i}\t${text}`)
    })
    blocks.push(out)
  }

  const chunks: Chunk[] = []
  for (let i = 0; i < blocks.length; i += PAGES_PER_CALL) {
    const text = blocks.slice(i, i + PAGES_PER_CALL).flat().join('\n')
    if (!text.trim()) continue
    chunks.push(await client.readChunk(text))
  }

  const accountType = det.type !== 'unknown' ? det.type : (chunks.find((c) => c.account_type !== 'unknown')?.account_type ?? 'unknown')
  const card = accountType === 'credit_card'
  const verified = (f: Chunk['opening_balance']): number | null => {
    if (!f || !onLine(f.amount, lines.get(f.line))) return null
    const c = toCents(f.amount)
    if (c === null) return null
    // a card balance is money owed: stored negative (cardholder's view), unless printed as a credit
    const credit = /\bCR\b|-\s*\$?\d|\(\$?\d/.test(lines.get(f.line) ?? '')
    return card ? (credit ? Math.abs(c) : -Math.abs(c)) : c
  }
  const printed: PrintedFigures = {
    openingCents: chunks.map((c) => verified(c.opening_balance)).find((v) => v !== null) ?? null,
    closingCents: [...chunks].reverse().map((c) => verified(c.closing_balance)).find((v) => v !== null) ?? null,
    creditsCents: null, debitsCents: null, checksCents: null, feesCents: null,
    creditCount: null, debitCount: null, sectionTotals: [], subtotals: [], dailyBalances: [],
  }

  const used = new Set<string>()
  const transactions: ParsedTxn[] = []
  for (const c of chunks) {
    for (const r of c.transactions) {
      const ids = r.lines.filter((id) => lines.has(id))
      const amountOk = ids.some((id) => onLine(r.amount, lines.get(id)))
      const cents = toCents(r.amount.replace(/^[-(]+|[)-]+$/g, ''))
      if (cents === null || !ids.length) continue // nothing to stand on; the line stays a leftover below
      ids.forEach((id) => used.add(id))
      const amountCents = r.direction === 'in' ? Math.abs(cents) : -Math.abs(cents)
      const desc = scrub(r.description).trim()
      const type: TxnType = /\bfee\b/i.test(desc) && amountCents < 0 ? 'fee' : /\binterest\b/i.test(desc) ? 'interest' : amountCents > 0 ? 'credit' : 'debit'
      const bal = r.balance && ids.some((id) => onLine(r.balance!, lines.get(id))) ? toCents(r.balance) : null
      const page = Number(ids[0].split(':')[0])
      transactions.push({
        date: ISO.test(r.date) ? r.date : (c.period_end ?? ''),
        postedDate: ISO.test(r.date) ? r.date : null,
        descriptionRaw: desc || ids.map((id) => lines.get(id)).join(' '),
        amountCents, type, balanceCents: bal, checkNumber: null, sourcePage: page,
        section: r.section || 'Transactions', group: null, lineIds: ids,
        // the model's reading is never fully trusted; an amount not found on its line is flagged hard
        confidence: amountOk && ISO.test(r.date) ? 0.6 : 0.2,
      })
    }
  }
  if (!transactions.length) return null

  const leftovers = [...lines.entries()]
    .filter(([id, text]) => !used.has(id) && LOOKS_LIKE_ROW.test(text.trim()))
    .map(([id, text]) => ({ page: Number(id.split(':')[0]), text }))

  const first = chunks.find((c) => c.period_start)?.period_start ?? null
  const last = [...chunks].reverse().find((c) => c.period_end)?.period_end ?? null
  return {
    bank: det.bank ?? 'unknown', accountType, last4: det.last4,
    periodStart: first && ISO.test(first) ? first : null, periodEnd: last && ISO.test(last) ? last : null,
    printed, transactions, leftovers, parser: LLM_PARSER_ID,
  }
}
