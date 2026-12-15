import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from './supabase'
import type { Role } from './types'

const unwrap = <T,>(r: { data: T | null; error: unknown }): T => { if (r.error) throw r.error; return r.data as T }

export interface Grant { id: string; folder_id: string; member_id: string | null; role: Role | null; access: 'read' | 'write' }
export interface TrashItem { kind: 'folder' | 'statement' | 'report'; id: string; name: string; batch: string; deleted_at: string; purge_at: string; deleted_by: string | null; items: number }

export function useGrants(householdId?: string) {
  return useQuery({
    queryKey: ['grants', householdId],
    enabled: Boolean(householdId),
    queryFn: async () => unwrap<Grant[]>(await supabase.from('folder_grants').select('id, folder_id, member_id, role, access').eq('household_id', householdId!)),
  })
}

export function useTrash(householdId?: string) {
  return useQuery({
    queryKey: ['trash', householdId],
    enabled: Boolean(householdId),
    queryFn: async () => unwrap<TrashItem[]>(await supabase.rpc('trash', { p_household: householdId })),
  })
}

export function useFolderActions(householdId: string) {
  const qc = useQueryClient()
  const refresh = () => Promise.all(['folders', 'grants', 'trash', 'statements', 'grid-rows', 'grid-size'].map((k) => qc.invalidateQueries({ queryKey: [k, householdId] })))
  const m = <A,>(fn: (a: A) => PromiseLike<{ data: unknown; error: unknown }>) => useMutation({ mutationFn: async (a: A) => unwrap(await fn(a)), onSuccess: refresh })
  return {
    rename: m(({ id, name }: { id: string; name: string }) => supabase.rpc('rename_folder', { p_folder: id, p_name: name })),
    move: m(({ id, parent }: { id: string; parent: string | null }) => supabase.rpc('move_folder', { p_folder: id, p_parent: parent })),
    copy: m(({ id, parent, name }: { id: string; parent: string | null; name?: string }) => supabase.rpc('copy_folder', { p_folder: id, p_parent: parent, p_name: name ?? null })),
    remove: m((id: string) => supabase.rpc('delete_folder', { p_folder: id })),
    share: m(({ folder, member, role, access }: { folder: string; member?: string | null; role?: Role | null; access: 'read' | 'write' }) =>
      supabase.rpc('share_folder', { p_folder: folder, p_member: member ?? null, p_role: role ?? null, p_access: access })),
    unshare: m((grant: string) => supabase.rpc('unshare_folder', { p_grant: grant })),
    restore: m((batch: string) => supabase.rpc('restore_from_trash', { p_household: householdId, p_batch: batch })),
    deleteStatement: m((id: string) => supabase.rpc('delete_statement', { p_statement: id })),
    moveStatement: m(({ id, owner, folder }: { id: string; owner: string; folder: string | null }) =>
      supabase.rpc('assign_statement', { p_statement: id, p_owner_member: owner, p_folder: folder })),
  }
}
