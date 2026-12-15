import { detectStatement, maskAccountNumbers, type Detection } from '@a-tax/parser'

/** Reads the first page in the browser to suggest a member and folder. Never blocks the upload. */
export async function detectInBrowser(file: File): Promise<Detection | null> {
  try {
    const pdfjs = await import('pdfjs-dist')
    const workerUrl = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default
    pdfjs.GlobalWorkerOptions.workerSrc = workerUrl
    const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), verbosity: 0 })
    const doc = await task.promise
    let text = ''
    for (let n = 1; n <= Math.min(2, doc.numPages); n++) {
      const c = await (await doc.getPage(n)).getTextContent()
      text += c.items.map((i) => ('str' in i ? i.str : '')).join(' ') + '\n'
    }
    await task.destroy()
    return detectStatement(maskAccountNumbers(text))
  } catch {
    return null
  }
}
