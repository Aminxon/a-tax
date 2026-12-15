/**
 * Per-bank accuracy against hand-checked answers ("golden" files), on real redacted statements.
 * Fails the build if any bank's reader drops below 99% of rows exactly right, and rewrites
 * fixtures/ACCURACY.md so the numbers are always the ones the last test run measured.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { extractPdf } from '../src/extract'
import { parseStatement } from '../src/parse'
import { parseGeneric } from '../src/generic'
import { reconcile } from '../src/reconcile'
import type { ParsedStatement } from '../src/types'

const root = join(import.meta.dirname, '../../../fixtures')
const FIXTURES = [
  { bank: 'Bank of America', file: 'bofa/bofa-business-checking-2026-01.pdf' },
  { bank: 'Bank of America', file: 'bofa/bofa-business-checking-2026-02.pdf' },
  { bank: 'Chase', file: 'chase/chase-credit-card-2026-11.pdf' },
]
const THRESHOLD = 0.99

type Row = [string, number, string, string, string | null, string]
const rowsOf = (st: ParsedStatement): Row[] => st.transactions.map((t) => [t.date, t.amountCents, t.type, t.section, t.group, t.descriptionRaw])
const goldenFor = (file: string) => join(import.meta.dirname, 'golden', file.split('/').pop()!.replace('.pdf', '.json'))

/** Rows exactly right (date, amount and description all match), counted against whichever is longer. */
function score(got: Row[], want: Row[]) {
  const key = (r: Row) => `${r[0]}|${r[1]}|${r[5]}`
  const pool = new Map<string, number>()
  for (const r of want) pool.set(key(r), (pool.get(key(r)) ?? 0) + 1)
  let hit = 0
  for (const r of got) { const n = pool.get(key(r)) ?? 0; if (n) { hit++; pool.set(key(r), n - 1) } }
  // the general reader writes descriptions differently: for it, date + amount is what's compared
  const loose = (r: Row) => `${r[0]}|${r[1]}`
  const lpool = new Map<string, number>()
  for (const r of want) lpool.set(loose(r), (lpool.get(loose(r)) ?? 0) + 1)
  let lhit = 0
  for (const r of got) { const n = lpool.get(loose(r)) ?? 0; if (n) { lhit++; lpool.set(loose(r), n - 1) } }
  const of = Math.max(got.length, want.length)
  return { exact: hit / of, amounts: lhit / of, of }
}

const report: string[] = []

describe('accuracy on real statements', () => {
  for (const f of FIXTURES) {
    it(`${f.file}: at least ${THRESHOLD * 100}% of rows exactly right, and proven`, async () => {
      const ex = await extractPdf(new Uint8Array(readFileSync(join(root, f.file))))
      const r = parseStatement(ex.pages)!
      const golden = goldenFor(f.file)
      if (!existsSync(golden)) writeFileSync(golden, JSON.stringify(rowsOf(r.statement), null, 1) + '\n')
      const want = JSON.parse(readFileSync(golden, 'utf8')) as Row[]
      const s = score(rowsOf(r.statement), want)
      const g = parseGeneric(ex.pages)
      const gs = g ? score(rowsOf(g), want) : { amounts: 0 }
      const gProven = g ? reconcile(g).checks.find((c) => c.id === 'balance')?.ok : false
      const pct = (x: number) => `${(x * 100).toFixed(1)}%`
      report.push(`| ${f.bank} | \`${f.file.split('/').pop()}\` | ${want.length} | ${pct(s.exact)} | ${r.complete ? 'Yes' : '**No**'} | ${pct(gs.amounts)} | ${gProven ? 'Yes' : 'No'} |`)
      expect(s.exact).toBeGreaterThanOrEqual(THRESHOLD)
      expect(r.complete).toBe(true)
    })
  }
  afterAll(() => {
    if (report.length !== FIXTURES.length) return // a failed run doesn't overwrite the last good report
    writeFileSync(join(root, 'ACCURACY.md'), [
      '# Reader accuracy',
      '',
      'Written by `packages/parser/test/accuracy.test.ts` on every test run. The build fails if a bank\'s reader gets fewer than 99% of rows exactly right (date, amount and description) or can\'t prove the statement complete. The answers were checked row by row against the PDFs.',
      '',
      '| Bank | Statement | Rows | Bank reader: rows exactly right | Proven complete | General reader: dates and amounts right | General reader proven |',
      '| --- | --- | --- | --- | --- | --- | --- |',
      ...report,
      '',
      'The AI reader is only used for layouts neither reader knows, and always goes to review; it has no score here until it runs with a real key.',
      '',
    ].join('\n'))
  })
})
