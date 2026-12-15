import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from './supabase'
import type { ViewLayout } from './grid'

const unwrap = <T,>(r: { data: T | null; error: unknown }): T => { if (r.error) throw r.error; return r.data as T }

export interface SavedView { id: string; household_id: string; user_id: string; name: string; layout: ViewLayout; shared: boolean; updated_at: string }

export function useViews(householdId?: string) {
  return useQuery({
    queryKey: ['views', householdId],
    enabled: Boolean(householdId),
    queryFn: async () => {
      const views = unwrap<SavedView[]>(await supabase.from('saved_views').select('*').eq('household_id', householdId!).eq('entity', 'transactions').order('name'))
      const def = unwrap<{ view_id: string }[]>(await supabase.from('view_defaults').select('view_id').eq('household_id', householdId!).eq('entity', 'transactions'))
      return { views, defaultId: def[0]?.view_id ?? null }
    },
  })
}

export function useViewActions(householdId: string, userId: string) {
  const qc = useQueryClient()
  const done = () => qc.invalidateQueries({ queryKey: ['views', householdId] })
  return {
    create: useMutation({
      mutationFn: async ({ name, layout, shared }: { name: string; layout: ViewLayout; shared?: boolean }) =>
        unwrap<SavedView>(await supabase.from('saved_views').insert({ household_id: householdId, user_id: userId, name: name.trim(), layout, shared: Boolean(shared) }).select().single()),
      onSuccess: done,
    }),
    update: useMutation({
      mutationFn: async ({ id, ...patch }: { id: string; name?: string; layout?: ViewLayout; shared?: boolean }) =>
        unwrap<SavedView>(await supabase.from('saved_views').update(patch).eq('id', id).select().single()),
      onSuccess: done,
    }),
    remove: useMutation({
      mutationFn: async (id: string) => unwrap(await supabase.from('saved_views').delete().eq('id', id)),
      onSuccess: done,
    }),
    setDefault: useMutation({
      mutationFn: async (id: string | null) => unwrap(await supabase.rpc('set_default_view', { p_household: householdId, p_view: id })),
      onSuccess: done,
    }),
  }
}

export interface AccountRow { id: string; bank: string; kind: string; last4: string | null; nickname: string | null; owner_member_id: string }

export function useAccounts(householdId?: string) {
  return useQuery({
    queryKey: ['accounts', householdId],
    enabled: Boolean(householdId),
    queryFn: async () => unwrap<AccountRow[]>(await supabase.from('accounts').select('id, bank, kind, last4, nickname, owner_member_id').eq('household_id', householdId!)),
  })
}
