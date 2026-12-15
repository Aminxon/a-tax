import { readFileSync } from 'node:fs'
import { extractPdf } from '../src/extract'
import { parseStatement } from '../src/parse'
const ex = await extractPdf(new Uint8Array(readFileSync(process.argv[2])))
const r = parseStatement(ex.pages)!
for (const t of r.statement.transactions) console.log(t.date, String(t.amountCents).padStart(8), t.type.padEnd(8), (t.group ?? '-').padEnd(20), t.lineIds.join(','), '|', t.descriptionRaw)
