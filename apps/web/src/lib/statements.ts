import { useEffect } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from './supabase'
import type { Folder, Statement } from './types'

const unwrap = <T,>(r: { data: T | null; error: unknown }): T => { if (r.error) throw r.error; return r.data as T }

export function useFolders(householdId?: string) {
  return useQuery({
    queryKey: ['folders', householdId],
    enabled: Boolean(householdId),
    queryFn: async () => unwrap<Folder[]>(await supabase.from('folders').select('id, household_id, parent_id, name').eq('household_id', householdId!).order('name')),
  })
}

/** "2026 / Taxes / Business" for every folder. */
export function folderPaths(folders: Folder[]): Map<string, string> {
  const byId = new Map(folders.map((f) => [f.id, f]))
  const out = new Map<string, string>()
  const path = (f: Folder, depth = 0): string => (f.parent_id && byId.has(f.parent_id) && depth < 20 ? `${path(byId.get(f.parent_id)!, depth + 1)} / ${f.name}` : f.name)
  for (const f of folders) out.set(f.id, path(f))
  return out
}

export function useCreateFolder(householdId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ name, parent }: { name: string; parent?: string | null }) =>
      unwrap<string>(await supabase.rpc('create_folder', { p_household: householdId, p_name: name, p_parent: parent ?? null })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['folders', householdId] }),
  })
}

export function useStatements(householdId?: string) {
  const qc = useQueryClient()
  const q = useQuery({
    queryKey: ['statements', householdId],
    enabled: Boolean(householdId),
    queryFn: async () => {
      const all: Statement[] = []
      for (let from = 0; ; from += 1000) {
        const page = unwrap<Statement[]>(await supabase.from('statements').select('*').eq('household_id', householdId!).is('deleted_at', null)
          .order('created_at', { ascending: false }).range(from, from + 999))
        all.push(...page)
        if (page.length < 1000) break
      }
      return all
    },
  })
  // live status: the worker's updates arrive through Realtime
  useEffect(() => {
    if (!householdId) return
    const ch = supabase.channel(`statements:${householdId}:${crypto.randomUUID()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'statements', filter: `household_id=eq.${householdId}` }, (p) => {
        const row = p.new as Statement
        qc.setQueryData<Statement[]>(['statements', householdId], (old) => {
          if (!old) return old
          const i = old.findIndex((s) => s.id === row.id)
          if (i === -1) return p.eventType === 'INSERT' ? [row, ...old] : old
          const next = old.slice(); next[i] = { ...old[i], ...row }; return next
        })
      })
      .subscribe()
    return () => { void supabase.removeChannel(ch) }
  }, [householdId, qc])
  return q
}

export async function openStatementPdf(path: string) {
  // open the tab first so popup blockers allow it, then point it at a 60-second signed link
  const win = window.open('', '_blank')
  const { data, error } = await supabase.storage.from('statements').createSignedUrl(path, 60)
  if (error || !data) { win?.close(); throw error ?? new Error('Couldn’t open the file') }
  if (win) win.location.href = data.signedUrl
  else window.location.href = data.signedUrl
}

export function useRetryStatement() {
  return useMutation({
    mutationFn: async (id: string) => {
      const job = unwrap<string>(await supabase.rpc('retry_statement', { p_statement: id }))
      void startWorker(job)
      return job
    },
  })
}

/** Wakes the background worker. If this fails, the every-minute sweeper picks the job up anyway. */
export async function startWorker(jobId: string) {
  try { await fetch('/.netlify/functions/parse-statement-background', { method: 'POST', body: JSON.stringify({ jobId }) }) } catch { /* sweeper covers it */ }
}

export function statusVariant(s: Statement['status']) {
  return s === 'done' ? 'success' : s === 'failed' ? 'destructive' : s === 'needs_review' ? 'warning' : 'outline'
}
