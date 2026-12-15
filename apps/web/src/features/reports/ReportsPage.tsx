import { Link } from 'react-router-dom'
import { BarChart3, CalendarClock, FileSpreadsheet, Plus, Users } from 'lucide-react'
import { TEMPLATES, RANGE_LABELS, normalizeDef } from '@a-tax/reports'
import { useAuth } from '@/app/auth'
import { useHousehold, useRole } from '@/app/household'
import { PageHeader } from '@/app/Layout'
import { useMembers } from '@/lib/queries'
import { useReports, useSchedules } from '@/lib/reports'
import { readableError } from '@/lib/errors'
import { timeAgo } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Alert } from '@/components/ui/alert'
import { Skeleton } from '@/components/ui/skeleton'

export function ReportsPage() {
  const { session } = useAuth()
  const { current } = useHousehold()
  const { canUpload, canManage } = useRole()
  const hh = current!.household_id
  const reports = useReports(hh)
  const schedules = useSchedules(hh, canManage)
  const members = useMembers(hh)
  const who = (userId: string) => {
    if (userId === session!.user.id) return 'You'
    const m = members.data?.find((x) => x.user_id === userId)
    return m?.display_name || m?.profile?.full_name || 'Someone'
  }
  const scheduled = new Set((schedules.data ?? []).filter((s) => s.active).map((s) => s.report_id))

  return (
    <>
      <PageHeader title="Reports" description="Accountant-ready summaries of your transactions. Export to Excel, PDF or CSV, share, or email them every month."
        actions={<Button asChild><Link to="/reports/new"><Plus /> New report</Link></Button>} />

      <section className="mb-10">
        <h2 className="mb-3 text-sm font-semibold">Start from a template</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {TEMPLATES.map((t) => (
            <Link key={t.id} to={`/reports/new?template=${t.id}`} className="group rounded-lg border p-4 transition-colors hover:bg-muted/40">
              <div className="flex items-center gap-2 font-medium">{t.id === 'year_end' ? <FileSpreadsheet className="size-4 text-muted-foreground" /> : <BarChart3 className="size-4 text-muted-foreground" />}{t.name}</div>
              <p className="mt-1 text-sm text-muted-foreground">{t.blurb}</p>
              <p className="mt-2 text-xs text-muted-foreground">{RANGE_LABELS[t.def.range.preset]}</p>
            </Link>
          ))}
        </div>
      </section>

      <section>
        <h2 className="mb-3 text-sm font-semibold">Saved reports</h2>
        {reports.error ? <Alert variant="error" title="Couldn’t load reports">{readableError(reports.error)}</Alert>
          : reports.isLoading ? <div className="grid gap-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-14" />)}</div>
          : !reports.data?.length ? (
            <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
              {canUpload ? 'No saved reports yet. Pick a template above, adjust it, and save it to re-run it later.' : 'No reports have been shared with you yet.'}
            </div>
          ) : (
            <ul className="divide-y rounded-lg border">
              {reports.data.map((r) => (
                <li key={r.id}>
                  <Link to={`/reports/${r.id}`} className="flex flex-wrap items-center gap-3 px-4 py-3 hover:bg-muted/40">
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium">{r.name}</div>
                      <div className="text-xs text-muted-foreground">{RANGE_LABELS[normalizeDef(r.definition).range.preset]} · by {who(r.owner_user_id)} · updated {timeAgo(r.updated_at)}</div>
                    </div>
                    {r.shared && <Badge variant="secondary"><Users className="size-3" /> Shared</Badge>}
                    {scheduled.has(r.id) && <Badge variant="secondary"><CalendarClock className="size-3" /> Monthly email</Badge>}
                  </Link>
                </li>
              ))}
            </ul>
          )}
      </section>
    </>
  )
}
