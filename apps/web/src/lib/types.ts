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
