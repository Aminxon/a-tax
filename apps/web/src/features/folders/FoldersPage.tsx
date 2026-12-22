import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { ChevronDown, ChevronRight, Copy, Lock, LockOpen, KeyRound, Folder as FolderIcon, FolderInput, FolderPlus, MoreHorizontal, Pencil, RotateCcw, Share2, Trash2, FileText, Table2, BarChart3 } from 'lucide-react'
import { toast } from 'sonner'
import { useHousehold, useRole } from '@/app/household'
import { PageHeader } from '@/app/Layout'
import { useMembers } from '@/lib/queries'
import { folderPaths, openStatementPdf, useCreateFolder, useFolders, useStatements } from '@/lib/statements'
import { lockedBy, useFolderActions, useGrants, useLockActions, useLocks, useTrash, type Grant, type LockState } from '@/lib/folders'
import { readableError } from '@/lib/errors'
import { ROLE_LABEL, STATUS_LABEL, type Folder, type Role, type Statement } from '@/lib/types'
import { cn, timeAgo } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Alert } from '@/components/ui/alert'
import { Skeleton } from '@/components/ui/skeleton'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { statusVariant } from '@/features/statements/StatementsPage'

type DialogState =
  | { kind: 'new'; parent: string | null }
  | { kind: 'rename'; folder: Folder }
  | { kind: 'move' | 'copy'; folder: Folder }
  | { kind: 'share'; folder: Folder }
  | { kind: 'delete'; folder: Folder }
  | { kind: 'moveStatement'; statement: Statement }
  | { kind: 'lock' | 'unlockLock'; folder: Folder }
  | null

const ROOT = '__root__'

export function FoldersPage() {
  const { current } = useHousehold()
  const { canUpload, canManage, isOwner } = useRole()
  const hh = current!.household_id
  const folders = useFolders(hh)
  const statements = useStatements(hh)
  const grants = useGrants(hh)
  const trash = useTrash(hh)
  const members = useMembers(hh)
  const actions = useFolderActions(hh)
  const create = useCreateFolder(hh)
  const locks = useLocks(hh)
  const lockActions = useLockActions()
  const [tab, setTab] = useState<'folders' | 'trash'>('folders')
  const [selected, setSelected] = useState<string>(ROOT)
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [dialog, setDialog] = useState<DialogState>(null)

  const list = useMemo(() => folders.data ?? [], [folders.data])
  const paths = useMemo(() => folderPaths(list), [list])
  const children = useMemo(() => {
    const m = new Map<string, Folder[]>()
    const ids = new Set(list.map((f) => f.id))
    for (const f of list) { const k = f.parent_id && ids.has(f.parent_id) ? f.parent_id : ROOT; m.set(k, [...(m.get(k) ?? []), f]) }
    return m
  }, [list])
  const inFolder = (id: string) => (statements.data ?? []).filter((s) => (id === ROOT ? !s.folder_id : s.folder_id === id))
  const countIn = (id: string) => (statements.data ?? []).filter((s) => s.folder_id === id).length
  const memberName = (id: string | null) => { const m = members.data?.find((x) => x.id === id); return m?.display_name || m?.profile?.full_name || m?.profile?.email || 'Member' }
  const sharesOf = (id: string) => (grants.data ?? []).filter((g) => g.folder_id === id)
  const sel = list.find((f) => f.id === selected) ?? null
  const run = (p: Promise<unknown>, ok: string) => p.then(() => { toast.success(ok); setDialog(null) }).catch((e) => toast.error(readableError(e)))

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

  const shown = inFolder(selected)
  const closedBy = sel ? lockedBy(sel.id, list, locks.data) : null
  return (
    <>
      <PageHeader title="Folders" description="Organize statements into folders and choose who can open each one. Subfolders inherit sharing."
        actions={canUpload && <Button onClick={() => setDialog({ kind: 'new', parent: sel?.id ?? null })}><FolderPlus /> New folder</Button>} />
      <nav className="mb-4 flex gap-1" aria-label="Sections">
        {(['folders', 'trash'] as const).map((t) => (
          <button key={t} onClick={() => setTab(t)} aria-pressed={tab === t}
            className={cn('rounded-full border px-3 py-1 text-sm text-muted-foreground hover:text-foreground', tab === t && 'border-foreground bg-foreground text-background hover:text-background')}>
            {t === 'folders' ? 'Folders' : 'Trash'}{t === 'trash' && (trash.data?.length ?? 0) > 0 && <span className="ml-1.5 opacity-70">{trash.data!.length}</span>}
          </button>
        ))}
      </nav>

      {tab === 'trash' ? (
        <TrashList hh={hh} onRestore={(b, name) => run(actions.restore.mutateAsync(b), `Restored “${name}”`)} />
      ) : folders.error ? <Alert variant="error" title="Couldn’t load folders">{readableError(folders.error)}</Alert> : (
        <div className="grid gap-6 md:grid-cols-[280px_1fr]">
          <aside className="rounded-lg border p-2" aria-label="Folder tree">
            <button className={cn('flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent', selected === ROOT && 'bg-accent font-medium')} onClick={() => setSelected(ROOT)}>
              <FileText className="size-4 text-muted-foreground" /> Not in a folder
              <span className="ml-auto text-xs text-muted-foreground">{inFolder(ROOT).length || ''}</span>
            </button>
            {folders.isLoading ? <div className="grid gap-2 p-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-6" />)}</div>
              : list.length === 0 ? <p className="p-3 text-sm text-muted-foreground">No folders yet. Try one per year, then one per purpose, like “2026 › Taxes › Business”.</p>
              : (children.get(ROOT) ?? []).map((f) => renderNode(f, 0))}
          </aside>

          <section aria-label="Folder contents">
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-semibold">{sel ? paths.get(sel.id) : 'Not in a folder'}</h2>
              {sel && (
                <div className="ml-auto flex gap-2">
                  <Button variant="outline" size="sm" asChild><Link to={`/transactions`} state={{ folder: sel.id }}><Table2 /> Transactions</Link></Button>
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
            ) : statements.isLoading ? <Skeleton className="h-24" /> : shown.length === 0 ? (
              <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
                No statements here. {canUpload && <>Choose this folder when you <Link to="/upload" className="underline">upload</Link>, or move statements in from another folder.</>}
              </div>
            ) : (
              <ul className="divide-y rounded-lg border">
                {shown.map((s) => (
                  <li key={s.id} className="flex flex-wrap items-center gap-3 px-4 py-2.5 text-sm">
                    <FileText className="size-4 text-muted-foreground" />
                    <Link to={`/statements/${s.id}`} className="min-w-0 flex-1 truncate font-medium hover:underline">{s.file_name}</Link>
                    <span className="text-muted-foreground">{memberName(s.owner_member_id)}</span>
                    <Badge variant={statusVariant(s.status)}>{STATUS_LABEL[s.status]}</Badge>
                    <DropdownMenu>
                      <DropdownMenuTrigger className="rounded p-1 hover:bg-accent" aria-label={`Actions for ${s.file_name}`}><MoreHorizontal className="size-4" /></DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onSelect={() => void openStatementPdf(s.storage_path).catch((e) => toast.error(readableError(e)))}><FileText /> Open PDF</DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => setDialog({ kind: 'moveStatement', statement: s })}><FolderInput /> Move to folder…</DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem variant="destructive" onSelect={() => void run(actions.deleteStatement.mutateAsync(s.id), `Moved “${s.file_name}” to the trash`)}><Trash2 /> Move to trash</DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </li>
                ))}
              </ul>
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
      <PickFolder open={dialog?.kind === 'move' || dialog?.kind === 'copy' || dialog?.kind === 'moveStatement'} folders={list} paths={paths}
        exclude={dialog?.kind === 'move' ? dialog.folder.id : undefined}
        title={dialog?.kind === 'move' ? `Move “${dialog.folder.name}”` : dialog?.kind === 'copy' ? `Copy “${dialog.folder.name}”` : dialog?.kind === 'moveStatement' ? `Move “${dialog.statement.file_name}”` : ''}
        description={dialog?.kind === 'copy' ? 'Copies the folder, its subfolders and their sharing. Statements stay where they are: each PDF lives in one folder.' : undefined}
        onClose={() => setDialog(null)}
        onPick={(parent) => {
          if (dialog?.kind === 'move') void run(actions.move.mutateAsync({ id: dialog.folder.id, parent }), 'Moved')
          if (dialog?.kind === 'copy') void run(actions.copy.mutateAsync({ id: dialog.folder.id, parent }), 'Copied')
          if (dialog?.kind === 'moveStatement') void run(actions.moveStatement.mutateAsync({ id: dialog.statement.id, owner: dialog.statement.owner_member_id, folder: parent }), 'Moved')
        }} />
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
      <Dialog open={dialog?.kind === 'delete'} onOpenChange={(o) => !o && setDialog(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Move “{dialog?.kind === 'delete' ? dialog.folder.name : ''}” to the trash?</DialogTitle>
            <DialogDescription>Its subfolders and every statement in them go too, with their transactions. You can restore them from the trash for 30 days; after that they’re removed for good.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialog(null)}>Cancel</Button>
            <Button variant="destructive" loading={actions.remove.isPending}
              onClick={() => dialog?.kind === 'delete' && void run(actions.remove.mutateAsync(dialog.folder.id).then(() => setSelected(ROOT)), 'Moved to the trash')}>Move to trash</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )

  function createFolder(parent: string | null, name: string) {
    return create.mutateAsync({ name, parent }).then((id) => { if (parent) setOpen((o) => new Set(o).add(parent)); setSelected(id) })
  }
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

function TrashList({ hh, onRestore }: { hh: string; onRestore: (batch: string, name: string) => unknown }) {
  const trash = useTrash(hh)
  if (trash.error) return <Alert variant="error" title="Couldn’t load the trash">{readableError(trash.error)}</Alert>
  if (trash.isLoading) return <Skeleton className="h-24" />
  if (!trash.data?.length) return <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">The trash is empty. Deleted folders and statements stay here for 30 days.</div>
  return (
    <ul className="divide-y rounded-lg border">
      {trash.data.map((t) => {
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
