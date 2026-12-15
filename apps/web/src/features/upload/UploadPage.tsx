import { useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { UploadCloud, FolderOpen, FileUp, RotateCw, X, CheckCircle2, AlertCircle, Copy, Loader2, FolderPlus, Sparkles } from 'lucide-react'
import { toast } from 'sonner'
import { useAuth } from '@/app/auth'
import { useHousehold, useRole } from '@/app/household'
import { useMembers } from '@/lib/queries'
import { folderPaths, useCreateFolder, useFolders } from '@/lib/statements'
import { collect } from '@/lib/upload/collect'
import { readableError } from '@/lib/errors'
import { STATUS_LABEL } from '@/lib/types'
import { cn } from '@/lib/utils'
import { PageHeader } from '@/app/Layout'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { Alert } from '@/components/ui/alert'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useUploads, type Row } from './UploadManager'

const NO_FOLDER = '__none'
const fmtSize = (b: number) => (b < 1048576 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1048576).toFixed(1)} MB`)

export function UploadPage() {
  const { current } = useHousehold()
  const { canManage, canUpload } = useRole()
  const { session } = useAuth()
  const hh = current!.household_id
  const members = useMembers(hh)
  const folders = useFolders(hh)
  const createFolder = useCreateFolder(hh)
  const { rows, add, retry, cancel, clearFinished, active } = useUploads()
  const me = members.data?.find((m) => m.user_id === session?.user.id)
  const [memberId, setMemberId] = useState<string>('')
  const [folderId, setFolderId] = useState<string>(NO_FOLDER)
  const [over, setOver] = useState(false)
  const [skipped, setSkipped] = useState<{ name: string; reason: string }[]>([])
  const [newFolder, setNewFolder] = useState<string | null>(null)
  const [reading, setReading] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const dirInput = useRef<HTMLInputElement>(null)
  const paths = useMemo(() => folderPaths(folders.data ?? []), [folders.data])
  const sortedFolders = useMemo(() => [...(folders.data ?? [])].sort((a, b) => paths.get(a.id)!.localeCompare(paths.get(b.id)!)), [folders.data, paths])
  const memberName = (id: string) => { const m = members.data?.find((x) => x.id === id); return m?.profile?.full_name || m?.profile?.email || '…' }
  const owner = memberId || me?.id || ''

  if (!canUpload) {
    return <><PageHeader title="Upload" /><Alert>Viewers and accountants can’t upload statements. Ask an admin if you need to.</Alert></>
  }

  async function take(source: DataTransfer | FileList) {
    if (!owner) return
    setReading(true)
    try {
      const { picked, skipped } = await collect(source)
      setSkipped((s) => [...skipped, ...s])
      if (!picked.length && !skipped.length) toast.error('No files found in what you dropped')
      if (picked.length) add(picked, { householdId: hh, memberId: owner, folderId: folderId === NO_FOLDER ? null : folderId, canAssignOthers: canManage })
    } catch (e) { toast.error(readableError(e)) }
    finally { setReading(false) }
  }

  const counts = rows.reduce((acc, r) => ({ ...acc, [r.status]: (acc[r.status] ?? 0) + 1 }), {} as Record<string, number>)
  const failed = rows.filter((r) => r.status === 'failed' || r.status === 'cancelled')

  return (
    <>
      <PageHeader title="Upload statements" description="PDFs go straight to your private storage. Nothing is shared outside your household." />

      <div className="mb-4 grid gap-3 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <label className="text-xs font-medium text-muted-foreground" htmlFor="dest-member">Whose statements</label>
          <Select value={owner} onValueChange={setMemberId} disabled={!canManage}>
            <SelectTrigger id="dest-member"><SelectValue placeholder="Loading…" /></SelectTrigger>
            <SelectContent>{members.data?.filter((m) => m.role !== 'viewer').map((m) => <SelectItem key={m.id} value={m.id}>{m.profile?.full_name || m.profile?.email}{m.id === me?.id ? ' (you)' : ''}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <div className="grid gap-1.5">
          <label className="text-xs font-medium text-muted-foreground" htmlFor="dest-folder">Folder</label>
          <div className="flex gap-2">
            <Select value={folderId} onValueChange={setFolderId}>
              <SelectTrigger id="dest-folder"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_FOLDER}>No folder</SelectItem>
                {sortedFolders.map((f) => <SelectItem key={f.id} value={f.id}>{paths.get(f.id)}</SelectItem>)}
              </SelectContent>
            </Select>
            <Button variant="outline" size="icon" aria-label="New folder" onClick={() => setNewFolder('')}><FolderPlus /></Button>
          </div>
        </div>
      </div>

      <div
        onDragOver={(e) => { e.preventDefault(); setOver(true) }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); void take(e.dataTransfer) }}
        className={cn('flex flex-col items-center justify-center rounded-xl border border-dashed px-6 py-12 text-center transition-colors', over ? 'border-foreground bg-accent/60' : 'hover:bg-accent/30')}
      >
        {reading ? <Loader2 className="size-8 animate-spin text-muted-foreground" /> : <UploadCloud className="size-8 text-muted-foreground" />}
        <p className="mt-4 font-medium">{reading ? 'Reading files…' : 'Drop PDFs, folders or ZIP files here'}</p>
        <p className="mt-1 text-sm text-muted-foreground">Up to 50 MB per PDF. Duplicates are skipped automatically.</p>
        <div className="mt-5 flex flex-wrap justify-center gap-2">
          <Button variant="outline" onClick={() => fileInput.current?.click()}><FileUp /> Choose files</Button>
          <Button variant="outline" onClick={() => dirInput.current?.click()}><FolderOpen /> Choose a folder</Button>
        </div>
        <input ref={fileInput} type="file" multiple hidden accept="application/pdf,.pdf,.zip,application/zip" onChange={(e) => { if (e.target.files) void take(e.target.files); e.target.value = '' }} />
        <input ref={dirInput} type="file" multiple hidden {...{ webkitdirectory: '', directory: '' }} onChange={(e) => { if (e.target.files) void take(e.target.files); e.target.value = '' }} />
      </div>

      {skipped.length > 0 && (
        <Alert className="mt-4" title={`${skipped.length} item${skipped.length > 1 ? 's' : ''} skipped`}>
          <ul className="mt-1 max-h-32 overflow-y-auto">{skipped.slice(0, 50).map((s, i) => <li key={i}><span className="text-foreground">{s.name}</span>: {s.reason}</li>)}</ul>
          <button className="mt-1 underline underline-offset-4" onClick={() => setSkipped([])}>Dismiss</button>
        </Alert>
      )}

      {rows.length > 0 && (
        <section className="mt-8">
          <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
            <span className="font-medium">{rows.length} file{rows.length > 1 ? 's' : ''}</span>
            {active > 0 && <span className="text-muted-foreground">{active} in progress</span>}
            {counts.queued > 0 && <span className="text-success">{counts.queued} uploaded</span>}
            {counts.duplicate > 0 && <span className="text-muted-foreground">{counts.duplicate} duplicate{counts.duplicate > 1 ? 's' : ''} skipped</span>}
            {failed.length > 0 && <span className="text-destructive">{failed.length} failed</span>}
            <span className="flex-1" />
            {failed.length > 0 && <Button size="sm" variant="outline" onClick={() => retry(failed.map((r) => r.id))}><RotateCw /> Retry failed</Button>}
            {active === 0 && <Button size="sm" variant="ghost" onClick={clearFinished}>Clear finished</Button>}
            {counts.queued > 0 && <Button size="sm" asChild><Link to="/statements">View processing</Link></Button>}
          </div>
          <ul className="divide-y rounded-lg border">
            {rows.map((r) => <UploadRow key={r.id} row={r} memberName={memberName(r.memberId)} folder={r.folderId ? paths.get(r.folderId) : undefined} onRetry={() => retry([r.id])} onCancel={() => cancel(r.id)} />)}
          </ul>
        </section>
      )}

      <Dialog open={newFolder !== null} onOpenChange={(o) => !o && setNewFolder(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>New folder</DialogTitle></DialogHeader>
          <form className="grid gap-4" onSubmit={async (e) => {
            e.preventDefault()
            try {
              const id = await createFolder.mutateAsync({ name: newFolder!.trim(), parent: folderId === NO_FOLDER ? null : folderId })
              setFolderId(id); setNewFolder(null); toast.success('Folder created')
            } catch (err) { toast.error(readableError(err)) }
          }}>
            <Input autoFocus required maxLength={80} placeholder="e.g. 2026" value={newFolder ?? ''} onChange={(e) => setNewFolder(e.target.value)} aria-label="Folder name" />
            {folderId !== NO_FOLDER && <p className="text-xs text-muted-foreground">Inside {paths.get(folderId)}</p>}
            <DialogFooter><Button type="submit" loading={createFolder.isPending}>Create</Button></DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}

function UploadRow({ row: r, memberName, folder, onRetry, onCancel }: { row: Row; memberName: string; folder?: string; onRetry: () => void; onCancel: () => void }) {
  const busy = ['checking', 'waiting', 'uploading', 'finishing'].includes(r.status)
  const label = { checking: 'Checking', waiting: 'Waiting', uploading: `${r.progress}%`, finishing: 'Finishing', queued: 'Uploaded', duplicate: 'Skipped', failed: 'Failed', cancelled: 'Cancelled' }[r.status]
  return (
    <li className="px-4 py-3">
      <div className="flex items-center gap-3">
        {r.status === 'queued' ? <CheckCircle2 className="size-4 shrink-0 text-success" />
          : r.status === 'failed' ? <AlertCircle className="size-4 shrink-0 text-destructive" />
          : r.status === 'duplicate' ? <Copy className="size-4 shrink-0 text-muted-foreground" />
          : busy ? <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" /> : <X className="size-4 shrink-0 text-muted-foreground" />}
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium" title={r.path}>{r.path}</p>
          <p className="truncate text-xs text-muted-foreground">
            {fmtSize(r.size)} · {memberName}{folder ? ` · ${folder}` : ''}
            {r.detection?.bankName && <> · {r.detection.bankName}{r.detection.last4 ? ` ••${r.detection.last4}` : ''}</>}
            {r.suggested && <span className="ml-1 inline-flex items-center gap-0.5 text-brand"><Sparkles className="size-3" />matched to an earlier upload</span>}
          </p>
        </div>
        <Badge variant={r.status === 'queued' ? 'success' : r.status === 'failed' ? 'destructive' : r.status === 'duplicate' ? 'secondary' : 'outline'}>{label}</Badge>
        {busy && <Button variant="ghost" size="icon" className="size-7" aria-label={`Cancel ${r.name}`} onClick={onCancel}><X /></Button>}
        {(r.status === 'failed' || r.status === 'cancelled') && <Button variant="ghost" size="icon" className="size-7" aria-label={`Retry ${r.name}`} onClick={onRetry}><RotateCw /></Button>}
      </div>
      {r.status === 'uploading' && <div className="mt-2 h-1 overflow-hidden rounded-full bg-muted"><div className="h-full bg-foreground transition-[width]" style={{ width: `${r.progress}%` }} /></div>}
      {r.reason && <p className={cn('mt-1 pl-7 text-xs', r.status === 'failed' ? 'text-destructive' : 'text-muted-foreground')}>{r.reason}{r.existingStatus && ` (${STATUS_LABEL[r.existingStatus].toLowerCase()})`}</p>}
    </li>
  )
}
