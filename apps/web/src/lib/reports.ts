import { useMemo } from 'react'
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import type { Lookups as ReportLookups, ReportDef, ReportRow, TemplateId } from '@a-tax/reports'
import { supabase } from './supabase'
import { useMembers } from './queries'
import { useFolders } from './statements'
import { useCategories } from './transactions'
import { useAccounts } from './views'

const unwrap = <T,>(r: { data: T | null; error: unknown }): T => { if (r.error) throw r.error; return r.data as T }

export interface SavedReport {
  id: string; household_id: string; owner_user_id: string; name: string; template: TemplateId; definition: ReportDef
  folder_id: string | null; shared: boolean; created_at: string; updated_at: string
}
export interface Schedule {
  id: string; report_id: string; day_of_month: number; recipients: string[]; formats: ('csv' | 'xlsx' | 'pdf')[]; active: boolean
  next_run_at: string | null; last_run_at: string | null; last_status: 'sent' | 'failed' | null; last_error: string | null
}
export interface ShareLink {
  id: string; report_id: string; date_from: string | null; date_to: string | null; expires_at: string; revoked_at: string | null
  created_at: string; last_viewed_at: string | null; view_count: number
}

/** The person's local calendar date, which date presets are measured from. */
export const todayLocal = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }

export function useReports(hh?: string) {
  return useQuery({
    queryKey: ['reports', hh], enabled: Boolean(hh),
    queryFn: async () => unwrap<SavedReport[]>(await supabase.from('reports').select('*').eq('household_id', hh!).order('updated_at', { ascending: false })),
  })
}
export function useSchedules(hh?: string, enabled = true) {
  return useQuery({
    queryKey: ['report-schedules', hh], enabled: Boolean(hh) && enabled,
    queryFn: async () => unwrap<Schedule[]>(await supabase.from('report_schedules').select('*').eq('household_id', hh!)),
  })
}
export function useShareLinks(hh?: string, reportId?: string | null, enabled = true) {
  return useQuery({
    queryKey: ['share-links', hh, reportId], enabled: Boolean(hh && reportId) && enabled,
    queryFn: async () => unwrap<ShareLink[]>(await supabase.from('share_links').select('id, report_id, date_from, date_to, expires_at, revoked_at, created_at, last_viewed_at, view_count')
      .eq('report_id', reportId!).order('created_at', { ascending: false })),
  })
}

/** Names for everything a report shows, from what the person can see. */
export function useReportLookups(hh?: string): { lookups: ReportLookups; loading: boolean } {
  const categories = useCategories(hh)
  const accounts = useAccounts(hh)
  const members = useMembers(hh)
  const folders = useFolders(hh)
  const lookups = useMemo<ReportLookups>(() => ({
    members: (members.data ?? []).map((m) => ({ id: m.id, name: m.display_name || m.profile?.full_name || m.profile?.email || 'Member' })),
    accounts: (accounts.data ?? []).map((a) => ({ id: a.id, bank: a.bank, kind: a.kind, last4: a.last4, nickname: a.nickname })),
    categories: (categories.data ?? []).map((c) => ({ id: c.id, name: c.name, kind: c.kind, schedule_c_line: c.schedule_c_line ?? null })),
    folders: (folders.data ?? []).map((f) => ({ id: f.id, name: f.name, parent_id: f.parent_id })),
  }), [categories.data, accounts.data, members.data, folders.data])
  return { lookups, loading: categories.isLoading || accounts.isLoading || members.isLoading || folders.isLoading }
}

export type RowSource =
  | { kind: 'own'; hh: string; def: ReportDef }
  | { kind: 'shared'; reportId: string }

const PAGE = 1000

/** Loads every row a report covers, 1,000 at a time, 4 requests in parallel. Nothing is capped.
 * Households shared with this one (def.households) are loaded the same way and added. */
export async function loadReportRows(src: RowSource, from: string | null, to: string | null, onProgress?: (done: number, total: number) => void): Promise<ReportRow[]> {
  if (src.kind === 'shared' || !src.def.households?.length) return loadOne(src, from, to, onProgress)
  // in another household, this household's member, account and folder ids mean nothing
  const other: ReportDef = { ...src.def, households: [], members: [], accounts: [], folders: [] }
  const parts = [{ ...src, def: { ...src.def, households: [] } }, ...src.def.households.filter((h) => h !== src.hh).map((h) => ({ kind: 'own' as const, hh: h, def: other }))]
  const progress = parts.map(() => [0, 0] as [number, number])
  const lists = await Promise.all(parts.map((p, i) => loadOne(p, from, to, (d, t) => {
    progress[i] = [d, t]
    onProgress?.(progress.reduce((a, x) => a + x[0], 0), progress.reduce((a, x) => a + x[1], 0))
  })))
  return lists.flat()
}

async function loadOne(src: RowSource, from: string | null, to: string | null, onProgress?: (done: number, total: number) => void): Promise<ReportRow[]> {
  const count = src.kind === 'own'
    ? unwrap<{ rows: number }[]>(await supabase.rpc('report_count', { p_household: src.hh, p_def: src.def, p_from: from, p_to: to }))
    : unwrap<{ rows: number }[]>(await supabase.rpc('shared_report_count', { p_report: src.reportId, p_from: from, p_to: to }))
  const total = Number(count[0]?.rows ?? 0)
  const pages = Math.ceil(total / PAGE)
  const out: ReportRow[][] = new Array(pages)
  let next = 0, done = 0
  onProgress?.(0, total)
  const worker = async () => {
    while (next < pages) {
      const i = next++
      const res = src.kind === 'own'
        ? await supabase.rpc('report_page', { p_household: src.hh, p_def: src.def, p_from: from, p_to: to, p_offset: i * PAGE, p_limit: PAGE })
        : await supabase.rpc('shared_report_page', { p_report: src.reportId, p_from: from, p_to: to, p_offset: i * PAGE, p_limit: PAGE })
      out[i] = unwrap<ReportRow[]>(res)
      done += out[i]!.length
      onProgress?.(done, total)
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, pages) }, worker))
  const rows = out.flat()
  // never hand over a report that's missing rows
  if (rows.length !== total) throw new Error(`Loaded ${rows.length} of ${total} rows. Rows changed while loading; run the report again.`)
  return rows
}

export interface IncomingShare { share_id: string; household_id: string; name: string; since: string }
/** Households whose owners let this household include their data in reports. */
export function useIncomingShares(hh?: string) {
  return useQuery({
    queryKey: ['incoming-shares', hh], enabled: Boolean(hh),
    queryFn: async () => unwrap<IncomingShare[]>(await supabase.rpc('incoming_shares', { p_household: hh })),
  })
}

/** Adds the names from shared households to this household's names, so their rows read properly. */
export function useCombinedLookups(hh: string, hhName: string | null, base: ReportLookups, ids: string[], shares: IncomingShare[]): ReportLookups {
  const extra = useQueries({
    queries: ids.map((id) => ({
      queryKey: ['shared-household-lookups', id], staleTime: 60_000,
      queryFn: async () => unwrap<ReportLookups>(await supabase.rpc('shared_household_lookups', { p_household: id })),
    })),
  })
  const data = extra.map((q) => q.data)
  const stamp = extra.map((q) => q.dataUpdatedAt).join(',')
  return useMemo(() => {
    const households = [{ id: hh, name: hhName ?? 'This household' }, ...shares.filter((s) => ids.includes(s.household_id)).map((s) => ({ id: s.household_id, name: s.name }))]
    if (!ids.length) return { ...base, household: hhName, households }
    const uniq = <T extends { id: string }>(xs: T[]) => [...new Map(xs.map((x) => [x.id, x])).values()]
    const more = data.filter(Boolean) as ReportLookups[]
    return {
      ...base, household: hhName, households,
      members: uniq([...base.members, ...more.flatMap((l) => l.members ?? [])]),
      accounts: uniq([...base.accounts, ...more.flatMap((l) => l.accounts ?? [])]),
      categories: uniq([...base.categories, ...more.flatMap((l) => l.categories ?? [])]),
      folders: uniq([...base.folders, ...more.flatMap((l) => l.folders ?? [])]),
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hh, hhName, base, ids.join(','), shares, stamp])
}

export function useReportActions(hh: string) {
  const qc = useQueryClient()
  const done = () => { qc.invalidateQueries({ queryKey: ['reports', hh] }); qc.invalidateQueries({ queryKey: ['trash', hh] }) }
  return {
    create: useMutation({
      mutationFn: async (r: { name: string; template: TemplateId; definition: ReportDef; shared?: boolean; folder_id?: string | null }) =>
        unwrap<SavedReport>(await supabase.from('reports').insert({ household_id: hh, name: r.name.trim(), template: r.template, definition: r.definition, shared: Boolean(r.shared), folder_id: r.folder_id ?? null }).select().single()),
      onSuccess: done,
    }),
    update: useMutation({
      mutationFn: async ({ id, ...patch }: { id: string; name?: string; definition?: ReportDef; shared?: boolean; folder_id?: string | null; template?: TemplateId }) =>
        unwrap<SavedReport>(await supabase.from('reports').update(patch).eq('id', id).select().single()),
      onSuccess: done,
    }),
    remove: useMutation({
      mutationFn: async (id: string) => unwrap(await supabase.rpc('delete_report', { p_report: id })),
      onSuccess: done,
    }),
  }
}

export function useScheduleActions(hh: string) {
  const qc = useQueryClient()
  const done = () => qc.invalidateQueries({ queryKey: ['report-schedules', hh] })
  return {
    save: useMutation({
      mutationFn: async (s: { id?: string; report_id: string; day_of_month: number; recipients: string[]; formats: string[]; active: boolean }) => s.id
        ? unwrap(await supabase.from('report_schedules').update({ day_of_month: s.day_of_month, recipients: s.recipients, formats: s.formats, active: s.active }).eq('id', s.id))
        : unwrap(await supabase.from('report_schedules').insert({ household_id: hh, report_id: s.report_id, day_of_month: s.day_of_month, recipients: s.recipients, formats: s.formats, active: s.active })),
      onSuccess: done,
    }),
    remove: useMutation({ mutationFn: async (id: string) => unwrap(await supabase.from('report_schedules').delete().eq('id', id)), onSuccess: done }),
  }
}

export function useLinkActions(hh: string, reportId: string | null) {
  const qc = useQueryClient()
  const done = () => qc.invalidateQueries({ queryKey: ['share-links', hh, reportId] })
  return {
    create: useMutation({
      mutationFn: async (p: { from: string | null; to: string | null; days: number }) =>
        unwrap<{ link_id: string; token: string }[]>(await supabase.rpc('create_share_link', { p_report: reportId, p_from: p.from, p_to: p.to, p_days: p.days }))[0]!,
      onSuccess: done,
    }),
    revoke: useMutation({ mutationFn: async (id: string) => unwrap(await supabase.rpc('revoke_share_link', { p_link: id })), onSuccess: done }),
  }
}

/** Records a run or export in the activity log. Never blocks the person if logging fails. */
export async function logRun(hh: string, reportId: string | null, name: string, format: 'view' | 'csv' | 'xlsx' | 'pdf', rows: number, params: Record<string, unknown>) {
  const { error } = await supabase.rpc('log_report_run', { p_household: hh, p_report: reportId, p_name: name, p_format: format, p_rows: rows, p_params: params })
  if (error) console.warn('could not log report run', error)
}

export function download(data: Uint8Array | string, name: string, type: string) {
  const blob = new Blob([typeof data === 'string' ? data : data.slice().buffer], { type })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url; a.download = name
  document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

export const shareUrl = (token: string) => `${location.origin}/r/${token}`
