import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { ExternalLink, RotateCw, Upload, FileText } from 'lucide-react'
import { toast } from 'sonner'
import { useHousehold, useRole } from '@/app/household'
import { useAuth } from '@/app/auth'
import { useMembers } from '@/lib/queries'
import { folderPaths, openStatementPdf, useFolders, useRetryStatement, useStatements } from '@/lib/statements'
import { readableError } from '@/lib/errors'
import { STATUS_LABEL, type Statement, type StatementStatus } from '@/lib/types'
import { cn, timeAgo } from '@/lib/utils'
import { BANKS, type BankId } from '@a-tax/parser'
import { PageHeader } from '@/app/Layout'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert } from '@/components/ui/alert'

const TABS: { key: string; label: string; match: (s: StatementStatus) => boolean }[] = [
  { key: 'all', label: 'All', match: () => true },
  { key: 'progress', label: 'In progress', match: (s) => s === 'uploading' || s === 'uploaded' || s === 'parsing' },
  { key: 'review', label: 'Needs review', match: (s) => s === 'needs_review' },
  { key: 'done', label: 'Done', match: (s) => s === 'done' },
  { key: 'failed', label: 'Failed', match: (s) => s === 'failed' },
]
const STEPS: StatementStatus[] = ['uploaded', 'parsing', 'needs_review', 'done']

export function statusVariant(s: StatementStatus) {
  return s === 'done' ? 'success' : s === 'failed' ? 'destructive' : s === 'needs_review' ? 'warning' : 'outline'
}

export function StatementsPage() {
  const { current } = useHousehold()
  const { canUpload, canManage } = useRole()
  const { session } = useAuth()
  const hh = current!.household_id
  const statements = useStatements(hh)
  const members = useMembers(hh)
  const folders = useFolders(hh)
  const retry = useRetryStatement()
  const [tab, setTab] = useState('all')
  const paths = useMemo(() => folderPaths(folders.data ?? []), [folders.data])
  const memberName = (id: string) => { const m = members.data?.find((x) => x.id === id); return m?.profile?.full_name || m?.profile?.email || '' }
  const list = statements.data ?? []
  const shown = list.filter((s) => TABS.find((t) => t.key === tab)!.match(s.status))

  return (
    <>
      <PageHeader title="Statements" description="Every uploaded PDF and where it is in processing. Updates live."
        actions={canUpload && <Button asChild><Link to="/upload"><Upload /> Upload</Link></Button>} />
      <nav className="mb-4 flex flex-wrap gap-1" aria-label="Filter by status">
        {TABS.map((t) => {
          const n = list.filter((s) => t.match(s.status)).length
          return (
            <button key={t.key} onClick={() => setTab(t.key)} aria-pressed={tab === t.key}
              className={cn('rounded-full border px-3 py-1 text-sm text-muted-foreground hover:text-foreground', tab === t.key && 'border-foreground bg-foreground text-background hover:text-background')}>
              {t.label}{n > 0 && <span className="ml-1.5 opacity-70">{n}</span>}
            </button>
          )
        })}
      </nav>
      {statements.isLoading && <div className="grid gap-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-16" />)}</div>}
      {statements.error && <Alert variant="error">{readableError(statements.error)}</Alert>}
      {statements.data && shown.length === 0 && (
        <div className="rounded-xl border border-dashed px-6 py-14 text-center">
          <FileText className="mx-auto size-8 text-muted-foreground" />
          <p className="mt-3 font-medium">{list.length ? 'Nothing here' : 'No statements yet'}</p>
          <p className="mt-1 text-sm text-muted-foreground">{list.length ? 'No statements have this status.' : 'Upload your monthly PDFs to get started.'}</p>
          {!list.length && canUpload && <Button asChild variant="outline" className="mt-5"><Link to="/upload">Upload statements</Link></Button>}
        </div>
      )}
      {shown.length > 0 && (
        <ul className="divide-y rounded-lg border">
          {shown.map((s) => (
            <StatementRow key={s.id} s={s} member={memberName(s.owner_member_id)} folder={s.folder_id ? paths.get(s.folder_id) : undefined}
              canRetry={(canManage || s.uploaded_by === session?.user.id) && (s.status === 'failed' || s.status === 'needs_review')}
              onRetry={async () => { try { await retry.mutateAsync(s.id); toast.success(`${s.file_name} is back in the queue`) } catch (e) { toast.error(readableError(e)) } }} />
          ))}
        </ul>
      )}
    </>
  )
}

function StatementRow({ s, member, folder, canRetry, onRetry }: { s: Statement; member: string; folder?: string; canRetry: boolean; onRetry: () => void }) {
  const step = STEPS.indexOf(s.status)
  const bank = s.bank_hint ? BANKS[s.bank_hint as BankId]?.name : null
  return (
    <li className="px-4 py-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          {['needs_review', 'done', 'failed'].includes(s.status)
            ? <Link to={`/statements/${s.id}`} className="block truncate text-sm font-medium hover:underline">{s.file_name}</Link>
            : <p className="truncate text-sm font-medium">{s.file_name}</p>}
          <p className="truncate text-xs text-muted-foreground">
            {member}{folder ? ` · ${folder}` : ''}{bank ? ` · ${bank}` : ''}{s.last4_hint ? ` ••${s.last4_hint}` : ''}{s.page_count ? ` · ${s.page_count} pages` : ''} · {timeAgo(s.created_at)}
          </p>
        </div>
        <Badge variant={statusVariant(s.status)}>{STATUS_LABEL[s.status]}</Badge>
        {s.status !== 'uploading' && <Button variant="ghost" size="sm" onClick={() => openStatementPdf(s.storage_path).catch((e) => toast.error(readableError(e)))}><ExternalLink /> PDF</Button>}
        {(s.status === 'needs_review' || s.status === 'done') && <Button asChild variant={s.status === 'needs_review' ? 'outline' : 'ghost'} size="sm"><Link to={`/statements/${s.id}`}>{s.status === 'needs_review' ? 'Review' : `${s.txn_count ?? ''} rows`}</Link></Button>}
        {canRetry && <Button variant="ghost" size="sm" onClick={onRetry}><RotateCw /> Retry</Button>}
      </div>
      {s.status !== 'failed' && s.status !== 'uploading' && (
        <ol className="mt-2 flex gap-1" aria-label="Progress">
          {STEPS.map((st, i) => <li key={st} title={STATUS_LABEL[st]} className={cn('h-1 flex-1 rounded-full', i <= step ? (s.status === 'needs_review' && i === step ? 'bg-warning' : 'bg-foreground/70') : 'bg-muted')} />)}
        </ol>
      )}
      {s.status_reason && <p className={cn('mt-1.5 text-xs', s.status === 'failed' ? 'text-destructive' : 'text-muted-foreground')}>{s.status_reason}</p>}
    </li>
  )
}
