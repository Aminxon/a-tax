import { useEffect } from 'react'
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

export interface FolderLock { folder_id: string; hint: string | null }
export interface LockState { locks: Map<string, FolderLock>; open: Map<string, string> }

/** Locked folders in the household, and the ones this person has open right now (30 minutes each). */
export function useLocks(householdId?: string) {
  const qc = useQueryClient()
  const q = useQuery({
    queryKey: ['folder-locks', householdId],
    enabled: Boolean(householdId),
    queryFn: async (): Promise<LockState> => {
      const [locks, unlocks] = await Promise.all([
        supabase.from('folder_locks').select('folder_id, hint').eq('household_id', householdId!),
        supabase.from('folder_unlocks').select('folder_id, expires_at'),
      ])
      const now = Date.now()
      const open = unwrap<{ folder_id: string; expires_at: string }[]>(unlocks).filter((u) => new Date(u.expires_at).getTime() > now)
      return { locks: new Map(unwrap<FolderLock[]>(locks).map((l) => [l.folder_id, l])), open: new Map(open.map((u) => [u.folder_id, u.expires_at])) }
    },
  })
  // when an unlock runs out, refresh everything so the folder's contents disappear again
  const next = q.data ? Math.min(...[...q.data.open.values()].map((e) => new Date(e).getTime())) : Infinity
  useEffect(() => {
    if (!Number.isFinite(next)) return
    const t = setTimeout(() => void qc.invalidateQueries(), Math.max(1000, next - Date.now() + 500))
    return () => clearTimeout(t)
  }, [next, qc])
  return q
}

/** The locked folder (this one or one above it) that keeps this folder closed for the person, if any. */
export function lockedBy(folderId: string | null | undefined, folders: { id: string; parent_id: string | null }[], state?: LockState): string | null {
  if (!folderId || !state) return null
  const byId = new Map(folders.map((f) => [f.id, f]))
  let cur: string | null = folderId
  for (let guard = 0; cur && guard < 50; guard++) {
    if (state.locks.has(cur) && !state.open.has(cur)) return cur
    cur = byId.get(cur)?.parent_id ?? null
  }
  return null
}

export function useLockActions() {
  const qc = useQueryClient()
  // a lock changes what every page may show, so refresh all of it
  const refresh = () => qc.invalidateQueries()
  return {
    lock: useMutation({ mutationFn: async ({ folder, password, hint }: { folder: string; password: string; hint: string }) =>
      unwrap(await supabase.rpc('lock_folder', { p_folder: folder, p_password: password, p_hint: hint || null })), onSuccess: refresh }),
    unlock: useMutation({ mutationFn: async ({ folder, password }: { folder: string; password: string }) =>
      unwrap<boolean>(await supabase.rpc('unlock_folder', { p_folder: folder, p_password: password })), onSuccess: refresh }),
    relock: useMutation({ mutationFn: async (folder: string) => unwrap(await supabase.rpc('relock_folder', { p_folder: folder })), onSuccess: refresh }),
    remove: useMutation({ mutationFn: async ({ folder, password }: { folder: string; password: string | null }) =>
      unwrap(await supabase.rpc('remove_folder_lock', { p_folder: folder, p_password: password })), onSuccess: refresh }),
  }
}
