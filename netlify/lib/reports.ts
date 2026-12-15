import type pg from 'pg'
import type { Lookups, ReportDef, ReportRow } from '../../packages/reports/src/index.ts'

const PAGE = 1000

/** Every row of a report, read as the service role (inside a transaction that has already run `set local role service_role`). */
export async function reportRows(db: pg.Client, hh: string, def: ReportDef, from: string | null, to: string | null): Promise<ReportRow[]> {
  const spec = (await db.query('select public.report_spec($1, $2, $3, $4) s', [hh, def, from, to])).rows[0].s
  const total = Number((await db.query('select rows from public.grid_count($1, $2)', [hh, spec])).rows[0].rows)
  const out: ReportRow[] = []
  for (let off = 0; off < total; off += PAGE) {
    const { rows } = await db.query<{ r: ReportRow }>('select row_to_json(p) r from public.grid_page($1, $2, $3, $4) p', [hh, spec, off, PAGE])
    out.push(...rows.map((x) => x.r))
  }
  if (out.length !== total) throw new Error(`Read ${out.length} of ${total} rows`)
  return out
}

export async function lookups(db: pg.Client, hh: string): Promise<Lookups> {
  return (await db.query('select public.report_lookups($1) l', [hh])).rows[0].l as Lookups
}
