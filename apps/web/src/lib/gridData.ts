import { useCallback, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from './supabase'
import { CLIENT_LIMIT, columnStats, fromServerStats, matches, sortRows, type ColumnId, type ColumnStats, type GridRow, type GridSpec } from './grid'

const unwrap = <T,>(r: { data: T | null; error: unknown }): T => { if (r.error) throw r.error; return r.data as T }
const BLOCK = 200

/** How many rows the person can see in this household; decides browser or database mode. */
export function useGridSize(householdId?: string) {
  return useQuery({
    queryKey: ['grid-size', householdId],
    enabled: Boolean(householdId),
    queryFn: async () => {
      const r = unwrap<{ rows: number }[]>(await supabase.rpc('grid_count', { p_household: householdId, p_spec: {} }))
      return Number(r[0]?.rows ?? 0)
    },
  })
}

/** Every row, loaded four pages at a time. Only used under CLIENT_LIMIT rows. */
function useAllRows(householdId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['grid-rows', householdId],
    enabled: Boolean(householdId) && enabled,
    staleTime: 30_000,
    queryFn: async () => {
      const all: GridRow[] = []
      for (let from = 0; ; from += 4000) {
        const pages = await Promise.all([0, 1, 2, 3].map((i) =>
          supabase.from('transaction_rows').select('*').eq('household_id', householdId!)
            .order('txn_date', { ascending: false }).order('id').range(from + i * 1000, from + i * 1000 + 999)))
        let short = false
        for (const p of pages) { const rows = unwrap<GridRow[]>(p); all.push(...rows); if (rows.length < 1000) short = true }
        if (short) break
      }
      return all.map((r) => ({ ...r, amount_cents: Number(r.amount_cents) }))
    },
  })
}

export interface GridSource {
  mode: 'client' | 'server'
  loading: boolean
  error: unknown
  total: number
  /** Row i of the current sort and filter; undefined while it loads (server mode). */
  row(i: number): GridRow | undefined
  /** Ask for rows start..end to be loaded (server mode); no-op in client mode. */
  ensure(start: number, end: number): void
  /** All matching rows (client mode only). */
  rows: GridRow[] | null
  stats(cols: ColumnId[], ids: string[] | null): Promise<ColumnStats[]>
  groups(col: ColumnId): Promise<{ key: string | null; rows: number; totalCents: number }[]> | null
  patchRows(updated: (Partial<GridRow> & { id: string })[]): void
  refresh(): void
}

export function useGridSource(householdId: string | undefined, spec: GridSpec): GridSource {
  const qc = useQueryClient()
  const size = useGridSize(householdId)
  const mode: 'client' | 'server' = (size.data ?? 0) > CLIENT_LIMIT ? 'server' : 'client'
  const all = useAllRows(householdId, size.isSuccess && mode === 'client')
  const specKey = JSON.stringify(spec)

  const filtered = useMemo(() => {
    if (mode !== 'client' || !all.data) return null
    return sortRows(all.data.filter((r) => matches(r, spec)), spec.sort)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, all.data, specKey])

  // server mode: the filtered count, and rows fetched in blocks as the grid scrolls
  const count = useQuery({
    queryKey: ['grid-count', householdId, specKey],
    enabled: Boolean(householdId) && mode === 'server',
    queryFn: async () => Number(unwrap<{ rows: number }[]>(await supabase.rpc('grid_count', { p_household: householdId, p_spec: spec }))[0]?.rows ?? 0),
  })
  const [, setTick] = useState(0)
  const loading = useRef(new Set<string>())
  const blockKey = (b: number) => ['grid-block', householdId, specKey, b]
  const ensure = useCallback((start: number, end: number) => {
    if (mode !== 'server' || !householdId) return
    for (let b = Math.floor(start / BLOCK); b <= Math.floor(end / BLOCK); b++) {
      const k = JSON.stringify(blockKey(b))
      if (qc.getQueryData(blockKey(b)) || loading.current.has(k)) continue
      loading.current.add(k)
      void qc.fetchQuery({
        queryKey: blockKey(b), staleTime: 30_000,
        queryFn: async () => unwrap<GridRow[]>(await supabase.rpc('grid_page', { p_household: householdId, p_spec: spec, p_offset: b * BLOCK, p_limit: BLOCK }))
          .map((r) => ({ ...r, amount_cents: Number(r.amount_cents) })),
      }).finally(() => { loading.current.delete(k); setTick((t) => t + 1) })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, householdId, specKey, qc])

  const row = useCallback((i: number) => {
    if (mode === 'client') return filtered?.[i]
    return qc.getQueryData<GridRow[]>(blockKey(Math.floor(i / BLOCK)))?.[i % BLOCK]
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, filtered, qc, specKey])

  const stats = useCallback(async (cols: ColumnId[], ids: string[] | null) => {
    if (mode === 'client') {
      const set = ids ? new Set(ids) : null
      const rows = (filtered ?? []).filter((r) => !set || set.has(r.id))
      return cols.map((c) => columnStats(rows, c))
    }
    const r = unwrap<Parameters<typeof fromServerStats>[0][]>(await supabase.rpc('grid_stats', {
      p_household: householdId, p_spec: ids ? { ...spec, ids } : spec, p_cols: cols.filter((c) => c !== 'tags'),
    }))
    return r.map(fromServerStats)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, filtered, householdId, specKey])

  const groups = useCallback((col: ColumnId) => {
    if (mode === 'client') return null
    return (async () => unwrap<{ key: string | null; rows: string; total_cents: string }[]>(
      await supabase.rpc('grid_groups', { p_household: householdId, p_spec: spec, p_group: col })))()
      .then((r) => r.map((g) => ({ key: g.key, rows: Number(g.rows), totalCents: Number(g.total_cents) })))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, householdId, specKey])

  const patchRows = useCallback((updated: (Partial<GridRow> & { id: string })[]) => {
    const byId = new Map(updated.map((u) => [u.id, u]))
    const apply = (rows?: GridRow[]) => rows?.map((r) => (byId.has(r.id) ? { ...r, ...byId.get(r.id) } : r))
    qc.setQueryData<GridRow[]>(['grid-rows', householdId], apply)
    qc.setQueriesData<GridRow[]>({ queryKey: ['grid-block', householdId] }, apply)
    setTick((t) => t + 1)
  }, [qc, householdId])

  const refresh = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ['grid-size', householdId] })
    void qc.invalidateQueries({ queryKey: ['grid-rows', householdId] })
    qc.removeQueries({ queryKey: ['grid-block', householdId] })
    void qc.invalidateQueries({ queryKey: ['grid-count', householdId] })
    setTick((t) => t + 1)
  }, [qc, householdId])

  return {
    mode,
    loading: size.isLoading || (mode === 'client' ? all.isLoading : count.isLoading),
    error: size.error ?? (mode === 'client' ? all.error : count.error),
    total: mode === 'client' ? filtered?.length ?? 0 : count.data ?? 0,
    row, ensure, rows: filtered, stats, groups,
    patchRows,
    refresh,
  }
}

// ---------------------------------------------------------------------------
// Edits
// ---------------------------------------------------------------------------
export type RowPatch = Partial<Pick<GridRow, 'merchant' | 'notes' | 'category_id' | 'tags' | 'tax_deductible' | 'business_use' | 'reimbursable'>>

export function useEditRow(onDone: (rows: (Partial<GridRow> & { id: string })[]) => void) {
  return useMutation({
    mutationFn: async ({ id, patch }: { id: string; patch: RowPatch }) => {
      const r = unwrap<GridRow>(await supabase.rpc('update_transaction', { p_id: id, p_patch: patch }))
      return { ...patch, id: r.id, ...pick(r) }
    },
    onSuccess: (r) => onDone([r]),
  })
}

const pick = (r: GridRow) => ({ merchant: r.merchant, notes: r.notes, category_id: r.category_id, tags: r.tags, tax_deductible: r.tax_deductible,
  business_use: r.business_use, reimbursable: r.reimbursable, category_source: r.category_source })

export type BulkPatch = RowPatch & { add_tags?: string[]; remove_tags?: string[] }

export function useBulkEdit(onDone: () => void) {
  return useMutation({
    mutationFn: async ({ ids, patch }: { ids: string[]; patch: BulkPatch }) => {
      let n = 0
      for (let i = 0; i < ids.length; i += 5000) {
        n += unwrap<number>(await supabase.rpc('bulk_update_transactions', { p_ids: ids.slice(i, i + 5000), p_patch: patch }))
      }
      return n
    },
    onSuccess: () => onDone(),
  })
}

/** Ids of every row matching a spec, for "select all" then bulk edit in database mode. */
export async function allIds(householdId: string, spec: GridSpec, total: number): Promise<string[]> {
  const ids: string[] = []
  for (let off = 0; off < total; off += 1000) {
    const page = unwrap<GridRow[]>(await supabase.rpc('grid_page', { p_household: householdId, p_spec: spec, p_offset: off, p_limit: 1000 }))
    ids.push(...page.map((r) => r.id))
    if (page.length < 1000) break
  }
  return ids
}

// ---------------------------------------------------------------------------
// Receipts
// ---------------------------------------------------------------------------
const RECEIPT_TYPES: Record<string, string> = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/heic': 'heic', 'image/webp': 'webp' }

export async function attachReceipt(row: GridRow, file: File): Promise<string> {
  const ext = RECEIPT_TYPES[file.type]
  if (!ext) throw new Error('Receipts can be PDF, JPG, PNG, HEIC or WebP files.')
  if (file.size > 10 * 1024 * 1024) throw new Error('Receipts must be 10 MB or smaller.')
  const path = `${row.household_id}/${row.id}/${crypto.randomUUID()}.${ext}`
  const up = await supabase.storage.from('receipts').upload(path, file, { contentType: file.type, upsert: false })
  if (up.error) throw up.error
  unwrap(await supabase.rpc('set_receipt', { p_txn: row.id, p_path: path }))
  return path
}

export async function removeReceipt(row: GridRow) {
  unwrap(await supabase.rpc('set_receipt', { p_txn: row.id, p_path: null }))
}

export async function openReceipt(path: string) {
  const win = window.open('', '_blank')
  const { data, error } = await supabase.storage.from('receipts').createSignedUrl(path, 60)
  if (error || !data) { win?.close(); throw error ?? new Error('Couldn’t open the receipt') }
  if (win) win.location.href = data.signedUrl
  else window.location.href = data.signedUrl
}
