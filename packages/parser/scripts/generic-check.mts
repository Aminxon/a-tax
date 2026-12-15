// Runs only the general reader on a statement, to see how it does without a bank parser.
import { readFileSync } from 'node:fs'
import { extractPdf } from '../src/extract'
import { parseGeneric } from '../src/generic'
import { reconcile } from '../src/reconcile'
for (const f of process.argv.slice(2)) {
  const ex = await extractPdf(new Uint8Array(readFileSync(f)))
  const st = parseGeneric(ex.pages)
  if (!st) { console.log(f, 'nothing'); continue }
  const r = reconcile(st)
  console.log(f.split('/').pop(), 'rows', st.transactions.length, 'complete', r.complete, 'open', st.printed.openingCents, 'close', st.printed.closingCents)
  for (const c of r.checks) console.log(' ', c.ok ? 'OK ' : 'BAD', c.id, c.detail.slice(0, 160))
  for (const l of st.leftovers.slice(0, 5)) console.log('  LEFT', l.text)
}
