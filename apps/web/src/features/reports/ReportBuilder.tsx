import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { CalendarClock, Check, ChevronDown, Copy, Link2, Loader2, MoreHorizontal, Save, Share2, Trash2, Users } from 'lucide-react'
import { toast } from 'sonner'
import {
  buildReport, COLUMN_LABELS, GROUP_LABELS, normalizeDef, RANGE_LABELS, resolveRange, TEMPLATES, templateDef,
  type DetailColumn, type GroupKey, type Lookups, type RangePreset, type ReportDef, type TemplateId,
} from '@a-tax/reports'
import { useAuth } from '@/app/auth'
import { useHousehold, useRole } from '@/app/household'
import { PageHeader } from '@/app/Layout'
import { supabase } from '@/lib/supabase'
import {
  loadReportRows, logRun, shareUrl, todayLocal, useLinkActions, useReportActions, useCombinedLookups, useIncomingShares, type IncomingShare, useReportLookups, useReports, useScheduleActions,
  useSchedules, useShareLinks, type RowSource, type SavedReport,
} from '@/lib/reports'
import { readableError } from '@/lib/errors'
import { cn, timeAgo } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Alert } from '@/components/ui/alert'
import { Skeleton } from '@/components/ui/skeleton'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { ReportView } from './ReportView'
import { ExportMenu } from './ExportMenu'

const FILTER_KEYS = ['households', 'members', 'accounts', 'categories', 'tags', 'folders', 'subfolders', 'flow', 'includeTransfers', 'taxDeductible', 'businessUse', 'reimbursable'] as const
const filterPart = (d: ReportDef) => Object.fromEntries(FILTER_KEYS.map((k) => [k, d[k] ?? null]))

export function ReportBuilder() {
  const { id } = useParams()
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const { session } = useAuth()
  const me = session!.user.id
  const { current } = useHousehold()
  const { canManage, canUpload } = useRole()
  const hh = current!.household_id
  const reports = useReports(hh)
  const saved: SavedReport | null = id ? reports.data?.find((r) => r.id === id) ?? null : null

  const startTemplate = (params.get('template') ?? 'custom') as TemplateId
  const [template, setTemplate] = useState<TemplateId>(startTemplate)
  const [def, setDef] = useState<ReportDef>(() => templateDef(startTemplate))
  const [name, setName] = useState(() => TEMPLATES.find((t) => t.id === startTemplate)?.name ?? 'New report')
  const loadedFor = useRef<string | null>(null)
  useEffect(() => {
    if (saved && loadedFor.current !== saved.updated_at) {
      loadedFor.current = saved.updated_at
      setDef(normalizeDef(saved.definition)); setName(saved.name); setTemplate(saved.template)
    }
  }, [saved])

  // A report someone else shared runs through the database on their behalf: only the dates change.
  const mine = !saved || saved.owner_user_id === me
  const canEdit = !saved ? canUpload : mine || canManage
  const viaShare = Boolean(saved && saved.shared && !mine && !canManage)
  const canSave = canUpload && (!saved || canEdit)

  const { from, to } = resolveRange(def.range, todayLocal())
  const own = useReportLookups(hh)
  const sharedLk = useQuery({
    queryKey: ['shared-report-lookups', saved?.id], enabled: viaShare,
    queryFn: async () => { const { data, error } = await supabase.rpc('shared_report_lookups', { p_report: saved!.id }); if (error) throw error; return data as Lookups },
  })
  const incoming = useIncomingShares(hh)
  const shares = incoming.data ?? []
  // only households still sharing count; a share that was turned off simply drops out
  const extraIds = viaShare ? [] : (def.households ?? []).filter((h) => shares.some((s) => s.household_id === h))
  const combined = useCombinedLookups(hh, current?.households?.name ?? null, own.lookups, extraIds, shares)
  const lookups: Lookups = viaShare && sharedLk.data ? sharedLk.data : combined

  const source: RowSource | null = id && !saved ? null : viaShare ? { kind: 'shared', reportId: saved!.id } : { kind: 'own', hh, def: { ...def, households: extraIds } }
  const [progress, setProgress] = useState<[number, number] | null>(null)
  const filterKey = JSON.stringify(filterPart(def))
  const rows = useQuery({
    queryKey: ['report-rows', hh, viaShare ? saved?.id : filterKey, extraIds.join(','), from, to],
    enabled: Boolean(source),
    staleTime: 30_000,
    queryFn: () => loadReportRows(source!, from, to, (d, t) => setProgress([d, t])),
  })
  const report = useMemo(() => (rows.data ? buildReport({ title: name || 'Untitled report', def, rows: rows.data, lookups, from, to }) : null), [rows.data, def, lookups, name, from, to])

  // A saved report counts as "run" once per opening and date range.
  const logged = useRef('')
  useEffect(() => {
    if (!report || !saved) return
    const k = `${saved.id}|${from}|${to}`
    if (logged.current === k) return
    logged.current = k
    void logRun(hh, saved.id, saved.name, 'view', report.totals.count, { from, to })
  }, [report, saved, hh, from, to])

  const actions = useReportActions(hh)
  const [dialog, setDialog] = useState<null | 'saveAs' | 'links' | 'schedule' | 'delete'>(null)
  const patch = (p: Partial<ReportDef>) => setDef((d) => ({ ...d, ...p }))
  const dirty = saved ? JSON.stringify(normalizeDef(saved.definition)) !== JSON.stringify(def) || saved.name !== name : true

  const save = async () => {
    try {
      if (saved) { await actions.update.mutateAsync({ id: saved.id, name, definition: def, template }); toast.success('Report saved') }
      else setDialog('saveAs')
    } catch (e) { toast.error(readableError(e)) }
  }
  const toggleShared = async () => {
    if (!saved) return
    try {
      await actions.update.mutateAsync({ id: saved.id, shared: !saved.shared })
      toast.success(saved.shared ? 'Only you (and owners and admins) can open it now' : 'Everyone in the household can open and export it now')
    } catch (e) { toast.error(readableError(e)) }
  }

  if (id && reports.isLoading) return <Skeleton className="h-96" />
  if (id && !saved && !reports.isLoading) return <Alert variant="error" title="Report not found">It may have been deleted, or it isn’t shared with you.</Alert>

  return (
    <>
      <PageHeader
        title={saved ? saved.name : 'New report'}
        description={viaShare ? 'Shared with the household. You can change the dates and export it.' : saved?.shared ? 'Shared with everyone in the household.' : undefined}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <ExportMenu report={report} lookups={lookups} disabled={rows.isFetching}
              onExported={(f) => void logRun(hh, saved?.id ?? null, name || 'Untitled report', f, report?.totals.count ?? 0, { from, to })} />
            {canManage && saved && mine && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild><Button variant="outline"><Share2 /> Share</Button></DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-64">
                  <DropdownMenuItem onSelect={toggleShared}><Users /> {saved.shared ? 'Stop sharing with household' : 'Share with household'}</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setDialog('links')}><Link2 /> Read-only links…</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setDialog('schedule')}><CalendarClock /> Email every month…</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            {canSave && !viaShare && <Button onClick={save} disabled={saved ? !dirty : false} loading={actions.update.isPending}><Save /> {saved ? 'Save' : 'Save report'}</Button>}
            {(saved || canUpload) && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" aria-label="More"><MoreHorizontal /></Button></DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {canUpload && <DropdownMenuItem onSelect={() => setDialog('saveAs')}><Copy /> Save as new report</DropdownMenuItem>}
                  {saved && canEdit && <DropdownMenuItem variant="destructive" onSelect={() => setDialog('delete')}><Trash2 /> Move to trash</DropdownMenuItem>}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        }
      />

      <div className="@container"><div className="grid grid-cols-1 gap-6 @2xl:grid-cols-[15rem_minmax(0,1fr)]">
        <Filters shares={shares} extraIds={extraIds} home={own.lookups} def={def} patch={patch} lookups={lookups} locked={viaShare} name={name} setName={setName} template={template}
          onTemplate={(t) => { setTemplate(t); setDef(templateDef(t)); if (!saved) setName(TEMPLATES.find((x) => x.id === t)?.name ?? 'New report') }} />
        <div className="min-w-0">
          <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <div className="text-lg font-semibold">{name || 'Untitled report'}</div>
              <div className="text-sm text-muted-foreground">{report?.periodLabel ?? (from || to ? `${from ?? '…'} to ${to ?? '…'}` : 'All dates')}</div>
            </div>
            {rows.isFetching && <span className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="size-3.5 animate-spin" />
              {progress && progress[1] > 1000 ? `Loading ${progress[0].toLocaleString()} of ${progress[1].toLocaleString()} rows` : 'Loading'}</span>}
          </div>
          {report && <p className="mb-4 text-xs text-muted-foreground">{report.filters.join(' · ')}</p>}
          {rows.error ? <Alert variant="error" title="Couldn’t run the report">{readableError(rows.error)}</Alert>
            : report ? <ReportView report={report} lookups={lookups} onOpenRow={viaShare ? undefined : (rowId, st) => navigate(`/statements/${st}?row=${rowId}`)} />
            : <div className="grid gap-3"><div className="grid grid-cols-4 gap-3">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-16" />)}</div><Skeleton className="h-56" /><Skeleton className="h-72" /></div>}
        </div>
      </div></div>

      <SaveAsDialog open={dialog === 'saveAs'} onClose={() => setDialog(null)} initial={saved ? `${name} (copy)` : name} canShare={canManage}
        onSave={async (n, shared) => {
          const r = await actions.create.mutateAsync({ name: n, template, definition: def, shared })
          toast.success('Report saved'); setDialog(null); navigate(`/reports/${r.id}`, { replace: true })
        }} />
      {saved && dialog === 'links' && <LinksDialog hh={hh} report={saved} from={from} to={to} onClose={() => setDialog(null)} />}
      {saved && dialog === 'schedule' && <ScheduleDialog hh={hh} report={saved} onClose={() => setDialog(null)} />}
      <Dialog open={dialog === 'delete'} onOpenChange={(o) => !o && setDialog(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Move “{saved?.name}” to the trash?</DialogTitle>
            <DialogDescription>Its monthly email stops and its links stop working. You can restore it from Folders › Trash for 30 days. No transactions are deleted.</DialogDescription></DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialog(null)}>Cancel</Button>
            <Button variant="destructive" loading={actions.remove.isPending} onClick={async () => {
              try { await actions.remove.mutateAsync(saved!.id); toast.success('Moved to trash'); navigate('/reports') } catch (e) { toast.error(readableError(e)) }
            }}>Move to trash</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

// ---------------------------------------------------------------------------
// Filters panel
// ---------------------------------------------------------------------------
function Filters({ shares, extraIds, home, def, patch, lookups, locked, name, setName, template, onTemplate }: {
  shares: IncomingShare[]; extraIds: string[]; home: Lookups
  def: ReportDef; patch: (p: Partial<ReportDef>) => void; lookups: Lookups; locked: boolean
  name: string; setName: (s: string) => void; template: TemplateId; onTemplate: (t: TemplateId) => void
}) {
  const presets = Object.keys(RANGE_LABELS) as RangePreset[]
  const [tagText, setTagText] = useState((def.tags ?? []).join(', '))
  useEffect(() => { setTagText((def.tags ?? []).join(', ')) }, [def.tags])
  const accountName = (a: Lookups['accounts'][number]) => a.nickname || `${a.bank ?? ''} ${a.kind === 'credit_card' ? 'card' : a.kind ?? ''} ${a.last4 ? `••${a.last4}` : ''}`.trim()
  const folderPath = useMemo(() => {
    const by = new Map(home.folders.map((f) => [f.id, f]))
    const p = (id: string, d = 0): string => { const f = by.get(id); return !f ? '' : f.parent_id && by.has(f.parent_id) && d < 20 ? `${p(f.parent_id, d + 1)} › ${f.name}` : f.name }
    return home.folders.map((f) => ({ id: f.id, label: p(f.id) })).sort((a, b) => a.label.localeCompare(b.label))
  }, [home.folders])

  return (
    <aside className="grid content-start gap-5 rounded-lg border p-4 text-sm @2xl:sticky @2xl:top-4">
      {!locked && (
        <>
          <Field label="Report name"><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} /></Field>
          <Field label="Start from">
            <select value={template} onChange={(e) => onTemplate(e.target.value as TemplateId)} className="h-9 w-full rounded-md border bg-transparent px-2">
              <option value="custom">Blank report</option>
              {TEMPLATES.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </Field>
        </>
      )}
      <Field label="Dates">
        <select value={def.range.preset} onChange={(e) => patch({ range: { ...def.range, preset: e.target.value as RangePreset } })} className="h-9 w-full rounded-md border bg-transparent px-2" aria-label="Date range">
          {presets.map((p) => <option key={p} value={p}>{RANGE_LABELS[p]}</option>)}
        </select>
        {def.range.preset === 'custom' && (
          <div className="mt-2 grid grid-cols-2 gap-2">
            <Input type="date" aria-label="From" value={def.range.from ?? ''} onChange={(e) => patch({ range: { ...def.range, from: e.target.value || null } })} />
            <Input type="date" aria-label="To" value={def.range.to ?? ''} onChange={(e) => patch({ range: { ...def.range, to: e.target.value || null } })} />
          </div>
        )}
      </Field>
      {locked ? <p className="text-xs text-muted-foreground">The other filters are set by the person who shared this report.</p> : (
        <>
          <Field label="Money">
            <Segmented value={def.flow ?? 'all'} onChange={(v) => patch({ flow: v as ReportDef['flow'] })} options={[['all', 'All'], ['expenses', 'Out'], ['income', 'In']]} />
            <label className="mt-2 flex items-center gap-2 text-xs"><input type="checkbox" checked={def.includeTransfers ?? false} onChange={(e) => patch({ includeTransfers: e.target.checked })} /> Include transfers between accounts</label>
          </Field>
          {shares.length > 0 && (
            <Pick label="Households" all="This household only" options={shares.map((s) => ({ id: s.household_id, label: `+ ${s.name}` }))} value={extraIds}
              onChange={(v) => patch({ households: v })}
              footer={<p className="px-2 py-1.5 text-xs text-muted-foreground">Add data that other households’ owners share with you. Member, account and folder filters apply to this household only.</p>} />
          )}
          <Pick label="Members" all="Everyone" options={home.members.map((m) => ({ id: m.id, label: m.name }))} value={def.members ?? []} onChange={(v) => patch({ members: v })} />
          <Pick label="Accounts" all="All accounts" options={home.accounts.map((a) => ({ id: a.id, label: accountName(a) }))} value={def.accounts ?? []} onChange={(v) => patch({ accounts: v })} />
          <Pick label="Categories" all="All categories" options={lookups.categories.filter((c) => c.kind !== 'transfer' || def.includeTransfers).map((c) => ({ id: c.id, label: c.name }))} value={def.categories ?? []} onChange={(v) => patch({ categories: v })} />
          <Pick label="Folders" all="All folders" options={folderPath} value={def.folders ?? []} onChange={(v) => patch({ folders: v })}
            footer={<label className="flex items-center gap-2 px-2 py-1.5 text-xs"><input type="checkbox" checked={def.subfolders ?? true} onChange={(e) => patch({ subfolders: e.target.checked })} /> Include subfolders</label>} />
          <Field label="Tags">
            <Input placeholder="Any tag" value={tagText} onChange={(e) => setTagText(e.target.value)}
              onBlur={() => patch({ tags: [...new Set(tagText.split(',').map((t) => t.trim()).filter(Boolean))].slice(0, 20) })} />
            <p className="mt-1 text-xs text-muted-foreground">Rows with any of these, separated by commas.</p>
          </Field>
          <div className="grid grid-cols-1 gap-3">
            <TriSelect label="Tax-deductible" value={def.taxDeductible ?? null} onChange={(v) => patch({ taxDeductible: v })} />
            <Field label="Business or personal">
              <select value={def.businessUse ?? ''} onChange={(e) => patch({ businessUse: (e.target.value || null) as ReportDef['businessUse'] })} className="h-9 w-full rounded-md border bg-transparent px-2">
                <option value="">Either</option><option value="business">Business</option><option value="personal">Personal</option>
              </select>
            </Field>
            <TriSelect label="Reimbursable" value={def.reimbursable ?? null} onChange={(v) => patch({ reimbursable: v })} />
          </div>
          <div className="border-t pt-4" />
          <Field label="Group by">
            {[0, 1].map((i) => (
              <select key={i} aria-label={i ? 'Then by' : 'Group by'} value={def.groupBy[i] ?? ''} disabled={i === 1 && !def.groupBy[0]}
                onChange={(e) => { const g = [...def.groupBy]; if (e.target.value) g[i] = e.target.value as GroupKey; else g.splice(i); patch({ groupBy: g.filter(Boolean).slice(0, 2) }) }}
                className={cn('h-9 w-full rounded-md border bg-transparent px-2', i && 'mt-2')}>
                <option value="">{i ? 'Then by: nothing' : 'No grouping'}</option>
                {(Object.keys(GROUP_LABELS) as GroupKey[]).filter((k) => k !== def.groupBy[1 - i]).map((k) => <option key={k} value={k}>{i ? `Then by ${GROUP_LABELS[k].toLowerCase()}` : GROUP_LABELS[k]}</option>)}
              </select>
            ))}
          </Field>
          <Pick label="Columns" all="Choose columns" options={(Object.keys(COLUMN_LABELS) as DetailColumn[]).map((c) => ({ id: c, label: COLUMN_LABELS[c] }))} value={def.columns}
            onChange={(v) => patch({ columns: (Object.keys(COLUMN_LABELS) as DetailColumn[]).filter((c) => v.includes(c)) })} keepOne />
          <div className="grid gap-2 text-xs">
            <label className="flex items-center gap-2"><input type="checkbox" checked={def.charts} onChange={(e) => patch({ charts: e.target.checked })} /> Charts</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={def.scheduleC ?? false} onChange={(e) => patch({ scheduleC: e.target.checked })} /> Schedule C line totals</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={def.statementList ?? false} onChange={(e) => patch({ statementList: e.target.checked })} /> List of source statements</label>
          </div>
        </>
      )}
    </aside>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <div><Label className="mb-1.5 block text-xs font-medium text-muted-foreground">{label}</Label>{children}</div>
}

function Segmented({ value, onChange, options }: { value: string; onChange: (v: string) => void; options: [string, string][] }) {
  return (
    <div className="grid grid-flow-col rounded-md border p-0.5" role="radiogroup">
      {options.map(([v, l]) => (
        <button key={v} type="button" role="radio" aria-checked={value === v} onClick={() => onChange(v)}
          className={cn('rounded px-2 py-1 text-xs', value === v ? 'bg-foreground text-background' : 'text-muted-foreground hover:text-foreground')}>{l}</button>
      ))}
    </div>
  )
}

function TriSelect({ label, value, onChange }: { label: string; value: boolean | null; onChange: (v: boolean | null) => void }) {
  return (
    <Field label={label}>
      <select value={value === null ? '' : String(value)} onChange={(e) => onChange(e.target.value === '' ? null : e.target.value === 'true')} className="h-9 w-full rounded-md border bg-transparent px-2">
        <option value="">Either</option><option value="true">Yes</option><option value="false">No</option>
      </select>
    </Field>
  )
}

function Pick({ label, all, options, value, onChange, footer, keepOne }: {
  label: string; all: string; options: { id: string; label: string }[]; value: string[]; onChange: (v: string[]) => void; footer?: React.ReactNode; keepOne?: boolean
}) {
  const [q, setQ] = useState('')
  const sel = new Set(value)
  const shown = options.filter((o) => o.label.toLowerCase().includes(q.toLowerCase()))
  const summary = value.length === 0 ? all : value.length === 1 ? options.find((o) => o.id === value[0])?.label ?? '1 selected' : `${value.length} selected`
  return (
    <Field label={label}>
      <DropdownMenu onOpenChange={(o) => !o && setQ('')}>
        <DropdownMenuTrigger asChild>
          <button type="button" className="flex h-9 w-full items-center justify-between rounded-md border px-2 text-left" aria-label={label}>
            <span className={cn('truncate', !value.length && 'text-muted-foreground')}>{summary}</span><ChevronDown className="size-4 opacity-50" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-72">
          {options.length > 8 && <div className="p-1"><Input autoFocus placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.stopPropagation()} className="h-8" /></div>}
          {!keepOne && value.length > 0 && <><DropdownMenuItem onSelect={(e) => { e.preventDefault(); onChange([]) }}>Clear ({all.toLowerCase()})</DropdownMenuItem><DropdownMenuSeparator /></>}
          <div className="max-h-64 overflow-y-auto">
            {shown.map((o) => (
              <DropdownMenuItem key={o.id} onSelect={(e) => {
                e.preventDefault()
                const n = new Set(sel); if (n.has(o.id)) { if (!(keepOne && n.size === 1)) n.delete(o.id) } else n.add(o.id)
                onChange([...n])
              }}>
                <span className={cn('flex size-4 items-center justify-center rounded border', sel.has(o.id) && 'border-foreground bg-foreground text-background')}>{sel.has(o.id) && <Check className="size-3" />}</span>
                <span className="truncate">{o.label}</span>
              </DropdownMenuItem>
            ))}
            {!shown.length && <DropdownMenuLabel className="font-normal text-muted-foreground">Nothing matches</DropdownMenuLabel>}
          </div>
          {footer && <><DropdownMenuSeparator />{footer}</>}
        </DropdownMenuContent>
      </DropdownMenu>
    </Field>
  )
}

// ---------------------------------------------------------------------------
// Dialogs
// ---------------------------------------------------------------------------
function SaveAsDialog({ open, onClose, initial, canShare, onSave }: { open: boolean; onClose: () => void; initial: string; canShare: boolean; onSave: (name: string, shared: boolean) => Promise<void> }) {
  const [n, setN] = useState(initial)
  const [shared, setShared] = useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (open) { setN(initial); setShared(false) } }, [open, initial])
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <form onSubmit={async (e) => { e.preventDefault(); setBusy(true); try { await onSave(n.trim(), shared) } catch (err) { toast.error(readableError(err)) } finally { setBusy(false) } }}>
          <DialogHeader><DialogTitle>Save report</DialogTitle><DialogDescription>Saved reports keep their filters and layout. Re-run them with new dates any time.</DialogDescription></DialogHeader>
          <div className="my-4 grid gap-3">
            <div><Label htmlFor="rname">Name</Label><Input id="rname" className="mt-1.5" value={n} onChange={(e) => setN(e.target.value)} maxLength={120} required /></div>
            {canShare && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} /> Share with everyone in the household (they can view and export, not change it)</label>}
          </div>
          <DialogFooter><Button type="button" variant="outline" onClick={onClose}>Cancel</Button><Button type="submit" loading={busy} disabled={!n.trim()}>Save</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function LinksDialog({ hh, report, from, to, onClose }: { hh: string; report: SavedReport; from: string | null; to: string | null; onClose: () => void }) {
  const links = useShareLinks(hh, report.id)
  const act = useLinkActions(hh, report.id)
  const [days, setDays] = useState(30)
  const [fresh, setFresh] = useState<string | null>(null)
  const now = Date.now()
  const state = (l: { revoked_at: string | null; expires_at: string }) => (l.revoked_at ? 'Revoked' : new Date(l.expires_at).getTime() < now ? 'Expired' : 'Active')
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Read-only links</DialogTitle>
          <DialogDescription>Anyone with a link can view and download this report for the dates below, without signing in. Links expire on their own, and you can turn one off at any time.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 rounded-lg border p-3 text-sm">
          <div>Dates: <span className="font-medium">{from || to ? `${from ?? 'start'} to ${to ?? 'today'}` : 'All dates'}</span> <span className="text-muted-foreground">(change them on the report first)</span></div>
          <div className="flex items-center gap-2">
            <span>Works for</span>
            <select value={days} onChange={(e) => setDays(Number(e.target.value))} className="h-8 rounded-md border bg-transparent px-2">
              {[1, 7, 30, 90].map((d) => <option key={d} value={d}>{d === 1 ? '1 day' : `${d} days`}</option>)}
            </select>
            <Button className="ml-auto" size="sm" loading={act.create.isPending} onClick={async () => {
              try { const r = await act.create.mutateAsync({ from, to, days }); setFresh(shareUrl(r.token)) } catch (e) { toast.error(readableError(e)) }
            }}><Link2 /> Create link</Button>
          </div>
          {fresh && (
            <div className="grid gap-1.5">
              <div className="flex gap-2"><Input readOnly value={fresh} onFocus={(e) => e.target.select()} aria-label="New link" />
                <Button size="sm" variant="outline" onClick={() => { void navigator.clipboard.writeText(fresh); toast.success('Link copied') }}><Copy /> Copy</Button></div>
              <p className="text-xs text-muted-foreground">Copy it now: for safety it isn’t shown again.</p>
            </div>
          )}
        </div>
        <div className="max-h-64 overflow-y-auto">
          {links.isLoading ? <Skeleton className="h-16" /> : !links.data?.length ? <p className="py-4 text-center text-sm text-muted-foreground">No links yet.</p> : (
            <ul className="divide-y text-sm">
              {links.data.map((l) => (
                <li key={l.id} className="flex items-center gap-3 py-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <Badge variant={state(l) === 'Active' ? 'default' : 'secondary'}>{state(l)}</Badge>
                      <span className="truncate text-muted-foreground">{l.date_from || l.date_to ? `${l.date_from ?? '…'} to ${l.date_to ?? '…'}` : 'All dates'}</span>
                    </div>
                    <div className="mt-0.5 text-xs text-muted-foreground">Created {timeAgo(l.created_at)} · {state(l) === 'Active' ? `expires ${new Date(l.expires_at).toLocaleDateString()}` : ''} · opened {l.view_count} {l.view_count === 1 ? 'time' : 'times'}</div>
                  </div>
                  {state(l) === 'Active' && <Button size="sm" variant="outline" loading={act.revoke.isPending && act.revoke.variables === l.id}
                    onClick={async () => { try { await act.revoke.mutateAsync(l.id); toast.success('Link turned off') } catch (e) { toast.error(readableError(e)) } }}>Turn off</Button>}
                </li>
              ))}
            </ul>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

function ScheduleDialog({ hh, report, onClose }: { hh: string; report: SavedReport; onClose: () => void }) {
  const schedules = useSchedules(hh)
  const act = useScheduleActions(hh)
  const existing = schedules.data?.find((s) => s.report_id === report.id)
  const [day, setDay] = useState(1)
  const [to, setTo] = useState('')
  const [formats, setFormats] = useState<string[]>(['xlsx', 'pdf'])
  const [active, setActive] = useState(true)
  useEffect(() => { if (existing) { setDay(existing.day_of_month); setTo(existing.recipients.join(', ')); setFormats(existing.formats); setActive(existing.active) } }, [existing])
  const recipients = to.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean)
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <form onSubmit={async (e) => {
          e.preventDefault()
          try { await act.save.mutateAsync({ id: existing?.id, report_id: report.id, day_of_month: day, recipients, formats, active }); toast.success('Monthly email saved'); onClose() }
          catch (err) { toast.error(readableError(err)) }
        }}>
          <DialogHeader>
            <DialogTitle>Email this report every month</DialogTitle>
            <DialogDescription>Each month the report runs for the previous calendar month and is emailed as attachments. Sends need email set up on the server (see DEPLOY.md).</DialogDescription>
          </DialogHeader>
          <div className="my-4 grid gap-4 text-sm">
            <div className="flex items-center gap-2">
              <Label htmlFor="day">Send on day</Label>
              <select id="day" value={day} onChange={(e) => setDay(Number(e.target.value))} className="h-9 rounded-md border bg-transparent px-2">
                {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => <option key={d} value={d}>{d}</option>)}
              </select>
              <span className="text-muted-foreground">of each month, around 8 AM Eastern</span>
            </div>
            <div><Label htmlFor="to">Send to</Label>
              <textarea id="to" value={to} onChange={(e) => setTo(e.target.value)} rows={2} placeholder="you@example.com, accountant@firm.com" className="mt-1.5 w-full rounded-md border bg-transparent px-3 py-2" />
              <p className="mt-1 text-xs text-muted-foreground">Up to 10 addresses. They receive the files, so only add people who should see this data.</p></div>
            <div className="flex flex-wrap gap-4">
              {(['xlsx', 'pdf', 'csv'] as const).map((f) => (
                <label key={f} className="flex items-center gap-2"><input type="checkbox" checked={formats.includes(f)} onChange={(e) => setFormats((x) => (e.target.checked ? [...x, f] : x.filter((y) => y !== f)))} /> {f === 'xlsx' ? 'Excel' : f.toUpperCase()}</label>
              ))}
            </div>
            <label className="flex items-center gap-2"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> On</label>
            {existing && (
              <p className="text-xs text-muted-foreground">
                {existing.active && existing.next_run_at ? `Next send ${new Date(existing.next_run_at).toLocaleString()}. ` : ''}
                {existing.last_status === 'sent' && existing.last_run_at ? `Last sent ${timeAgo(existing.last_run_at)}.` : ''}
                {existing.last_status === 'failed' ? `Last send failed: ${existing.last_error}` : ''}
              </p>
            )}
          </div>
          <DialogFooter>
            {existing && <Button type="button" variant="ghost" className="mr-auto text-destructive" onClick={async () => { try { await act.remove.mutateAsync(existing.id); toast.success('Monthly email removed'); onClose() } catch (e) { toast.error(readableError(e)) } }}>Remove</Button>}
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" loading={act.save.isPending} disabled={!recipients.length || !formats.length}>Save</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
