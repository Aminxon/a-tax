import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase, appUrl } from './supabase'
import type { ActivityEntry, Invite, Member, Membership, Profile, Role } from './types'
import { useAuth } from '@/app/auth'

const unwrap = <T,>(r: { data: T | null; error: unknown }): T => {
  if (r.error) throw r.error
  return r.data as T
}

export function useProfile() {
  const { session } = useAuth()
  return useQuery({
    queryKey: ['profile', session?.user.id],
    enabled: Boolean(session),
    queryFn: async () => unwrap<Profile>(await supabase.from('profiles').select('*').eq('id', session!.user.id).single()),
  })
}

export function useUpdateProfile() {
  const qc = useQueryClient()
  const { session } = useAuth()
  return useMutation({
    mutationFn: async (patch: Partial<Pick<Profile, 'full_name' | 'phone' | 'timezone' | 'currency' | 'onboarded_at'>>) =>
      unwrap(await supabase.from('profiles').update(patch).eq('id', session!.user.id).select().single()),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['profile'] }); void qc.invalidateQueries({ queryKey: ['profiles'] }) },
  })
}

export function useMemberships() {
  const { session } = useAuth()
  return useQuery({
    queryKey: ['memberships', session?.user.id],
    enabled: Boolean(session),
    queryFn: async () =>
      unwrap<Membership[]>(
        (await supabase.from('household_members')
          .select('id, household_id, user_id, role, display_name, joined_at, households!inner(id, name, default_currency, created_at)')
          .eq('user_id', session!.user.id)
          .order('joined_at')) as unknown as { data: Membership[] | null; error: unknown },
      ),
  })
}

export function useMembers(householdId?: string) {
  return useQuery({
    queryKey: ['members', householdId],
    enabled: Boolean(householdId),
    queryFn: async () => {
      const members = unwrap<Member[]>(await supabase.from('household_members').select('*').eq('household_id', householdId!).order('joined_at'))
      const ids = members.map((m) => m.user_id)
      const profiles = ids.length ? unwrap<Profile[]>(await supabase.from('profiles').select('*').in('id', ids)) : []
      const byId = new Map(profiles.map((p) => [p.id, p]))
      return members.map((m) => ({ ...m, profile: byId.get(m.user_id) ?? null }))
    },
  })
}

export function useInvites(householdId?: string, enabled = true) {
  return useQuery({
    queryKey: ['invites', householdId],
    enabled: Boolean(householdId) && enabled,
    queryFn: async () => unwrap<Invite[]>(await supabase.from('invites').select('*').eq('household_id', householdId!).order('created_at', { ascending: false })),
  })
}

export const inviteLink = (token: string) => `${appUrl()}/invite/${token}`

/** Asks the server to email the invite. Returns false when email is not set up, so the UI can show the link instead. */
export async function emailInvite(inviteId: string, token: string): Promise<{ sent: boolean; reason?: string }> {
  const { data } = await supabase.auth.getSession()
  try {
    const res = await fetch('/api/send-invite', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${data.session?.access_token}` },
      body: JSON.stringify({ inviteId, token }),
    })
    // A static-only deploy answers with index.html, so only trust an explicit JSON { ok: true }.
    const body = (res.headers.get('content-type') ?? '').includes('application/json') ? await res.json().catch(() => ({})) : {}
    if (res.ok && body.ok === true) return { sent: true }
    return { sent: false, reason: body.error ?? 'email sending is not set up on this site' }
  } catch {
    return { sent: false, reason: 'Email service is not reachable' }
  }
}

function useInvalidate(keys: string[][]) {
  const qc = useQueryClient()
  return () => keys.forEach((k) => void qc.invalidateQueries({ queryKey: k }))
}

export function useCreateInvite(householdId: string) {
  const invalidate = useInvalidate([['invites', householdId]])
  return useMutation({
    mutationFn: async ({ email, role }: { email: string; role: Role }) => {
      const rows = unwrap<{ invite_id: string; token: string }[]>(await supabase.rpc('create_invite', { p_household: householdId, p_email: email, p_role: role }))
      const { invite_id, token } = rows[0]
      const mail = await emailInvite(invite_id, token)
      return { inviteId: invite_id, link: inviteLink(token), ...mail }
    },
    onSuccess: invalidate,
  })
}

export function useResendInvite(householdId: string) {
  const invalidate = useInvalidate([['invites', householdId]])
  return useMutation({
    mutationFn: async (inviteId: string) => {
      const token = unwrap<string>(await supabase.rpc('resend_invite', { p_invite: inviteId }))
      const mail = await emailInvite(inviteId, token)
      return { link: inviteLink(token), ...mail }
    },
    onSuccess: invalidate,
  })
}

export function useRevokeInvite(householdId: string) {
  const invalidate = useInvalidate([['invites', householdId]])
  return useMutation({
    mutationFn: async (inviteId: string) => unwrap(await supabase.rpc('revoke_invite', { p_invite: inviteId })),
    onSuccess: invalidate,
  })
}

export function useMemberActions(householdId: string) {
  const invalidate = useInvalidate([['members', householdId], ['memberships']])
  return {
    changeRole: useMutation({
      mutationFn: async ({ memberId, role }: { memberId: string; role: Role }) => unwrap(await supabase.rpc('change_member_role', { p_member: memberId, p_role: role })),
      onSuccess: invalidate,
    }),
    remove: useMutation({
      mutationFn: async (memberId: string) => unwrap(await supabase.rpc('remove_member', { p_member: memberId })),
      onSuccess: invalidate,
    }),
    transfer: useMutation({
      mutationFn: async (memberId: string) => unwrap(await supabase.rpc('transfer_ownership', { p_household: householdId, p_new_owner_member: memberId })),
      onSuccess: invalidate,
    }),
  }
}

export interface ActivityFilters { actor?: string; objectType?: string; action?: string; from?: string; to?: string }

export function activityQuery(householdId: string, f: ActivityFilters) {
  let q = supabase.from('activity_log').select('*').eq('household_id', householdId).order('id', { ascending: false })
  if (f.actor) q = q.eq('actor_user_id', f.actor)
  if (f.objectType) q = q.eq('object_type', f.objectType)
  if (f.action) q = q.like('action', `${f.action}%`)
  if (f.from) q = q.gte('created_at', new Date(f.from).toISOString())
  if (f.to) q = q.lt('created_at', new Date(new Date(f.to).getTime() + 86_400_000).toISOString())
  return q
}

export async function fetchActivityPage(householdId: string, f: ActivityFilters, beforeId?: number, limit = 50) {
  let q = activityQuery(householdId, f).limit(limit)
  if (beforeId) q = q.lt('id', beforeId)
  return unwrap<ActivityEntry[]>(await q)
}
