import { readFileSync } from 'node:fs'
import { ocrPages } from '../src/ocr'
import { toLines, lineText } from '../src/lines'
const pages = await ocrPages(new Uint8Array(readFileSync(process.argv[2])), process.argv.slice(3).map(Number))
for (const p of pages) toLines(p.items).forEach((l, i) => console.log(`${p.pageNo}:${i} x${Math.round(l[0].x)} | ${lineText(l)}`))
