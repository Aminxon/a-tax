export type Role = 'owner' | 'admin' | 'member' | 'viewer'

export const ROLE_LABEL: Record<Role, string> = {
  owner: 'Owner',
  admin: 'Admin',
  member: 'Member',
  viewer: 'Viewer / Accountant',
}

export const ROLE_HELP: Record<Role, string> = {
  owner: 'Full control, billing, can delete the household',
  admin: 'Manages members, folders, all data and reports',
  member: 'Uploads statements and sees their own accounts',
  viewer: 'Read-only access to shared folders and reports',
}

export interface Profile {
  id: string
  email: string | null
  full_name: string | null
  phone: string | null
  timezone: string
  currency: string
  onboarded_at: string | null
}

export interface Household {
  id: string
  name: string
  default_currency: string
  created_at: string
}

export interface Membership {
  id: string
  household_id: string
  user_id: string
  role: Role
  display_name: string | null
  joined_at: string
  households: Household
}

export interface Member {
  id: string
  household_id: string
  user_id: string
  role: Role
  display_name: string | null
  joined_at: string
}

export interface Invite {
  id: string
  household_id: string
  email: string
  role: Role
  expires_at: string
  send_count: number
  last_sent_at: string
  accepted_at: string | null
  revoked_at: string | null
  created_at: string
}

export interface ActivityEntry {
  id: number
  household_id: string
  actor_user_id: string | null
  actor_label: string | null
  action: string
  object_type: string
  object_id: string | null
  object_label: string | null
  before: Record<string, unknown> | null
  after: Record<string, unknown> | null
  created_at: string
}

export function inviteStatus(i: Invite): 'open' | 'accepted' | 'revoked' | 'expired' {
  if (i.revoked_at) return 'revoked'
  if (i.accepted_at) return 'accepted'
  if (new Date(i.expires_at) < new Date()) return 'expired'
  return 'open'
}

export type StatementStatus = 'uploading' | 'uploaded' | 'parsing' | 'needs_review' | 'done' | 'failed'

export interface Statement {
  id: string
  household_id: string
  owner_member_id: string
  uploaded_by: string
  folder_id: string | null
  file_name: string
  file_size: number
  file_sha256: string
  storage_path: string
  page_count: number | null
  bank_hint: string | null
  last4_hint: string | null
  status: StatementStatus
  status_reason: string | null
  uploaded_at: string | null
  created_at: string
  updated_at: string
  // filled in once parsed
  account_id?: string | null
  period_start?: string | null
  period_end?: string | null
  opening_cents?: number | null
  closing_cents?: number | null
  checks?: CheckResult[]
  leftovers?: { page: number; text: string }[]
  complete?: boolean
  txn_count?: number
  reviewed_by?: string | null
  reviewed_at?: string | null
  review_note?: string | null
}

export interface CheckResult { id: string; label: string; ok: boolean; skipped?: boolean; detail: string; suspects: number[] }

export type TxnType = 'debit' | 'credit' | 'fee' | 'transfer' | 'interest'
export type CategoryKind = 'income' | 'expense' | 'transfer' | 'personal'
export type CategorySource = 'none' | 'default' | 'mcc' | 'rule' | 'user'

export interface Transaction {
  id: string
  household_id: string
  statement_id: string
  account_id: string | null
  seq: number
  txn_date: string
  posted_date: string | null
  amount_cents: number
  type: TxnType
  description_raw: string
  description: string
  merchant: string | null
  mcc: string | null
  check_number: string | null
  section: string | null
  grp: string | null
  source_page: number | null
  line_ids: string[]
  confidence: number
  category_id: string | null
  category_source: CategorySource
  notes: string | null
  duplicate_of: string | null
  manual: boolean
  original: { txn_date?: string; amount_cents?: number; type?: TxnType; description?: string } | null
  edited_at: string | null
  deleted_at: string | null
}

export interface Category { id: string; household_id: string | null; key: string | null; name: string; kind: CategoryKind; schedule_c_line: string | null; sort: number; archived: boolean }

export const KIND_LABEL: Record<CategoryKind, string> = { income: 'Income', expense: 'Business expenses (Schedule C)', transfer: 'Transfers', personal: 'Personal' }

export const money = (cents: number | null | undefined, opts: { sign?: boolean } = {}) => {
  if (cents === null || cents === undefined) return '—'
  const s = (Math.abs(cents) / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' })
  return cents < 0 ? `−${s}` : opts.sign && cents > 0 ? `+${s}` : s
}

/** "12.34", "-1,234.56", "$5", "(7.00)" → cents; null if not a number. */
export function parseMoney(input: string): number | null {
  let s = input.trim().replace(/[$,\s]/g, '').replace(/^−/, '-')
  let neg = false
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1) }
  if (s.startsWith('-')) { neg = !neg; s = s.slice(1) }
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null
  const [w, f = ''] = s.split('.')
  const c = Number(w) * 100 + Number(f.padEnd(2, '0'))
  return neg ? -c : c
}

export interface Folder { id: string; household_id: string; parent_id: string | null; name: string }

export const STATUS_LABEL: Record<StatementStatus, string> = {
  uploading: 'Uploading',
  uploaded: 'Uploaded',
  parsing: 'Parsing',
  needs_review: 'Needs review',
  done: 'Done',
  failed: 'Failed',
}
