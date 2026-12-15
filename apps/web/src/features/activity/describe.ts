import type { ActivityEntry } from '@/lib/types'
import { ROLE_LABEL, type Role } from '@/lib/types'

const VERBS: Record<string, string> = {
  'auth.login': 'signed in',
  'household.created': 'created the household',
  'household.updated': 'updated the household',
  'household.deleted': 'deleted the household',
  'household.restored': 'restored the household',
  'member.joined': 'joined',
  'member.removed': 'removed',
  'member.role_changed': 'changed the role of',
  'invite.created': 'invited',
  'invite.resent': 're-sent the invite to',
  'invite.revoked': 'cancelled the invite to',
  'invite.accepted': 'accepted the invite for',
  'invite.deleted': 'deleted the invite to',
  'profile.updated': 'updated the profile of',
}

export function describe(e: ActivityEntry) {
  const verb = VERBS[e.action] ?? e.action.replace('.', ' ')
  const self = ['auth.login', 'household.created', 'household.updated', 'household.deleted', 'household.restored', 'member.joined'].includes(e.action)
  return { actor: e.actor_label ?? 'System', verb, object: self && e.action !== 'household.updated' ? null : e.object_label }
}

const FIELD: Record<string, string> = { full_name: 'Name', phone: 'Phone', timezone: 'Time zone', currency: 'Currency', default_currency: 'Currency', name: 'Name', role: 'Role', display_name: 'Display name', onboarded_at: 'Onboarded', email: 'Email', deleted_at: 'Deleted', revoked_at: 'Revoked', accepted_at: 'Accepted', expires_at: 'Expires', last_sent_at: 'Last sent', send_count: 'Times sent' }

export function fmtValue(k: string, v: unknown): string {
  if (v === null || v === undefined || v === '') return '—'
  if (k === 'role' && typeof v === 'string') return ROLE_LABEL[v as Role] ?? v
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v)) return new Date(v).toLocaleString()
  return typeof v === 'object' ? JSON.stringify(v) : String(v)
}

export function changes(e: ActivityEntry): { field: string; key: string; before: string; after: string }[] {
  if (!e.before || !e.after || e.action.endsWith('.created')) return []
  const hidden = ['id', 'household_id', 'user_id', 'invited_by', 'accepted_by', 'created_at', 'joined_at', 'created_by']
  return Object.keys({ ...e.before, ...e.after }).filter((k) => !hidden.includes(k)).map((k) => ({
    key: k, field: FIELD[k] ?? k, before: fmtValue(k, e.before?.[k]), after: fmtValue(k, e.after?.[k]),
  }))
}

export const OBJECT_TYPES = [
  { value: 'household', label: 'Household' },
  { value: 'member', label: 'Members' },
  { value: 'invite', label: 'Invites' },
  { value: 'profile', label: 'Profiles' },
  { value: 'user', label: 'Sign-ins' },
]

export function linkFor(e: ActivityEntry): string | null {
  switch (e.object_type) {
    case 'member': case 'invite': return '/members'
    case 'household': return '/settings/household'
    case 'profile': return '/settings'
    default: return null
  }
}

export function toCsv(rows: ActivityEntry[]) {
  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v)
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  const head = ['id', 'time', 'actor', 'action', 'object_type', 'object_id', 'object', 'before', 'after']
  const lines = rows.map((r) => [r.id, r.created_at, r.actor_label, r.action, r.object_type, r.object_id, r.object_label, r.before, r.after].map(esc).join(','))
  return [head.join(','), ...lines].join('\n')
}
