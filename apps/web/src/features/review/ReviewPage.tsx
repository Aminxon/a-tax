import { statusVariant } from '@/lib/statements'
import { useMemo, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { ArrowLeft, Check, CircleAlert, Columns2, Copy, ExternalLink, FileText, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, Pencil, Plus, RotateCcw, Rows3, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import { BANKS, type BankId } from '@a-tax/parser'
import { useRole } from '@/app/household'
import { PageHeader } from '@/app/Layout'
import { readableError } from '@/lib/errors'
import { openStatementPdf } from '@/lib/statements'
import {
  balanceDiff, downloadStatementPdf, useAddTransaction, useApproveStatement, useCategories, useCategorize, usePageLayout,
  useRemoveTransaction, useStatement, useStatementTransactions, useUpdateTransaction, type TxnPatch,
} from '@/lib/transactions'
import { KIND_LABEL, STATUS_LABEL, money, parseMoney, type Category, type CategoryKind, type Statement, type Transaction, type TxnType } from '@/lib/types'
import { canAddCategory, newCategory, NEW_CATEGORY } from '@/lib/newCategory'
import { cn } from '@/lib/utils'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { PdfPane, boxesFor } from './PdfPane'

const NONE = '__none'
const fmtDate = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
const fmtLong = (d?: string | null) => (d ? new Date(`${d}T00:00:00`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) : '')

export function ReviewPage() {
  const { id } = useParams()
  const statement = useStatement(id)
  const rows = useStatementTransactions(id)
  const layout = usePageLayout(id)
  const s = statement.data

  if (statement.isLoading) return <div className="grid gap-3"><Skeleton className="h-10 w-1/2" /><Skeleton className="h-24" /><Skeleton className="h-96" /></div>
  if (statement.error) return <Alert variant="error">{readableError(statement.error)}</Alert>
  if (!s) return <Alert variant="error" title="Statement not found">It may have been removed, or you don’t have access to it.</Alert>
  return <Review s={s} rows={rows.data} rowsLoading={rows.isLoading} layout={layout.data} />
}

function Review({ s, rows, rowsLoading, layout }: { s: Statement; rows?: Transaction[]; rowsLoading: boolean; layout?: ReturnType<typeof usePageLayout>['data'] }) {
  const { canManage, role } = useRole()
  const categories = useCategories(s.household_id)
  // opened from a transaction in the grid: that row starts highlighted on the PDF
  const [selected, setSelected] = useState<string | null>(useSearchParams()[0].get('row'))
  // both panes, transactions only, or the PDF only; remembered on this device
  const [view, setViewState] = useState<'both' | 'rows' | 'pdf'>(() => { const v = localStorage.getItem('atax-review-view'); return v === 'rows' || v === 'pdf' ? v : 'both' })
  const setView = (v: 'both' | 'rows' | 'pdf') => { setViewState(v); localStorage.setItem('atax-review-view', v) }
  const [editing, setEditing] = useState<Transaction | 'new' | null>(null)
  const [approving, setApproving] = useState(false)
  const [showRemoved, setShowRemoved] = useState(false)
  const update = useUpdateTransaction(s.id)
  const categorize = useCategorize(s.id)
  const remove = useRemoveTransaction(s.id)
  const add = useAddTransaction(s.id)

  // A folder shared read-only shows the statement without edit controls. The server checks again on every change.
  const editable = useQuery({ queryKey: ['can-edit-statement', s.id], queryFn: async () => {
    const r = await supabase.rpc('can_edit_statement', { p_statement: s.id }); if (r.error) throw r.error; return Boolean(r.data) } })
  const canEdit = role !== undefined && role !== 'viewer' && editable.data === true
  const live = (rows ?? []).filter((t) => !t.deleted_at)
  const removed = (rows ?? []).filter((t) => t.deleted_at)
  const diff = balanceDiff(s, rows)
  const credits = live.filter((t) => t.amount_cents > 0).reduce((a, t) => a + Number(t.amount_cents), 0)
  const debits = live.filter((t) => t.amount_cents < 0).reduce((a, t) => a + Number(t.amount_cents), 0)
  const failed = (s.checks ?? []).filter((c) => !c.ok && !c.skipped)
  const suspectSeqs = new Set(failed.flatMap((c) => c.suspects.map((i) => i + 1)))
  const selectedRow = rows?.find((t) => t.id === selected)
  const highlight = useMemo(() => (selectedRow ? boxesFor(selectedRow.line_ids, layout) : []), [selectedRow, layout])
  const bank = s.bank_hint ? BANKS[s.bank_hint as BankId]?.name : null
  const edited = live.filter((t) => t.original || t.manual).length
  const dups = live.filter((t) => t.duplicate_of).length
  const uncategorized = live.filter((t) => !t.category_id).length

  async function setCategory(t: Transaction, value: string) {
    const category = value === NONE ? null : value
    try {
      await categorize.mutateAsync({ id: t.id, category, remember: false })
      const name = categories.data?.find((c) => c.id === category)?.name
      if (category && t.merchant) {
        toast.success(`${t.merchant} → ${name}`, {
          action: { label: `Always for ${t.merchant}`, onClick: async () => {
            try {
              const n = await categorize.mutateAsync({ id: t.id, category, remember: true })
              toast.success(`Rule saved. ${n} other row${n === 1 ? '' : 's'} updated.`)
            } catch (e) { toast.error(readableError(e)) }
          } },
        })
      }
    } catch (e) { toast.error(readableError(e)) }
  }

  return (
    <>
      <Link to="/files" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> Files</Link>
      <PageHeader
        title={s.file_name}
        description={[bank && `${bank}${s.last4_hint ? ` ••${s.last4_hint}` : ''}`, s.period_start && `${fmtLong(s.period_start)} to ${fmtLong(s.period_end)}`].filter(Boolean).join(' · ') || undefined}
        actions={<>
          <Badge variant={statusVariant(s.status)}>{s.status === 'done' && s.reviewed_at ? 'Approved' : s.status === 'done' && s.complete ? 'Verified' : STATUS_LABEL[s.status]}</Badge>
          <Button variant="outline" size="sm" onClick={() => openStatementPdf(s.storage_path).catch((e) => toast.error(readableError(e)))}><ExternalLink /> Open PDF</Button>
          {canEdit && (s.status === 'needs_review' || (s.status === 'done' && !s.reviewed_at)) && rows && (
            <Button size="sm" onClick={() => setApproving(true)}><Check /> Approve</Button>
          )}
        </>}
      />

      {s.status === 'done' && s.complete && !failed.length && !s.reviewed_at && (
        <Alert variant="success" className="mb-4" title={`All ${live.length} transactions were read and proven`}>
          They add up to the bank’s own opening and closing balances, section totals, item counts and every daily balance. Nothing was left out.
        </Alert>
      )}
      {s.reviewed_at && <Alert variant="success" className="mb-4" title="Approved">{s.status_reason}</Alert>}
      {s.status === 'needs_review' && !s.reviewed_at && (
        <Alert className="mb-4" title="Please check this statement">{s.status_reason}</Alert>
      )}
      {(s.status === 'uploaded' || s.status === 'parsing') && <Alert className="mb-4" title="Still processing">This page updates by itself when it’s done.</Alert>}
      {s.status === 'failed' && <Alert variant="error" className="mb-4" title="Processing failed">{s.status_reason}</Alert>}

      <BalanceStrip s={s} credits={credits} debits={debits} diff={diff} />

      {(s.checks?.length ?? 0) > 0 && (
        <details className="mb-4 rounded-lg border px-4 py-2 text-sm" open={failed.length > 0}>
          <summary className="cursor-pointer select-none py-1 font-medium">
            Completeness checks: {s.checks!.filter((c) => c.ok).length} of {s.checks!.filter((c) => !c.skipped).length} passed
          </summary>
          <ul className="mt-2 grid gap-1.5 pb-1">
            {s.checks!.map((c) => (
              <li key={c.id} className="flex gap-2">
                {c.skipped ? <span className="mt-0.5 size-4 shrink-0 text-center text-muted-foreground">–</span> : c.ok ? <Check className="mt-0.5 size-4 shrink-0 text-success" /> : <X className="mt-0.5 size-4 shrink-0 text-destructive" />}
                <span><span className="font-medium">{c.label}.</span> <span className="text-muted-foreground">{c.detail}</span></span>
              </li>
            ))}
          </ul>
          {(s.leftovers?.length ?? 0) > 0 && (
            <div className="mt-2 rounded-md bg-warning/10 p-2 text-xs">
              <p className="font-medium">Lines that looked like transactions but weren’t read. Add them with “Add a missed row”:</p>
              <ul className="mt-1 list-disc pl-5">{s.leftovers!.map((l, i) => <li key={i}>Page {l.page}: <code>{l.text}</code></li>)}</ul>
            </div>
          )}
        </details>
      )}

      <div className="mb-2 flex items-center justify-end gap-1" role="group" aria-label="Layout">
        {([['both', 'Both', Columns2], ['rows', 'Transactions only', Rows3], ['pdf', 'PDF only', FileText]] as const).map(([k, label, Icon]) => (
          <Button key={k} size="sm" variant={view === k ? 'secondary' : 'ghost'} aria-pressed={view === k} onClick={() => setView(k)}><Icon /> {label}</Button>
        ))}
      </div>
      <div className={cn('grid gap-4', view === 'both' && 'lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]')}>
        <section aria-label="Transactions" className={cn('min-w-0 rounded-lg border', view === 'pdf' && 'hidden')}>
          <header className="flex flex-wrap items-center gap-2 border-b px-3 py-2 text-sm">
            <span className="font-medium">{live.length} transactions</span>
            {uncategorized > 0 && <Badge variant="outline">{uncategorized} without a category</Badge>}
            {dups > 0 && <Badge variant="warning">{dups} possible duplicate{dups > 1 ? 's' : ''}</Badge>}
            {edited > 0 && <Badge variant="outline">{edited} changed by hand</Badge>}
            <span className="flex-1" />
            {removed.length > 0 && <Button variant="ghost" size="sm" onClick={() => setShowRemoved((v) => !v)}>{showRemoved ? 'Hide' : 'Show'} removed ({removed.length})</Button>}
            {canEdit && <Button variant="outline" size="sm" onClick={() => setEditing('new')}><Plus /> Add a missed row</Button>}
            {view === 'both' && <Button variant="ghost" size="sm" className="hidden lg:inline-flex" onClick={() => setView('rows')} title="Hide the PDF for a wider view"><PanelRightClose /> Hide PDF</Button>}
            {view === 'rows' && <Button variant="ghost" size="sm" onClick={() => setView('both')}><PanelRightOpen /> Show PDF</Button>}
          </header>
          {rowsLoading && <div className="grid gap-1 p-3">{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-10" />)}</div>}
          <div className="max-h-[70vh] overflow-auto">
            <table className="w-full text-sm">
              <thead className="sticky top-0 z-10 bg-background text-left text-xs text-muted-foreground">
                <tr className="border-b"><th className="px-3 py-2 font-normal">Date</th><th className="px-3 py-2 font-normal">Description</th><th className="hidden px-3 py-2 font-normal md:table-cell">Category</th><th className="px-3 py-2 text-right font-normal">Amount</th><th className="w-8" /></tr>
              </thead>
              <tbody>
                {(showRemoved ? rows ?? [] : live).map((t) => (
                  <tr key={t.id} onClick={() => setSelected(t.id)} aria-selected={selected === t.id}
                    className={cn('cursor-pointer border-b last:border-0 hover:bg-muted/50', selected === t.id && 'bg-muted', t.deleted_at && 'opacity-50 line-through', suspectSeqs.has(t.seq) && !t.deleted_at && 'bg-warning/10')}>
                    <td className="px-3 py-2 align-top whitespace-nowrap tabular-nums">{fmtDate(t.txn_date)}</td>
                    <td className="max-w-0 px-3 py-2 align-top">
                      <p className="truncate font-medium">{t.merchant ?? t.description}</p>
                      <p className="truncate text-xs text-muted-foreground" title={t.description_raw}>{t.description}</p>
                      <div className="mt-0.5 flex flex-wrap gap-1">
                        {t.grp && <Badge variant="outline" className="text-[10px]">{t.grp.replace('Card account ', 'Card ')}</Badge>}
                        {t.type === 'fee' && <Badge variant="outline" className="text-[10px]">Fee</Badge>}
                        {t.type === 'transfer' && <Badge variant="outline" className="text-[10px]">Transfer</Badge>}
                        {t.manual && <Badge variant="outline" className="text-[10px]">Added by hand</Badge>}
                        {t.original && <Badge variant="outline" className="text-[10px]" title={`Read from PDF: ${t.original.txn_date ?? ''} ${t.original.amount_cents != null ? money(t.original.amount_cents) : ''} ${t.original.description ?? ''}`}>Edited</Badge>}
                        {t.duplicate_of && !t.deleted_at && <Badge variant="warning" className="text-[10px]"><Copy className="size-3" /> Also on another statement</Badge>}
                        {suspectSeqs.has(t.seq) && !t.deleted_at && <Badge variant="warning" className="text-[10px]"><CircleAlert className="size-3" /> Check this row</Badge>}
                      </div>
                    </td>
                    <td className="hidden px-3 py-2 align-top md:table-cell" onClick={(e) => e.stopPropagation()}>
                      <CategorySelect categories={categories.data ?? []} value={t.category_id} disabled={!canEdit || Boolean(t.deleted_at)} onChange={(v) => setCategory(t, v)} />
                    </td>
                    <td className={cn('px-3 py-2 text-right align-top whitespace-nowrap tabular-nums', t.amount_cents > 0 && 'text-success')}>{money(Number(t.amount_cents), { sign: true })}</td>
                    <td className="px-1 py-1.5 align-top" onClick={(e) => e.stopPropagation()}>
                      {canEdit && !t.deleted_at && <Button variant="ghost" size="icon" className="size-7" aria-label="Edit row" onClick={() => setEditing(t)}><Pencil className="size-3.5" /></Button>}
                      {canEdit && t.deleted_at && <Button variant="ghost" size="icon" className="size-7" aria-label="Restore row" onClick={() => remove.mutate({ id: t.id, restore: true }, { onError: (e) => toast.error(readableError(e)) })}><RotateCcw className="size-3.5" /></Button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section aria-label="PDF" className={cn('relative overflow-hidden rounded-lg border lg:sticky lg:top-4', view === 'rows' && 'hidden', view === 'pdf' ? 'mx-auto h-[85vh] w-full max-w-4xl' : 'h-[75vh]')}>
          <div className="absolute right-2 top-2 z-10 flex gap-1">
            {view === 'both' && <Button variant="secondary" size="sm" className="hidden shadow lg:inline-flex" onClick={() => setView('pdf')} title="Hide the transactions for a bigger PDF"><PanelLeftClose /> Hide transactions</Button>}
            {view === 'pdf' && <Button variant="secondary" size="sm" className="shadow" onClick={() => setView('both')}><PanelLeftOpen /> Show transactions</Button>}
          </div>
          <PdfPane load={() => downloadStatementPdf(s.storage_path)} layout={layout} highlight={highlight} />
        </section>
      </div>

      {editing && (
        <EditRow s={s} row={editing === 'new' ? null : editing} onClose={() => setEditing(null)}
          onSave={async (patch, add) => {
            if (add) return void (await addRow(add))
            await update.mutateAsync({ id: (editing as Transaction).id, patch })
            toast.success('Row updated')
          }}
          onRemove={async () => { await remove.mutateAsync({ id: (editing as Transaction).id }); toast.success('Row removed. You can restore it from “Show removed”.') }}
          onNotDuplicate={async () => { await update.mutateAsync({ id: (editing as Transaction).id, patch: { duplicate_of: null } }); toast.success('Marked as not a duplicate') }}
        />
      )}
      {approving && <ApproveDialog s={s} diff={diff} canManage={canManage} uncategorized={uncategorized} dups={dups} onClose={() => setApproving(false)} />}
    </>
  )

  async function addRow(a: { date: string; amount: number; description: string; type?: TxnType }) {
    await add.mutateAsync(a)
    toast.success('Row added')
  }
}

function BalanceStrip({ s, credits, debits, diff }: { s: Statement; credits: number; debits: number; diff: number | null }) {
  if (s.opening_cents == null || s.closing_cents == null) return null
  const ok = diff === 0
  return (
    <div className="mb-4 grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border text-sm sm:grid-cols-5">
      {[
        ['Opening', money(Number(s.opening_cents))],
        ['Money in', money(credits)],
        ['Money out', money(debits)],
        ['Closing (bank)', money(Number(s.closing_cents))],
      ].map(([k, v]) => <div key={k} className="bg-background px-3 py-2"><p className="text-xs text-muted-foreground">{k}</p><p className="font-medium tabular-nums">{v}</p></div>)}
      <div className={cn('col-span-2 px-3 py-2 sm:col-span-1', ok ? 'bg-success/10' : 'bg-destructive/10')}>
        <p className="text-xs text-muted-foreground">Rows vs. bank</p>
        <p className={cn('font-medium tabular-nums', ok ? 'text-success' : 'text-destructive')}>{ok ? 'Matches to the cent' : `Off by ${money(diff)}`}</p>
      </div>
    </div>
  )
}

function CategorySelect({ categories, value, onChange, disabled }: { categories: Category[]; value: string | null; onChange: (v: string) => void; disabled?: boolean }) {
  const groups = (['income', 'expense', 'transfer', 'personal'] as CategoryKind[]).map((k) => [k, categories.filter((c) => c.kind === k)] as const)
  return (
    <Select value={value ?? NONE} onValueChange={(v) => { if (v === NEW_CATEGORY) void newCategory().then((id) => { if (id) onChange(id) }); else onChange(v) }} disabled={disabled}>
      <SelectTrigger className="h-8 w-44 text-xs" aria-label="Category"><SelectValue /></SelectTrigger>
      <SelectContent className="max-h-80 overflow-y-auto">
        <SelectItem value={NONE} className="text-muted-foreground">No category</SelectItem>
        {groups.map(([k, list]) => list.length > 0 && (
          <div key={k}>
            <p className="px-2 pt-2 pb-1 text-[11px] font-medium text-muted-foreground">{KIND_LABEL[k]}</p>
            {list.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}{c.schedule_c_line ? <span className="ml-1 text-muted-foreground">· line {c.schedule_c_line}</span> : null}</SelectItem>)}
          </div>
        ))}
        {canAddCategory() && <SelectItem value={NEW_CATEGORY}>+ New category…</SelectItem>}
      </SelectContent>
    </Select>
  )
}

function EditRow({ s, row, onClose, onSave, onRemove, onNotDuplicate }: {
  s: Statement; row: Transaction | null; onClose: () => void
  onSave: (patch: TxnPatch, add?: { date: string; amount: number; description: string; type?: TxnType }) => Promise<void>
  onRemove: () => Promise<void>; onNotDuplicate: () => Promise<void>
}) {
  const [date, setDate] = useState(row?.txn_date ?? s.period_start ?? '')
  const [amount, setAmount] = useState(row ? (Number(row.amount_cents) / 100).toFixed(2) : '')
  const [description, setDescription] = useState(row?.description ?? '')
  const [merchant, setMerchant] = useState(row?.merchant ?? '')
  const [notes, setNotes] = useState(row?.notes ?? '')
  const [type, setType] = useState<TxnType | 'auto'>(row?.type ?? 'auto')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const cents = parseMoney(amount)

  async function run(fn: () => Promise<void>) {
    setBusy(true); setError(null)
    try { await fn(); onClose() } catch (e) { setError(readableError(e)) } finally { setBusy(false) }
  }
  function save() {
    if (!date) return setError('Enter a date')
    if (cents === null || cents === 0) return setError('Enter an amount like -12.34 for money out or 12.34 for money in')
    if (!description.trim()) return setError('Enter a description')
    if (!row) return run(() => onSave({}, { date, amount: cents, description, type: type === 'auto' ? undefined : type }))
    const patch: TxnPatch = {}
    if (date !== row.txn_date) patch.txn_date = date
    if (cents !== Number(row.amount_cents)) patch.amount_cents = cents
    if (description.trim() !== row.description) patch.description = description.trim()
    if ((merchant.trim() || null) !== row.merchant) patch.merchant = merchant.trim() || null
    if ((notes.trim() || null) !== row.notes) patch.notes = notes.trim() || null
    if (type !== 'auto' && type !== row.type) patch.type = type
    if (!Object.keys(patch).length) return onClose()
    return run(() => onSave(patch))
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{row ? 'Fix this row' : 'Add a missed row'}</DialogTitle>
          <DialogDescription>
            {row ? <>Read from the PDF as: <span className="font-mono text-xs">{row.description_raw}</span></> : 'Copy it exactly from the PDF. Use a minus sign for money going out.'}
          </DialogDescription>
        </DialogHeader>
        {row?.original && (
          <p className="rounded-md bg-muted px-3 py-2 text-xs">Originally read as {row.original.txn_date} · {row.original.amount_cents != null ? money(row.original.amount_cents) : ''}</p>
        )}
        <div className="grid grid-cols-2 gap-3">
          <div className="grid gap-1.5"><Label htmlFor="r-date">Date</Label><Input id="r-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></div>
          <div className="grid gap-1.5"><Label htmlFor="r-amt">Amount</Label><Input id="r-amt" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="-12.34" />
            {cents !== null && <p className="text-xs text-muted-foreground">{cents > 0 ? 'Money in' : cents < 0 ? 'Money out' : ''} {money(cents)}</p>}</div>
          <div className="col-span-2 grid gap-1.5"><Label htmlFor="r-desc">Description</Label><Input id="r-desc" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={300} /></div>
          {row && <div className="grid gap-1.5"><Label htmlFor="r-merch">Merchant</Label><Input id="r-merch" value={merchant} onChange={(e) => setMerchant(e.target.value)} maxLength={120} /></div>}
          <div className="grid gap-1.5"><Label>Type</Label>
            <Select value={type} onValueChange={(v) => setType(v as TxnType | 'auto')}>
              <SelectTrigger aria-label="Type"><SelectValue /></SelectTrigger>
              <SelectContent>
                {!row && <SelectItem value="auto">From the sign</SelectItem>}
                <SelectItem value="debit">Debit</SelectItem><SelectItem value="credit">Credit</SelectItem><SelectItem value="fee">Fee</SelectItem>
                <SelectItem value="transfer">Transfer</SelectItem><SelectItem value="interest">Interest</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {row && <div className="col-span-2 grid gap-1.5"><Label htmlFor="r-notes">Note</Label><Input id="r-notes" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} placeholder="For you and your accountant" /></div>}
        </div>
        {error && <Alert variant="error">{error}</Alert>}
        <DialogFooter className="sm:justify-between">
          <div className="flex gap-2">
            {row && <Button variant="ghost" disabled={busy} onClick={() => run(onRemove)} className="text-destructive"><Trash2 /> Remove</Button>}
            {row?.duplicate_of && <Button variant="ghost" disabled={busy} onClick={() => run(onNotDuplicate)}>Not a duplicate</Button>}
          </div>
          <div className="flex gap-2"><Button variant="outline" onClick={onClose}>Cancel</Button><Button disabled={busy} onClick={save}>{row ? 'Save' : 'Add row'}</Button></div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function ApproveDialog({ s, diff, canManage, uncategorized, dups, onClose }: { s: Statement; diff: number | null; canManage: boolean; uncategorized: number; dups: number; onClose: () => void }) {
  const approve = useApproveStatement(s.id)
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)
  const needsNote = diff !== 0
  async function go() {
    setError(null)
    try { await approve.mutateAsync(needsNote ? note : undefined); toast.success('Statement approved'); onClose() } catch (e) { setError(readableError(e)) }
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Approve this statement?</DialogTitle>
          <DialogDescription>Approved statements are used in reports. You can still fix rows afterwards.</DialogDescription>
        </DialogHeader>
        <ul className="grid gap-1.5 text-sm">
          <li className="flex gap-2">{diff === 0 ? <Check className="size-4 text-success" /> : <X className="size-4 text-destructive" />}{diff === 0 ? 'Rows match the bank’s balances to the cent' : diff === null ? 'This statement has no printed balances to check against' : `Rows are off by ${money(diff)} from the bank’s balances`}</li>
          {dups > 0 && <li className="flex gap-2"><CircleAlert className="size-4 text-warning" />{dups} row{dups > 1 ? 's are' : ' is'} also on another statement. Remove {dups > 1 ? 'them' : 'it'} if {dups > 1 ? 'they’re' : 'it’s a'} duplicate{dups > 1 ? 's' : ''}.</li>}
          {uncategorized > 0 && <li className="flex gap-2"><CircleAlert className="size-4 text-muted-foreground" />{uncategorized} row{uncategorized > 1 ? 's have' : ' has'} no category yet</li>}
        </ul>
        {needsNote && (canManage
          ? <div className="grid gap-1.5"><Label htmlFor="a-note">Why approve anyway?</Label><Input id="a-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder="e.g. Bank misprint, confirmed by phone" /></div>
          : <Alert variant="error">The rows need to add up before you can approve. Fix or add rows, or ask an owner or admin.</Alert>)}
        {error && <Alert variant="error">{error}</Alert>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={approve.isPending || (needsNote && (!canManage || note.trim().length < 5))} onClick={go}>Approve</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
