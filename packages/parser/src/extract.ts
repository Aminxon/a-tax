import { maskAccountNumbers, maskRanges } from './mask'

import { toLines, lineText, type TextItem, type ExtractedPage } from './lines'
export { toLines, lineText, type TextItem, type ExtractedPage }
export interface Extracted { pageCount: number; pages: ExtractedPage[] }

export class ExtractError extends Error {
  constructor(message: string, readonly permanent: boolean) { super(message) }
}

/** A page with fewer characters than this is treated as scanned (needs OCR). */
export const MIN_TEXT_CHARS = 20

type PdfJs = typeof import('pdfjs-dist')
let pdfjsPromise: Promise<PdfJs> | null = null
export async function loadPdfJs(): Promise<PdfJs> {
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
    pages.push(buildPage(n, round(vp.width), round(vp.height), items))
    page.cleanup()
  }
  await task.destroy()
  return { pageCount, pages }
}

const round = (n: number) => Math.round(n * 100) / 100

/** Masks account numbers in place and builds the page's text. Used for text layers and OCR alike. */
export function buildPage(pageNo: number, width: number, height: number, items: TextItem[], ocrUsed = false): ExtractedPage & { ocrUsed: boolean } {
  const lines = toLines(items)
  lines.forEach(maskLine)
  const text = maskAccountNumbers(lines.map(lineText).join('\n'))
  const chars = text.replace(/\s/g, '').length
  return { pageNo, width, height, hasText: chars >= MIN_TEXT_CHARS, text, items, ocrUsed }
}
