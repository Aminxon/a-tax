import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Calendar, Check, ChevronDown, Download, FileSpreadsheet, FileText, Folder, Landmark, Table, X } from 'lucide-react'
import { toast } from 'sonner'
import { buildReport, CUSTOM_DEF, fileBase, type ReportRow } from '@a-tax/reports'
import { supabase } from '@/lib/supabase'
import { readableError } from '@/lib/errors'
import { download, useReportLookups } from '@/lib/reports'
import type { ColumnId, Filter, GridRow, GridSpec } from '@/lib/grid'
import type { GridSource } from '@/lib/gridData'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import type { Lookups } from './cells'

const unwrap = <T,>(r: { data: T | null; error: unknown }): T => { if (r.error) throw r.error; return r.data as T }
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

// ---------------------------------------------------------------------------
// Filters the toolbar manages directly (dates, folders, accounts). They live in the same
// filter list as any other filter, so saved views keep them.
// ---------------------------------------------------------------------------
export const QUICK_COLS: ColumnId[] = ['txn_date', 'folder_id', 'account_id']
export const isQuick = (f: Filter) => (f.col === 'txn_date' && (f.op === 'gte' || f.op === 'lte')) || ((f.col === 'folder_id' || f.col === 'account_id') && (f.op === 'in' || f.op === 'is_null'))

function presets(): [string, string, string][] {
  const now = new Date(); const y = now.getFullYear(); const m = now.getMonth()
  const q = Math.floor(m / 3) * 3
  return [
    ['This month', iso(new Date(y, m, 1)), iso(new Date(y, m + 1, 0))],
    ['Last month', iso(new Date(y, m - 1, 1)), iso(new Date(y, m, 0))],
    ['This quarter', iso(new Date(y, q, 1)), iso(new Date(y, q + 3, 0))],
    ['This year', `${y}-01-01`, `${y}-12-31`],
    ['Last year', `${y - 1}-01-01`, `${y - 1}-12-31`],
    ['Last 12 months', iso(new Date(y, m - 11, 1)), iso(new Date(y, m + 1, 0))],
  ]
}

export function DateRange({ filters, onChange }: { filters: Filter[]; onChange: (from: string, to: string) => void }) {
  const from = String(filters.find((f) => f.col === 'txn_date' && f.op === 'gte')?.value ?? '')
  const to = String(filters.find((f) => f.col === 'txn_date' && f.op === 'lte')?.value ?? '')
  const active = presets().find(([, a, b]) => a === from && b === to)?.[0]
  return (
    <div className={cn('flex h-8 items-center gap-1 rounded-md border pl-2 text-sm', (from || to) && 'border-primary/50 bg-primary/5')}>
      <Calendar className="size-4 text-muted-foreground" />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button className="flex items-center gap-1 px-1 font-medium whitespace-nowrap hover:text-foreground">{active ?? (from || to ? 'Custom' : 'All dates')}<ChevronDown className="size-3" /></button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuItem onSelect={() => onChange('', '')}>All dates</DropdownMenuItem>
          <DropdownMenuSeparator />
          {presets().map(([name, a, b]) => <DropdownMenuItem key={name} onSelect={() => onChange(a, b)}>{name}</DropdownMenuItem>)}
        </DropdownMenuContent>
      </DropdownMenu>
      <input type="date" aria-label="From date" value={from} max={to || undefined} onChange={(e) => onChange(e.target.value, to)}
        className="h-7 w-[8.5rem] rounded bg-transparent px-1 text-xs tabular-nums [color-scheme:light] dark:[color-scheme:dark]" />
      <span className="text-muted-foreground">–</span>
      <input type="date" aria-label="To date" value={to} min={from || undefined} onChange={(e) => onChange(from, e.target.value)}
        className="h-7 w-[8.5rem] rounded bg-transparent px-1 text-xs tabular-nums [color-scheme:light] dark:[color-scheme:dark]" />
      {(from || to) && <button aria-label="Clear dates" className="mr-1 rounded p-1 hover:bg-accent" onClick={() => onChange('', '')}><X className="size-3" /></button>}
    </div>
  )
}

/** Pick several folders or accounts; "none" (no folder) is its own choice. */
export function MultiPick({ kind, filters, options, onChange }: {
  kind: 'folder' | 'account'; filters: Filter[]; options: { value: string; label: string }[]; onChange: (f: Filter | null) => void
}) {
  const col: ColumnId = kind === 'folder' ? 'folder_id' : 'account_id'
  const cur = filters.find((f) => f.col === col && (f.op === 'in' || f.op === 'is_null'))
  const none = cur?.op === 'is_null'
  const picked = new Set(cur?.op === 'in' ? (cur.value as string[]) : [])
  const Icon = kind === 'folder' ? Folder : Landmark
  const title = kind === 'folder' ? 'Folder' : 'Account'
  const summary = none ? (kind === 'folder' ? 'No folder' : 'No account')
    : picked.size === 0 ? `All ${kind}s` : picked.size === 1 ? options.find((o) => picked.has(o.value))?.label ?? `1 ${kind}` : `${picked.size} ${kind}s`
  const toggle = (v: string) => {
    const n = new Set(picked); if (n.has(v)) n.delete(v); else n.add(v)
    onChange(n.size ? { col, op: 'in', value: [...n] } : null)
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" className={cn('max-w-56', (none || picked.size > 0) && 'border-primary/50 bg-primary/5')}>
          <Icon /> <span className="truncate">{summary}</span> <ChevronDown />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-96 w-72 overflow-auto">
        <DropdownMenuLabel>{title}</DropdownMenuLabel>
        <DropdownMenuItem onSelect={(e) => { e.preventDefault(); onChange(null) }}><Tick on={!none && picked.size === 0} /> All {kind}s</DropdownMenuItem>
        <DropdownMenuItem onSelect={(e) => { e.preventDefault(); onChange(none ? null : { col, op: 'is_null', value: null }) }}><Tick on={none} /> No {kind}</DropdownMenuItem>
        <DropdownMenuSeparator />
        {options.length === 0 && <p className="px-2 py-1.5 text-sm text-muted-foreground">None yet</p>}
        {options.map((o) => (
          <DropdownMenuItem key={o.value} onSelect={(e) => { e.preventDefault(); toggle(o.value) }}><Tick on={picked.has(o.value)} /> <span className="truncate">{o.label}</span></DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
const Tick = ({ on }: { on: boolean }) => <Check className={cn('size-4', !on && 'invisible')} />

// ---------------------------------------------------------------------------
// Selected rows: move between folders, and export
// ---------------------------------------------------------------------------
/** Every selected row (or every row shown, when nothing is picked), loaded in full. Never capped. */
export async function selectedRows(hh: string, source: GridSource, spec: GridSpec, ids: string[] | null): Promise<GridRow[]> {
  if (source.rows) return ids ? source.rows.filter((r) => ids.includes(r.id)) : source.rows
  const want = ids ? { ...spec, ids } : spec
  const out: GridRow[] = []
  for (let off = 0; ; off += 1000) {
    const page = unwrap<GridRow[]>(await supabase.rpc('grid_page', { p_household: hh, p_spec: want, p_offset: off, p_limit: 1000 }))
    out.push(...page.map((r) => ({ ...r, amount_cents: Number(r.amount_cents) })))
    if (page.length < 1000) break
  }
  const expected = ids ? ids.length : source.total
  if (out.length !== expected) throw new Error(`Loaded ${out.length} of ${expected} rows. Rows changed while loading; try again.`)
  return out
}

export async function moveToFolder(rowIds: string[], folder: string | null, mode: 'move' | 'none' | 'statement'): Promise<number> {
  let n = 0
  for (let i = 0; i < rowIds.length; i += 5000) {
    n += unwrap<number>(await supabase.rpc('set_transactions_folder', { p_ids: rowIds.slice(i, i + 5000), p_folder: folder, p_mode: mode }))
  }
  return n
}

export function useMoveRows(onDone: () => void) {
  const qc = useQueryClient()
  return async (getIds: () => Promise<string[]>, folder: string | null, mode: 'move' | 'none' | 'statement', what: string) => {
    try {
      const n = await moveToFolder(await getIds(), folder, mode)
      toast.success(`${what}: ${n.toLocaleString()} row${n === 1 ? '' : 's'}`)
      void qc.invalidateQueries({ queryKey: ['grid-rows'] })
      onDone()
    } catch (e) { toast.error(readableError(e)) }
  }
}

export function ExportSelected({ hh, source, spec, ids, count, lk }: { hh: string; source: GridSource; spec: GridSpec; ids: string[] | null; count: number; lk: Lookups }) {
  const { lookups } = useReportLookups(hh)
  const [busy, setBusy] = useState(false)
  const n = count || source.total
  const run = async (f: 'csv' | 'xlsx' | 'pdf') => {
    setBusy(true)
    try {
      const rows = await selectedRows(hh, source, spec, ids)
      const dates = rows.map((r) => r.txn_date).sort()
      const report = buildReport({
        title: count ? `Selected transactions (${rows.length})` : 'Transactions',
        def: { ...CUSTOM_DEF, range: { preset: 'custom', from: dates[0] ?? null, to: dates[dates.length - 1] ?? null }, includeTransfers: true },
        rows: rows as unknown as ReportRow[], lookups, from: dates[0] ?? null, to: dates[dates.length - 1] ?? null,
      })
      const base = fileBase(report)
      if (f === 'csv') { const { toCSV } = await import('@a-tax/reports/csv'); download(toCSV(report, lookups), `${base}.csv`, 'text/csv;charset=utf-8') }
      else if (f === 'xlsx') { const { toXLSX } = await import('@a-tax/reports/xlsx'); download(toXLSX(report, lookups), `${base}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') }
      else { const { toPDF } = await import('@a-tax/reports/pdf'); download(toPDF(report, lookups), `${base}.pdf`, 'application/pdf') }
      toast.success(`Exported ${rows.length.toLocaleString()} rows`)
    } catch (e) { toast.error(`Couldn’t export: ${readableError(e)}`) } finally { setBusy(false) }
  }
  void lk
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="outline" loading={busy} disabled={n === 0}><Download /> Export {count ? `${count.toLocaleString()} selected` : 'all shown'} <ChevronDown /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => void run('xlsx')}><FileSpreadsheet /> Excel</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void run('csv')}><Table /> CSV</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void run('pdf')}><FileText /> PDF</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
