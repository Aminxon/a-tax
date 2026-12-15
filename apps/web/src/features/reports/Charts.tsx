import { useState } from 'react'
import type { SeriesPoint } from '@a-tax/reports'
import { money } from '@/lib/types'
import { cn } from '@/lib/utils'

/**
 * One-series bar charts in a single hue (series slot 1), so no legend: the title names the
 * measure. Thin bars (max 24px), 4px rounded data end, square at the baseline, value at the
 * tip in text ink, recessive axes, a hover tooltip, and a table view of the same numbers.
 */
const fmtShort = (cents: number) => {
  const d = Math.abs(cents) / 100
  return d >= 1e6 ? `$${(d / 1e6).toFixed(1)}M` : d >= 1e4 ? `$${Math.round(d / 1e3)}k` : d >= 1e3 ? `$${(d / 1e3).toFixed(1)}k` : `$${Math.round(d)}`
}

function Frame({ title, subtitle, table, children }: { title: string; subtitle?: string; table: [string, number][]; children: React.ReactNode }) {
  const [asTable, setAsTable] = useState(false)
  return (
    <figure className="viz-root rounded-lg border p-4">
      <figcaption className="mb-3 flex items-baseline justify-between gap-2">
        <div><div className="text-sm font-medium">{title}</div>{subtitle && <div className="text-xs text-muted-foreground">{subtitle}</div>}</div>
        <button type="button" onClick={() => setAsTable((v) => !v)} className="text-xs text-muted-foreground underline-offset-2 hover:underline">{asTable ? 'Show chart' : 'Show table'}</button>
      </figcaption>
      {asTable ? (
        <table className="w-full text-sm">
          <tbody>{table.map(([l, v]) => <tr key={l} className="border-b last:border-0"><td className="py-1">{l}</td><td className="py-1 text-right tabular-nums">{money(v)}</td></tr>)}</tbody>
        </table>
      ) : children}
    </figure>
  )
}

/** Horizontal bars: categories or members, largest first. */
export function BarList({ title, subtitle, data, value }: { title: string; subtitle?: string; data: SeriesPoint[]; value: (p: SeriesPoint) => number }) {
  const pts = data.filter((p) => value(p) > 0)
  const max = Math.max(1, ...pts.map(value))
  const [hover, setHover] = useState<string | null>(null)
  if (!pts.length) return null
  return (
    <Frame title={title} subtitle={subtitle} table={pts.map((p) => [p.label, value(p)])}>
      <ul className="grid gap-2" role="list">
        {pts.map((p) => {
          const v = value(p)
          return (
            <li key={p.key} className="grid grid-cols-[minmax(0,9rem)_1fr] items-center gap-3 text-sm sm:grid-cols-[minmax(0,12rem)_1fr]"
              onMouseEnter={() => setHover(p.key)} onMouseLeave={() => setHover(null)} aria-label={`${p.label}: ${money(v)}`}>
              <span className="truncate text-foreground" title={p.label}>{p.label}</span>
              <span className="relative flex h-6 items-center gap-2">
                <span className={cn('h-3.5 rounded-r-[4px] transition-opacity', hover && hover !== p.key && 'opacity-50')}
                  style={{ width: `max(2px, calc(${(v / max) * 100}% - 5rem))`, background: 'var(--series-1)' }} />
                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{money(v)}</span>
              </span>
            </li>
          )
        })}
      </ul>
    </Frame>
  )
}

/** Vertical columns over time (months), money out. */
export function Columns({ title, subtitle, data, value }: { title: string; subtitle?: string; data: SeriesPoint[]; value: (p: SeriesPoint) => number }) {
  const [hover, setHover] = useState<number | null>(null)
  if (data.length < 2) return null
  const max = Math.max(1, ...data.map(value))
  const showEvery = Math.ceil(data.length / 12)
  return (
    <Frame title={title} subtitle={subtitle} table={data.map((p) => [p.label, value(p)])}>
      <div className="relative pl-9" onMouseLeave={() => setHover(null)}>
        <div className="relative h-44" role="img" aria-label={`${title}. ${data.map((p) => `${p.label} ${money(value(p))}`).join(', ')}`}>
          {[1, 0.5].map((f) => (
            <div key={f} className="absolute inset-x-0 border-t border-foreground/10" style={{ bottom: `${f * 100}%` }}>
              <span className="absolute -left-9 -translate-y-1/2 text-[10px] tabular-nums text-muted-foreground">{fmtShort(f * max)}</span>
            </div>
          ))}
          <div className="absolute inset-0 flex items-end border-b border-foreground/35">
            {data.map((p, i) => (
              <div key={p.key} className="flex h-full flex-1 items-end justify-center" onMouseEnter={() => setHover(i)}>
                <div className={cn('w-3/5 max-w-6 rounded-t-[4px] transition-opacity', hover !== null && hover !== i && 'opacity-50')}
                  style={{ height: `${(value(p) / max) * 100}%`, background: 'var(--series-1)' }} />
              </div>
            ))}
          </div>
        </div>
        <div className="mt-1 flex text-[10px] text-muted-foreground">
          {data.map((p, i) => <span key={p.key} className="flex-1 whitespace-nowrap text-center">{i % showEvery === 0 ? (i === 0 || p.key.endsWith('-01') ? `${p.label.slice(0, 3)} ’${p.key.slice(2, 4)}` : p.label.slice(0, 3)) : ''}</span>)}
        </div>
        {hover !== null && data[hover] && (
          <div className="pointer-events-none absolute -top-2 z-10 -translate-x-1/2 rounded-md border bg-popover px-2.5 py-1.5 text-xs shadow-md"
            style={{ left: `calc(2.25rem + (100% - 2.25rem) * ${(hover + 0.5) / data.length})` }}>
            <div className="font-medium">{data[hover].label}</div>
            <div className="tabular-nums text-muted-foreground">{money(value(data[hover]))}</div>
          </div>
        )}
      </div>
    </Frame>
  )
}
