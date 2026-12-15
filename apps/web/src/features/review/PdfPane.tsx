import { useEffect, useMemo, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { toLines } from '@a-tax/parser/lines'
import type { PageLayout } from '@/lib/transactions'
import { Alert } from '@/components/ui/alert'

type PdfDoc = import('pdfjs-dist').PDFDocumentProxy

async function openPdf(bytes: Uint8Array) {
  const pdfjs = await import('pdfjs-dist')
  pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default
  const task = pdfjs.getDocument({ data: bytes, verbosity: 0 })
  return { task, doc: await task.promise }
}

export interface Box { page: number; x: number; y: number; w: number; h: number }

/** Boxes (PDF units, top-left origin) around the lines a row was read from. */
export function boxesFor(lineIds: string[], layout: PageLayout[] | undefined): Box[] {
  if (!layout) return []
  const cache = new Map<number, ReturnType<typeof toLines>>()
  const out: Box[] = []
  for (const id of lineIds) {
    const [p, i] = id.split(':').map(Number)
    const page = layout.find((l) => l.page_no === p)
    if (!page) continue
    if (!cache.has(p)) cache.set(p, toLines(page.items))
    const line = cache.get(p)![i]
    if (!line?.length) continue
    const x0 = Math.min(...line.map((t) => t.x)), x1 = Math.max(...line.map((t) => t.x + t.w))
    const h = Math.max(...line.map((t) => t.h || 8))
    const base = line[0].y
    const left = Math.max(0, x0 - 3)
    out.push({ page: p, x: left, y: page.height - base - h * 0.9 - 2, w: Math.min(page.width - left, x1 - x0 + 6), h: h * 1.25 + 4 })
  }
  return out
}

export function PdfPane({ load, layout, highlight }: { load: () => Promise<Uint8Array>; layout?: PageLayout[]; highlight: Box[] }) {
  const [doc, setDoc] = useState<PdfDoc | null>(null)
  const [error, setError] = useState<unknown>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(600)

  useEffect(() => {
    let cancelled = false
    let opened: { destroy(): Promise<void> } | null = null
    load().then(openPdf).then(({ task, doc: d }) => { opened = task; if (!cancelled) setDoc(d); else void task.destroy() }).catch((e) => !cancelled && setError(e))
    return () => { cancelled = true; void opened?.destroy() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const ro = new ResizeObserver(() => setWidth(Math.max(280, el.clientWidth - 24)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // bring the highlighted row into view
  const first = highlight[0]
  useEffect(() => {
    if (!first || !scroller.current) return
    const pageEl = scroller.current.querySelector<HTMLElement>(`[data-page="${first.page}"]`)
    const pl = layout?.find((l) => l.page_no === first.page)
    if (!pageEl || !pl) return
    const scale = width / pl.width
    scroller.current.scrollTo({ top: pageEl.offsetTop + first.y * scale - scroller.current.clientHeight / 3, behavior: 'smooth' })
  }, [first?.page, first?.y, width, layout, doc]) // eslint-disable-line react-hooks/exhaustive-deps

  if (error) return <div className="p-4"><Alert variant="error" title="Couldn’t show the PDF">{(error as Error).message}</Alert></div>
  return (
    <div ref={scroller} className="relative h-full overflow-auto bg-muted/40 p-3" aria-label="Statement PDF">
      {!doc && <div className="flex h-40 items-center justify-center"><Loader2 className="size-5 animate-spin text-muted-foreground" aria-label="Loading PDF" /></div>}
      {doc && Array.from({ length: doc.numPages }, (_, i) => i + 1).map((n) => (
        <PdfPage key={n} doc={doc} pageNo={n} width={width} boxes={highlight.filter((b) => b.page === n)} />
      ))}
    </div>
  )
}

function PdfPage({ doc, pageNo, width, boxes }: { doc: PdfDoc; pageNo: number; width: number; boxes: Box[] }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const holder = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState<{ w: number; h: number; scale: number } | null>(null)
  const [visible, setVisible] = useState(pageNo <= 2)

  useEffect(() => {
    const el = holder.current
    if (!el) return
    const io = new IntersectionObserver(([e]) => e.isIntersecting && setVisible(true), { rootMargin: '800px' })
    io.observe(el)
    return () => io.disconnect()
  }, [])

  useEffect(() => {
    let task: { cancel(): void; promise: Promise<void> } | null = null
    let dead = false
    void doc.getPage(pageNo).then((page) => {
      if (dead) return
      const base = page.getViewport({ scale: 1 })
      const scale = width / base.width
      setSize({ w: width, h: base.height * scale, scale })
      if (!visible || !canvas.current) return
      const vp = page.getViewport({ scale: scale * (window.devicePixelRatio || 1) })
      const c = canvas.current
      c.width = vp.width; c.height = vp.height
      task = page.render({ canvas: c, viewport: vp })
      task.promise.catch(() => {})
    })
    return () => { dead = true; task?.cancel() }
  }, [doc, pageNo, width, visible])

  const style = useMemo(() => (size ? { width: size.w, height: size.h } : { width, height: width * 1.29 }), [size, width])
  return (
    <div ref={holder} data-page={pageNo} className="relative mx-auto mb-3 bg-white shadow-sm ring-1 ring-border" style={style}>
      <canvas ref={canvas} className="absolute inset-0 size-full" aria-label={`Page ${pageNo}`} />
      {size && boxes.map((b, i) => (
        <div key={i} className="pointer-events-none absolute rounded-sm bg-yellow-300/35 ring-2 ring-yellow-500/80"
          style={{ left: b.x * size.scale, top: b.y * size.scale, width: b.w * size.scale, height: b.h * size.scale }} />
      ))}
      <span className="absolute -bottom-0 right-1 text-[10px] text-muted-foreground/70">{pageNo}</span>
    </div>
  )
}
