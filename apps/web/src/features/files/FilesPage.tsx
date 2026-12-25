import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import {
  CheckSquare, ChevronDown, ChevronRight, Copy, Download, ExternalLink, Eye, FileText, Files, Folder as FolderIcon, FolderInput, FolderPlus, KeyRound, Lock, LockOpen,
  MoreHorizontal, Pencil, RotateCcw, RotateCw, Search, Share2, Table2, Trash2, Upload, BarChart3,
} from 'lucide-react'
import { toast } from 'sonner'
import { useHousehold, useRole } from '@/app/household'
import { useAuth } from '@/app/auth'
import { PageHeader } from '@/app/Layout'
import { useMembers } from '@/lib/queries'
import { folderPaths, openStatementPdf, statusVariant, useCreateFolder, useFolders, useRetryStatement, useStatements } from '@/lib/statements'
import { lockedBy, useFolderActions, useGrants, useLockActions, useLocks, useTrash, type Grant, type LockState } from '@/lib/folders'
import { openDocument, useDocumentActions, useDocuments, type DocumentRow, typeName, useTypeLabels } from '@/lib/documents'
import { readableError } from '@/lib/errors'
import { ROLE_LABEL, STATUS_LABEL, type Folder, type Role, type Statement, type StatementStatus } from '@/lib/types'
import { BANKS, type BankId } from '@a-tax/parser'
import { cn, timeAgo } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Alert } from '@/components/ui/alert'
import { Skeleton } from '@/components/ui/skeleton'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { UploadPanel, useStaging } from './UploadPanel'
import { downloadFiles, type DownloadItem } from '@/lib/download'
import { bytes, DocIcon, EditDialog } from './documentParts'

type DialogState =
  | { kind: 'new'; parent: string | null }
  | { kind: 'rename'; folder: Folder }
  | { kind: 'move' | 'copy'; folder: Folder }
  | { kind: 'share'; folder: Folder }
  | { kind: 'delete'; folder: Folder }
  | { kind: 'moveStatement'; statement: Statement }
  | { kind: 'moveMany' }
  | { kind: 'deleteMany'; step: 1 | 2 }
  | { kind: 'download' }
  | { kind: 'lock' | 'unlockLock'; folder: Folder }
  | { kind: 'editDoc'; doc: DocumentRow }
  | null

const ALL = '__all__'
const ROOT = '__root__'
type Kind = 'all' | 'statements' | 'documents'
const STATUS_TABS: { key: string; label: string; match: (s: StatementStatus) => boolean }[] = [
  { key: 'all', label: 'Any status', match: () => true },
  { key: 'progress', label: 'In progress', match: (s) => s === 'uploading' || s === 'uploaded' || s === 'parsing' },
  { key: 'review', label: 'Needs review', match: (s) => s === 'needs_review' },
  { key: 'done', label: 'Done', match: (s) => s === 'done' },
  { key: 'failed', label: 'Failed', match: (s) => s === 'failed' },
]
const STEPS: StatementStatus[] = ['uploaded', 'parsing', 'needs_review', 'done']
const chip = (on: boolean) => cn('rounded-full border px-3 py-1 text-sm text-muted-foreground hover:text-foreground', on && 'border-foreground bg-foreground text-background hover:text-background')

/** Folders, statements, documents and uploading, all in one place. */
export function FilesPage() {
  const { current } = useHousehold()
  const { canUpload, canManage, isOwner } = useRole()
  const { session } = useAuth()
  const hh = current!.household_id
  const folders = useFolders(hh)
  const statements = useStatements(hh)
  const documents = useDocuments(hh)
  const typeLabels = useTypeLabels(hh)
  const grants = useGrants(hh)
  const trash = useTrash(hh)
  const deletedDocs = useDocuments(hh, true)
  const members = useMembers(hh)
  const actions = useFolderActions(hh)
  const docActions = useDocumentActions(hh)
  const create = useCreateFolder(hh)
  const locks = useLocks(hh)
  const lockActions = useLockActions()
  const retry = useRetryStatement()
  const staging = useStaging()
  const [tab, setTab] = useState<'files' | 'trash'>('files')
  const [selected, setSelected] = useState<string>(ALL)
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [dialog, setDialog] = useState<DialogState>(null)
  const [kind, setKind] = useState<Kind>('all')
  const [params] = useSearchParams()
  const [status, setStatus] = useState(() => (STATUS_TABS.some((t) => t.key === params.get('status')) ? params.get('status')! : 'all'))
  const [search, setSearch] = useState('')
  // the page stays open between visits, so follow ?status= when a link sets it (e.g. "Needs review" on the dashboard)
  const linked = params.get('status')
  useEffect(() => { if (linked && STATUS_TABS.some((t) => t.key === linked)) { setStatus(linked); setKind('all'); setSelected(ALL) } }, [linked])
  const [uploadOpen, setUploadOpen] = useState(false)
  const [pickToken, setPickToken] = useState(0)
  // bulk selection: keys are "s:<statement id>" or "d:<document id>"
  const [selecting, setSelecting] = useState(false)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [confirmText, setConfirmText] = useState('')
  const [bulkBusy, setBulkBusy] = useState(false)
  const [dlDone, setDlDone] = useState<number | null>(null)
  const [over, setOver] = useState(false)

  const list = useMemo(() => folders.data ?? [], [folders.data])
  const paths = useMemo(() => folderPaths(list), [list])
  const children = useMemo(() => {
    const m = new Map<string, Folder[]>()
    const ids = new Set(list.map((f) => f.id))
    for (const f of list) { const k = f.parent_id && ids.has(f.parent_id) ? f.parent_id : ROOT; m.set(k, [...(m.get(k) ?? []), f]) }
    return m
  }, [list])
  const folderIds = useMemo(() => new Set(list.map((f) => f.id)), [list])
  // a file whose folder was deleted (or isn't visible to this person) shows under "Not in a folder"
  const inPlace = (folderId: string | null, place: string) => { const f = folderId && folderIds.has(folderId) ? folderId : null; return place === ALL ? true : place === ROOT ? !f : f === place }
  const countIn = (id: string) => (statements.data ?? []).filter((s) => s.folder_id === id).length + (documents.data ?? []).filter((d) => d.folder_id === id).length
  const memberName = (id: string | null) => { const m = members.data?.find((x) => x.id === id); return m?.display_name || m?.profile?.full_name || m?.profile?.email || 'Member' }
  const uploaderName = (uid: string | null) => { if (uid && uid === session?.user.id) return 'You'; const m = members.data?.find((x) => x.user_id === uid); return m?.display_name || m?.profile?.full_name || m?.profile?.email || 'Member' }
  const sharesOf = (id: string) => (grants.data ?? []).filter((g) => g.folder_id === id)
  const sel = list.find((f) => f.id === selected) ?? null
  const placeLabel = selected === ALL ? 'All files' : sel ? paths.get(sel.id) ?? sel.name : 'Not in a folder'
  const run = (p: Promise<unknown>, ok: string) => p.then(() => { toast.success(ok); setDialog(null) }).catch((e) => toast.error(readableError(e)))
  const closedBy = sel ? lockedBy(sel.id, list, locks.data) : null
  const uploadFolder = selected === ALL || selected === ROOT ? null : selected
  // folders a file can be saved or moved into: not behind a password that's still locked
  const openFolders = useMemo(() => list.filter((f) => !lockedBy(f.id, list, locks.data)).map((f) => ({ id: f.id, path: paths.get(f.id) ?? f.name })).sort((a, b) => a.path.localeCompare(b.path)), [list, locks.data, paths])

  // one list: statements and documents in this place, newest first
  const q = search.trim().toLowerCase()
  const shownStatements = kind === 'documents' ? [] : (statements.data ?? []).filter((s) => inPlace(s.folder_id, selected)
    && STATUS_TABS.find((t) => t.key === status)!.match(s.status) && (!q || s.file_name.toLowerCase().includes(q)))
  const shownDocs = kind === 'statements' || status !== 'all' ? [] : (documents.data ?? []).filter((d) => inPlace(d.folder_id, selected)
    && (!q || `${d.file_name} ${d.notes ?? ''} ${typeName(d)} ${d.tax_year ?? ''}`.toLowerCase().includes(q)))
  const items = [
    ...shownStatements.map((s) => ({ kind: 'statement' as const, at: s.created_at, s })),
    ...shownDocs.map((d) => ({ kind: 'document' as const, at: d.created_at, d })),
  ].sort((a, b) => b.at.localeCompare(a.at))
  const canEditStatement = (st: Statement) => canManage || st.uploaded_by === session?.user.id
  const canEditDoc = (d: DocumentRow) => canManage || (canUpload && d.uploaded_by === session?.user.id)
  // everyone can select files to download; moving and deleting only touch the ones this person may change
  const keyOf = (it: (typeof items)[number]) => (it.kind === 'statement' ? `s:${it.s.id}` : `d:${it.d.id}`)
  const selectable = items.filter((it) => (it.kind === 'statement' ? it.s.status !== 'uploading' : it.d.status === 'ready')).map(keyOf)
  const editable = new Set(items.filter((it) => (it.kind === 'statement' ? canEditStatement(it.s) : canEditDoc(it.d))).map(keyOf))
  // only what's still on screen counts, so a filter change never acts on hidden files
  const chosenAll = selectable.filter((k) => picked.has(k))
  const chosen = chosenAll.filter((k) => editable.has(k))
  const downloadItems = (): DownloadItem[] => chosenAll.map((k) => {
    const [kind, id] = k.split(':')
    if (kind === 's') { const st = statements.data!.find((x) => x.id === id)!; return { bucket: 'statements', path: st.storage_path, name: st.file_name, folder: st.folder_id ? paths.get(st.folder_id) : undefined } }
    const d = documents.data!.find((x) => x.id === id)!
    return { bucket: 'documents', path: d.storage_path, name: d.file_name, folder: d.folder_id ? paths.get(d.folder_id) : undefined }
  })
  const download = async (mode: 'zip' | 'separate') => {
    const list = downloadItems()
    setDlDone(0)
    const zipName = `${(sel ? sel.name : selected === ROOT ? 'Not in a folder' : 'A Tax files').replace(/[\\/:*?"<>|]/g, '_')} ${new Date().toISOString().slice(0, 10)}.zip`
    const failed = await downloadFiles(list, mode, zipName, setDlDone)
    setDlDone(null); setDialog(null)
    if (failed.length) toast.error(`${failed.length} file${failed.length === 1 ? '' : 's'} couldn’t be downloaded: ${failed.slice(0, 3).join(', ')}`)
    else toast.success(mode === 'zip' ? `Downloaded ${list.length} files as ${zipName}` : `Downloaded ${list.length} file${list.length === 1 ? '' : 's'}`)
  }
  const toggle = (k: string) => setPicked((p) => { const n = new Set(p); if (n.has(k)) n.delete(k); else n.add(k); return n })
  const stopSelecting = () => { setSelecting(false); setPicked(new Set()) }
  const bulk = async (verb: string, one: (kind: 's' | 'd', id: string) => Promise<unknown>) => {
    setBulkBusy(true)
    let ok = 0; const bad: string[] = []
    for (const k of chosen) {
      const [kind, id] = k.split(':') as ['s' | 'd', string]
      try { await one(kind, id); ok++ } catch (e) { bad.push(readableError(e)) }
    }
    setBulkBusy(false); setDialog(null); setConfirmText('')
    if (ok) toast.success(`${verb} ${ok} file${ok === 1 ? '' : 's'}`)
    if (bad.length) toast.error(`${bad.length} file${bad.length === 1 ? '' : 's'} couldn’t be changed: ${bad[0]}`)
    stopSelecting()
  }
  const moveChosen = (folder: string | null) => bulk('Moved', (kind, id) => {
    if (kind === 's') { const st = statements.data!.find((x) => x.id === id)!; return actions.moveStatement.mutateAsync({ id, owner: st.owner_member_id, folder }) }
    return docActions.update.mutateAsync({ id, patch: { folder_id: folder } })
  })
  const deleteChosen = () => bulk('Moved to the trash:', (kind, id) => (kind === 's' ? actions.deleteStatement.mutateAsync(id) : docActions.remove.mutateAsync({ id })))
  const nChosenStatements = chosen.filter((k) => k.startsWith('s:')).length

  const statusCount = (k: string) => (statements.data ?? []).filter((s) => inPlace(s.folder_id, selected) && STATUS_TABS.find((t) => t.key === k)!.match(s.status)).length

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault(); setOver(false)
    if (!canUpload || tab !== 'files' || closedBy) return
    setUploadOpen(true); void staging.take(e.dataTransfer)
  }

  // a plain render function, not a component: a component defined here would remount on every render
  const renderNode = (f: Folder, depth: number): React.ReactNode => {
    const kids = children.get(f.id) ?? []
    const isOpen = open.has(f.id)
    const shared = sharesOf(f.id).length > 0
    return (
      <div key={f.id}>
        <div className={cn('group flex items-center gap-1 rounded-md pr-1 text-sm hover:bg-accent', selected === f.id && 'bg-accent font-medium')} style={{ paddingLeft: 4 + depth * 16 }}>
          <button className={cn('rounded p-0.5', !kids.length && 'invisible')} aria-label={isOpen ? 'Collapse' : 'Expand'}
            onClick={() => { const n = new Set(open); if (isOpen) n.delete(f.id); else n.add(f.id); setOpen(n) }}>
            {isOpen ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
          </button>
          <button className="flex min-w-0 flex-1 items-center gap-2 py-1.5 text-left" onClick={() => setSelected(f.id)}>
            <FolderIcon className="size-4 shrink-0 text-muted-foreground" />
            <span className="truncate">{f.name}</span>
            {shared && <Share2 className="size-3 shrink-0 text-muted-foreground" aria-label="Shared" />}
            {locks.data?.locks.has(f.id) && (locks.data.open.has(f.id)
              ? <LockOpen className="size-3 shrink-0 text-muted-foreground" aria-label="Locked with a password, open for you now" />
              : <Lock className="size-3 shrink-0 text-amber-600" aria-label="Locked with a password" />)}
            <span className="ml-auto text-xs text-muted-foreground">{countIn(f.id) || ''}</span>
          </button>
          <FolderMenu f={f} onAction={setDialog} locks={locks.data} canManage={canManage}
            onRelock={() => void lockActions.relock.mutateAsync(f.id).then(() => toast.success(`Locked “${f.name}” again`)).catch((e) => toast.error(readableError(e)))} />
        </div>
        {isOpen && kids.map((k) => renderNode(k, depth + 1))}
      </div>
    )
  }
  const placeButton = (key: string, icon: React.ReactNode, label: string, n: number) => (
    <button className={cn('flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent', selected === key && 'bg-accent font-medium')} onClick={() => setSelected(key)}>
      {icon} {label}<span className="ml-auto text-xs text-muted-foreground">{n || ''}</span>
    </button>
  )
  const nTrash = (trash.data?.length ?? 0) + (deletedDocs.data?.length ?? 0)

  return (
    <>
      <PageHeader title="Files" description="Statements, documents and folders in one place. Drop files into any folder: bank statements are read into transactions, everything else is kept as a document."
        actions={<div className="flex flex-wrap gap-2">
          {canUpload && <Button variant="outline" onClick={() => setDialog({ kind: 'new', parent: sel?.id ?? null })}><FolderPlus /> New folder</Button>}
          {canUpload && <Button onClick={() => { setTab('files'); setUploadOpen(true); setPickToken((t) => t + 1) }} disabled={Boolean(closedBy)}><Upload /> Upload</Button>}
        </div>} />
      <nav className="mb-4 flex gap-1" aria-label="Sections">
        <button onClick={() => setTab('files')} aria-pressed={tab === 'files'} className={chip(tab === 'files')}>Files</button>
        <button onClick={() => setTab('trash')} aria-pressed={tab === 'trash'} className={chip(tab === 'trash')}>Trash{nTrash > 0 && <span className="ml-1.5 opacity-70">{nTrash}</span>}</button>
      </nav>

      {tab === 'trash' ? (
        <TrashList hh={hh} onRestore={(b, name) => run(actions.restore.mutateAsync(b), `Restored “${name}”`)}
          docs={deletedDocs.data ?? []} onRestoreDoc={(d) => run(docActions.remove.mutateAsync({ id: d.id, restore: true }), `Restored “${d.file_name}”`)} />
      ) : folders.error ? <Alert variant="error" title="Couldn’t load folders">{readableError(folders.error)}</Alert> : (
        <div className="grid gap-6 md:grid-cols-[260px_minmax(0,1fr)]">
          <aside className="h-fit rounded-lg border p-2" aria-label="Folder tree">
            {placeButton(ALL, <Files className="size-4 text-muted-foreground" />, 'All files', (statements.data?.length ?? 0) + (documents.data?.length ?? 0))}
            {placeButton(ROOT, <FileText className="size-4 text-muted-foreground" />, 'Not in a folder',
              (statements.data ?? []).filter((s) => inPlace(s.folder_id, ROOT)).length + (documents.data ?? []).filter((d) => inPlace(d.folder_id, ROOT)).length)}
            <div className="my-1 border-t" />
            {folders.isLoading ? <div className="grid gap-2 p-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-6" />)}</div>
              : list.length === 0 ? <p className="p-3 text-sm text-muted-foreground">No folders yet. Try one per year, then one per purpose, like “2026 › Taxes › Business”.</p>
              : (children.get(ROOT) ?? []).map((f) => renderNode(f, 0))}
          </aside>

          <section aria-label="Folder contents" className={cn('min-w-0 rounded-lg', over && 'outline-dashed outline-2 outline-offset-4 outline-primary')}
            onDragOver={(e) => { if (canUpload && !closedBy) { e.preventDefault(); setOver(true) } }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false) }} onDrop={onDrop}>
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <h2 className="min-w-0 truncate text-lg font-semibold">{placeLabel}</h2>
              {sel && (
                <div className="ml-auto flex flex-wrap gap-2">
                  <Button variant="outline" size="sm" asChild><Link to="/transactions" state={{ folder: sel.id }}><Table2 /> Transactions</Link></Button>
                  <Button variant="outline" size="sm" onClick={() => setDialog({ kind: 'share', folder: sel })}><Share2 /> Share</Button>
                  {locks.data?.open.has(sel.id) && <Button variant="outline" size="sm" onClick={() => void lockActions.relock.mutateAsync(sel.id).then(() => toast.success('Locked again'))}><Lock /> Lock now</Button>}
                </div>
              )}
            </div>
            {sel && sharesOf(sel.id).length > 0 && (
              <p className="mb-3 text-sm text-muted-foreground">Shared with {sharesOf(sel.id).map((g) => `${g.member_id ? memberName(g.member_id) : `every ${ROLE_LABEL[g.role!].toLowerCase()}`} (${g.access === 'write' ? 'can edit' : 'can view'})`).join(', ')}.</p>
            )}

            {closedBy ? (
              <UnlockPanel folder={list.find((f) => f.id === closedBy)!} inherited={closedBy !== sel?.id} hint={locks.data?.locks.get(closedBy)?.hint ?? null}
                onUnlock={(password) => lockActions.unlock.mutateAsync({ folder: closedBy, password })} />
            ) : (
              <>
                {canUpload && uploadOpen && <UploadPanel hh={hh} defaultFolder={uploadFolder} folders={openFolders} pickToken={pickToken} staging={staging} onClose={() => { setUploadOpen(false); setPickToken(0) }} />}
                <div className="mb-3 flex flex-wrap items-center gap-2">
                  <div className="flex gap-1" role="group" aria-label="Show">
                    {([['all', 'Everything'], ['statements', 'Statements'], ['documents', 'Documents']] as const).map(([k, l]) => (
                      <button key={k} onClick={() => { setKind(k); if (k === 'documents') setStatus('all') }} aria-pressed={kind === k} className={chip(kind === k)}>{l}</button>
                    ))}
                  </div>
                  {kind !== 'documents' && (
                    <select aria-label="Statement status" value={status} onChange={(e) => setStatus(e.target.value)} className="h-8 rounded-md border bg-transparent px-2 text-sm">
                      {STATUS_TABS.map((t) => <option key={t.key} value={t.key}>{t.label}{t.key !== 'all' ? ` (${statusCount(t.key)})` : ''}</option>)}
                    </select>
                  )}
                  {selectable.length > 0 && !selecting && <Button variant="outline" size="sm" className="ml-auto" onClick={() => setSelecting(true)}><CheckSquare /> Select</Button>}
                  <div className={cn('relative', (selectable.length === 0 || selecting) && 'ml-auto')}>
                    <Search className="pointer-events-none absolute left-2.5 top-2 size-4 text-muted-foreground" />
                    <Input className="h-8 w-56 pl-8" placeholder="Search files" aria-label="Search files" value={search} onChange={(e) => setSearch(e.target.value)} />
                  </div>
                </div>
                {statements.error && <Alert variant="error">{readableError(statements.error)}</Alert>}
                {statements.isLoading || documents.isLoading ? <Skeleton className="h-24" /> : items.length === 0 ? (
                  <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
                    {search || status !== 'all' || kind !== 'all' ? 'Nothing matches these filters.' : <>Nothing here yet.{canUpload && <> Drop statements or documents here, or click <button className="underline" onClick={() => setUploadOpen(true)}>Upload</button>.</>}</>}
                  </div>
                ) : (<>
                  {selecting && (
                    <div className="sticky top-0 z-10 mb-2 flex flex-wrap items-center gap-2 rounded-lg border bg-background px-3 py-2 text-sm shadow-sm" role="toolbar" aria-label="Selected files">
                      <label className="flex items-center gap-2">
                        <input type="checkbox" className="size-4" aria-label="Select all shown" checked={chosenAll.length > 0 && chosenAll.length === selectable.length}
                          ref={(el) => { if (el) el.indeterminate = chosenAll.length > 0 && chosenAll.length < selectable.length }}
                          onChange={(e) => setPicked(e.target.checked ? new Set(selectable) : new Set())} />
                        {chosenAll.length ? `${chosenAll.length} selected` : 'Select all'}
                      </label>
                      <div className="ml-auto flex flex-wrap gap-2">
                        <Button size="sm" variant="outline" disabled={!chosenAll.length || dlDone !== null} onClick={() => (chosenAll.length === 1 ? void download('separate') : setDialog({ kind: 'download' }))}><Download /> Download</Button>
                        {canUpload && <>
                          <Button size="sm" variant="outline" disabled={!chosen.length || bulkBusy} onClick={() => setDialog({ kind: 'moveMany' })}><FolderInput /> Move to folder…</Button>
                          <Button size="sm" variant="outline" className="text-destructive" disabled={!chosen.length || bulkBusy} onClick={() => { setConfirmText(''); setDialog({ kind: 'deleteMany', step: 1 }) }}><Trash2 /> Delete…</Button>
                        </>}
                        <Button size="sm" variant="ghost" onClick={stopSelecting}>Done</Button>
                      </div>
                    </div>
                  )}
                  <ul className="divide-y rounded-lg border">
                    {items.map((it) => it.kind === 'statement' ? (
                      <StatementItem key={it.s.id} s={it.s} member={memberName(it.s.owner_member_id)} folder={selected === ALL && it.s.folder_id ? paths.get(it.s.folder_id) : undefined}
                        canEdit={canEditStatement(it.s)} select={selecting && selectable.includes(`s:${it.s.id}`) ? { checked: picked.has(`s:${it.s.id}`), toggle: () => toggle(`s:${it.s.id}`) } : undefined}
                        onRetry={() => retry.mutateAsync(it.s.id).then(() => toast.success(`${it.s.file_name} is back in the queue`)).catch((e) => toast.error(readableError(e)))}
                        onMove={() => setDialog({ kind: 'moveStatement', statement: it.s })}
                        onTrash={() => void run(actions.deleteStatement.mutateAsync(it.s.id), `Moved “${it.s.file_name}” to the trash`)} />
                    ) : (
                      <DocumentItem key={it.d.id} d={it.d} by={uploaderName(it.d.uploaded_by)} folder={selected === ALL && it.d.folder_id ? paths.get(it.d.folder_id) : undefined}
                        canEdit={canEditDoc(it.d)} select={selecting && selectable.includes(`d:${it.d.id}`) ? { checked: picked.has(`d:${it.d.id}`), toggle: () => toggle(`d:${it.d.id}`) } : undefined}
                        onEdit={() => setDialog({ kind: 'editDoc', doc: it.d })}
                        onDelete={() => void run(docActions.remove.mutateAsync({ id: it.d.id }), `Deleted “${it.d.file_name}”. Restore it from the trash for 30 days.`)} />
                    ))}
                  </ul>
                </>)}
              </>
            )}
          </section>
        </div>
      )}

      {/* dialogs */}
      <NameDialog open={dialog?.kind === 'new'} title="New folder" initial="" submit="Create" onClose={() => setDialog(null)}
        description={dialog?.kind === 'new' && dialog.parent ? `Inside ${paths.get(dialog.parent)}` : 'At the top level'}
        onSubmit={(name) => dialog?.kind === 'new' && run(createFolder(dialog.parent, name), `Created “${name}”`)} />
      <NameDialog open={dialog?.kind === 'rename'} title="Rename folder" initial={dialog?.kind === 'rename' ? dialog.folder.name : ''} submit="Rename" onClose={() => setDialog(null)}
        onSubmit={(name) => dialog?.kind === 'rename' && run(actions.rename.mutateAsync({ id: dialog.folder.id, name }), `Renamed to “${name}”`)} />
      <PickFolder open={dialog?.kind === 'move' || dialog?.kind === 'copy' || dialog?.kind === 'moveStatement' || dialog?.kind === 'moveMany'} folders={list} paths={paths}
        exclude={dialog?.kind === 'move' ? dialog.folder.id : undefined}
        title={dialog?.kind === 'move' ? `Move “${dialog.folder.name}”` : dialog?.kind === 'copy' ? `Copy “${dialog.folder.name}”` : dialog?.kind === 'moveStatement' ? `Move “${dialog.statement.file_name}”` : dialog?.kind === 'moveMany' ? `Move ${chosen.length} file${chosen.length === 1 ? '' : 's'}` : ''}
        description={dialog?.kind === 'copy' ? 'Copies the folder, its subfolders and their sharing. Files stay where they are: each file lives in one folder.' : undefined}
        onClose={() => setDialog(null)}
        onPick={(parent) => {
          if (dialog?.kind === 'move') void run(actions.move.mutateAsync({ id: dialog.folder.id, parent }), 'Moved')
          if (dialog?.kind === 'copy') void run(actions.copy.mutateAsync({ id: dialog.folder.id, parent }), 'Copied')
          if (dialog?.kind === 'moveMany') void moveChosen(parent)
          if (dialog?.kind === 'moveStatement') void run(actions.moveStatement.mutateAsync({ id: dialog.statement.id, owner: dialog.statement.owner_member_id, folder: parent }), 'Moved')
        }} />
      <Dialog open={dialog?.kind === 'download'} onOpenChange={(o) => { if (!o && dlDone === null) setDialog(null) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Download {chosenAll.length} files</DialogTitle>
            <DialogDescription>{dlDone === null ? 'Get them as one ZIP file, which keeps their folders, or as separate files.' : `Downloading ${dlDone} of ${chosenAll.length}…`}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" disabled={dlDone !== null} onClick={() => void download('separate')}>Separate files</Button>
            <Button loading={dlDone !== null} onClick={() => void download('zip')}><Download /> One ZIP file</Button>
          </DialogFooter>
          {dlDone === null && <p className="text-xs text-muted-foreground">With separate files, your browser may ask once to allow several downloads.</p>}
        </DialogContent>
      </Dialog>
      <Dialog open={dialog?.kind === 'deleteMany'} onOpenChange={(o) => { if (!o && !bulkBusy) setDialog(null) }}>
        <DialogContent>
          {dialog?.kind === 'deleteMany' && dialog.step === 1 ? (<>
            <DialogHeader>
              <DialogTitle>Delete {chosen.length} file{chosen.length === 1 ? '' : 's'}?</DialogTitle>
              <DialogDescription>
                {nChosenStatements > 0 && <>{nChosenStatements} statement{nChosenStatements === 1 ? '' : 's'} and {nChosenStatements === 1 ? 'its' : 'their'} transactions will leave every report. </>}
                {chosen.length - nChosenStatements > 0 && <>{chosen.length - nChosenStatements} document{chosen.length - nChosenStatements === 1 ? '' : 's'} will be removed. </>}
                Everything goes to the Trash, where it can be restored for 30 days.
                {chosenAll.length > chosen.length && <> {chosenAll.length - chosen.length} selected file{chosenAll.length - chosen.length === 1 ? '' : 's'} you can’t change will be left alone.</>}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setDialog(null)}>Cancel</Button>
              <Button variant="destructive" onClick={() => setDialog({ kind: 'deleteMany', step: 2 })}>Continue</Button>
            </DialogFooter>
          </>) : (<>
            <DialogHeader>
              <DialogTitle>Are you sure?</DialogTitle>
              <DialogDescription>To confirm, type <strong>DELETE</strong> below. This deletes {chosen.length} file{chosen.length === 1 ? '' : 's'}.</DialogDescription>
            </DialogHeader>
            <Input autoFocus aria-label="Type DELETE to confirm" value={confirmText} onChange={(e) => setConfirmText(e.target.value)} placeholder="DELETE" />
            <DialogFooter>
              <Button variant="outline" disabled={bulkBusy} onClick={() => setDialog(null)}>Cancel</Button>
              <Button variant="destructive" loading={bulkBusy} disabled={confirmText.trim().toUpperCase() !== 'DELETE'} onClick={() => void deleteChosen()}>
                Delete {chosen.length} file{chosen.length === 1 ? '' : 's'}
              </Button>
            </DialogFooter>
          </>)}
        </DialogContent>
      </Dialog>
      {dialog?.kind === 'share' && (
        <ShareDialog folder={dialog.folder} grants={sharesOf(dialog.folder.id)} members={(members.data ?? []).filter((m) => m.role === 'member' || m.role === 'viewer')}
          memberName={memberName} actions={actions} onClose={() => setDialog(null)} canManage={canManage} />
      )}
      {dialog?.kind === 'lock' && (
        <LockDialog folder={dialog.folder} onClose={() => setDialog(null)}
          onLock={(password, hint) => run(lockActions.lock.mutateAsync({ folder: dialog.folder.id, password, hint }), `Locked “${dialog.folder.name}”. You stay in for 30 minutes.`)} />
      )}
      {dialog?.kind === 'unlockLock' && (
        <RemoveLockDialog folder={dialog.folder} isOwner={isOwner} onClose={() => setDialog(null)}
          onRemove={(password) => run(lockActions.remove.mutateAsync({ folder: dialog.folder.id, password }), `Removed the password from “${dialog.folder.name}”`)} />
      )}
      {dialog?.kind === 'editDoc' && (
        <EditDialog doc={dialog.doc} labels={typeLabels.data ?? []} folders={openFolders}
          onClose={() => setDialog(null)} onSave={(p) => run(docActions.update.mutateAsync({ id: dialog.doc.id, patch: p }), 'Saved')} />
      )}
      <Dialog open={dialog?.kind === 'delete'} onOpenChange={(o) => !o && setDialog(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Move “{dialog?.kind === 'delete' ? dialog.folder.name : ''}” to the trash?</DialogTitle>
            <DialogDescription>Its subfolders and every statement in them go too, with their transactions. Documents in it move to “Not in a folder”. You can restore everything from the trash for 30 days; after that it’s removed for good.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialog(null)}>Cancel</Button>
            <Button variant="destructive" loading={actions.remove.isPending}
              onClick={() => dialog?.kind === 'delete' && void run(actions.remove.mutateAsync(dialog.folder.id).then(() => setSelected(ALL)), 'Moved to the trash')}>Move to trash</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )

  function createFolder(parent: string | null, name: string) {
    return create.mutateAsync({ name, parent }).then((id) => { if (parent) setOpen((o) => new Set(o).add(parent)); setSelected(id) })
  }
}

interface Selectable { checked: boolean; toggle: () => void }
const SelectBox = ({ select, name }: { select?: Selectable; name: string }) =>
  select ? <input type="checkbox" className="size-4 shrink-0" aria-label={`Select ${name}`} checked={select.checked} onChange={select.toggle} /> : null

function StatementItem({ s, member, folder, canEdit, select, onRetry, onMove, onTrash }: {
  s: Statement; member: string; folder?: string; canEdit: boolean; select?: Selectable; onRetry: () => void; onMove: () => void; onTrash: () => void
}) {
  const step = STEPS.indexOf(s.status)
  const bank = s.bank_hint ? BANKS[s.bank_hint as BankId]?.name : null
  const canOpen = ['needs_review', 'done', 'failed'].includes(s.status)
  return (
    <li className="px-4 py-2.5 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <SelectBox select={select} name={s.file_name} />
        <FileText className="size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          {canOpen ? <Link to={`/statements/${s.id}`} className="block truncate font-medium hover:underline">{s.file_name}</Link> : <p className="truncate font-medium">{s.file_name}</p>}
          <p className="truncate text-xs text-muted-foreground">Statement · {member}{folder ? ` · ${folder}` : ''}{bank ? ` · ${bank}` : ''}{s.last4_hint ? ` ••${s.last4_hint}` : ''} · {timeAgo(s.created_at)}</p>
        </div>
        <Badge variant={statusVariant(s.status)}>{s.status === 'done' && s.reviewed_at ? 'Approved' : STATUS_LABEL[s.status]}</Badge>
        {(s.status === 'needs_review' || s.status === 'done') && <Button asChild variant={s.status === 'needs_review' ? 'outline' : 'ghost'} size="sm"><Link to={`/statements/${s.id}`}>{s.status === 'needs_review' ? 'Review' : `${s.txn_count ?? ''} rows`}</Link></Button>}
        {canEdit && (s.status === 'failed' || s.status === 'needs_review') && <Button variant="ghost" size="sm" onClick={onRetry}><RotateCw /> Retry</Button>}
        <DropdownMenu>
          <DropdownMenuTrigger className="rounded p-1 hover:bg-accent" aria-label={`Actions for ${s.file_name}`}><MoreHorizontal className="size-4" /></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {s.status !== 'uploading' && <>
              <DropdownMenuItem onSelect={() => void openStatementPdf(s.storage_path).catch((e) => toast.error(readableError(e)))}><ExternalLink /> Open PDF</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void downloadFiles([{ bucket: 'statements', path: s.storage_path, name: s.file_name }], 'separate', '', () => {}).then((f) => f.length && toast.error(`Couldn’t download ${s.file_name}`))}><Download /> Download</DropdownMenuItem>
            </>}
            {canEdit && <>
              <DropdownMenuItem onSelect={onMove}><FolderInput /> Move to folder…</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={onTrash}><Trash2 /> Move to trash</DropdownMenuItem>
            </>}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {s.status !== 'failed' && s.status !== 'uploading' && s.status !== 'done' && (
        <ol className="mt-2 flex gap-1 pl-7" aria-label="Progress">
          {STEPS.map((st, i) => <li key={st} title={STATUS_LABEL[st]} className={cn('h-1 flex-1 rounded-full', i <= step ? (s.status === 'needs_review' && i === step ? 'bg-warning' : 'bg-foreground/70') : 'bg-muted')} />)}
        </ol>
      )}
      {s.status_reason && s.status !== 'done' && <p className={cn('mt-1 pl-7 text-xs', s.status === 'failed' ? 'text-destructive' : 'text-muted-foreground')}>{s.status_reason}</p>}
    </li>
  )
}

function DocumentItem({ d, by, folder, canEdit, select, onEdit, onDelete }: { d: DocumentRow; by: string; folder?: string; canEdit: boolean; select?: Selectable; onEdit: () => void; onDelete: () => void }) {
  const open = (download?: string) => void openDocument(d.storage_path, download).catch((e) => toast.error(readableError(e)))
  return (
    <li className="px-4 py-2.5 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <SelectBox select={select} name={d.file_name} />
        <DocIcon mime={d.mime_type} />
        <div className="min-w-0 flex-1">
          <button className="block max-w-full truncate text-left font-medium hover:underline" title={d.file_name} onClick={() => open()}>{d.file_name}</button>
          <p className="truncate text-xs text-muted-foreground">Document · {by}{folder ? ` · ${folder}` : ''} · {bytes(d.size_bytes)} · {timeAgo(d.created_at)}{d.notes ? ` · ${d.notes}` : ''}</p>
        </div>
        <Badge variant="secondary">{typeName(d)}{d.tax_year ? ` · ${d.tax_year}` : ''}</Badge>
        <DropdownMenu>
          <DropdownMenuTrigger className="rounded p-1 hover:bg-accent" aria-label={`Actions for ${d.file_name}`}><MoreHorizontal className="size-4" /></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => open()}><Eye /> Open</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => open(d.file_name)}><Download /> Download</DropdownMenuItem>
            {canEdit && <>
              <DropdownMenuItem onSelect={onEdit}><Pencil /> Edit details or move…</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={onDelete}><Trash2 /> Delete</DropdownMenuItem>
            </>}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </li>
  )
}

function FolderMenu({ f, onAction, locks, canManage, onRelock }: { f: Folder; onAction: (d: DialogState) => void; locks?: LockState; canManage: boolean; onRelock: () => void }) {
  const isLocked = locks?.locks.has(f.id) ?? false
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="rounded p-1 [@media(hover:hover)]:opacity-0 group-hover:opacity-100 focus:opacity-100 hover:bg-background data-[state=open]:opacity-100" aria-label={`Actions for ${f.name}`}>
        <MoreHorizontal className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => onAction({ kind: 'new', parent: f.id })}><FolderPlus /> New subfolder</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onAction({ kind: 'rename', folder: f })}><Pencil /> Rename</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onAction({ kind: 'move', folder: f })}><FolderInput /> Move…</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onAction({ kind: 'copy', folder: f })}><Copy /> Copy…</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onAction({ kind: 'share', folder: f })}><Share2 /> Share…</DropdownMenuItem>
        {canManage && !isLocked && <DropdownMenuItem onSelect={() => onAction({ kind: 'lock', folder: f })}><Lock /> Lock with a password…</DropdownMenuItem>}
        {isLocked && locks?.open.has(f.id) && <DropdownMenuItem onSelect={onRelock}><Lock /> Lock now</DropdownMenuItem>}
        {canManage && isLocked && <DropdownMenuItem onSelect={() => onAction({ kind: 'unlockLock', folder: f })}><LockOpen /> Remove password…</DropdownMenuItem>}
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={() => onAction({ kind: 'delete', folder: f })}><Trash2 /> Move to trash</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function NameDialog({ open, title, description, initial, submit, onClose, onSubmit }: {
  open: boolean; title: string; description?: string; initial: string; submit: string; onClose: () => void; onSubmit: (name: string) => unknown
}) {
  const [name, setName] = useState(initial)
  const [busy, setBusy] = useState(false)
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); else setName(initial) }}>
      <DialogContent onOpenAutoFocus={() => setName(initial)}>
        <DialogHeader><DialogTitle>{title}</DialogTitle>{description && <DialogDescription>{description}</DialogDescription>}</DialogHeader>
        <form className="grid gap-4" onSubmit={async (e) => { e.preventDefault(); setBusy(true); try { await onSubmit(name.trim()) } finally { setBusy(false) } }}>
          <div className="grid gap-1.5"><Label htmlFor="folder-name">Name</Label>
            <Input id="folder-name" autoFocus maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. 2026" /></div>
          {/[/\\]/.test(name) && <p className="text-sm text-destructive">Folder names can’t contain / or \.</p>}
          <DialogFooter><Button type="submit" loading={busy} disabled={!name.trim() || /[/\\]/.test(name)}>{submit}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function PickFolder({ open, title, description, folders, paths, exclude, onClose, onPick }: {
  open: boolean; title: string; description?: string; folders: Folder[]; paths: Map<string, string>; exclude?: string; onClose: () => void; onPick: (parent: string | null) => void
}) {
  const [q, setQ] = useState('')
  const excluded = useMemo(() => {
    if (!exclude) return new Set<string>()
    const out = new Set([exclude]); let grew = true
    while (grew) { grew = false; for (const f of folders) if (f.parent_id && out.has(f.parent_id) && !out.has(f.id)) { out.add(f.id); grew = true } }
    return out
  }, [exclude, folders])
  const options = folders.filter((f) => !excluded.has(f.id)).map((f) => ({ id: f.id, path: paths.get(f.id) ?? f.name }))
    .filter((o) => o.path.toLowerCase().includes(q.toLowerCase())).sort((a, b) => a.path.localeCompare(b.path))
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{description ?? 'Choose where it should go.'}</DialogDescription></DialogHeader>
        <Input placeholder="Find a folder" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find a folder" />
        <div className="max-h-72 overflow-auto rounded-md border">
          <button className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-accent" onClick={() => onPick(null)}><FileText className="size-4" /> Top level / no folder</button>
          {options.map((o) => <button key={o.id} className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-accent" onClick={() => onPick(o.id)}><FolderIcon className="size-4 text-muted-foreground" /> {o.path}</button>)}
        </div>
      </DialogContent>
    </Dialog>
  )
}

function ShareDialog({ folder, grants, members, memberName, actions, onClose, canManage }: {
  folder: Folder; grants: Grant[]; members: { id: string; role: Role }[]; memberName: (id: string) => string
  actions: ReturnType<typeof useFolderActions>; onClose: () => void; canManage: boolean
}) {
  const [who, setWho] = useState('role:viewer')
  const [access, setAccess] = useState<'read' | 'write'>('read')
  const isViewer = who === 'role:viewer' || members.find((m) => `member:${m.id}` === who)?.role === 'viewer'
  const add = () => {
    const [kind, id] = who.split(':')
    return actions.share.mutateAsync({ folder: folder.id, member: kind === 'member' ? id : null, role: kind === 'role' ? (id as Role) : null, access: isViewer ? 'read' : access })
      .then(() => toast.success('Shared')).catch((e) => toast.error(readableError(e)))
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Share “{folder.name}”</DialogTitle>
          <DialogDescription>Owners and admins see every folder. Sharing gives members and viewers access to this folder and everything inside it. Viewers can only view and export.</DialogDescription>
        </DialogHeader>
        <ul className="divide-y rounded-md border text-sm">
          {grants.length === 0 && <li className="px-3 py-2 text-muted-foreground">Not shared yet.</li>}
          {grants.map((g) => (
            <li key={g.id} className="flex items-center gap-2 px-3 py-2">
              <span className="flex-1">{g.member_id ? memberName(g.member_id) : `Every ${ROLE_LABEL[g.role!].toLowerCase()}`}</span>
              <span className="text-muted-foreground">{g.access === 'write' ? 'Can edit' : 'Can view'}</span>
              <Button size="sm" variant="ghost" onClick={() => actions.unshare.mutateAsync(g.id).then(() => toast.success('Access removed')).catch((e) => toast.error(readableError(e)))}>Remove</Button>
            </li>
          ))}
        </ul>
        <div className="grid gap-3 sm:grid-cols-[1fr_auto_auto]">
          <select value={who} onChange={(e) => setWho(e.target.value)} aria-label="Share with" className="h-9 rounded-md border bg-transparent px-2 text-sm">
            <option value="role:viewer">Every viewer / accountant</option>
            <option value="role:member">Every member</option>
            {members.map((m) => <option key={m.id} value={`member:${m.id}`}>{memberName(m.id)} ({ROLE_LABEL[m.role]})</option>)}
          </select>
          <select value={isViewer ? 'read' : access} disabled={isViewer} onChange={(e) => setAccess(e.target.value as 'read' | 'write')} aria-label="Access" className="h-9 rounded-md border bg-transparent px-2 text-sm">
            <option value="read">Can view</option><option value="write">Can edit</option>
          </select>
          <Button onClick={() => void add()} loading={actions.share.isPending}>Share</Button>
        </div>
        {!canManage && <p className="text-xs text-muted-foreground">You can share folders you can edit.</p>}
      </DialogContent>
    </Dialog>
  )
}

function TrashList({ hh, onRestore, docs, onRestoreDoc }: { hh: string; onRestore: (batch: string, name: string) => unknown; docs: DocumentRow[]; onRestoreDoc: (d: DocumentRow) => unknown }) {
  const trash = useTrash(hh)
  if (trash.error) return <Alert variant="error" title="Couldn’t load the trash">{readableError(trash.error)}</Alert>
  if (trash.isLoading) return <Skeleton className="h-24" />
  if (!trash.data?.length && !docs.length) return <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">The trash is empty. Deleted folders, statements and documents stay here for 30 days.</div>
  return (
    <ul className="divide-y rounded-lg border">
      {docs.map((d) => {
        const days = Math.max(0, 30 - Math.floor((Date.now() - new Date(d.deleted_at!).getTime()) / 86_400_000))
        return (
          <li key={d.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
            <DocIcon mime={d.mime_type} />
            <span className="font-medium">{d.file_name}</span>
            <span className="text-muted-foreground">Document · deleted {timeAgo(d.deleted_at!)}</span>
            <span className={cn('text-muted-foreground', days <= 3 && 'text-destructive')}>Removed for good in {days} day{days === 1 ? '' : 's'}</span>
            <Button size="sm" variant="outline" className="ml-auto" onClick={() => onRestoreDoc(d)}><RotateCcw /> Restore</Button>
          </li>
        )
      })}
      {(trash.data ?? []).map((t) => {
        const days = Math.max(0, Math.ceil((new Date(t.purge_at).getTime() - Date.now()) / 86_400_000))
        return (
          <li key={t.batch} className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
            {t.kind === 'folder' ? <FolderIcon className="size-4 text-muted-foreground" /> : t.kind === 'report' ? <BarChart3 className="size-4 text-muted-foreground" /> : <FileText className="size-4 text-muted-foreground" />}
            <span className="font-medium">{t.name}</span>
            {t.kind === 'folder' && <span className="text-muted-foreground">{t.items} statement{t.items === 1 ? '' : 's'}</span>}
            <span className="text-muted-foreground">Deleted {timeAgo(t.deleted_at)}{t.deleted_by ? ` by ${t.deleted_by}` : ''}</span>
            <span className={cn('text-muted-foreground', days <= 3 && 'text-destructive')}>Removed for good in {days} day{days === 1 ? '' : 's'}</span>
            <Button size="sm" variant="outline" className="ml-auto" onClick={() => onRestore(t.batch, t.name)}><RotateCcw /> Restore</Button>
          </li>
        )
      })}
    </ul>
  )
}

function UnlockPanel({ folder, inherited, hint, onUnlock }: { folder: Folder; inherited: boolean; hint: string | null; onUnlock: (password: string) => Promise<boolean> }) {
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return (
    <form className="mx-auto grid max-w-sm gap-3 rounded-lg border p-6 text-center" onSubmit={async (e) => {
      e.preventDefault(); setBusy(true); setError('')
      try { if (!(await onUnlock(password))) setError('That password isn’t right.'); else setPassword('') }
      catch (err) { setError(readableError(err)) } finally { setBusy(false) }
    }}>
      <Lock className="mx-auto size-8 text-amber-600" />
      <h3 className="font-semibold">{inherited ? `Inside “${folder.name}”, which is locked` : `“${folder.name}” is locked`}</h3>
      <p className="text-sm text-muted-foreground">Enter the folder password to see what’s inside. It stays open for you for 30 minutes.</p>
      {hint && <p className="text-sm text-muted-foreground">Hint: {hint}</p>}
      <Input type="password" autoComplete="off" aria-label="Folder password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />
      {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
      <Button type="submit" loading={busy} disabled={!password}><KeyRound /> Unlock</Button>
    </form>
  )
}

function LockDialog({ folder, onClose, onLock }: { folder: Folder; onClose: () => void; onLock: (password: string, hint: string) => unknown }) {
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [hint, setHint] = useState('')
  const [busy, setBusy] = useState(false)
  const short = password.length > 0 && password.length < 6
  const mismatch = confirm.length > 0 && confirm !== password
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Lock “{folder.name}” with a password</DialogTitle>
          <DialogDescription>Its statements, transactions and documents, and those of its subfolders, stay hidden from everyone (owners too) until they enter the password. Each unlock lasts 30 minutes. Locked folders are never included in reports shared with other households.</DialogDescription>
        </DialogHeader>
        <form className="grid gap-3" onSubmit={async (e) => { e.preventDefault(); setBusy(true); try { await onLock(password, hint.trim()) } finally { setBusy(false) } }}>
          <div className="grid gap-1.5"><Label htmlFor="lock-pw">Password (at least 6 characters)</Label>
            <Input id="lock-pw" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus /></div>
          <div className="grid gap-1.5"><Label htmlFor="lock-pw2">Type it again</Label>
            <Input id="lock-pw2" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} /></div>
          <div className="grid gap-1.5"><Label htmlFor="lock-hint">Hint (optional, everyone in the household can see it)</Label>
            <Input id="lock-hint" maxLength={100} value={hint} onChange={(e) => setHint(e.target.value)} /></div>
          {short && <p className="text-sm text-destructive">Use at least 6 characters.</p>}
          {mismatch && <p className="text-sm text-destructive">The two passwords don’t match.</p>}
          <p className="text-xs text-muted-foreground">Share the password with the people who need it. If it’s forgotten, the household owner can remove it after confirming with their authenticator app.</p>
          <DialogFooter><Button type="submit" loading={busy} disabled={password.length < 6 || confirm !== password}><Lock /> Lock folder</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function RemoveLockDialog({ folder, isOwner, onClose, onRemove }: { folder: Folder; isOwner: boolean; onClose: () => void; onRemove: (password: string | null) => unknown }) {
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const go = async (pw: string | null) => { setBusy(true); try { await onRemove(pw) } finally { setBusy(false) } }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Remove the password from “{folder.name}”?</DialogTitle>
          <DialogDescription>Everyone who can open this folder will see its contents again without a password.</DialogDescription>
        </DialogHeader>
        <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); void go(password) }}>
          <div className="grid gap-1.5"><Label htmlFor="rm-pw">Current password</Label>
            <Input id="rm-pw" type="password" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus /></div>
          <DialogFooter className="gap-2">
            {isOwner && <Button type="button" variant="ghost" disabled={busy} onClick={() => void go(null)}>Forgot it (owner)</Button>}
            <Button type="submit" variant="destructive" loading={busy} disabled={!password}>Remove password</Button>
          </DialogFooter>
          {isOwner && <p className="text-xs text-muted-foreground">“Forgot it” works when you signed in with your authenticator app code.</p>}
        </form>
      </DialogContent>
    </Dialog>
  )
}
