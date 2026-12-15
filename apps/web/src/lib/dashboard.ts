import { useQuery } from '@tanstack/react-query'
import { supabase } from './supabase'

export interface Group { key: string | null; rows: number; cents: number }
export interface MonthSummary {
  from: string; to: string
  spentCents: number; spentRows: number; incomeCents: number
  lastMonthSpentCents: number
  byCategory: Group[]; byMember: Group[]
}

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const ok = <T,>(r: { data: T | null; error: { message: string } | null }): T => { if (r.error) throw new Error(r.error.message); return r.data as T }

/**
 * This month so far, computed by the database over every row the person can see (no sampling):
 * money out and in, last month's spending to compare, and spending by category and by member.
 * Transfers and duplicates are left out, the same as in reports.
 */
export function useMonthSummary(hh: string) {
  return useQuery({
    queryKey: ['dashboard-month', hh],
    staleTime: 60_000,
    queryFn: async (): Promise<MonthSummary> => {
      const now = new Date()
      const from = iso(new Date(now.getFullYear(), now.getMonth(), 1)), to = iso(now)
      const lastFrom = iso(new Date(now.getFullYear(), now.getMonth() - 1, 1)), lastTo = iso(new Date(now.getFullYear(), now.getMonth(), 0))
      const spec = (def: object, a: string, b: string) => supabase.rpc('report_spec', { p_household: hh, p_def: def, p_from: a, p_to: b }).then(ok<object>)
      const [out, inc, lastOut] = await Promise.all([spec({ flow: 'expenses' }, from, to), spec({ flow: 'income' }, from, to), spec({ flow: 'expenses' }, lastFrom, lastTo)])
      const count = (s: object) => supabase.rpc('grid_count', { p_household: hh, p_spec: s }).then(ok<{ rows: number; total_cents: number }[]>).then((r) => r[0])
      const groups = (s: object, g: string) => supabase.rpc('grid_groups', { p_household: hh, p_spec: s, p_group: g }).then(ok<{ key: string | null; rows: number; total_cents: number }[]>)
        .then((rs) => rs.map((r) => ({ key: r.key, rows: Number(r.rows), cents: Number(r.total_cents) })).sort((a, b) => a.cents - b.cents))
      const [spent, income, last, byCategory, byMember] = await Promise.all([count(out), count(inc), count(lastOut), groups(out, 'category_id'), groups(out, 'owner_member_id')])
      return {
        from, to,
        spentCents: Number(spent?.total_cents ?? 0), spentRows: Number(spent?.rows ?? 0), incomeCents: Number(income?.total_cents ?? 0),
        lastMonthSpentCents: Number(last?.total_cents ?? 0), byCategory, byMember,
      }
    },
  })
}
