import { maskAccountNumbers, maskRanges } from './mask'

export interface TextItem { str: string; x: number; y: number; w: number; h: number }
export interface ExtractedPage { pageNo: number; width: number; height: number; hasText: boolean; text: string; items: TextItem[] }
export interface Extracted { pageCount: number; pages: ExtractedPage[] }

export class ExtractError extends Error {
  constructor(message: string, readonly permanent: boolean) { super(message) }
}

/** A page with fewer characters than this is treated as scanned (needs OCR). */
export const MIN_TEXT_CHARS = 20

type PdfJs = typeof import('pdfjs-dist')
let pdfjsPromise: Promise<PdfJs> | null = null
async function loadPdfJs(): Promise<PdfJs> {
  // the legacy build runs in Node without a DOM
  pdfjsPromise ??= (async () => {
    // Load the worker code in-process. This also makes serverless bundlers ship the file,
    // which pdfjs would otherwise try to load from disk at runtime and not find.
    const g = globalThis as { pdfjsWorker?: unknown }
    // @ts-expect-error pdfjs ships no types for the worker entry
    g.pdfjsWorker ??= await import('pdfjs-dist/legacy/build/pdf.worker.mjs')
    return (await import('pdfjs-dist/legacy/build/pdf.mjs')) as unknown as PdfJs
  })()
  return pdfjsPromise
}

/** Groups text items into lines (top to bottom, left to right). Items keep their x/y. */
export function toLines(items: TextItem[], tolerance = 2.5): TextItem[][] {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x)
  const lines: TextItem[][] = []
  for (const it of sorted) {
    const line = lines.find((l) => Math.abs(l[0].y - it.y) <= tolerance)
    if (line) line.push(it)
    else lines.push([it])
  }
  for (const l of lines) l.sort((a, b) => a.x - b.x)
  return lines.sort((a, b) => b[0].y - a[0].y)
}

/** Joins a line's items, inserting spaces where there is a visible gap. */
export function lineText(line: TextItem[]): string {
  let out = '', prevEnd: number | null = null
  for (const it of line) {
    if (prevEnd !== null) {
      const gap = it.x - prevEnd
      if (gap > 1.5 && !out.endsWith(' ') && !it.str.startsWith(' ')) out += gap > 12 ? '   ' : ' '
    }
    out += it.str
    prevEnd = it.x + it.w
  }
  return out.replace(/\s+$/, '')
}

/** Masks account numbers inside items, including numbers split across neighbouring items on a line. */
function maskLine(line: TextItem[]): void {
  const parts: { item: TextItem; start: number }[] = []
  let text = ''
  for (const it of line) { parts.push({ item: it, start: text.length }); text += it.str + ' ' }
  const ranges = maskRanges(text)
  if (!ranges.length) return
  const chars = [...text]
  for (const r of ranges) for (let i = r.start; i < r.end; i++) if (/\d/.test(chars[i])) chars[i] = '•'
  for (const p of parts) p.item.str = chars.slice(p.start, p.start + [...p.item.str].length).join('')
}

export async function extractPdf(data: Uint8Array, opts: { maxPages?: number } = {}): Promise<Extracted> {
  const pdfjs = await loadPdfJs()
  let doc, task
  try {
    task = pdfjs.getDocument({ data: new Uint8Array(data), disableFontFace: true, useSystemFonts: false, verbosity: 0 })
    doc = await task.promise
  } catch (e) {
    const name = (e as { name?: string }).name
    if (name === 'PasswordException') throw new ExtractError('This PDF is password-protected. Download an unprotected copy from your bank and upload that.', true)
    if (name === 'InvalidPDFException') throw new ExtractError('This file isn’t a readable PDF. It may be damaged; download it again from your bank.', true)
    throw new ExtractError(`Couldn’t open the PDF: ${(e as Error).message}`, false)
  }
  const pageCount = doc.numPages
  const last = Math.min(pageCount, opts.maxPages ?? pageCount)
  const pages: ExtractedPage[] = []
  for (let n = 1; n <= last; n++) {
    const page = await doc.getPage(n)
    const vp = page.getViewport({ scale: 1 })
    const content = await page.getTextContent()
    const items: TextItem[] = []
    for (const raw of content.items) {
      if (!('str' in raw) || !raw.str) continue
      const [, , , , x, y] = raw.transform as number[]
      items.push({ str: raw.str, x: round(x), y: round(y), w: round(raw.width), h: round(raw.height) })
    }
    const lines = toLines(items)
    lines.forEach(maskLine)
    const text = maskAccountNumbers(lines.map(lineText).join('\n'))
    const chars = text.replace(/\s/g, '').length
    pages.push({ pageNo: n, width: round(vp.width), height: round(vp.height), hasText: chars >= MIN_TEXT_CHARS, text, items })
    page.cleanup()
  }
  await task.destroy()
  return { pageCount, pages }
}

const round = (n: number) => Math.round(n * 100) / 100
