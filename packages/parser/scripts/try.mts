import { readFileSync } from 'node:fs'
import { extractPdf } from '../src/extract'
import { parseStatement } from '../src/parse'
for (const f of process.argv.slice(2)) {
  const ex = await extractPdf(new Uint8Array(readFileSync(f)))
  const r = parseStatement(ex.pages)!
  console.log(f, 'rows', r.statement.transactions.length, 'complete', r.complete)
  for (const c of r.checks) console.log(' ', c.ok ? 'OK ' : 'BAD', c.id, c.detail)
  console.log(JSON.stringify(r.statement.printed).slice(0, 400))
}
