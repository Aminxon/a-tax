import { useEffect, useRef, useState } from 'react'
import { AlertCircle, CheckCircle2, Copy, FileUp, FolderOpen, Loader2, RotateCw, UploadCloud, X } from 'lucide-react'
import { toast } from 'sonner'
import { useAuth } from '@/app/auth'
import { useRole } from '@/app/household'
import { useMembers } from '@/lib/queries'
import { collect, type Picked } from '@/lib/upload/collect'
import { detectInBrowser } from '@/lib/upload/detect'
import { pool } from '@/lib/upload/checks'
import { guessFromName, mimeOf, useDocumentActions, useTypeLabels, withExtension } from '@/lib/documents'
import { TypePicker, type TypeChoice } from './documentParts'
import { readableError } from '@/lib/errors'
import { STATUS_LABEL } from '@/lib/types'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { useUploads, type Row } from '@/features/upload/UploadManager'

/** What a file is saved as: a bank statement (read into transactions) or a kept document of some type. */
interface Staged { key: string; picked: Picked; saveAs: TypeChoice; name: string; year: number | null; reading: boolean; error: string | null; pct: number; done: boolean; hint?: string }
const baseName = (n: string) => n.replace(/\.[a-z0-9]{1,5}$/i, '')

const fmtSize = (b: number) => (b < 1048576 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1048576).toFixed(1)} MB`)
const selectCls = 'h-8 rounded-md border bg-transparent px-2 text-sm'

/** Takes what was dropped or picked, sorts each file into "statement" or a document type, and lets the person check before saving. */
export function useStaging() {
  const [staged, setStaged] = useState<Staged[]>([])
  const [skipped, setSkipped] = useState<{ name: string; reason: string }[]>([])
  const patch = (key: string, v: Partial<Staged>) => setStaged((list) => list.map((x) => (x.key === key ? { ...x, ...v } : x)))
  const take = async (source: DataTransfer | FileList) => {
    if (!(source instanceof DataTransfer) && source.length === 0) return // chooser closed without picking
    const { picked, skipped, others } = await collect(source, { keepOthers: true })
    setSkipped((s) => [...skipped, ...s])
    const fresh: Staged[] = [
      // PDFs start as statements unless the name says otherwise (W-2, 1099, tax return…); the first page decides below
      ...picked.map((p) => { const g = guessFromName(p.file.name); return { key: crypto.randomUUID(), picked: p, name: baseName(p.file.name), saveAs: { type: g.type === 'other' ? 'statement' as const : g.type, label: null }, year: g.year, reading: g.type === 'other', error: null, pct: 0, done: false } }),
      ...others.map((p) => { const g = guessFromName(p.file.name); return { key: crypto.randomUUID(), picked: p, name: baseName(p.file.name), saveAs: { type: g.type, label: null }, year: g.year, reading: false, error: mimeOf(p.file) ? null : 'This kind of file isn’t accepted', pct: 0, done: false } }),
    ]
    if (!fresh.length && !skipped.length) toast.error('No files found in what you dropped')
    setStaged((s) => [...s, ...fresh])
    // read each PDF's first page to name the bank; when no bank is recognised, ask the person to check
    await pool(fresh.filter((f) => f.reading), 3, async (f) => {
      const det = await detectInBrowser(f.picked.file)
      f.picked.detection = det
      setStaged((list) => list.map((x) => (x.key === f.key ? { ...x, reading: false,
        hint: det?.bank ? undefined : 'Bank not recognised. If this isn’t a bank statement, choose a document type.' } : x)))
    })
  }
  return { staged, setStaged, patch, take, skipped, setSkipped }
}

export function UploadPanel({ hh, defaultFolder, folders, pickToken, staging, onClose }: {
  hh: string; defaultFolder: string | null; folders: { id: string; path: string }[]; pickToken: number; staging: ReturnType<typeof useStaging>; onClose: () => void
}) {
  // where these files go: starts as the folder being viewed, and can be changed here for the whole batch
  const [dest, setDest] = useState<string | null>(defaultFolder)
  useEffect(() => { setDest(defaultFolder) }, [defaultFolder])
  const folderId = dest && folders.some((f) => f.id === dest) ? dest : null
  const folderLabel = folderId ? `“${folders.find((f) => f.id === folderId)!.path}”` : 'no folder'
  const { canManage } = useRole()
  const { session } = useAuth()
  const members = useMembers(hh)
  const me = members.data?.find((m) => m.user_id === session?.user.id)
  const [memberId, setMemberId] = useState('')
  const owner = memberId || me?.id || ''
  const { rows, add, retry, cancel, clearFinished, active } = useUploads()
  const docs = useDocumentActions(hh)
  const labels = useTypeLabels(hh).data ?? []
  const [saving, setSaving] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const dirInput = useRef<HTMLInputElement>(null)
  // the page's Upload button opens the file chooser straight away, even when this panel is already open
  useEffect(() => { if (pickToken > 0) fileInput.current?.click() }, [pickToken])
  const { staged, setStaged, patch, take, skipped, setSkipped } = staging
  const ready = staged.filter((s) => !s.error && !s.done && !s.reading && !(s.saveAs.typing && !s.saveAs.label?.trim()))
  const nStatements = ready.filter((s) => s.saveAs.type === 'statement').length

  const save = async () => {
    setSaving(true)
    const st = ready.filter((s) => s.saveAs.type === 'statement')
    if (st.length) {
      add(st.map((s) => ({ ...s.picked, name: withExtension(s.name, s.picked.file.name) })), { householdId: hh, memberId: owner, folderId, canAssignOthers: canManage })
      setStaged((list) => list.filter((x) => !st.some((s) => s.key === x.key)))
    }
    let ok = 0
    for (const d of ready.filter((s) => s.saveAs.type !== 'statement')) {
      try {
        const t = d.saveAs.type === 'statement' ? 'other' : d.saveAs.type
        await docs.upload.mutateAsync({ doc: { file: d.picked.file, type: t, label: d.saveAs.label, name: d.name, year: d.year, folder: folderId }, onProgress: (pct) => patch(d.key, { pct }), signal: new AbortController().signal })
        patch(d.key, { done: true }); ok++
      } catch (e) { patch(d.key, { error: readableError(e) }) }
    }
    setStaged((list) => list.filter((x) => !x.done))
    setSaving(false)
    if (ok) toast.success(`Saved ${ok} document${ok === 1 ? '' : 's'} to ${folderLabel}`)
    if (st.length) toast.success(`${st.length} statement${st.length === 1 ? '' : 's'} uploading. Transactions appear when each one is read.`)
  }

  const failed = rows.filter((r) => r.status === 'failed' || r.status === 'cancelled')
  return (
    <div className="mb-4 grid gap-3 rounded-lg border p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <UploadCloud className="size-4 text-muted-foreground" />
        <label className="flex min-w-0 items-center gap-2 font-medium">Save to
          <select className={cn(selectCls, 'max-w-[22rem] font-normal')} aria-label="Save to folder" value={folderId ?? ''} disabled={saving} onChange={(e) => setDest(e.target.value || null)}>
            <option value="">No folder</option>
            {folders.map((f) => <option key={f.id} value={f.id}>{f.path}</option>)}
          </select>
        </label>
        <Button size="sm" variant="ghost" className="ml-auto" aria-label="Close upload" onClick={onClose}><X /></Button>
        <span className="basis-full text-muted-foreground">Bank statements are read into transactions. Everything else is kept as a document.</span>
      </div>
      {staged.length === 0 ? (
        <div className="flex flex-wrap items-center justify-center gap-2 rounded-md border border-dashed py-6 text-muted-foreground">
          Drop files or folders anywhere here, or
          <Button size="sm" variant="outline" onClick={() => fileInput.current?.click()}><FileUp /> Choose files</Button>
          <Button size="sm" variant="outline" onClick={() => dirInput.current?.click()}><FolderOpen /> Choose a folder</Button>
        </div>
      ) : (
        <>
          <ul className="max-h-80 divide-y overflow-y-auto rounded-md border">
            {staged.map((s) => (
              <li key={s.key} className="flex flex-wrap items-center gap-2 px-3 py-2">
                <span className="flex min-w-56 flex-1 items-center gap-1.5">
                  <Input className="h-8 min-w-0 flex-1" aria-label={`Name for ${s.picked.file.name}`} title={s.picked.path} value={s.name} maxLength={200} disabled={saving}
                    onChange={(e) => patch(s.key, { name: e.target.value })} />
                  <span className="shrink-0 text-xs text-muted-foreground">{/\.[a-z0-9]{1,5}$/i.exec(s.picked.file.name)?.[0]} · {fmtSize(s.picked.file.size)}
                    {s.picked.detection?.bankName && <> · {s.picked.detection.bankName}{s.picked.detection.last4 ? ` ••${s.picked.detection.last4}` : ''}</>}</span>
                </span>
                {s.reading ? <span className="flex items-center gap-1 text-xs text-muted-foreground"><Loader2 className="size-3 animate-spin" /> Reading</span> : (
                  <TypePicker value={s.saveAs} labels={labels} allowStatement={/\.pdf$/i.test(s.picked.file.name)} prefix="Document: " ariaLabel={`Save ${s.picked.file.name} as`}
                    disabled={saving || Boolean(s.error && !mimeOf(s.picked.file))} onChange={(v) => patch(s.key, { saveAs: v })} />
                )}
                {s.saveAs.type !== 'statement' && !s.reading && (
                  <Input className="h-8 w-20" inputMode="numeric" placeholder="Year" aria-label={`Tax year of ${s.picked.file.name}`} value={s.year ?? ''} disabled={saving}
                    onChange={(e) => { const v = e.target.value.replace(/\D/g, '').slice(0, 4); patch(s.key, { year: v ? Number(v) : null }) }} />
                )}
                {s.hint && s.saveAs.type === 'statement' && !s.error && <span className="basis-full text-xs text-warning">{s.hint}</span>}
                {s.error ? <span className="text-xs text-destructive">{s.error}</span> : saving && s.pct > 0 ? <span className="text-xs tabular-nums">{s.pct}%</span> : null}
                <Button size="sm" variant="ghost" aria-label={`Remove ${s.picked.file.name}`} disabled={saving} onClick={() => setStaged((l) => l.filter((x) => x.key !== s.key))}><X /></Button>
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap items-center gap-2">
            {nStatements > 0 && canManage && (
              <label className="flex items-center gap-2">Statements belong to
                <select className={selectCls} value={owner} onChange={(e) => setMemberId(e.target.value)} aria-label="Whose statements">
                  {members.data?.filter((m) => m.role !== 'viewer').map((m) => <option key={m.id} value={m.id}>{m.display_name || m.profile?.full_name || m.profile?.email}{m.id === me?.id ? ' (you)' : ''}</option>)}
                </select>
              </label>
            )}
            <Button size="sm" variant="ghost" className="ml-auto" disabled={saving} onClick={() => fileInput.current?.click()}>Add more</Button>
            <Button size="sm" disabled={!ready.length || !owner || staged.some((s) => s.reading)} loading={saving} onClick={() => void save()}>
              <UploadCloud /> Upload {ready.length || ''} file{ready.length === 1 ? '' : 's'}
            </Button>
          </div>
        </>
      )}
      <input ref={fileInput} type="file" multiple hidden onChange={(e) => { if (e.target.files) void take(e.target.files); e.target.value = '' }} />
      <input ref={dirInput} type="file" multiple hidden {...{ webkitdirectory: '', directory: '' }} onChange={(e) => { if (e.target.files) void take(e.target.files); e.target.value = '' }} />

      {skipped.length > 0 && (
        <div className="rounded-md border border-warning/40 bg-warning/5 px-3 py-2 text-xs">
          {skipped.length} item{skipped.length > 1 ? 's' : ''} skipped: {skipped.slice(0, 5).map((s) => `${s.name} (${s.reason})`).join(', ')}{skipped.length > 5 ? '…' : ''}
          <button className="ml-2 underline" onClick={() => setSkipped([])}>Dismiss</button>
        </div>
      )}

      {rows.length > 0 && (
        <div className="grid gap-2">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-medium">Statement uploads</span>
            {active > 0 && <span className="text-muted-foreground">{active} in progress</span>}
            {failed.length > 0 && <Button size="sm" variant="outline" onClick={() => retry(failed.map((r) => r.id))}><RotateCw /> Retry failed</Button>}
            {active === 0 && <Button size="sm" variant="ghost" onClick={clearFinished}>Clear finished</Button>}
          </div>
          <ul className="max-h-60 divide-y overflow-y-auto rounded-md border">
            {rows.map((r) => <UploadRow key={r.id} row={r} onRetry={() => retry([r.id])} onCancel={() => cancel(r.id)} />)}
          </ul>
        </div>
      )}
    </div>
  )
}

function UploadRow({ row: r, onRetry, onCancel }: { row: Row; onRetry: () => void; onCancel: () => void }) {
  const busy = ['checking', 'waiting', 'uploading', 'finishing'].includes(r.status)
  const label = { checking: 'Checking', waiting: 'Waiting', uploading: `${r.progress}%`, finishing: 'Finishing', queued: 'Uploaded', duplicate: 'Skipped', failed: 'Failed', cancelled: 'Cancelled' }[r.status]
  return (
    <li className="px-3 py-2">
      <div className="flex items-center gap-2">
        {r.status === 'queued' ? <CheckCircle2 className="size-4 shrink-0 text-success" />
          : r.status === 'failed' ? <AlertCircle className="size-4 shrink-0 text-destructive" />
          : r.status === 'duplicate' ? <Copy className="size-4 shrink-0 text-muted-foreground" />
          : busy ? <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" /> : <X className="size-4 shrink-0 text-muted-foreground" />}
        <span className="min-w-0 flex-1 truncate" title={r.path}>{r.path}</span>
        <Badge variant={r.status === 'queued' ? 'success' : r.status === 'failed' ? 'destructive' : r.status === 'duplicate' ? 'secondary' : 'outline'}>{label}</Badge>
        {busy && <Button variant="ghost" size="icon" className="size-7" aria-label={`Cancel ${r.name}`} onClick={onCancel}><X /></Button>}
        {(r.status === 'failed' || r.status === 'cancelled') && <Button variant="ghost" size="icon" className="size-7" aria-label={`Retry ${r.name}`} onClick={onRetry}><RotateCw /></Button>}
      </div>
      {r.status === 'uploading' && <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-muted"><div className="h-full bg-foreground transition-[width]" style={{ width: `${r.progress}%` }} /></div>}
      {r.reason && <p className={cn('mt-1 pl-6 text-xs', r.status === 'failed' ? 'text-destructive' : 'text-muted-foreground')}>{r.reason}{r.existingStatus && ` (${STATUS_LABEL[r.existingStatus].toLowerCase()})`}</p>}
    </li>
  )
}
