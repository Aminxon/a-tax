import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from './supabase'
import { sha256 } from './upload/checks'
import { uploadFile } from './upload/tus'

const unwrap = <T,>(r: { data: T | null; error: unknown }): T => { if (r.error) throw r.error; return r.data as T }

export const DOC_TYPES = {
  tax_return: 'Tax return',
  w2: 'W-2',
  '1099': '1099',
  payroll: 'Pay stub / payroll',
  receipt: 'Receipt',
  invoice: 'Invoice',
  bank_letter: 'Bank or IRS letter',
  loan: 'Loan / mortgage',
  insurance: 'Insurance',
  property: 'Property / vehicle',
  other: 'Other',
} as const
export type DocType = keyof typeof DOC_TYPES
/** In menu order: an object puts numeric keys like '1099' first, so menus use this list. */
export const DOC_TYPE_LIST: [DocType, string][] = (['tax_return', 'w2', '1099', 'payroll', 'receipt', 'invoice', 'bank_letter', 'loan', 'insurance', 'property', 'other'] as DocType[]).map((k) => [k, DOC_TYPES[k]])

export interface DocumentRow {
  id: string; household_id: string; folder_id: string | null; file_name: string; storage_path: string
  size_bytes: number; mime_type: string; doc_type: DocType; tax_year: number | null; notes: string | null
  status: 'uploading' | 'ready'; uploaded_by: string | null; created_at: string; deleted_at: string | null
  /** The household's own type name, e.g. "K-1"; shown instead of the built-in type. */
  type_label?: string | null
}

/** The type a document shows: its own type name if it has one. */
export const typeName = (d: Pick<DocumentRow, 'doc_type' | 'type_label'>) => d.type_label || DOC_TYPES[d.doc_type]

/** Keeps the original extension when someone renames a file without typing one. */
export function withExtension(name: string, original: string) {
  const n = name.trim(); const ext = /\.[a-z0-9]{1,5}$/i.exec(original)?.[0] ?? ''
  if (!n) return original
  return ext && !n.toLowerCase().endsWith(ext.toLowerCase()) ? `${n}${ext}` : n
}

/** Types the household made up itself, most used first. */
export function useTypeLabels(householdId?: string) {
  return useQuery({
    queryKey: ['document-type-labels', householdId], enabled: Boolean(householdId),
    queryFn: async () => unwrap<{ label: string; uses: number }[]>(await supabase.rpc('document_type_labels', { p_household: householdId })).map((r) => r.label),
  })
}

const COLS = 'id, household_id, folder_id, file_name, storage_path, size_bytes, mime_type, doc_type, tax_year, notes, status, uploaded_by, created_at, deleted_at, type_label'

/** The file types the documents bucket accepts, by extension, for when the browser reports none. */
const MIME_BY_EXT: Record<string, string> = {
  pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', heic: 'image/heic', webp: 'image/webp',
  csv: 'text/csv', txt: 'text/plain', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', xls: 'application/vnd.ms-excel',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', doc: 'application/msword',
}
export const ACCEPT = Object.keys(MIME_BY_EXT).map((e) => `.${e}`).join(',')
export const MAX_DOC_BYTES = 50 * 1024 * 1024

export function mimeOf(file: File): string | null {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? ''
  const byExt = MIME_BY_EXT[ext]
  if (!byExt) return null
  return Object.values(MIME_BY_EXT).includes(file.type) ? file.type : byExt
}

/** Guesses the kind of document and its tax year from the file name. */
export function guessFromName(name: string): { type: DocType; year: number | null } {
  const n = name.toLowerCase()
  const y = /(?:^|[^0-9])(20[0-4][0-9]|199[0-9])(?:[^0-9]|$)/.exec(n)
  const type: DocType = /\bw-?2\b/.test(n) ? 'w2' : /1099/.test(n) ? '1099' : /1040|tax return|return\b/.test(n) ? 'tax_return'
    : /receipt/.test(n) ? 'receipt' : /invoice/.test(n) ? 'invoice' : /pay ?stub|payroll/.test(n) ? 'payroll'
    : /mortgage|loan/.test(n) ? 'loan' : /insurance|policy/.test(n) ? 'insurance' : /irs|notice|letter/.test(n) ? 'bank_letter' : 'other'
  return { type, year: y ? Number(y[1]) : null }
}

export function useDocuments(householdId?: string, deleted = false) {
  return useQuery({
    queryKey: ['documents', householdId, deleted],
    enabled: Boolean(householdId),
    queryFn: async () => deleted
      ? unwrap<DocumentRow[]>(await supabase.rpc('deleted_documents', { p_household: householdId }))
      : unwrap<DocumentRow[]>(await supabase.from('documents').select(COLS).eq('household_id', householdId!).eq('status', 'ready').is('deleted_at', null).order('created_at', { ascending: false })),
  })
}

export async function openDocument(path: string, download?: string) {
  const win = download ? null : window.open('', '_blank')
  const { data, error } = await supabase.storage.from('documents').createSignedUrl(path, 60, download ? { download } : undefined)
  if (error || !data) { win?.close(); throw error ?? new Error('Couldn’t open the file') }
  if (win) win.location.href = data.signedUrl
  else window.location.href = data.signedUrl
}

export interface NewDocument { file: File; type: DocType; year: number | null; folder: string | null; name?: string; label?: string | null }

export function useDocumentActions(householdId: string) {
  const qc = useQueryClient()
  const refresh = () => qc.invalidateQueries({ queryKey: ['documents', householdId] })
  return {
    upload: useMutation({
      mutationFn: async ({ doc, onProgress, signal }: { doc: NewDocument; onProgress: (p: number) => void; signal: AbortSignal }) => {
        const mime = mimeOf(doc.file)
        if (!mime) throw new Error('This kind of file isn’t accepted. Use PDF, a photo, Excel, Word, CSV or text.')
        if (doc.file.size === 0) throw new Error('The file is empty')
        if (doc.file.size > MAX_DOC_BYTES) throw new Error('Larger than 50 MB')
        const hash = await sha256(doc.file)
        const [r] = unwrap<{ document_id: string; storage_path: string }[]>(await supabase.rpc('begin_document', {
          p_household: householdId, p_name: withExtension(doc.name ?? '', doc.file.name), p_size: doc.file.size, p_mime: mime, p_sha256: hash,
          p_doc_type: doc.type, p_tax_year: doc.year, p_folder: doc.folder, p_type_label: doc.label?.trim() || null,
        }))
        await uploadFile(doc.file, r.storage_path, onProgress, signal, { bucket: 'documents', contentType: mime })
        unwrap(await supabase.rpc('finish_document', { p_doc: r.document_id }))
        return r.document_id
      },
      onSettled: () => { void refresh(); void qc.invalidateQueries({ queryKey: ['document-type-labels', householdId] }) },
    }),
    update: useMutation({
      mutationFn: async ({ id, patch }: { id: string; patch: Partial<Pick<DocumentRow, 'file_name' | 'doc_type' | 'tax_year' | 'notes' | 'folder_id' | 'type_label'>> }) =>
        unwrap(await supabase.rpc('update_document', { p_doc: id, p_patch: patch })),
      onSuccess: () => { void refresh(); void qc.invalidateQueries({ queryKey: ['document-type-labels', householdId] }) },
    }),
    remove: useMutation({
      mutationFn: async ({ id, restore = false }: { id: string; restore?: boolean }) => unwrap(await supabase.rpc('delete_document', { p_doc: id, p_restore: restore })),
      onSuccess: refresh,
    }),
  }
}
