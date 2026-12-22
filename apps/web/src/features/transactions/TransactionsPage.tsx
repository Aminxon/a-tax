import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import {
  getCoreRowModel, getExpandedRowModel, getGroupedRowModel, useReactTable,
  type Column, type ColumnDef, type ExpandedState, type Row,
} from '@tanstack/react-table'
import { useVirtualizer } from '@tanstack/react-virtual'
import {
  ArrowDown, ArrowUp, ChevronDown, ChevronRight, Columns3, Filter as FilterIcon, GripVertical, Layers, MoreHorizontal,
  Pin, PinOff, Search, Star, X, EyeOff, Sigma, Plus, Upload, Users, Save, Trash2, RotateCcw,
} from 'lucide-react'
import { toast } from 'sonner'
import { useHousehold, useRole } from '@/app/household'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/app/auth'
import { PageHeader } from '@/app/Layout'
import { useMembers } from '@/lib/queries'
import { folderPaths, useFolders } from '@/lib/statements'
import { useCategories } from '@/lib/transactions'
import { useAccounts, useViewActions, useViews, type SavedView } from '@/lib/views'
import { BANKS, type BankId } from '@a-tax/parser'
import {
  COLUMN, COLUMNS, DEFAULT_LAYOUT, GROUPABLE, normalizeLayout, value,
  type ColumnId, type ColumnStats, type Filter, type FilterOp, type GridRow, type GridSpec, type ViewLayout,
} from '@/lib/grid'
import { allIds, useBulkEdit, useEditRow, useGridSource, type BulkPatch, type GridSource } from '@/lib/gridData'
import { readableError } from '@/lib/errors'
import { money } from '@/lib/types'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Alert } from '@/components/ui/alert'
import { Skeleton } from '@/components/ui/skeleton'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Cell, groupCategories, label, TYPE_LABEL, type Lookups } from './cells'
import { DateRange, ExportSelected, isQuick, MultiPick, useMoveRows } from './Toolbar'
import { canAddCategory, newCategory } from '@/lib/newCategory'
import { DuplicateCheck } from './DuplicateCheck'

const CHECK_W = 40
const ROW_H = 36

type Layout = Required<ViewLayout>

export function TransactionsPage() {
  const { current } = useHousehold()
  const { role, canUpload, canManage } = useRole()
  const { session } = useAuth()
  const hh = current!.household_id
  const userId = session!.user.id
  const canEditAny = role !== 'viewer'
  // statements this person may change; read-only shared rows show no editors
  const editable = useQuery({
    queryKey: ['editable-statements', hh], enabled: canEditAny,
    queryFn: async () => { const r = await supabase.rpc('editable_statements', { p_household: hh }); if (r.error) throw r.error; return new Set(r.data as string[]) },
  })
  const canEditRow = (r: GridRow) => canEditAny && (role === 'owner' || role === 'admin' || Boolean(editable.data?.has(r.statement_id)))

  // ---- lookups for labels and filters
  const categories = useCategories(hh)
  const accounts = useAccounts(hh)
  const members = useMembers(hh)
  const folders = useFolders(hh)
  const lk: Lookups = useMemo(() => {
    const memberName = (m: NonNullable<typeof members.data>[number]) => m.display_name || m.profile?.full_name || m.profile?.email || 'Member'
    return {
      categories: categories.data ?? [],
      category: new Map((categories.data ?? []).map((c) => [c.id, c])),
      account: new Map((accounts.data ?? []).map((a) => [a.id, a.nickname || `${BANKS[a.bank as BankId]?.name ?? a.bank} ${a.kind === 'credit_card' ? 'card' : a.kind}${a.last4 ? ` ••${a.last4}` : ''}`])),
      member: new Map((members.data ?? []).map((m) => [m.id, memberName(m)])),
      userName: new Map((members.data ?? []).map((m) => [m.user_id, memberName(m)])),
      folder: folderPaths(folders.data ?? []),
    }
  }, [categories.data, accounts.data, members.data, folders.data])

  // ---- layout and saved views
  const views = useViews(hh)
  const viewActions = useViewActions(hh, userId)
  const [layout, setLayout] = useState<Layout>(DEFAULT_LAYOUT)
  const [activeView, setActiveView] = useState<SavedView | null>(null)
  const applied = useRef(false)
  // a link from a folder opens the grid filtered to it; otherwise the person's default view
  const linked = (useLocation().state ?? null) as { folder?: string } | null
  useEffect(() => {
    if (applied.current || !views.data) return
    applied.current = true
    const def = views.data.views.find((v) => v.id === views.data!.defaultId)
    const base = def ? normalizeLayout(def.layout) : DEFAULT_LAYOUT
    if (def) setActiveView(def)
    setLayout(linked?.folder ? { ...base, filters: [...base.filters, { col: 'folder_id', op: 'in', value: [linked.folder] }] } : base)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [views.data])
  const patchLayout = (p: Partial<Layout>) => setLayout((l) => ({ ...l, ...p }))
  const dirty = activeView ? JSON.stringify(normalizeLayout(activeView.layout)) !== JSON.stringify(layout) : JSON.stringify(layout) !== JSON.stringify(DEFAULT_LAYOUT)

  // ---- data
  const [searchText, setSearchText] = useState(layout.search)
  useEffect(() => setSearchText(layout.search), [layout.search])
  useEffect(() => { const t = setTimeout(() => patchLayout({ search: searchText }), 250); return () => clearTimeout(t) }, [searchText])
  const spec: GridSpec = useMemo(() => ({ search: layout.search, filters: layout.filters, sort: layout.sort }), [layout.search, layout.filters, layout.sort])
  const source = useGridSource(hh, spec)

  // ---- selection
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [allSelected, setAllSelected] = useState(false)
  const [selCols, setSelCols] = useState<Set<ColumnId>>(new Set())
  const lastClicked = useRef<number | null>(null)
  const specKey = JSON.stringify(spec)
  useEffect(() => { setSelected(new Set()); setAllSelected(false) }, [specKey])
  const selCount = allSelected ? source.total : selected.size

  const editRow = useEditRow((rows) => source.patchRows(rows))
  const save = (id: string) => (patch: Parameters<typeof editRow.mutateAsync>[0]['patch']) => editRow.mutateAsync({ id, patch })

  // ---- table (column state; rows only in browser mode)
  const columns = useMemo<ColumnDef<GridRow>[]>(() => COLUMNS.map((c) => ({
    id: c.id, header: c.label, size: c.width, minSize: 60, maxSize: 800,
    accessorFn: (r) => { const v = value(r, c.id); return Array.isArray(v) ? v.join(', ') : v },
    enableGrouping: Boolean(c.groupable),
  })), [])
  const [expanded, setExpanded] = useState<ExpandedState>({})
  // stable references: a new array each render makes the table recompute and reset its state in a loop
  const grouping = useMemo(() => (layout.groupBy && source.mode === 'client' ? [layout.groupBy] : []), [layout.groupBy, source.mode])
  const pinning = useMemo(() => ({ left: layout.columnPinning.left ?? [], right: layout.columnPinning.right ?? [] }), [layout.columnPinning])
  const table = useReactTable({
    data: source.rows ?? [],
    columns,
    getRowId: (r) => r.id,
    state: {
      columnOrder: layout.columnOrder,
      columnVisibility: layout.columnVisibility,
      columnSizing: layout.columnSizing as Record<string, number>,
      columnPinning: pinning,
      grouping, expanded,
    },
    onColumnSizingChange: (u) => setLayout((l) => ({ ...l, columnSizing: typeof u === 'function' ? u(l.columnSizing as Record<string, number>) : u })),
    onExpandedChange: setExpanded,
    columnResizeMode: 'onChange',
    autoResetExpanded: false, autoResetPageIndex: false,
    manualSorting: true, manualFiltering: true,
    getCoreRowModel: getCoreRowModel(),
    getGroupedRowModel: getGroupedRowModel(),
    getExpandedRowModel: getExpandedRowModel(),
    groupedColumnMode: false,
  })
  const leafColumns = [...table.getLeftVisibleLeafColumns(), ...table.getCenterVisibleLeafColumns(), ...table.getRightVisibleLeafColumns()]
  const tableRows = source.mode === 'client' ? table.getRowModel().rows : null
  const count = tableRows ? tableRows.length : source.total

  // ---- virtual rows
  const scroller = useRef<HTMLDivElement>(null)
  const virt = useVirtualizer({ count, getScrollElement: () => scroller.current, estimateSize: () => ROW_H, overscan: 20 })
  const items = virt.getVirtualItems()
  useEffect(() => { if (items.length) source.ensure(items[0].index, items[items.length - 1].index) })

  const toggleRow = (id: string, index: number, shift: boolean) => {
    if (allSelected) { // turning off one row out of "all": keep the rest selected explicitly (browser mode)
      if (source.rows) { const s = new Set(source.rows.map((r) => r.id)); s.delete(id); setSelected(s) }
      setAllSelected(false); return
    }
    const next = new Set(selected)
    if (shift && lastClicked.current !== null) {
      const [a, b] = [Math.min(lastClicked.current, index), Math.max(lastClicked.current, index)]
      const on = !selected.has(id)
      for (let i = a; i <= b; i++) {
        const r = tableRows ? tableRows[i]?.original : source.row(i)
        if (r && !(tableRows && tableRows[i].getIsGrouped())) { if (on) next.add(r.id); else next.delete(r.id) }
      }
    } else if (next.has(id)) next.delete(id)
    else next.add(id)
    lastClicked.current = index
    setSelected(next)
  }

  // ---- pinned cell styles
  const cellStyle = (col: Column<GridRow>, header = false): CSSProperties => {
    const pin = col.getIsPinned()
    // Description takes up any spare width, so the grid always fills the window like a spreadsheet.
    const base: CSSProperties = col.id === 'description' && !pin
      ? { width: col.getSize(), minWidth: col.getSize(), flex: '1 0 auto' }
      : { width: col.getSize(), minWidth: col.getSize(), maxWidth: col.getSize() }
    if (pin === 'left') return { ...base, position: 'sticky', left: CHECK_W + col.getStart('left'), zIndex: header ? 3 : 1 }
    if (pin === 'right') return { ...base, position: 'sticky', right: col.getAfter('right'), zIndex: header ? 3 : 1 }
    return base
  }
  const totalWidth = CHECK_W + table.getTotalSize()

  // ---- header drag to reorder
  const dragCol = useRef<ColumnId | null>(null)
  const dropOn = (target: ColumnId) => {
    const from = dragCol.current; dragCol.current = null
    if (!from || from === target) return
    const order = layout.columnOrder.filter((c) => c !== from)
    order.splice(order.indexOf(target), 0, from)
    patchLayout({ columnOrder: order })
  }
  const setSort = (col: ColumnId, desc: boolean | null, add = false) => {
    const rest = add ? layout.sort.filter((s) => s.col !== col) : []
    patchLayout({ sort: desc === null ? layout.sort.filter((s) => s.col !== col) : [...rest, { col, desc }] })
  }
  const pin = (col: ColumnId, side: 'left' | 'right' | null) => {
    const left = (layout.columnPinning.left ?? []).filter((c) => c !== col)
    const right = (layout.columnPinning.right ?? []).filter((c) => c !== col)
    if (side === 'left') left.push(col); if (side === 'right') right.unshift(col)
    patchLayout({ columnPinning: { left, right } })
  }

  const empty = !source.loading && source.total === 0
  const nothingAtAll = empty && !layout.search && layout.filters.length === 0

  return (
    <>
      <PageHeader title="Transactions" description={source.mode === 'server'
        ? `${source.total.toLocaleString()} rows. Large household: sorting, filters and totals run in the database.`
        : 'Every transaction you can see, across statements, accounts and members.'}
        actions={<div className="flex flex-wrap gap-2">{canManage && <DuplicateCheck hh={hh} />}<ViewsMenu hh={hh} userId={userId} views={views.data?.views ?? []} defaultId={views.data?.defaultId ?? null} active={activeView} dirty={dirty} layout={layout}
          onPick={(v) => { setActiveView(v); setLayout(v ? normalizeLayout(v.layout) : DEFAULT_LAYOUT) }} actions={viewActions} /></div>} />

      {/* toolbar */}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
          <Input value={searchText} onChange={(e) => setSearchText(e.target.value)} placeholder="Search merchant, description, notes, tags" className="pl-8" aria-label="Search" />
        </div>
        <DateRange filters={layout.filters} onChange={(from, to) => patchLayout({ filters: [
          ...layout.filters.filter((f) => !(f.col === 'txn_date' && (f.op === 'gte' || f.op === 'lte'))),
          ...(from ? [{ col: 'txn_date' as ColumnId, op: 'gte' as FilterOp, value: from }] : []),
          ...(to ? [{ col: 'txn_date' as ColumnId, op: 'lte' as FilterOp, value: to }] : []),
        ] })} />
        <MultiPick kind="folder" filters={layout.filters} options={optionsFor('folder_id', lk) ?? []}
          onChange={(f) => patchLayout({ filters: [...layout.filters.filter((x) => !(x.col === 'folder_id' && isQuick(x))), ...(f ? [f] : [])] })} />
        <MultiPick kind="account" filters={layout.filters} options={(optionsFor('account_id', lk) ?? []).sort((a, b) => a.label.localeCompare(b.label))}
          onChange={(f) => patchLayout({ filters: [...layout.filters.filter((x) => !(x.col === 'account_id' && isQuick(x))), ...(f ? [f] : [])] })} />
        <AddFilter lk={lk} onAdd={(f) => patchLayout({ filters: [...layout.filters, f] })} />
        <GroupMenu value={layout.groupBy} onChange={(g) => { setExpanded({}); patchLayout({ groupBy: g }) }} />
        <ColumnsMenu layout={layout} onChange={patchLayout} />
        {layout.filters.map((f, i) => isQuick(f) ? null : (
          <span key={i} className="inline-flex h-8 items-center gap-1 rounded-full border bg-muted/40 pr-1 pl-3 text-xs">
            {describeFilter(f, lk)}
            <button aria-label="Remove filter" className="rounded-full p-1 hover:bg-accent" onClick={() => patchLayout({ filters: layout.filters.filter((_, j) => j !== i) })}><X className="size-3" /></button>
          </span>
        ))}
        {(layout.filters.length > 0 || layout.search) && <Button variant="ghost" size="sm" onClick={() => { setSearchText(''); patchLayout({ filters: [], search: '' }) }}>Clear</Button>}
      </div>

      {source.error ? <Alert variant="error" title="Couldn’t load transactions">{readableError(source.error)}</Alert>
        : nothingAtAll ? (
          <div className="rounded-lg border border-dashed p-12 text-center">
            <p className="font-medium">No transactions yet</p>
            <p className="mt-1 text-sm text-muted-foreground">They appear here once a statement is read. {role === 'viewer' || role === 'member' ? 'Statements shared with you show up too.' : ''}</p>
            {canUpload && <Button asChild className="mt-4"><Link to="/upload"><Upload /> Upload statements</Link></Button>}
          </div>
        ) : source.mode === 'server' && layout.groupBy ? (
          <ServerGroups source={source} col={layout.groupBy} lk={lk} onPick={(key) => patchLayout({ groupBy: null, filters: [...layout.filters, { col: layout.groupBy!, op: key === null ? 'is_null' : 'eq', value: key }] })} />
        ) : (
          <div ref={scroller} role="grid" aria-rowcount={count} aria-label="Transactions"
            className="relative overflow-auto rounded-lg border" style={{ height: 'max(420px, calc(100svh - 270px))' }}>
            <div style={{ width: totalWidth, minWidth: '100%' }}>
              {/* header */}
              <div role="row" className="sticky top-0 z-10 flex border-b bg-background text-xs font-medium text-muted-foreground" style={{ height: ROW_H, width: totalWidth, minWidth: '100%' }}>
                <div className="sticky left-0 z-[4] flex items-center justify-center border-r border-border/50 bg-muted/40" style={{ width: CHECK_W, minWidth: CHECK_W }}>
                  <Check checked={allSelected || (count > 0 && selected.size >= count)} partial={!allSelected && selected.size > 0}
                    label="Select every row" onChange={() => { if (allSelected || selected.size) { setAllSelected(false); setSelected(new Set()) } else setAllSelected(true) }} />
                </div>
                {leafColumns.map((col) => {
                  const id = col.id as ColumnId
                  const s = layout.sort.find((x) => x.col === id)
                  const colSelected = selCols.has(id)
                  return (
                    <div key={id} role="columnheader" style={cellStyle(col, true)} draggable
                      onDragStart={() => { dragCol.current = id }} onDragOver={(e) => e.preventDefault()} onDrop={() => dropOn(id)}
                      aria-sort={s ? (s.desc ? 'descending' : 'ascending') : 'none'}
                      className={cn('group relative flex items-center gap-1 border-r border-border/50 bg-muted/40 px-2', colSelected && 'bg-primary/10 text-foreground', COLUMN[id].kind === 'money' && 'justify-end')}>
                      <GripVertical className="size-3 shrink-0 cursor-grab opacity-0 group-hover:opacity-40" />
                      <button className="min-w-0 truncate text-left hover:text-foreground" title="Sort (shift-click to add)"
                        onClick={(e) => setSort(id, s ? (s.desc ? null : true) : false, e.shiftKey)}>{COLUMN[id].label}</button>
                      {s && (s.desc ? <ArrowDown className="size-3 shrink-0" /> : <ArrowUp className="size-3 shrink-0" />)}
                      <HeaderMenu id={id} sorted={s?.desc ?? null} pinned={col.getIsPinned()} selected={colSelected}
                        onSort={(d) => setSort(id, d)} onPin={(p) => pin(id, p)} onHide={() => patchLayout({ columnVisibility: { ...layout.columnVisibility, [id]: false } })}
                        onSelect={() => { const n = new Set(selCols); if (n.has(id)) n.delete(id); else n.add(id); setSelCols(n) }}
                        onGroup={COLUMN[id].groupable ? () => { setExpanded({}); patchLayout({ groupBy: id }) } : undefined} />
                      <div onMouseDown={col.getCanResize() ? table.getHeaderGroups()[0].headers.find((h) => h.column.id === id)?.getResizeHandler() : undefined}
                        onDoubleClick={() => patchLayout({ columnSizing: { ...layout.columnSizing, [id]: COLUMN[id].width } })}
                        className="absolute top-0 right-0 h-full w-1.5 cursor-col-resize select-none hover:bg-primary/40" aria-hidden />
                    </div>
                  )
                })}
              </div>
              {/* body */}
              {source.loading ? (
                <div className="grid gap-2 p-3">{Array.from({ length: 10 }, (_, i) => <Skeleton key={i} className="h-6" />)}</div>
              ) : empty ? (
                <p className="p-10 text-center text-sm text-muted-foreground">No transactions match. Try a different search or remove a filter.</p>
              ) : (
                <div style={{ height: virt.getTotalSize(), position: 'relative' }}>
                  {items.map((vi) => {
                    const trow: Row<GridRow> | undefined = tableRows?.[vi.index]
                    if (trow?.getIsGrouped()) {
                      return <GroupRow key={trow.id} row={trow} col={layout.groupBy!} lk={lk} top={vi.start} width={totalWidth} />
                    }
                    const r = trow?.original ?? source.row(vi.index)
                    const isSel = r ? allSelected || selected.has(r.id) : false
                    return (
                      <div key={r?.id ?? `p${vi.index}`} role="row" aria-rowindex={vi.index + 2} aria-selected={isSel}
                        className={cn('absolute left-0 flex border-b border-border/60 text-sm', isSel ? 'bg-primary/5' : vi.index % 2 ? 'bg-muted/15 hover:bg-muted/40' : 'bg-background hover:bg-muted/40', trow && trow.depth > 0 && 'bg-muted/10')}
                        style={{ top: vi.start, height: ROW_H, width: totalWidth, minWidth: '100%' }}>
                        <div className={cn('sticky left-0 z-[2] flex items-center justify-center', isSel ? 'bg-primary/5' : 'bg-inherit')} style={{ width: CHECK_W, minWidth: CHECK_W }}>
                          {r && <Check checked={isSel} label="Select row" onChange={(shift) => toggleRow(r.id, vi.index, shift)} />}
                        </div>
                        {leafColumns.map((col) => (
                          <div key={col.id} role="gridcell" style={cellStyle(col)}
                            className={cn('flex items-center overflow-hidden border-r border-border/40 bg-inherit px-2 tabular-nums', col.getIsPinned() && 'bg-background', selCols.has(col.id as ColumnId) && 'bg-primary/5')}>
                            {r ? <Cell col={col.id as ColumnId} row={r} lk={lk} canEdit={canEditRow(r)} onSave={save(r.id)} onReceipt={source.refresh} />
                              : <Skeleton className="h-4 w-full" />}
                          </div>
                        ))}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          </div>
        )}

      {!source.error && !nothingAtAll && (
        <SelectionBar source={source} spec={spec} hh={hh} lk={lk} count={selCount} allSelected={allSelected} selected={selected} cols={selCols} canEdit={canEditAny}
          onClear={() => { setSelected(new Set()); setAllSelected(false); setSelCols(new Set()) }} />
      )}
    </>
  )
}

// ---------------------------------------------------------------------------
function Check({ checked, partial, label: name, onChange }: { checked: boolean; partial?: boolean; label: string; onChange: (shift: boolean) => void }) {
  return (
    <button role="checkbox" aria-checked={partial ? 'mixed' : checked} aria-label={name} onClick={(e) => onChange(e.shiftKey)}
      className={cn('flex size-4 items-center justify-center rounded border', checked || partial ? 'border-primary bg-primary text-primary-foreground' : 'border-input hover:border-foreground')}>
      {checked ? <svg viewBox="0 0 12 12" className="size-3"><path d="M2.5 6.5l2.5 2.5 4.5-5" fill="none" stroke="currentColor" strokeWidth="1.8" /></svg> : partial ? <span className="h-0.5 w-2 bg-current" /> : null}
    </button>
  )
}

function HeaderMenu({ id, sorted, pinned, selected, onSort, onPin, onHide, onSelect, onGroup }: {
  id: ColumnId; sorted: boolean | null; pinned: false | 'left' | 'right'; selected: boolean
  onSort: (desc: boolean | null) => void; onPin: (p: 'left' | 'right' | null) => void; onHide: () => void; onSelect: () => void; onGroup?: () => void
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="ml-auto shrink-0 rounded p-0.5 [@media(hover:hover)]:opacity-0 group-hover:opacity-100 focus:opacity-100 hover:bg-accent data-[state=open]:opacity-100" aria-label={`${COLUMN[id].label} column options`}>
        <MoreHorizontal className="size-3.5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuItem onSelect={() => onSort(false)}><ArrowUp /> Sort ascending</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onSort(true)}><ArrowDown /> Sort descending</DropdownMenuItem>
        {sorted !== null && <DropdownMenuItem onSelect={() => onSort(null)}><X /> Clear sort</DropdownMenuItem>}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onSelect}><Sigma /> {selected ? 'Unselect column' : 'Select column for totals'}</DropdownMenuItem>
        {onGroup && <DropdownMenuItem onSelect={onGroup}><Layers /> Group by this</DropdownMenuItem>}
        <DropdownMenuSeparator />
        {pinned !== 'left' && <DropdownMenuItem onSelect={() => onPin('left')}><Pin /> Pin left</DropdownMenuItem>}
        {pinned !== 'right' && <DropdownMenuItem onSelect={() => onPin('right')}><Pin /> Pin right</DropdownMenuItem>}
        {pinned && <DropdownMenuItem onSelect={() => onPin(null)}><PinOff /> Unpin</DropdownMenuItem>}
        <DropdownMenuItem onSelect={onHide}><EyeOff /> Hide column</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function GroupRow({ row, col, lk, top, width }: { row: Row<GridRow>; col: ColumnId; lk: Lookups; top: number; width: number }) {
  const leaves = row.getLeafRows().filter((r) => !r.getIsGrouped())
  const sum = leaves.reduce((a, r) => a + r.original.amount_cents, 0)
  const raw = col === 'tags' ? row.groupingValue : value(leaves[0].original, col)
  return (
    <div role="row" className="absolute left-0 flex items-center border-b bg-muted/50 text-sm font-medium" style={{ top, height: ROW_H, width, minWidth: '100%' }}>
      {/* label and total stay in view while the grid scrolls sideways */}
      <span className="sticky left-0 flex items-center gap-2 bg-inherit px-3">
        <button onClick={row.getToggleExpandedHandler()} className="flex items-center gap-1.5" aria-expanded={row.getIsExpanded()}>
          {row.getIsExpanded() ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
          {label(col, raw, lk)}
        </button>
        <span className="font-normal text-muted-foreground">{leaves.length.toLocaleString()} rows</span>
        <span className="tabular-nums">{money(sum, { sign: true })}</span>
      </span>
    </div>
  )
}

function ServerGroups({ source, col, lk, onPick }: { source: GridSource; col: ColumnId; lk: Lookups; onPick: (key: string | null) => void }) {
  const q = useQuery({ queryKey: ['grid-groups', col, source.total, source.groups], queryFn: () => source.groups(col)! })
  if (q.error) return <Alert variant="error" title="Couldn’t group">{readableError(q.error)}</Alert>
  if (!q.data) return <div className="grid gap-2">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-9" />)}</div>
  return (
    <div className="divide-y rounded-lg border">
      {q.data.map((g) => (
        <button key={g.key ?? 'none'} onClick={() => onPick(g.key)} className="flex w-full items-center gap-3 px-4 py-2.5 text-left text-sm hover:bg-muted/40">
          <ChevronRight className="size-4 text-muted-foreground" />
          <span className="font-medium">{label(col, col === 'tax_deductible' ? g.key === 'true' : g.key, lk)}</span>
          <span className="text-muted-foreground">{g.rows.toLocaleString()} rows</span>
          <span className="ml-auto tabular-nums">{money(g.totalCents, { sign: true })}</span>
        </button>
      ))}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Selection: live stats and bulk edit
// ---------------------------------------------------------------------------
function SelectionBar({ source, spec, hh, lk, count, allSelected, selected, cols, canEdit, onClear }: {
  source: GridSource; spec: GridSpec; hh: string; lk: Lookups; count: number; allSelected: boolean; selected: Set<string>; cols: Set<ColumnId>; canEdit: boolean; onClear: () => void
}) {
  const statCols: ColumnId[] = cols.size ? [...cols] : ['amount']
  const ids = allSelected || selected.size === 0 ? null : [...selected]
  const key = JSON.stringify([statCols, ids, allSelected, spec, source.total, source.mode])
  const stats = useQuery({ queryKey: ['grid-stats', hh, key, source.rows], queryFn: () => source.stats(statCols, ids), placeholderData: (p) => p })
  const scope = count ? `${count.toLocaleString()} selected` : `All ${source.total.toLocaleString()} shown`
  return (
    <div className="sticky bottom-0 z-10 mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 rounded-lg border bg-background/95 px-4 py-2.5 text-sm shadow-sm backdrop-blur">
      <span className="font-medium">{scope}</span>
      {stats.error ? <span className="text-destructive">{readableError(stats.error)}</span>
        : (stats.data ?? []).map((s) => <StatGroup key={s.col} s={s} lk={lk} />)}
      <div className="ml-auto flex items-center gap-2">
        <ExportSelected hh={hh} source={source} spec={spec} ids={ids} count={count} lk={lk} />
        {count > 0 && canEdit && <BulkEdit source={source} spec={spec} hh={hh} lk={lk} ids={ids} count={count} onDone={onClear} />}
        {(count > 0 || cols.size > 0) && <Button variant="ghost" size="sm" onClick={onClear}>Clear selection</Button>}
      </div>
    </div>
  )
}

function StatGroup({ s, lk }: { s: ColumnStats; lk: Lookups }) {
  const kind = COLUMN[s.col].kind
  const fmt = (v: number | string | null) => v === null ? '—' : kind === 'money' ? money(Number(v)) : kind === 'number' ? Number(v).toLocaleString(undefined, { maximumFractionDigits: 2 }) : label(s.col, v, lk)
  const parts: [string, string][] = kind === 'money' || kind === 'number'
    ? [['Sum', fmt(s.sum)], ['Avg', s.avg === null ? '—' : fmt(Math.round(s.avg))], ['Min', fmt(s.min)], ['Max', fmt(s.max)], ['Distinct', s.distinct.toLocaleString()]]
    : [['Filled', s.filled.toLocaleString()], ['Distinct', s.distinct.toLocaleString()], ...(kind === 'date' ? [['Earliest', fmt(s.min)], ['Latest', fmt(s.max)]] as [string, string][] : [])]
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{COLUMN[s.col].label}</span>
      {parts.map(([k, v]) => <span key={k}><span className="text-muted-foreground">{k}</span> <span className="tabular-nums">{v}</span></span>)}
    </span>
  )
}

function BulkEdit({ source, spec, hh, lk, ids, count, onDone }: { source: GridSource; spec: GridSpec; hh: string; lk: Lookups; ids: string[] | null; count: number; onDone: () => void }) {
  const bulk = useBulkEdit(() => { source.refresh(); onDone() })
  const move = useMoveRows(() => { source.refresh(); onDone() })
  const targetIds = async () => ids ?? (source.rows ? source.rows.map((r) => r.id) : await allIds(hh, spec, source.total))
  const folderOptions = optionsFor('folder_id', lk) ?? []
  const [tag, setTag] = useState('')
  const [tagOpen, setTagOpen] = useState(false)
  const apply = async (patch: BulkPatch, what: string) => {
    try {
      const target = ids ?? (source.rows ? source.rows.map((r) => r.id) : await allIds(hh, spec, source.total))
      const n = await bulk.mutateAsync({ ids: target, patch })
      toast.success(`${what} on ${n.toLocaleString()} row${n === 1 ? '' : 's'}`)
    } catch (e) { toast.error(readableError(e)) }
  }
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button size="sm" variant="outline" loading={bulk.isPending}>Edit {count.toLocaleString()} rows <ChevronDown /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="max-h-96 w-64 overflow-auto">
          <DropdownMenuLabel>Set category</DropdownMenuLabel>
          {groupCategories(lk.categories).map(([kind, cats]) => (
            <div key={kind}>
              <DropdownMenuLabel className="pt-2 text-[11px] uppercase">{kind}</DropdownMenuLabel>
              {cats.map((c) => <DropdownMenuItem key={c.id} onSelect={() => void apply({ category_id: c.id }, `Category set to ${c.name}`)}>{c.name}</DropdownMenuItem>)}
            </div>
          ))}
          {canAddCategory() && <DropdownMenuItem onSelect={() => void newCategory().then((id) => { if (id) void apply({ category_id: id }, 'Category set') })}><Plus /> New category…</DropdownMenuItem>}
          <DropdownMenuSeparator />
          <DropdownMenuLabel>Folder</DropdownMenuLabel>
          {folderOptions.map((f) => <DropdownMenuItem key={f.value} onSelect={() => void move(targetIds, f.value, 'move', `Moved to ${f.label}`)}>Move to {f.label}</DropdownMenuItem>)}
          <DropdownMenuItem onSelect={() => void move(targetIds, null, 'none', 'Removed from folder')}>Remove from folder</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void move(targetIds, null, 'statement', 'Back in their statement’s folder')}>Use their statement’s folder</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setTagOpen(true)}><Plus /> Add a tag…</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void apply({ tax_deductible: true }, 'Marked tax-deductible')}>Mark tax-deductible</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void apply({ tax_deductible: false }, 'Marked not deductible')}>Mark not deductible</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void apply({ business_use: 'business' }, 'Marked business')}>Mark business</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void apply({ business_use: 'personal' }, 'Marked personal')}>Mark personal</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void apply({ reimbursable: true }, 'Marked reimbursable')}>Mark reimbursable</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void apply({ reimbursable: false }, 'Marked not reimbursable')}>Mark not reimbursable</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog open={tagOpen} onOpenChange={setTagOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Add a tag to {count.toLocaleString()} rows</DialogTitle></DialogHeader>
          <form onSubmit={(e) => { e.preventDefault(); if (tag.trim()) { setTagOpen(false); void apply({ add_tags: [tag.trim()] }, `Tagged “${tag.trim()}”`); setTag('') } }} className="grid gap-4">
            <Input autoFocus value={tag} onChange={(e) => setTag(e.target.value)} maxLength={40} placeholder="e.g. client A" aria-label="Tag" />
            <DialogFooter><Button type="submit" disabled={!tag.trim()}>Add tag</Button></DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}

// ---------------------------------------------------------------------------
// Toolbar menus
// ---------------------------------------------------------------------------
function GroupMenu({ value: v, onChange }: { value: ColumnId | null; onChange: (c: ColumnId | null) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button variant="outline" size="sm"><Layers /> {v ? `Grouped by ${COLUMN[v].label.toLowerCase()}` : 'Group'}</Button></DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {GROUPABLE.map((c) => <DropdownMenuItem key={c} onSelect={() => onChange(c)}>{COLUMN[c].label}</DropdownMenuItem>)}
        {v && <><DropdownMenuSeparator /><DropdownMenuItem onSelect={() => onChange(null)}><X /> No grouping</DropdownMenuItem></>}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function ColumnsMenu({ layout, onChange }: { layout: Layout; onChange: (p: Partial<Layout>) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button variant="outline" size="sm"><Columns3 /> Columns</Button></DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-96 overflow-auto">
        <DropdownMenuLabel>Show columns (drag headers to reorder)</DropdownMenuLabel>
        {layout.columnOrder.map((c) => (
          <DropdownMenuItem key={c} onSelect={(e) => { e.preventDefault(); onChange({ columnVisibility: { ...layout.columnVisibility, [c]: !layout.columnVisibility[c] } }) }}>
            <span className={cn('flex size-4 items-center justify-center rounded border', layout.columnVisibility[c] && 'border-primary bg-primary text-primary-foreground')}>
              {layout.columnVisibility[c] && <svg viewBox="0 0 12 12" className="size-3"><path d="M2.5 6.5l2.5 2.5 4.5-5" fill="none" stroke="currentColor" strokeWidth="1.8" /></svg>}
            </span>
            {COLUMN[c].label}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => onChange({ columnOrder: DEFAULT_LAYOUT.columnOrder, columnVisibility: DEFAULT_LAYOUT.columnVisibility, columnSizing: {}, columnPinning: DEFAULT_LAYOUT.columnPinning })}><RotateCcw /> Reset columns</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const OPS: Record<string, { op: FilterOp; label: string }[]> = {
  date: [{ op: 'gte', label: 'on or after' }, { op: 'lte', label: 'on or before' }, { op: 'eq', label: 'is' }],
  money: [{ op: 'gte', label: 'at least' }, { op: 'lte', label: 'at most' }, { op: 'eq', label: 'exactly' }],
  number: [{ op: 'gte', label: 'at least' }, { op: 'lte', label: 'at most' }],
  text: [{ op: 'contains', label: 'contains' }, { op: 'eq', label: 'is' }, { op: 'is_null', label: 'is empty' }, { op: 'not_null', label: 'is not empty' }],
  ref: [{ op: 'in', label: 'is' }, { op: 'not_in', label: 'is not' }, { op: 'is_null', label: 'is empty' }],
  enum: [{ op: 'eq', label: 'is' }, { op: 'is_null', label: 'is empty' }],
  bool: [{ op: 'eq', label: 'is' }],
  tags: [{ op: 'has_tag', label: 'has tag' }],
}

function optionsFor(col: ColumnId, lk: Lookups): { value: string; label: string }[] | null {
  switch (col) {
    case 'category_id': return lk.categories.map((c) => ({ value: c.id, label: c.name }))
    case 'account_id': return [...lk.account].map(([value, label]) => ({ value, label }))
    case 'owner_member_id': return [...lk.member].map(([value, label]) => ({ value, label }))
    case 'uploaded_by': return [...lk.userName].map(([value, label]) => ({ value, label }))
    case 'folder_id': return [...lk.folder].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label))
    case 'type': return Object.entries(TYPE_LABEL).map(([value, label]) => ({ value, label }))
    case 'business_use': return [{ value: 'business', label: 'Business' }, { value: 'personal', label: 'Personal' }]
    case 'tax_deductible': case 'reimbursable': case 'receipt': return [{ value: 'true', label: 'Yes' }, { value: 'false', label: 'No' }]
    default: return null
  }
}

function describeFilter(f: Filter, lk: Lookups): string {
  const kind = COLUMN[f.col].kind
  const op = OPS[kind].find((o) => o.op === f.op)?.label ?? f.op
  const v = f.op === 'is_null' || f.op === 'not_null' ? '' : Array.isArray(f.value) ? f.value.map((x) => label(f.col, x, lk)).join(' or ')
    : kind === 'money' ? money(Math.round(Number(f.value) * 100)) : label(f.col, f.value, lk)
  return `${COLUMN[f.col].label} ${op} ${v}`.trim()
}

function AddFilter({ lk, onAdd }: { lk: Lookups; onAdd: (f: Filter) => void }) {
  const [open, setOpen] = useState(false)
  const [col, setCol] = useState<ColumnId>('category_id')
  const kind = COLUMN[col].kind
  const [op, setOp] = useState<FilterOp>(OPS[kind][0].op)
  const [val, setVal] = useState('')
  const [multi, setMulti] = useState<string[]>([])
  useEffect(() => { setOp(OPS[COLUMN[col].kind][0].op); setVal(''); setMulti([]) }, [col])
  const options = optionsFor(col, lk)
  const needsValue = op !== 'is_null' && op !== 'not_null'
  const ready = !needsValue || (op === 'in' || op === 'not_in' ? multi.length > 0 : val.trim() !== '')
  const submit = () => {
    let v: unknown = val.trim()
    if (op === 'in' || op === 'not_in') v = multi
    else if (kind === 'money') { const n = Number(String(v).replace(/[$,]/g, '')); if (!Number.isFinite(n)) return toast.error('Enter an amount, like -50 or 1200'); v = n }
    else if (kind === 'number') v = Number(v)
    else if (kind === 'bool') v = v === 'true'
    onAdd({ col, op, value: needsValue ? v : null })
    setOpen(false)
  }
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}><FilterIcon /> Filter</Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Add a filter</DialogTitle><DialogDescription>Filters combine: a row must match all of them.</DialogDescription></DialogHeader>
          <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (ready) submit() }}>
            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-1.5"><Label htmlFor="f-col">Column</Label>
                <select id="f-col" value={col} onChange={(e) => setCol(e.target.value as ColumnId)} className="h-9 rounded-md border bg-transparent px-2 text-sm">
                  {COLUMNS.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                </select>
              </div>
              <div className="grid gap-1.5"><Label htmlFor="f-op">Condition</Label>
                <select id="f-op" value={op} onChange={(e) => setOp(e.target.value as FilterOp)} className="h-9 rounded-md border bg-transparent px-2 text-sm">
                  {OPS[kind].map((o) => <option key={o.op} value={o.op}>{o.label}</option>)}
                </select>
              </div>
            </div>
            {needsValue && (op === 'in' || op === 'not_in') && options ? (
              <div className="grid max-h-60 gap-1 overflow-auto rounded-md border p-2">
                {options.map((o) => (
                  <label key={o.value} className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={multi.includes(o.value)} onChange={(e) => setMulti(e.target.checked ? [...multi, o.value] : multi.filter((x) => x !== o.value))} />{o.label}
                  </label>
                ))}
              </div>
            ) : needsValue && options ? (
              <select value={val} onChange={(e) => setVal(e.target.value)} aria-label="Value" className="h-9 rounded-md border bg-transparent px-2 text-sm">
                <option value="" disabled>Choose…</option>
                {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            ) : needsValue ? (
              <Input aria-label="Value" autoFocus value={val} onChange={(e) => setVal(e.target.value)}
                type={kind === 'date' ? 'date' : 'text'} inputMode={kind === 'money' || kind === 'number' ? 'decimal' : undefined}
                placeholder={kind === 'money' ? 'Dollars, e.g. -50 (spending is negative)' : ''} />
            ) : null}
            <DialogFooter><Button type="submit" disabled={!ready}>Add filter</Button></DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}

function ViewsMenu({ hh: _hh, userId, views, defaultId, active, dirty, layout, onPick, actions }: {
  hh: string; userId: string; views: SavedView[]; defaultId: string | null; active: SavedView | null; dirty: boolean; layout: Layout
  onPick: (v: SavedView | null) => void; actions: ReturnType<typeof useViewActions>
}) {
  const [saveAs, setSaveAs] = useState(false)
  const [name, setName] = useState('')
  const [share, setShare] = useState(false)
  const mine = active && active.user_id === userId
  const run = (p: Promise<unknown>, ok: string) => p.then(() => toast.success(ok)).catch((e) => toast.error(readableError(e)))
  return (
    <div className="flex items-center gap-2">
      {dirty && mine && <Button size="sm" variant="outline" loading={actions.update.isPending}
        onClick={() => void run(actions.update.mutateAsync({ id: active.id, layout }).then((v) => onPick(v)), `Saved “${active.name}”`)}><Save /> Save view</Button>}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="sm" variant="outline">{active ? active.name : 'All transactions'}{dirty && <span className="text-muted-foreground">(edited)</span>} <ChevronDown /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-72">
          <DropdownMenuLabel>Views</DropdownMenuLabel>
          <DropdownMenuItem onSelect={() => onPick(null)}>All transactions{!defaultId && <Star className="ml-auto fill-current" />}</DropdownMenuItem>
          {views.map((v) => (
            <DropdownMenuItem key={v.id} onSelect={() => onPick(v)}>
              <span className="truncate">{v.name}</span>
              {v.shared && <Users className="size-3.5 text-muted-foreground" aria-label="Shared with the household" />}
              {v.id === defaultId && <Star className="ml-auto fill-current" aria-label="Your default" />}
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => { setName(''); setShare(false); setSaveAs(true) }}><Plus /> Save as new view…</DropdownMenuItem>
          {active && active.id !== defaultId && <DropdownMenuItem onSelect={() => void run(actions.setDefault.mutateAsync(active.id), `“${active.name}” opens by default`)}><Star /> Make this my default</DropdownMenuItem>}
          {!active && defaultId && <DropdownMenuItem onSelect={() => void run(actions.setDefault.mutateAsync(null), 'All transactions opens by default')}><Star /> Make this my default</DropdownMenuItem>}
          {mine && <DropdownMenuItem onSelect={() => void run(actions.update.mutateAsync({ id: active.id, shared: !active.shared }).then((v) => onPick({ ...active, shared: v.shared })), active.shared ? 'Only you see this view now' : 'Shared with the household')}>
            <Users /> {active.shared ? 'Stop sharing' : 'Share with household'}</DropdownMenuItem>}
          {mine && <DropdownMenuItem variant="destructive" onSelect={() => void run(actions.remove.mutateAsync(active.id).then(() => onPick(null)), `Deleted “${active.name}”`)}><Trash2 /> Delete view</DropdownMenuItem>}
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog open={saveAs} onOpenChange={setSaveAs}>
        <DialogContent>
          <DialogHeader><DialogTitle>Save view</DialogTitle><DialogDescription>Saves the columns, their order, widths and pins, filters, search, sort and grouping.</DialogDescription></DialogHeader>
          <form className="grid gap-4" onSubmit={(e) => {
            e.preventDefault()
            void run(actions.create.mutateAsync({ name, layout, shared: share }).then((v) => { setSaveAs(false); onPick(v) }), `Saved “${name.trim()}”`)
          }}>
            <div className="grid gap-1.5"><Label htmlFor="v-name">Name</Label><Input id="v-name" autoFocus maxLength={60} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Business meals 2026" /></div>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={share} onChange={(e) => setShare(e.target.checked)} /> Share with the household</label>
            <DialogFooter><Button type="submit" disabled={!name.trim()} loading={actions.create.isPending}>Save</Button></DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  )
}
