import { useMemo, useState } from 'react'
import { useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { buildReport, normalizeDef, type Lookups, type ReportRow } from '@a-tax/reports'
import { Alert } from '@/components/ui/alert'
import { Skeleton } from '@/components/ui/skeleton'
import { ReportView } from './ReportView'
import { ExportMenu } from './ExportMenu'

interface Meta { name: string; definition: unknown; from: string | null; to: string | null; expiresAt: string; total: number; lookups: Lookups }

async function get<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: { accept: 'application/json' } })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body.error ?? 'This link doesn’t work right now.')
  return body as T
}

/** The page behind a read-only link: no sign-in, view and download only. */
export function SharedLinkPage() {
  const { token = '' } = useParams()
  const [progress, setProgress] = useState(0)
  const q = useQuery({
    queryKey: ['shared-link', token],
    retry: false,
    queryFn: async () => {
      const meta = await get<Meta>(`/api/share-report?token=${encodeURIComponent(token)}`)
      const pages = Math.ceil(meta.total / 1000)
      const out: ReportRow[][] = new Array(pages)
      let next = 0, done = 0
      const worker = async () => { while (next < pages) { const i = next++; out[i] = (await get<{ rows: ReportRow[] }>(`/api/share-report?token=${encodeURIComponent(token)}&offset=${i * 1000}`)).rows; done += out[i]!.length; setProgress(done) } }
      await Promise.all(Array.from({ length: Math.min(3, pages) }, worker))
      const rows = out.flat()
      if (rows.length !== meta.total) throw new Error('Some rows didn’t load. Refresh the page to try again.')
      return { meta, rows }
    },
  })
  const report = useMemo(() => {
    if (!q.data) return null
    const def = normalizeDef(q.data.meta.definition)
    return buildReport({ title: q.data.meta.name, def: { ...def, range: { preset: 'custom', from: q.data.meta.from, to: q.data.meta.to } }, rows: q.data.rows, lookups: q.data.meta.lookups, from: q.data.meta.from, to: q.data.meta.to })
  }, [q.data])

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="text-xs font-medium tracking-wide text-muted-foreground uppercase">A Tax · read-only report</div>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">{report?.title ?? 'Report'}</h1>
          {report && <p className="mt-1 text-sm text-muted-foreground">{[report.household, report.periodLabel].filter(Boolean).join(' · ')}. Link works until {new Date(q.data!.meta.expiresAt).toLocaleDateString()}.</p>}
        </div>
        {report && <ExportMenu report={report} lookups={q.data!.meta.lookups} />}
      </div>
      {q.error ? <Alert variant="error" title="This link doesn’t work">{(q.error as Error).message}</Alert>
        : report ? <><p className="mb-4 text-xs text-muted-foreground">{report.filters.join(' · ')}</p><ReportView report={report} lookups={q.data!.meta.lookups} /></>
        : <div className="grid gap-3"><p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Loading{progress ? ` ${progress.toLocaleString()} rows` : ''}</p><Skeleton className="h-16" /><Skeleton className="h-72" /></div>}
    </div>
  )
}
