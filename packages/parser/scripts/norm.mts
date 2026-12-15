import { readFileSync } from 'node:fs'
import { extractPdf } from '../src/extract'
import { parseStatement } from '../src/parse'
import { normalize } from '../src/normalize'
for (const f of process.argv.slice(2)) {
const ex = await extractPdf(new Uint8Array(readFileSync(f)))
for (const t of parseStatement(ex.pages)!.statement.transactions) { const n = normalize(t); console.log((n.merchant ?? '—').padEnd(30), (n.mcc ?? '').padEnd(5), '|', n.description) }
}
