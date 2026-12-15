import type { ExtractedPage } from './lines'
import { detectStatement } from './detect'
import { PARSERS } from './banks'
import { reconcile } from './reconcile'
import { parseGeneric } from './generic'
import type { ParseResult } from './types'

/**
 * Runs the bank parser that fits the statement and proves the result against the bank's own
 * printed figures. Falls back to the general reader; returns null when nothing that looks like a
 * transaction is found.
 */
export function parseStatement(pages: ExtractedPage[]): ParseResult | null {
  const det = detectStatement(pages.slice(0, 2).map((p) => p.text).join('\n'))
  const ordered = [...PARSERS].sort((a, b) => Number(b.id === det.bank) - Number(a.id === det.bank))
  for (const p of ordered) {
    const st = p.parse(pages)
    if (st && st.transactions.length) return reconcile(st)
  }
  // No bank parser knows this layout: the general reader (its result always goes to review)
  const g = parseGeneric(pages)
  return g ? reconcile(g) : null
}
