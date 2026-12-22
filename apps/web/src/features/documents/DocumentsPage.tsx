import { useMemo, useRef, useState } from 'react'
import { Download, Eye, FileArchive, FileImage, FileSpreadsheet, FileText, Lock, MoreHorizontal, Pencil, RotateCcw, Search, Trash2, Upload, X } from 'lucide-react'
import { toast } from 'sonner'
import { useHousehold, useRole } from '@/app/household'
import { useAuth } from '@/app/auth'
import { PageHeader } from '@/app/Layout'
import { useMembers } from '@/lib/queries'
import { folderPaths, useFolders } from '@/lib/statements'
import { lockedBy, useLocks } from '@/lib/folders'
import { ACCEPT, DOC_TYPE_LIST, DOC_TYPES, guessFromName, mimeOf, openDocument, useDocumentActions, useDocuments, type DocType, type DocumentRow } from '@/lib/documents'
import { readableError } from '@/lib/errors'
import { cn, timeAgo } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Alert } from '@/components/ui/alert'
import { Skeleton } from '@/components/ui/skeleton'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'

interface Pending { key: string; file: File; type: DocType; year: number | null; pct: number; error: string | null; done: boolean }

const bytes = (n: number) => n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(1)} MB`
const selectCls = 'h-9 rounded-md border bg-transparent px-2 text-sm'

function DocIcon({ mime }: { mime: string }) {
  const cls = 'size-4 shrink-0 text-muted-foreground'
  if (mime.startsWith('image/')) return <FileImage className={cls} />
  if (/sheet|excel|csv/.test(mime)) return <FileSpreadsheet className={cls} />
  if (mime === 'application/pdf' || mime.startsWith('text/')) return <FileText className={cls} />
  return <FileArchive className={cls} />
}

/** A place for every financial paper the household wants to keep: tax returns, W-2s, 1099s, letters, receipts. */
export function DocumentsPage() {
  const { current } = useHousehold()
  const { canUpload, canManage } = useRole()
  const { session } = useAuth()
  const hh = current!.household_id
  const [deletedView, setDeletedView] = useState(false)
  const docs = useDocuments(hh, deletedView)
  const folders = useFolders(hh)
  const locks = useLocks(hh)
  const members = useMembers(hh)
  const actions = useDocumentActions(hh)
  const paths = useMemo(() => folderPaths(folders.data ?? []), [folders.data])

  const [search, setSearch] = useState('')
  const [type, setType] = useState<DocType | ''>('')
  const [year, setYear] = useState('')
  const [folder, setFolder] = useState('')
  const [editing, setEditing] = useState<DocumentRow | null>(null)
  const [pending, setPending] = useState<Pending[]>([])
  const [target, setTarget] = useState('') // folder for new uploads
  const [over, setOver] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const aborts = useRef(new Map<string, AbortController>())

  const rows = useMemo(() => (docs.data ?? []).filter((d) =>
    (!type || d.doc_type === type) && (!year || String(d.tax_year ?? '') === year) && (!folder || (folder === 'none' ? !d.folder_id : d.folder_id === folder))
    && (!search || `${d.file_name} ${d.notes ?? ''} ${DOC_TYPES[d.doc_type]}`.toLowerCase().includes(search.toLowerCase()))), [docs.data, type, year, folder, search])
  const years = useMemo(() => [...new Set((docs.data ?? []).map((d) => d.tax_year).filter(Boolean) as number[])].sort((a, b) => b - a), [docs.data])
  const lockedFolders = [...(locks.data?.locks.keys() ?? [])].filter((id) => !locks.data?.open.has(id))
  const writableFolders = (folders.data ?? []).filter((f) => !lockedBy(f.id, folders.data ?? [], locks.data))
  const uploaderName = (uid: string | null) => {
    if (uid && uid === session?.user.id) return 'You'
    const m = members.data?.find((x) => x.user_id === uid); return m?.display_name || m?.profile?.full_name || m?.profile?.email || 'Member'
  }
  const canEdit = (d: DocumentRow) => canManage || (canUpload && d.uploaded_by === session?.user.id)

  const add = (files: FileList | File[]) => {
    const list = [...files]
    const next: Pending[] = list.map((file) => {
      const g = guessFromName(file.name)
      const problem = !mimeOf(file) ? 'This kind of file isn’t accepted' : file.size === 0 ? 'The file is empty' : file.size > 50 * 1024 * 1024 ? 'Larger than 50 MB' : null
      return { key: `${file.name}-${file.size}-${file.lastModified}-${Math.random()}`, file, type: g.type, year: g.year, pct: 0, error: problem, done: false }
    })
    setPending((p) => [...p, ...next])
  }
  const patch = (key: string, v: Partial<Pending>) => setPending((p) => p.map((x) => (x.key === key ? { ...x, ...v } : x)))
  const ready = pending.filter((p) => !p.error && !p.done)
  const uploading = actions.upload.isPending

  const startAll = async () => {
    let ok = 0
    for (const p of ready) {
      const ctrl = new AbortController(); aborts.current.set(p.key, ctrl)
      try {
        await actions.upload.mutateAsync({ doc: { file: p.file, type: p.type, year: p.year, folder: target || null }, onProgress: (pct) => patch(p.key, { pct }), signal: ctrl.signal })
        patch(p.key, { done: true, pct: 100 }); ok++
      } catch (e) {
        if ((e as Error).name === 'AbortError') patch(p.key, { error: 'Cancelled' })
        else patch(p.key, { error: readableError(e) })
      } finally { aborts.current.delete(p.key) }
    }
    if (ok) toast.success(`Saved ${ok} document${ok === 1 ? '' : 's'}`)
    setPending((list) => list.filter((x) => !x.done))
  }

  return (
    <>
      <PageHeader title="Documents" description="Keep tax returns, W-2s, 1099s, letters, receipts and other financial papers in one private place. They’re stored as-is; nothing is read or changed."
        actions={canUpload && !deletedView && <Button onClick={() => input.current?.click()}><Upload /> Add documents</Button>} />
      <input ref={input} type="file" multiple accept={ACCEPT} className="hidden" onChange={(e) => { if (e.target.files) add(e.target.files); e.target.value = '' }} />

      {canUpload && !deletedView && (
        <div onDragOver={(e) => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); add(e.dataTransfer.files) }}
          className={cn('mb-6 rounded-lg border border-dashed p-4 text-sm', over && 'border-primary bg-primary/5')}>
          {pending.length === 0 ? (
            <button className="w-full py-4 text-center text-muted-foreground" onClick={() => input.current?.click()}>
              Drop files here or <span className="underline">choose files</span>. PDF, photos, Excel, Word, CSV or text, up to 50 MB each.
            </button>
          ) : (
            <div className="grid gap-3">
              <ul className="divide-y rounded-md border">
                {pending.map((p) => (
                  <li key={p.key} className="flex flex-wrap items-center gap-2 px-3 py-2">
                    <DocIcon mime={mimeOf(p.file) ?? ''} />
                    <span className="min-w-0 flex-1 truncate" title={p.file.name}>{p.file.name} <span className="text-xs text-muted-foreground">{bytes(p.file.size)}</span></span>
                    <select className={selectCls} aria-label={`Type of ${p.file.name}`} value={p.type} disabled={uploading} onChange={(e) => patch(p.key, { type: e.target.value as DocType })}>
                      {DOC_TYPE_LIST.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </select>
                    <Input className="h-9 w-24" inputMode="numeric" placeholder="Tax year" aria-label={`Tax year of ${p.file.name}`} value={p.year ?? ''} disabled={uploading}
                      onChange={(e) => { const v = e.target.value.replace(/\D/g, '').slice(0, 4); patch(p.key, { year: v ? Number(v) : null }) }} />
                    {p.error ? <span className="text-xs text-destructive">{p.error}</span> : uploading && p.pct > 0 ? <span className="w-12 text-right text-xs tabular-nums">{p.pct}%</span> : null}
                    <Button size="sm" variant="ghost" aria-label={`Remove ${p.file.name}`} onClick={() => { aborts.current.get(p.key)?.abort(); setPending((l) => l.filter((x) => x.key !== p.key)) }}><X /></Button>
                  </li>
                ))}
              </ul>
              <div className="flex flex-wrap items-center gap-2">
                <Label htmlFor="doc-folder" className="text-sm">Folder</Label>
                <select id="doc-folder" className={selectCls} value={target} disabled={uploading} onChange={(e) => setTarget(e.target.value)}>
                  <option value="">No folder</option>
                  {writableFolders.map((f) => ({ id: f.id, path: paths.get(f.id) ?? f.name })).sort((a, b) => a.path.localeCompare(b.path)).map((f) => <option key={f.id} value={f.id}>{f.path}</option>)}
                </select>
                <Button variant="ghost" size="sm" className="ml-auto" disabled={uploading} onClick={() => input.current?.click()}>Add more</Button>
                <Button disabled={!ready.length} loading={uploading} onClick={() => void startAll()}><Upload /> Save {ready.length || ''} document{ready.length === 1 ? '' : 's'}</Button>
              </div>
            </div>
          )}
        </div>
      )}

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
          <Input className="h-9 w-56 pl-8" placeholder="Search names and notes" aria-label="Search documents" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <select className={selectCls} aria-label="Type" value={type} onChange={(e) => setType(e.target.value as DocType | '')}>
          <option value="">All types</option>
          {DOC_TYPE_LIST.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <select className={selectCls} aria-label="Tax year" value={year} onChange={(e) => setYear(e.target.value)}>
          <option value="">All years</option>
          {years.map((y) => <option key={y} value={y}>{y}</option>)}
        </select>
        <select className={selectCls} aria-label="Folder" value={folder} onChange={(e) => setFolder(e.target.value)}>
          <option value="">All folders</option>
          <option value="none">Not in a folder</option>
          {(folders.data ?? []).map((f) => ({ id: f.id, path: paths.get(f.id) ?? f.name })).sort((a, b) => a.path.localeCompare(b.path)).map((f) => <option key={f.id} value={f.id}>{f.path}</option>)}
        </select>
        <button onClick={() => setDeletedView((v) => !v)} aria-pressed={deletedView}
          className={cn('ml-auto rounded-full border px-3 py-1 text-sm text-muted-foreground hover:text-foreground', deletedView && 'border-foreground bg-foreground text-background hover:text-background')}>
          Recently deleted
        </button>
      </div>

      {lockedFolders.length > 0 && !deletedView && (
        <p className="mb-3 flex items-center gap-1.5 text-xs text-muted-foreground"><Lock className="size-3" />
          Documents in {lockedFolders.length === 1 ? `the locked folder “${paths.get(lockedFolders[0]) ?? 'folder'}”` : `${lockedFolders.length} locked folders`} are hidden. Unlock {lockedFolders.length === 1 ? 'it' : 'them'} in Folders to see them.</p>
      )}

      {docs.error ? <Alert variant="error" title="Couldn’t load documents">{readableError(docs.error)}</Alert>
        : docs.isLoading ? <div className="grid gap-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-12" />)}</div>
        : rows.length === 0 ? (
          <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
            {deletedView ? 'Nothing deleted in the last 30 days.' : (docs.data?.length ?? 0) > 0 ? 'No documents match these filters.' : 'No documents yet.'}
          </div>
        ) : (
          <ul className="divide-y rounded-lg border">
            {rows.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-sm">
                <DocIcon mime={d.mime_type} />
                <button className="min-w-0 flex-1 truncate text-left font-medium hover:underline" title={d.file_name} disabled={deletedView}
                  onClick={() => void openDocument(d.storage_path).catch((e) => toast.error(readableError(e)))}>{d.file_name}</button>
                <Badge variant="secondary">{DOC_TYPES[d.doc_type]}</Badge>
                {d.tax_year && <span className="tabular-nums text-muted-foreground">{d.tax_year}</span>}
                {d.folder_id && <span className="hidden max-w-48 truncate text-muted-foreground md:inline" title={paths.get(d.folder_id)}>{paths.get(d.folder_id)}</span>}
                <span className="hidden text-muted-foreground lg:inline">{uploaderName(d.uploaded_by)} · {deletedView && d.deleted_at ? `deleted ${timeAgo(d.deleted_at)}` : timeAgo(d.created_at)}</span>
                <span className="hidden w-16 text-right text-xs text-muted-foreground sm:inline">{bytes(d.size_bytes)}</span>
                {deletedView ? (
                  <Button size="sm" variant="outline" onClick={() => actions.remove.mutateAsync({ id: d.id, restore: true }).then(() => toast.success(`Restored “${d.file_name}”`)).catch((e) => toast.error(readableError(e)))}><RotateCcw /> Restore</Button>
                ) : (
                  <DropdownMenu>
                    <DropdownMenuTrigger className="rounded p-1 hover:bg-accent" aria-label={`Actions for ${d.file_name}`}><MoreHorizontal className="size-4" /></DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onSelect={() => void openDocument(d.storage_path).catch((e) => toast.error(readableError(e)))}><Eye /> Open</DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => void openDocument(d.storage_path, d.file_name).catch((e) => toast.error(readableError(e)))}><Download /> Download</DropdownMenuItem>
                      {canEdit(d) && <>
                        <DropdownMenuItem onSelect={() => setEditing(d)}><Pencil /> Edit details…</DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem variant="destructive" onSelect={() => void actions.remove.mutateAsync({ id: d.id }).then(() => toast.success(`Deleted “${d.file_name}”. You can restore it for 30 days.`)).catch((e) => toast.error(readableError(e)))}><Trash2 /> Delete</DropdownMenuItem>
                      </>}
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
                {d.notes && <p className="basis-full truncate pl-7 text-xs text-muted-foreground" title={d.notes}>{d.notes}</p>}
              </li>
            ))}
          </ul>
        )}

      {editing && (
        <EditDialog doc={editing} folders={writableFolders.map((f) => ({ id: f.id, path: paths.get(f.id) ?? f.name })).sort((a, b) => a.path.localeCompare(b.path))}
          onClose={() => setEditing(null)}
          onSave={(p) => actions.update.mutateAsync({ id: editing.id, patch: p }).then(() => { toast.success('Saved'); setEditing(null) }).catch((e) => toast.error(readableError(e)))} />
      )}
    </>
  )
}

function EditDialog({ doc, folders, onClose, onSave }: {
  doc: DocumentRow; folders: { id: string; path: string }[]; onClose: () => void
  onSave: (p: { file_name: string; doc_type: DocType; tax_year: number | null; notes: string | null; folder_id: string | null }) => Promise<unknown>
}) {
  const [name, setName] = useState(doc.file_name)
  const [type, setType] = useState<DocType>(doc.doc_type)
  const [year, setYear] = useState(doc.tax_year ? String(doc.tax_year) : '')
  const [notes, setNotes] = useState(doc.notes ?? '')
  const [folder, setFolder] = useState(doc.folder_id ?? '')
  const [busy, setBusy] = useState(false)
  const yearBad = year !== '' && (Number(year) < 1990 || Number(year) > 2100)
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader><DialogTitle>Edit document details</DialogTitle><DialogDescription>The file itself doesn’t change.</DialogDescription></DialogHeader>
        <form className="grid gap-3" onSubmit={async (e) => {
          e.preventDefault(); setBusy(true)
          try { await onSave({ file_name: name.trim(), doc_type: type, tax_year: year ? Number(year) : null, notes: notes.trim() || null, folder_id: folder || null }) } finally { setBusy(false) }
        }}>
          <div className="grid gap-1.5"><Label htmlFor="doc-name">Name</Label><Input id="doc-name" maxLength={255} value={name} onChange={(e) => setName(e.target.value)} /></div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5"><Label htmlFor="doc-type">Type</Label>
              <select id="doc-type" className={selectCls} value={type} onChange={(e) => setType(e.target.value as DocType)}>
                {DOC_TYPE_LIST.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select></div>
            <div className="grid gap-1.5"><Label htmlFor="doc-year">Tax year</Label>
              <Input id="doc-year" inputMode="numeric" value={year} onChange={(e) => setYear(e.target.value.replace(/\D/g, '').slice(0, 4))} /></div>
          </div>
          <div className="grid gap-1.5"><Label htmlFor="doc-folder-edit">Folder</Label>
            <select id="doc-folder-edit" className={selectCls} value={folder} onChange={(e) => setFolder(e.target.value)}>
              <option value="">No folder</option>
              {folders.map((f) => <option key={f.id} value={f.id}>{f.path}</option>)}
            </select></div>
          <div className="grid gap-1.5"><Label htmlFor="doc-notes">Notes</Label>
            <textarea id="doc-notes" maxLength={2000} rows={3} className="rounded-md border bg-transparent px-3 py-2 text-sm" value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
          {yearBad && <p className="text-sm text-destructive">Use a year between 1990 and 2100.</p>}
          <DialogFooter><Button type="submit" loading={busy} disabled={!name.trim() || yearBad}>Save</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
