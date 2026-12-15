import { Link } from 'react-router-dom'
import { FileText, Users, Mail, ShieldCheck, AlertTriangle, Upload } from 'lucide-react'
import { useAuth } from '@/app/auth'
import { useHousehold, useRole } from '@/app/household'
import { useInvites, useMembers, useProfile } from '@/lib/queries'
import { inviteStatus, STATUS_LABEL } from '@/lib/types'
import { useStatements } from '@/lib/statements'
import { Badge } from '@/components/ui/badge'
import { statusVariant } from '@/features/statements/StatementsPage'
import { timeAgo } from '@/lib/utils'
import { PageHeader } from '@/app/Layout'
import { Skeleton } from '@/components/ui/skeleton'
import { Button } from '@/components/ui/button'

function Stat({ label, value, loading, href, icon: Icon }: { label: string; value: React.ReactNode; loading?: boolean; href?: string; icon: React.ComponentType<{ className?: string }> }) {
  const body = (
    <div className="rounded-xl border p-5 transition-colors hover:bg-accent/40">
      <div className="flex items-center justify-between text-sm text-muted-foreground">{label}<Icon className="size-4" /></div>
      <div className="mt-3 text-2xl font-semibold tracking-tight">{loading ? <Skeleton className="h-8 w-16" /> : value}</div>
    </div>
  )
  return href ? <Link to={href}>{body}</Link> : body
}

export function Dashboard() {
  const { current } = useHousehold()
  const { canManage } = useRole()
  const { hasVerifiedTotp } = useAuth()
  const profile = useProfile()
  const hh = current!.household_id
  const members = useMembers(hh)
  const invites = useInvites(hh, canManage)
  const pending = invites.data?.filter((i) => inviteStatus(i) === 'open').length ?? 0
  const first = profile.data?.full_name?.split(' ')[0]
  const statements = useStatements(hh)
  const { canUpload } = useRole()
  const review = statements.data?.filter((s) => s.status === 'needs_review' || s.status === 'failed').length ?? 0
  const recent = statements.data?.slice(0, 5) ?? []

  return (
    <>
      <PageHeader title={first ? `Hi, ${first}` : 'Dashboard'} description={current!.households.name} />
      <div className="grid gap-4 sm:grid-cols-3">
        <Stat label="Members" icon={Users} value={members.data?.length ?? 0} loading={members.isLoading} href="/members" />
        {canManage && <Stat label="Pending invites" icon={Mail} value={pending} loading={invites.isLoading} href="/members" />}
        <Stat label="Needs review" icon={AlertTriangle} value={review} loading={statements.isLoading} href="/statements" />
        {!canManage && <Stat label="Two-step verification" icon={ShieldCheck} value={hasVerifiedTotp ? 'On' : 'Off'} href="/settings/security" />}
      </div>
      {recent.length > 0 && (
        <section className="mt-10">
          <div className="mb-3 flex items-center justify-between"><h2 className="text-sm font-semibold">Recent uploads</h2><Link to="/statements" className="text-sm text-muted-foreground hover:text-foreground">View all</Link></div>
          <ul className="divide-y rounded-lg border">
            {recent.map((s) => (
              <li key={s.id} className="flex items-center gap-3 px-4 py-3">
                <FileText className="size-4 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate text-sm">{s.file_name}</span>
                <span className="text-xs text-muted-foreground">{timeAgo(s.created_at)}</span>
                <Badge variant={statusVariant(s.status)}>{STATUS_LABEL[s.status]}</Badge>
              </li>
            ))}
          </ul>
        </section>
      )}
      {statements.data && recent.length === 0 && <div className="mt-10 rounded-xl border border-dashed px-6 py-14 text-center">
        <FileText className="mx-auto size-8 text-muted-foreground" />
        <h2 className="mt-4 font-semibold">No statements yet</h2>
        <p className="mx-auto mt-1 max-w-sm text-sm text-muted-foreground">Spending totals, top categories and items to review will show here once statements are processed.</p>
        {canUpload && <Button asChild className="mt-6"><Link to="/upload"><Upload /> Upload statements</Link></Button>}
      </div>}
    </>
  )
}
