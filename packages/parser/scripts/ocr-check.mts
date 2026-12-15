// Treats a statement as if every page were scanned: OCR all pages, then parse and reconcile.
import { readFileSync } from 'node:fs'
import { ocrPages } from '../src/ocr'
import { parseStatement } from '../src/parse'
const data = new Uint8Array(readFileSync(process.argv[2]))
const t0 = Date.now()
const n = Number(process.argv[3] ?? 8)
const pages = await ocrPages(data, Array.from({ length: n }, (_, i) => i + 1))
console.log('ocr ms', Date.now() - t0, 'conf', pages.map((p) => p.confidence.toFixed(2)).join(' '))
const r = parseStatement(pages)
if (!r) { console.log('no parser'); process.exit(0) }
console.log('rows', r.statement.transactions.length, 'complete', r.complete)
for (const c of r.checks) console.log(c.ok ? 'OK ' : 'BAD', c.id, c.detail.slice(0, 200))
