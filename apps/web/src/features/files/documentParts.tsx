import { useState } from 'react'
import { FileArchive, FileImage, FileSpreadsheet, FileText } from 'lucide-react'
import { DOC_TYPE_LIST, type DocType, type DocumentRow } from '@/lib/documents'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

const selectCls = 'h-9 rounded-md border bg-transparent px-2 text-sm'
export const bytes = (n: number) => n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(1)} MB`

export function DocIcon({ mime }: { mime: string }) {
  const cls = 'size-4 shrink-0 text-muted-foreground'
  if (mime.startsWith('image/')) return <FileImage className={cls} />
  if (/sheet|excel|csv/.test(mime)) return <FileSpreadsheet className={cls} />
  if (mime === 'application/pdf' || mime.startsWith('text/')) return <FileText className={cls} />
  return <FileArchive className={cls} />
}

export function EditDialog({ doc, folders, onClose, onSave }: {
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
