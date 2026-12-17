import { useEffect } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from './supabase'
import type { Category, Statement, Transaction, TxnType } from './types'

const unwrap = <T,>(r: { data: T | null; error: unknown }): T => { if (r.error) throw r.error; return r.data as T }

export function useStatement(id?: string) {
  const qc = useQueryClient()
  const q = useQuery({
    queryKey: ['statement', id],
    enabled: Boolean(id),
    queryFn: async () => unwrap<Statement | null>(await supabase.from('statements').select('*').eq('id', id!).is('deleted_at', null).maybeSingle()),
  })
  useEffect(() => {
    if (!id) return
    const ch = supabase.channel(`statement:${id}:${crypto.randomUUID()}`)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'statements', filter: `id=eq.${id}` }, (p) => {
        qc.setQueryData<Statement | null>(['statement', id], (old) => (old ? { ...old, ...(p.new as Statement) } : old))
        void qc.invalidateQueries({ queryKey: ['transactions', id] })
      })
      .subscribe()
    return () => { void supabase.removeChannel(ch) }
  }, [id, qc])
  return q
}

/** Every row of a statement, removed ones included (the review screen can restore them). */
export function useStatementTransactions(statementId?: string) {
  return useQuery({
    queryKey: ['transactions', statementId],
    enabled: Boolean(statementId),
    queryFn: async () => {
      const all: Transaction[] = []
      for (let from = 0; ; from += 1000) {
        const page = unwrap<Transaction[]>(await supabase.from('transactions').select('*').eq('statement_id', statementId!).order('seq').range(from, from + 999))
        all.push(...page)
        if (page.length < 1000) break
      }
      return all
    },
  })
}

export function useCategories(householdId?: string) {
  return useQuery({
    queryKey: ['categories', householdId],
    enabled: Boolean(householdId),
    staleTime: 5 * 60_000,
    queryFn: async () => unwrap<Category[]>(await supabase.from('categories').select('*')
      .or(`household_id.is.null,household_id.eq.${householdId}`).eq('archived', false).order('sort').order('name')),
  })
}

export interface PageLayout { page_no: number; width: number; height: number; items: { str: string; x: number; y: number; w: number; h: number }[] }

/** Text positions per page, used to highlight a row's lines on the PDF. */
export function usePageLayout(statementId?: string) {
  return useQuery({
    queryKey: ['page-layout', statementId],
    enabled: Boolean(statementId),
    staleTime: Infinity,
    queryFn: async () => unwrap<PageLayout[]>(await supabase.from('statement_pages').select('page_no, width, height, items').eq('statement_id', statementId!).order('page_no')),
  })
}

export async function downloadStatementPdf(path: string): Promise<Uint8Array> {
  const { data, error } = await supabase.storage.from('statements').createSignedUrl(path, 60)
  if (error || !data) throw error ?? new Error('Couldn’t open the file')
  const res = await fetch(data.signedUrl)
  if (!res.ok) throw new Error(`Couldn’t download the PDF (${res.status})`)
  return new Uint8Array(await res.arrayBuffer())
}

function useInvalidate(statementId: string) {
  const qc = useQueryClient()
  return () => Promise.all([
    qc.invalidateQueries({ queryKey: ['transactions', statementId] }),
    qc.invalidateQueries({ queryKey: ['statement', statementId] }),
  ])
}

export type TxnPatch = Partial<Pick<Transaction, 'txn_date' | 'amount_cents' | 'type' | 'description' | 'merchant' | 'notes' | 'category_id'>> & { duplicate_of?: null }

export function useUpdateTransaction(statementId: string) {
  const qc = useQueryClient()
  const invalidate = useInvalidate(statementId)
  return useMutation({
    mutationFn: async ({ id, patch }: { id: string; patch: TxnPatch }) => unwrap<Transaction>(await supabase.rpc('update_transaction', { p_id: id, p_patch: patch })),
    onSuccess: (row) => {
      qc.setQueryData<Transaction[]>(['transactions', statementId], (old) => old?.map((t) => (t.id === row.id ? row : t)))
      void invalidate()
    },
  })
}

export function useCategorize(statementId: string) {
  const invalidate = useInvalidate(statementId)
  return useMutation({
    mutationFn: async ({ id, category, remember }: { id: string; category: string | null; remember: boolean }) =>
      unwrap<number>(await supabase.rpc('categorize_transaction', { p_id: id, p_category: category, p_remember: remember })),
    onSuccess: () => invalidate(),
  })
}

export function useAddTransaction(statementId: string) {
  const invalidate = useInvalidate(statementId)
  return useMutation({
    mutationFn: async (a: { date: string; amount: number; description: string; type?: TxnType }) =>
      unwrap<Transaction>(await supabase.rpc('add_transaction', { p_statement: statementId, p_date: a.date, p_amount_cents: a.amount, p_description: a.description, p_type: a.type ?? null })),
    onSuccess: () => invalidate(),
  })
}

export function useRemoveTransaction(statementId: string) {
  const invalidate = useInvalidate(statementId)
  return useMutation({
    mutationFn: async ({ id, restore }: { id: string; restore?: boolean }) => unwrap(await supabase.rpc('remove_transaction', { p_id: id, p_restore: Boolean(restore) })),
    onSuccess: () => invalidate(),
  })
}

export function useApproveStatement(statementId: string) {
  const qc = useQueryClient()
  const invalidate = useInvalidate(statementId)
  return useMutation({
    mutationFn: async (note?: string) => unwrap(await supabase.rpc('approve_statement', { p_statement: statementId, p_note: note ?? null })),
    onSuccess: () => { void invalidate(); void qc.invalidateQueries({ queryKey: ['statements'] }) },
  })
}

/** Opening + every row (not removed) − closing. 0 means the rows prove the statement. */
export function balanceDiff(s: Statement | null | undefined, rows: Transaction[] | undefined): number | null {
  if (!s || s.opening_cents == null || s.closing_cents == null || !rows) return null
  const sum = rows.filter((t) => !t.deleted_at).reduce((a, t) => a + Number(t.amount_cents), 0)
  return sum - (Number(s.closing_cents) - Number(s.opening_cents))
}
