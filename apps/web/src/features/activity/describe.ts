import type { ActivityEntry } from '@/lib/types'
import { ROLE_LABEL, type Role } from '@/lib/types'

const VERBS: Record<string, string> = {
  'auth.login': 'signed in',
  'transactions.moved': 'moved transactions to',
  'transactions.unfiled': 'moved transactions to',
  'transactions.refiled': 'moved transactions back to',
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
  'statement.uploading': 'started uploading',
  'statement.uploaded': 'uploaded',
  'statement.parsing': 'started reading',
  'statement.needs_review': 'flagged for review',
  'statement.done': 'finished',
  'statement.failed': 'couldn’t read',
  'statement.updated': 'updated',
  'statement.deleted': 'moved to the trash',
  'statement.restored': 'restored from the trash',
  'transaction.added': 'added a transaction',
  'transaction.edited': 'edited',
  'transaction.categorized': 'categorized',
  'transaction.removed': 'removed',
  'transaction.restored': 'restored',
  'transaction.receipt_added': 'attached a receipt to',
  'transaction.receipt_removed': 'removed the receipt from',
  'folder.created': 'created the folder',
  'folder.updated': 'updated the folder',
  'folder.renamed': 'renamed the folder',
  'folder.moved': 'moved the folder',
  'folder.deleted': 'deleted the folder',
  'folder.restored': 'restored the folder',
  'folder.shared': 'shared the folder',
  'folder.share_changed': 'changed sharing on',
  'folder.unshared': 'stopped sharing',
  'view.created': 'saved the view',
  'view.updated': 'updated the view',
  'view.shared': 'shared the view',
  'view.unshared': 'stopped sharing the view',
  'view.deleted': 'deleted the view',
  'report.created': 'saved the report',
  'report.updated': 'updated the report',
  'report.shared': 'shared with the household:',
  'report.unshared': 'stopped sharing',
  'report.deleted': 'moved to the trash:',
  'report.restored': 'restored the report',
  'report.ran': 'ran the report',
  'report.exported': 'exported',
  'report.emailed': 'emailed the report',
  'report.email_failed': 'couldn’t email the report',
  'report.scheduled': 'set up a monthly email for',
  'report.schedule_changed': 'changed the monthly email for',
  'report.unscheduled': 'removed the monthly email for',
  'report.link_created': 'created a read-only link to',
  'report.link_revoked': 'turned off a read-only link to',
  'report.link_viewed': 'recorded a visit to a read-only link for',
  'categories.created': 'created the category',
  'categories.updated': 'updated the category',
  'category_rules.created': 'added a category rule',
  'category_rules.updated': 'changed a category rule',
  'category_rules.deleted': 'removed a category rule',
  'folder.locked': 'locked with a password:',
  'folder.unlocked': 'unlocked',
  'folder.unlock_failed': 'entered a wrong password for',
  'folder.lock_removed': 'removed the password from',
  'document.uploaded': 'saved the document',
  'document.updated': 'updated the document',
  'document.deleted': 'deleted the document',
  'document.restored': 'restored the document',
  'duplicates.checked': 'checked for duplicates:',
  'household_share.offered': 'offered to share this household’s data with',
  'household_share.started': 'started sharing this household’s data with',
  'household_share.received': 'can now report on data shared by',
  'household_share.ended': 'stopped data sharing with',
}

export function describe(e: ActivityEntry) {
  const verb = VERBS[e.action] ?? e.action.replace('.', ' ')
  const self = ['auth.login', 'household.created', 'household.updated', 'household.deleted', 'household.restored', 'member.joined'].includes(e.action)
  if (e.action === 'duplicates.checked') {
    const a = (e.after ?? {}) as { confirmed?: number; no_longer_duplicates?: number; new?: number }
    return { actor: e.actor_label ?? 'System', verb, object: `${a.confirmed ?? 0} confirmed, ${a.no_longer_duplicates ?? 0} no longer duplicates, ${a.new ?? 0} new` }
  }
  return { actor: e.actor_label ?? 'System', verb, object: self && e.action !== 'household.updated' ? null : e.object_label }
}

const FIELD: Record<string, string> = { txn_date: 'Date', amount_cents: 'Amount', type: 'Type', description: 'Description', merchant: 'Merchant', category_id: 'Category', notes: 'Notes', tags: 'Tags', tax_deductible: 'Tax-deductible', business_use: 'Business / personal', reimbursable: 'Reimbursable', receipt_path: 'Receipt', duplicate_of: 'Duplicate of', status: 'Status', status_reason: 'Reason', folder_id: 'Folder', owner_member_id: 'Member', file_name: 'File', parent_id: 'Parent folder', access: 'Access', who: 'Who', full_name: 'Name', phone: 'Phone', timezone: 'Time zone', currency: 'Currency', default_currency: 'Currency', name: 'Name', role: 'Role', display_name: 'Display name', onboarded_at: 'Onboarded', email: 'Email', deleted_at: 'Deleted', revoked_at: 'Revoked', accepted_at: 'Accepted', expires_at: 'Expires', last_sent_at: 'Last sent', send_count: 'Times sent', format: 'Format', rows: 'Rows', from: 'From', to: 'To', recipients: 'Recipients', day_of_month: 'Day of month', active: 'On', error: 'Error' }

// Names for ids that show up in before/after values; the activity panel fills these in.
const NAMES: Record<string, Map<string, string>> = { category_id: new Map(), folder_id: new Map() }
export function setActivityNames(key: 'category_id' | 'folder_id', names: Map<string, string>) { NAMES[key] = names }

export function fmtValue(k: string, v: unknown): string {
  if (v === null || v === undefined || v === '') return '—'
  if (typeof v === 'string' && NAMES[k]?.has(v)) return NAMES[k].get(v)!
  if (k === 'role' && typeof v === 'string') return ROLE_LABEL[v as Role] ?? v
  if (k === 'amount_cents' && typeof v === 'number') return (v / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' })
  if (k === 'access') return v === 'write' ? 'Can edit' : 'Can view'
  if (k === 'receipt_path') return 'Attached'
  if (typeof v === 'boolean') return v ? 'Yes' : 'No'
  if (Array.isArray(v)) return v.join(', ') || '—'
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
  { value: 'statement', label: 'Statements' },
  { value: 'transaction', label: 'Transactions' },
  { value: 'folder', label: 'Folders' },
  { value: 'view', label: 'Saved views' },
  { value: 'report', label: 'Reports' },
]

export function linkFor(e: ActivityEntry): string | null {
  switch (e.object_type) {
    case 'member': case 'invite': return '/members'
    case 'household': return '/settings/household'
    case 'profile': return '/settings'
    case 'statement': return e.action === 'statement.deleted' ? '/files' : `/statements/${e.object_id}`
    case 'folder': return '/files'
    case 'document': return '/files'
    case 'transaction': case 'view': return '/transactions'
    case 'report': return e.action === 'report.deleted' || !e.object_id ? '/reports' : `/reports/${e.object_id}`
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
