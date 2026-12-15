import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { extractPdf } from '../src/extract'
import { parseStatement } from '../src/parse'
import { parseWithLlm, PAGES_PER_CALL, type Chunk, type LlmClient } from '../src/llm'
import { reconcile } from '../src/reconcile'
import type { ParsedStatement } from '../src/types'

const fx = (p: string) => join(import.meta.dirname, '../../../fixtures', p)
const money = (c: number) => (Math.abs(c) / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })

/** A stand-in for Claude that answers with the true rows (taken from the bank parser), so the
 *  checks around the model can be tested without a network call. `tweak` corrupts the answer. */
function fakeClient(truth: ParsedStatement, tweak: (c: Chunk, call: number) => Chunk = (c) => c) {
  const seen: string[] = []
  let call = 0
  const client: LlmClient = {
    async readChunk(text) {
      seen.push(text)
      const ids = new Map(text.split('\n').map((l) => l.split('\t') as [string, string]))
      const pages = new Set([...ids.keys()].map((id) => Number(id.split(':')[0])))
      const find = (re: RegExp, cents: number | null) => {
        if (cents === null) return null
        const hit = [...ids].find(([, t]) => re.test(t) && t.includes(money(cents)))
        return hit ? { amount: money(cents), line: hit[0] } : null
      }
      const c: Chunk = {
        account_type: 'checking', period_start: truth.periodStart, period_end: truth.periodEnd,
        opening_balance: find(/Beginning balance/i, truth.printed.openingCents),
        closing_balance: find(/Ending balance/i, truth.printed.closingCents),
        transactions: truth.transactions.filter((t) => pages.has(t.sourcePage)).map((t) => ({
          date: t.date, description: t.descriptionRaw, amount: money(t.amountCents),
          direction: t.amountCents > 0 ? 'in' : 'out', balance: null, section: t.section, lines: t.lineIds,
        })),
      }
      return tweak(c, call++)
    },
  }
  return { client, seen }
}

async function load(file: string) {
  const ex = await extractPdf(new Uint8Array(readFileSync(fx(file))))
  return { pages: ex.pages, truth: parseStatement(ex.pages)!.statement }
}

describe('AI reader: the checks around the model', () => {
  it('a correct answer is proven by the balance check, every page is sent, in chunks', async () => {
    const { pages, truth } = await load('bofa/bofa-business-checking-2026-01.pdf')
    const { client, seen } = fakeClient(truth)
    const st = (await parseWithLlm(pages, client))!
    expect(st.parser).toBe('llm-v1')
    expect(seen.length).toBe(Math.ceil(pages.length / PAGES_PER_CALL))
    expect(st.transactions).toHaveLength(75)
    expect(reconcile(st).checks.find((c) => c.id === 'balance')).toMatchObject({ ok: true })
    expect(st.transactions.every((t) => t.confidence === 0.6)).toBe(true)
  })

  it('never sends a full account number', async () => {
    const { pages, truth } = await load('bofa/bofa-business-checking-2026-02.pdf')
    const { client, seen } = fakeClient(truth)
    await parseWithLlm(pages, client)
    for (const t of seen) expect(t).not.toMatch(/\d{12,}|\d{4}[ -]\d{4}[ -]\d{4}/)
  })

  it('a balance the model made up is thrown away, so completeness can’t be faked', async () => {
    const { pages, truth } = await load('bofa/bofa-business-checking-2026-02.pdf')
    const { client } = fakeClient(truth, (c) => ({ ...c, opening_balance: c.opening_balance && { ...c.opening_balance, amount: '1,000.00' } }))
    const st = (await parseWithLlm(pages, client))!
    expect(st.printed.openingCents).toBeNull()
    expect(reconcile(st).complete).toBe(false)
  })

  it('an amount that isn’t on its line is flagged, and the balance check catches it', async () => {
    const { pages, truth } = await load('bofa/bofa-business-checking-2026-02.pdf')
    const { client } = fakeClient(truth, (c, i) => i === 0 ? { ...c, transactions: c.transactions.map((t, j) => j === 3 ? { ...t, amount: '9,999.99' } : t) } : c)
    const st = (await parseWithLlm(pages, client))!
    expect(st.transactions.filter((t) => t.confidence === 0.2)).toHaveLength(1)
    expect(reconcile(st).complete).toBe(false)
  })

  it('a row the model skipped stays visible as a leftover and fails the checks', async () => {
    const { pages, truth } = await load('bofa/bofa-business-checking-2026-02.pdf')
    const { client } = fakeClient(truth, (c, i) => i === 0 ? { ...c, transactions: c.transactions.slice(1) } : c)
    const st = (await parseWithLlm(pages, client))!
    expect(st.transactions).toHaveLength(56)
    expect(st.leftovers.length).toBeGreaterThan(0)
    expect(reconcile(st).complete).toBe(false)
  })
})
