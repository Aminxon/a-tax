import type { RangePreset } from './types'

export const RANGE_LABELS: Record<RangePreset, string> = {
  this_month: 'This month', last_month: 'Last month', this_quarter: 'This quarter', last_quarter: 'Last quarter',
  this_year: 'This year', last_year: 'Last year', last_12_months: 'Last 12 months', all: 'All time', custom: 'Custom dates',
}

const iso = (y: number, m: number, d: number) => {
  const dt = new Date(Date.UTC(y, m, d))
  return dt.toISOString().slice(0, 10)
}
const lastDay = (y: number, m: number) => iso(y, m + 1, 0)

/** Turns a preset into dates, relative to `today` (YYYY-MM-DD, the person's local date). */
export function resolveRange(r: { preset: RangePreset; from?: string | null; to?: string | null }, today: string): { from: string | null; to: string | null } {
  const [y, mo] = today.split('-').map(Number) as [number, number]
  const m = mo - 1
  const q = Math.floor(m / 3) * 3
  switch (r.preset) {
    case 'this_month': return { from: iso(y, m, 1), to: lastDay(y, m) }
    case 'last_month': return { from: iso(y, m - 1, 1), to: lastDay(y, m - 1) }
    case 'this_quarter': return { from: iso(y, q, 1), to: lastDay(y, q + 2) }
    case 'last_quarter': return { from: iso(y, q - 3, 1), to: lastDay(y, q - 1) }
    case 'this_year': return { from: iso(y, 0, 1), to: iso(y, 11, 31) }
    case 'last_year': return { from: iso(y - 1, 0, 1), to: iso(y - 1, 11, 31) }
    case 'last_12_months': return { from: iso(y, m - 11, 1), to: lastDay(y, m) }
    case 'all': return { from: null, to: null }
    case 'custom': return { from: r.from || null, to: r.to || null }
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
export const fmtDate = (d: string) => `${MONTHS[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}, ${d.slice(0, 4)}`
export const fmtMonth = (ym: string) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`

export function periodLabel(from: string | null, to: string | null): string {
  if (!from && !to) return 'All dates'
  if (from && to) {
    if (from.slice(5) === '01-01' && to.slice(5) === '12-31' && from.slice(0, 4) === to.slice(0, 4)) return `Year ${from.slice(0, 4)}`
    if (from.slice(0, 7) === to.slice(0, 7) && from.endsWith('-01') && to === lastDay(Number(to.slice(0, 4)), Number(to.slice(5, 7)) - 1)) return fmtMonth(from)
    return `${fmtDate(from)} to ${fmtDate(to)}`
  }
  return from ? `From ${fmtDate(from)}` : `Through ${fmtDate(to!)}`
}

/** The calendar month before `today`, used by scheduled emails. */
export const previousMonth = (today: string) => resolveRange({ preset: 'last_month' }, today)
