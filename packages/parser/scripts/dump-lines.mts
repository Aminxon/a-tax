import { readFileSync } from 'node:fs'
import { extractPdf, toLines, lineText } from '../src/extract'
const f = process.argv[2]
const ex = await extractPdf(new Uint8Array(readFileSync(f)))
for (const p of ex.pages) { const ls = toLines(p.items); ls.forEach((l,i)=>console.log(`${p.pageNo}:${i} x${Math.round(l[0].x)} | ${lineText(l)}`)) }
