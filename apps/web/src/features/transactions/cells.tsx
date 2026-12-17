import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Paperclip, Check, X, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { readableError } from '@/lib/errors'
import { money, type Category } from '@/lib/types'
import { canAddCategory, newCategory, NEW_CATEGORY } from '@/lib/newCategory'
import { value, type ColumnId, type GridRow } from '@/lib/grid'
import { attachReceipt, openReceipt, removeReceipt, type RowPatch } from '@/lib/gridData'
import { cn } from '@/lib/utils'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'

export interface Lookups {
  category: Map<string, Category>
  account: Map<string, string>
  member: Map<string, string>
  userName: Map<string, string>
  folder: Map<string, string>
  categories: Category[]
}

export const TYPE_LABEL: Record<string, string> = { debit: 'Debit', credit: 'Credit', fee: 'Fee', transfer: 'Transfer', interest: 'Interest' }

/** Plain text for a value: used for display, grouping labels, stats and filters. */
export function label(col: ColumnId, v: unknown, lk: Lookups): string {
  if (v === null || v === undefined || v === '') return '—'
  switch (col) {
    case 'amount': return money(Number(v))
    case 'category_id': return lk.category.get(String(v))?.name ?? 'Unknown category'
    case 'account_id': return lk.account.get(String(v)) ?? 'Unknown account'
    case 'owner_member_id': return lk.member.get(String(v)) ?? 'Former member'
    case 'uploaded_by': return lk.userName.get(String(v)) ?? 'Former member'
    case 'folder_id': return lk.folder.get(String(v)) ?? 'Folder'
    case 'type': return TYPE_LABEL[String(v)] ?? String(v)
    case 'business_use': return v === 'business' ? 'Business' : 'Personal'
    case 'tax_deductible': case 'reimbursable': case 'receipt': return v === true || v === 'true' ? 'Yes' : 'No'
    case 'tags': return Array.isArray(v) ? v.join(', ') || '—' : String(v)
    case 'confidence': return `${Math.round(Number(v) * 100)}%`
    case 'month': { const [y, m] = String(v).split('-'); return new Date(Number(y), Number(m) - 1, 1).toLocaleString('en-US', { month: 'short', year: 'numeric' }) }
    default: return String(v)
  }
}

interface CellProps { col: ColumnId; row: GridRow; lk: Lookups; canEdit: boolean; onSave: (patch: RowPatch) => Promise<unknown>; onReceipt: () => void }

export function Cell({ col, row, lk, canEdit, onSave, onReceipt }: CellProps) {
  const v = value(row, col)
  switch (col) {
    case 'amount':
      return <span className={cn('block text-right tabular-nums', row.amount_cents > 0 && 'text-emerald-600 dark:text-emerald-400')}>{money(row.amount_cents, { sign: true })}</span>
    case 'statement_name':
      return <Link to={`/statements/${row.statement_id}?row=${row.id}`} className="truncate underline-offset-2 hover:underline" title="Open the original statement">{row.statement_name}</Link>
    case 'description':
      return <span className="truncate" title={row.description_raw}>{row.description}{row.duplicate_of && <span className="ml-1.5 rounded bg-amber-100 px-1 text-[11px] text-amber-800 dark:bg-amber-950 dark:text-amber-300">duplicate</span>}</span>
    case 'merchant': case 'notes':
      return canEdit ? <TextEditor value={(v as string | null) ?? ''} placeholder={col === 'notes' ? 'Add a note' : 'Add merchant'} onSave={(s) => onSave({ [col]: s || null })} /> : <Plain text={label(col, v, lk)} />
    case 'tags':
      return canEdit ? <TagsEditor tags={row.tags} onSave={(tags) => onSave({ tags })} /> : <Tags tags={row.tags} />
    case 'category_id':
      return canEdit ? <CategoryEditor row={row} lk={lk} onSave={(id) => onSave({ category_id: id })} /> : <Plain text={label(col, v, lk)} />
    case 'tax_deductible': case 'reimbursable':
      return <BoolEditor value={Boolean(v)} disabled={!canEdit} label={col === 'tax_deductible' ? 'Tax-deductible' : 'Reimbursable'} onSave={(b) => onSave({ [col]: b })} />
    case 'business_use':
      return canEdit ? <UseEditor value={row.business_use} onSave={(u) => onSave({ business_use: u })} /> : <Plain text={row.business_use ? label(col, v, lk) : '—'} />
    case 'receipt':
      return <ReceiptCell row={row} canEdit={canEdit} onChange={onReceipt} />
    default:
      return <Plain text={label(col, v, lk)} />
  }
}

const Plain = ({ text }: { text: string }) => <span className={cn('truncate', text === '—' && 'text-muted-foreground')}>{text}</span>
const Tags = ({ tags }: { tags: string[] }) => tags.length
  ? <span className="flex min-w-0 gap-1 overflow-hidden">{tags.map((t) => <span key={t} className="shrink-0 rounded bg-muted px-1.5 text-xs leading-5">{t}</span>)}</span>
  : <span className="text-muted-foreground">—</span>

function useSaving() {
  const [saving, setSaving] = useState(false)
  const run = async (p: Promise<unknown>) => { setSaving(true); try { await p } catch (e) { toast.error(readableError(e)) } finally { setSaving(false) } }
  return [saving, run] as const
}

function TextEditor({ value: initial, placeholder, onSave }: { value: string; placeholder: string; onSave: (v: string) => Promise<unknown> }) {
  const [editing, setEditing] = useState(false)
  const [v, setV] = useState(initial)
  const [saving, run] = useSaving()
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => { if (!editing) setV(initial) }, [initial, editing])
  useEffect(() => { if (editing) ref.current?.select() }, [editing])
  if (!editing) {
    return <button className={cn('w-full truncate text-left', !initial && 'text-muted-foreground/60')} onDoubleClick={() => setEditing(true)} onKeyDown={(e) => e.key === 'Enter' && setEditing(true)} title="Double-click to edit">
      {saving ? <Loader2 className="inline size-3 animate-spin" /> : initial || placeholder}
    </button>
  }
  const commit = () => { setEditing(false); if (v.trim() !== initial) void run(onSave(v.trim())) }
  return <input ref={ref} value={v} onChange={(e) => setV(e.target.value)} onBlur={commit} maxLength={1000}
    onKeyDown={(e) => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') { setV(initial); setEditing(false) } }}
    className="h-7 w-full rounded border bg-background px-1.5 text-sm outline-none focus:ring-2 focus:ring-ring/40" />
}

function TagsEditor({ tags, onSave }: { tags: string[]; onSave: (t: string[]) => Promise<unknown> }) {
  const [editing, setEditing] = useState(false)
  const [v, setV] = useState(tags.join(', '))
  const [, run] = useSaving()
  useEffect(() => { if (!editing) setV(tags.join(', ')) }, [tags, editing])
  if (!editing) return <button className="w-full min-w-0 text-left" onDoubleClick={() => setEditing(true)} title="Double-click to edit tags (comma-separated)"><Tags tags={tags} /></button>
  const commit = () => {
    setEditing(false)
    const next = [...new Set(v.split(',').map((t) => t.trim()).filter(Boolean))]
    if (next.join('|') !== tags.join('|')) void run(onSave(next))
  }
  return <input autoFocus value={v} onChange={(e) => setV(e.target.value)} onBlur={commit} placeholder="client A, travel"
    onKeyDown={(e) => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') setEditing(false) }}
    className="h-7 w-full rounded border bg-background px-1.5 text-sm outline-none focus:ring-2 focus:ring-ring/40" />
}

export function CategoryEditor({ row, lk, onSave }: { row: Pick<GridRow, 'category_id'>; lk: Lookups; onSave: (id: string | null) => Promise<unknown> }) {
  const [saving, run] = useSaving()
  return (
    <select value={row.category_id ?? ''} disabled={saving} aria-label="Category"
      onChange={(e) => {
        if (e.target.value === NEW_CATEGORY) { e.target.value = row.category_id ?? ''; void newCategory().then((id) => { if (id) void run(onSave(id)) }); return }
        void run(onSave(e.target.value || null))
      }}
      className={cn('h-7 w-full truncate rounded border-transparent bg-transparent text-sm hover:border-input focus:border-input', !row.category_id && 'text-muted-foreground')}>
      <option value="">Uncategorized</option>
      {groupCategories(lk.categories).map(([kind, cats]) => (
        <optgroup key={kind} label={kind}>{cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</optgroup>
      ))}
      {canAddCategory() && <option value={NEW_CATEGORY}>+ New category…</option>}
    </select>
  )
}

const KIND_ORDER = { expense: 'Business expenses', personal: 'Personal', income: 'Income', transfer: 'Transfers' } as const
export function groupCategories(cats: Category[]): [string, Category[]][] {
  return (Object.keys(KIND_ORDER) as (keyof typeof KIND_ORDER)[]).map((k) => [KIND_ORDER[k], cats.filter((c) => c.kind === k)] as [string, Category[]]).filter(([, c]) => c.length)
}

function BoolEditor({ value: v, disabled, label: name, onSave }: { value: boolean; disabled: boolean; label: string; onSave: (b: boolean) => Promise<unknown> }) {
  const [saving, run] = useSaving()
  return (
    <button role="checkbox" aria-checked={v} aria-label={name} disabled={disabled || saving} onClick={() => void run(onSave(!v))}
      className={cn('flex size-4 items-center justify-center rounded border', v ? 'border-primary bg-primary text-primary-foreground' : 'border-input', !disabled && 'hover:border-foreground')}>
      {saving ? <Loader2 className="size-3 animate-spin" /> : v && <Check className="size-3" />}
    </button>
  )
}

function UseEditor({ value: v, onSave }: { value: GridRow['business_use']; onSave: (u: GridRow['business_use']) => Promise<unknown> }) {
  const [saving, run] = useSaving()
  return (
    <select value={v ?? ''} disabled={saving} aria-label="Business or personal" onChange={(e) => void run(onSave((e.target.value || null) as GridRow['business_use']))}
      className={cn('h-7 w-full rounded border-transparent bg-transparent text-sm hover:border-input', !v && 'text-muted-foreground')}>
      <option value="">—</option><option value="business">Business</option><option value="personal">Personal</option>
    </select>
  )
}

function ReceiptCell({ row, canEdit, onChange }: { row: GridRow; canEdit: boolean; onChange: () => void }) {
  const input = useRef<HTMLInputElement>(null)
  const [busy, run] = useSaving()
  const pick = (f?: File) => { if (f) void run(attachReceipt(row, f).then(() => { toast.success('Receipt attached'); onChange() })) }
  const picker = <input ref={input} type="file" accept="application/pdf,image/jpeg,image/png,image/heic,image/webp" className="hidden" onChange={(e) => pick(e.target.files?.[0])} />
  if (busy) return <Loader2 className="size-4 animate-spin text-muted-foreground" />
  if (!row.receipt_path) {
    return canEdit ? <>{picker}<button onClick={() => input.current?.click()} className="text-muted-foreground/50 hover:text-foreground" aria-label="Attach receipt" title="Attach receipt"><Paperclip className="size-4" /></button></> : <span className="text-muted-foreground">—</span>
  }
  return (
    <>
      {picker}
      <DropdownMenu>
        <DropdownMenuTrigger className="text-foreground" aria-label="Receipt"><Paperclip className="size-4" /></DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuItem onSelect={() => void openReceipt(row.receipt_path!).catch((e) => toast.error(readableError(e)))}>Open receipt</DropdownMenuItem>
          {canEdit && <DropdownMenuItem onSelect={() => input.current?.click()}>Replace</DropdownMenuItem>}
          {canEdit && <DropdownMenuItem variant="destructive" onSelect={() => void run(removeReceipt(row).then(onChange))}><X /> Remove</DropdownMenuItem>}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  )
}
