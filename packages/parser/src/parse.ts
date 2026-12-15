import type { ExtractedPage } from './extract'
import { detectStatement } from './detect'
import { PARSERS } from './banks'
import { reconcile } from './reconcile'
import type { ParseResult } from './types'

/**
 * Runs the bank parser that fits the statement and proves the result against the bank's own
 * printed figures. Returns null when no parser recognises the layout (the caller then falls back
 * to the generic table reader or the LLM, and the statement always goes to review).
 */
export function parseStatement(pages: ExtractedPage[]): ParseResult | null {
  const det = detectStatement(pages.slice(0, 2).map((p) => p.text).join('\n'))
  const ordered = [...PARSERS].sort((a, b) => Number(b.id === det.bank) - Number(a.id === det.bank))
  for (const p of ordered) {
    const st = p.parse(pages)
    if (st && st.transactions.length) return reconcile(st)
  }
  return null
}
