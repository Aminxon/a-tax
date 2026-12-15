import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildPage, loadPdfJs } from './extract'
import type { ExtractedPage, TextItem } from './lines'

/**
 * Reads scanned (image-only) pages: renders each page at 300 dpi and runs Tesseract on it,
 * entirely on our own server (no page image leaves it). Words come back as positioned
 * text items in PDF units, so the same bank parser and the same completeness checks run
 * on them. OCR can misread, which is exactly what the checks catch: a scanned statement
 * is only marked done when the bank's own totals still add up.
 *
 * Node only. Not imported by the browser bundle.
 */

const DPI = 300
const SCALE = DPI / 72

interface OcrWord { text: string; bbox: { x0: number; y0: number; x1: number; y1: number }; confidence: number }
interface OcrLine { words: OcrWord[]; baseline: { x0: number; y0: number; x1: number; y1: number } }
interface OcrBlock { paragraphs: { lines: OcrLine[] }[] }

export interface OcrPage extends ExtractedPage { ocrUsed: true; confidence: number }

/** English model (tessdata_best, integer; Apache-2.0) and the OCR engine, kept in the repo so they ship with the function. */
function langPath() {
  const rel = join('packages', 'parser', 'ocr-data')
  const candidates = [
    process.env.LAMBDA_TASK_ROOT && join(process.env.LAMBDA_TASK_ROOT, rel), // Netlify function (included_files)
    join(process.cwd(), rel),
    join(dirname(fileURLToPath(import.meta.url)), '..', 'ocr-data'), // running from source
  ].filter(Boolean) as string[]
  const found = candidates.find((d) => existsSync(join(d, 'eng.traineddata.gz')))
  if (!found) throw new Error('OCR language data is missing from this deploy')
  return found
}

export async function ocrPages(data: Uint8Array, pageNos: number[], opts: { cachePath?: string } = {}): Promise<OcrPage[]> {
  if (!pageNos.length) return []
  const canvasLib = await import('@napi-rs/canvas')
  // pdf.js draws with these; hand them over directly so it never has to find the package itself
  const g = globalThis as Record<string, unknown>
  g.DOMMatrix ??= canvasLib.DOMMatrix
  g.Path2D ??= canvasLib.Path2D
  g.ImageData ??= canvasLib.ImageData
  const { createCanvas } = canvasLib
  const [{ createWorker }, pdfjs] = await Promise.all([import('tesseract.js'), loadPdfJs()])
  const task = pdfjs.getDocument({ data: new Uint8Array(data), verbosity: 0 })
  const doc = await task.promise
  const dataDir = langPath()
  // engine with its wasm built in (see patches/tesseract.js@6.0.1.patch); the worker thread inherits this
  process.env.TESSERACT_CORE_FILE ??= join(dataDir, 'tesseract-core-simd-lstm.wasm.cjs')
  const worker = await createWorker('eng', 1, { langPath: dataDir, gzip: true, cachePath: opts.cachePath ?? '/tmp/a-tax-ocr' })
  try {
    // 6 = one uniform block of text: keeps a statement row on one line with its amount
    await worker.setParameters({ preserve_interword_spaces: '1', tessedit_pageseg_mode: '6' as never })
    const out: OcrPage[] = []
    for (const n of pageNos) {
      const page = await doc.getPage(n)
      const base = page.getViewport({ scale: 1 })
      const vp = page.getViewport({ scale: SCALE })
      const canvas = createCanvas(Math.ceil(vp.width), Math.ceil(vp.height))
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      await page.render({ canvasContext: ctx as never, viewport: vp, canvas: canvas as never }).promise
      const res = await worker.recognize(canvas.toBuffer('image/png'), {}, { blocks: true })
      const items: TextItem[] = []
      let confSum = 0, confN = 0
      for (const b of (res.data.blocks ?? []) as unknown as OcrBlock[]) {
        for (const p of b.paragraphs) for (const l of p.lines) {
          // one baseline per line, so words of a row stay on the same line for the parser
          const baseY = base.height - Math.max(l.baseline.y0, l.baseline.y1) / SCALE
          for (const w of l.words) {
            const str = w.text.trim()
            if (!str) continue
            items.push({ str, x: r2(w.bbox.x0 / SCALE), y: r2(baseY), w: r2((w.bbox.x1 - w.bbox.x0) / SCALE), h: r2((w.bbox.y1 - w.bbox.y0) / SCALE) })
            confSum += w.confidence; confN++
          }
        }
      }
      const built = buildPage(n, r2(base.width), r2(base.height), items, true)
      out.push({ ...built, ocrUsed: true, confidence: confN ? confSum / confN / 100 : 0 })
      page.cleanup()
    }
    return out
  } finally {
    await worker.terminate()
    await task.destroy()
  }
}

const r2 = (n: number) => Math.round(n * 100) / 100
