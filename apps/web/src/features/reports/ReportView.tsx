import { useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { cellText, GROUP_LABELS, names, type BuiltReport, type GroupNode, type Lookups } from '@a-tax/reports'
import { money } from '@/lib/types'
import { cn } from '@/lib/utils'
import { BarList, Columns } from './Charts'

/** Renders a built report: totals, charts, groups with subtotals, Schedule C, statements, every row. */
export function ReportView({ report, lookups, onOpenRow }: { report: BuiltReport; lookups: Lookups; onOpenRow?: (rowId: string, statementId: string) => void }) {
  const spendsMostly = report.totals.outCents >= report.totals.inCents
  return (
    <div className="@container grid grid-cols-1 gap-6">
      <div className="grid grid-cols-2 gap-3 @xl:grid-cols-4">
        <Tile label="Transactions" value={report.totals.count.toLocaleString()} />
        <Tile label="Money in" value={money(report.totals.inCents)} />
        <Tile label="Money out" value={money(-report.totals.outCents)} />
        <Tile label="Net" value={money(report.totals.netCents)} />
      </div>
      {report.totals.count === 0 && <p className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">No transactions match these filters and dates.</p>}

      {report.charts !== false && report.totals.count > 0 && (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,24rem),1fr))] gap-4">
          {report.series.byMonth.length > 1 && (
            <div className="col-span-full">
              <Columns title={spendsMostly ? 'Spending over time' : 'Money in over time'} subtitle="Per month"
                data={report.series.byMonth} value={(p) => (spendsMostly ? p.outCents : p.inCents)} />
            </div>
          )}
          <BarList title={spendsMostly ? 'Spending by category' : 'Money in by category'} data={report.series.byCategory} value={(p) => (spendsMostly ? p.outCents : p.inCents)} />
          {report.series.byMember.length > 1
            ? <BarList title={spendsMostly ? 'Spending by member' : 'Money in by member'} data={report.series.byMember} value={(p) => (spendsMostly ? p.outCents : p.inCents)} />
            : null}
        </div>
      )}

      {report.groups.length > 0 && (
        <section>
          <h2 className="mb-2 text-sm font-semibold">By {report.groupBy.map((g) => GROUP_LABELS[g].toLowerCase()).join(', then ')}</h2>
          <GroupTable report={report} />
        </section>
      )}

      {report.scheduleC && (
        <section>
          <h2 className="mb-1 text-sm font-semibold">Schedule C line totals</h2>
          <p className="mb-2 text-xs text-muted-foreground">From each category’s Schedule C line. Uncategorized and personal rows aren’t on a line; they’re still in the detail below.</p>
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full text-sm">
              <thead className="bg-muted/50 text-left text-xs text-muted-foreground"><tr><th className="px-3 py-2 font-medium">Line</th><th className="px-3 py-2 font-medium">Categories</th><th className="px-3 py-2 text-right font-medium">Rows</th><th className="px-3 py-2 text-right font-medium">Amount</th></tr></thead>
              <tbody>
                {report.scheduleC.map((l) => <tr key={l.line} className="border-t"><td className="px-3 py-2"><span className="font-medium tabular-nums">{l.line}</span> {l.label}</td><td className="px-3 py-2 text-muted-foreground">{l.categories.join(', ')}</td><td className="px-3 py-2 text-right tabular-nums">{l.count}</td><td className="px-3 py-2 text-right tabular-nums">{money(l.cents)}</td></tr>)}
                {!report.scheduleC.length && <tr><td colSpan={4} className="px-3 py-6 text-center text-muted-foreground">No rows have a category on a Schedule C line yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {report.statements && (
        <section>
          <h2 className="mb-2 text-sm font-semibold">Source statements ({report.statements.length})</h2>
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full text-sm">
              <thead className="bg-muted/50 text-left text-xs text-muted-foreground"><tr><th className="px-3 py-2 font-medium">Statement</th><th className="px-3 py-2 font-medium">Account</th><th className="px-3 py-2 font-medium">Period</th><th className="px-3 py-2 text-right font-medium">Rows</th><th className="px-3 py-2 text-right font-medium">Net</th></tr></thead>
              <tbody>{report.statements.map((s) => (
                <tr key={s.id} className="border-t"><td className="px-3 py-2">{s.name}</td><td className="px-3 py-2 text-muted-foreground">{s.account}</td><td className="px-3 py-2 tabular-nums text-muted-foreground">{s.periodStart && s.periodEnd ? `${s.periodStart} to ${s.periodEnd}` : '—'}</td><td className="px-3 py-2 text-right tabular-nums">{s.count}</td><td className="px-3 py-2 text-right tabular-nums">{money(s.netCents)}</td></tr>
              ))}</tbody>
            </table>
          </div>
        </section>
      )}

      {report.totals.count > 0 && (
        <section>
          <h2 className="mb-2 text-sm font-semibold">All transactions ({report.rows.length.toLocaleString()})</h2>
          <DetailTable report={report} lookups={lookups} onOpenRow={onOpenRow} />
        </section>
      )}
    </div>
  )
}

function Tile({ label, value }: { label: string; value: string }) {
  return <div className="rounded-lg border px-4 py-3"><div className="text-xs text-muted-foreground">{label}</div><div className="mt-1 text-lg font-semibold tabular-nums">{value}</div></div>
}

function GroupTable({ report }: { report: BuiltReport }) {
  const [closed, setClosed] = useState<Set<string>>(new Set())
  const nested = report.groupBy.length > 1
  const line = (g: GroupNode, depth: number, path: string): React.ReactNode[] => {
    const id = `${path}/${g.key}`
    const open = !closed.has(id)
    const out: React.ReactNode[] = [
      <tr key={id} className={cn('border-t', g.children && 'bg-muted/30 font-medium')}>
        <td className="px-3 py-2" style={{ paddingLeft: `${0.75 + depth * 1.25}rem` }}>
          {g.children ? (
            <button type="button" className="inline-flex items-center gap-1" aria-expanded={open}
              onClick={() => setClosed((s) => { const n = new Set(s); if (open) n.add(id); else n.delete(id); return n })}>
              {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}{g.label}
            </button>
          ) : g.label}
        </td>
        <td className="px-3 py-2 text-right tabular-nums">{g.count.toLocaleString()}</td>
        <td className="px-3 py-2 text-right tabular-nums">{money(g.inCents)}</td>
        <td className="px-3 py-2 text-right tabular-nums">{money(-g.outCents)}</td>
        <td className="px-3 py-2 text-right tabular-nums">{money(g.netCents)}</td>
      </tr>,
    ]
    if (g.children && open) for (const c of g.children) out.push(...line(c, depth + 1, id))
    return out
  }
  return (
    <div className="overflow-x-auto rounded-lg border">
      <table className="w-full text-sm">
        <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
          <tr><th className="px-3 py-2 font-medium">{report.groupBy.map((g) => GROUP_LABELS[g]).join(' › ')}</th><th className="px-3 py-2 text-right font-medium">Transactions</th><th className="px-3 py-2 text-right font-medium">Money in</th><th className="px-3 py-2 text-right font-medium">Money out</th><th className="px-3 py-2 text-right font-medium">Net</th></tr>
        </thead>
        <tbody>
          {report.groups.flatMap((g) => line(g, 0, ''))}
          <tr className="border-t-2 font-semibold">
            <td className="px-3 py-2">Total{nested ? '' : ''}</td>
            <td className="px-3 py-2 text-right tabular-nums">{report.totals.count.toLocaleString()}</td>
            <td className="px-3 py-2 text-right tabular-nums">{money(report.totals.inCents)}</td>
            <td className="px-3 py-2 text-right tabular-nums">{money(-report.totals.outCents)}</td>
            <td className="px-3 py-2 text-right tabular-nums">{money(report.totals.netCents)}</td>
          </tr>
        </tbody>
      </table>
    </div>
  )
}

function DetailTable({ report, lookups, onOpenRow }: { report: BuiltReport; lookups: Lookups; onOpenRow?: (rowId: string, statementId: string) => void }) {
  const n = useMemo(() => names(lookups), [lookups])
  const ref = useRef<HTMLDivElement>(null)
  const v = useVirtualizer({ count: report.rows.length, getScrollElement: () => ref.current, estimateSize: () => 36, overscan: 12 })
  const cols = report.columns
  const template = cols.map((c) => (c.id === 'description' || c.id === 'notes' ? 'minmax(14rem,2fr)' : c.id === 'amount' ? 'minmax(7rem,auto)' : c.id === 'txn_date' || c.id === 'posted_date' ? '6.5rem' : 'minmax(8rem,1fr)')).join(' ')
  return (
    <div ref={ref} className="max-h-[36rem] overflow-auto rounded-lg border text-sm" role="table" aria-rowcount={report.rows.length + 1}>
      <div className="sticky top-0 z-10 grid min-w-max bg-muted text-xs font-medium text-muted-foreground" style={{ gridTemplateColumns: template }} role="row">
        {cols.map((c) => <div key={c.id} role="columnheader" className={cn('px-3 py-2', c.id === 'amount' && 'text-right')}>{c.label}</div>)}
      </div>
      <div className="relative min-w-max" style={{ height: v.getTotalSize() }}>
        {v.getVirtualItems().map((vi) => {
          const r = report.rows[vi.index]!
          return (
            <div key={r.id} role="row" className={cn('absolute inset-x-0 grid border-t', onOpenRow && 'cursor-pointer hover:bg-muted/40')} style={{ gridTemplateColumns: template, transform: `translateY(${vi.start}px)`, height: vi.size }}
              onClick={onOpenRow ? () => onOpenRow(r.id, r.statement_id) : undefined}>
              {cols.map((c) => (
                <div key={c.id} role="cell" className={cn('truncate px-3 py-2', c.id === 'amount' && 'text-right tabular-nums', (c.id === 'txn_date' || c.id === 'posted_date') && 'tabular-nums text-muted-foreground')}>
                  {c.id === 'amount' ? money(r.amount_cents) : cellText(c.id, r, n)}
                </div>
              ))}
            </div>
          )
        })}
      </div>
    </div>
  )
}
