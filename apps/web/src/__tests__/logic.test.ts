import { describe as suite, expect, it } from 'vitest'
import { changes, describe, toCsv } from '@/features/activity/describe'
import { passwordProblem } from '@/features/auth/SignUp'
import { inviteStatus, type ActivityEntry, type Invite } from '@/lib/types'
import { readableError } from '@/lib/errors'

const entry = (p: Partial<ActivityEntry>): ActivityEntry => ({
  id: 1, household_id: 'h', actor_user_id: 'u', actor_label: 'Olivia', action: 'member.role_changed', object_type: 'member',
  object_id: 'm', object_label: 'Mia', before: { role: 'member' }, after: { role: 'viewer' }, created_at: '2026-12-15T10:00:00Z', ...p,
})

suite('activity descriptions', () => {
  it('names who did what to whom', () => {
    expect(describe(entry({}))).toEqual({ actor: 'Olivia', verb: 'changed the role of', object: 'Mia' })
  })
  it('shows before and after values with readable labels', () => {
    expect(changes(entry({}))).toEqual([{ key: 'role', field: 'Role', before: 'Member', after: 'Viewer / Accountant' }])
  })
  it('exports CSV with quoting for commas and quotes', () => {
    const csv = toCsv([entry({ object_label: 'Smith, "Jr"' })])
    expect(csv.split('\n')[1]).toContain('"Smith, ""Jr"""')
    expect(csv.split('\n')[0]).toBe('id,time,actor,action,object_type,object_id,object,before,after')
  })
})

suite('passwords', () => {
  it('rejects weak passwords', () => {
    expect(passwordProblem('short1A')).toMatch(/10 characters/)
    expect(passwordProblem('alllowercase1')).toMatch(/Mix/)
    expect(passwordProblem('GoodPassword42')).toBeNull()
  })
})

suite('invites', () => {
  const base: Invite = { id: 'i', household_id: 'h', email: 'a@b.c', role: 'member', expires_at: new Date(Date.now() + 1e6).toISOString(), send_count: 1, last_sent_at: '', accepted_at: null, revoked_at: null, created_at: '' }
  it('reports status', () => {
    expect(inviteStatus(base)).toBe('open')
    expect(inviteStatus({ ...base, expires_at: '2000-01-01T00:00:00Z' })).toBe('expired')
    expect(inviteStatus({ ...base, revoked_at: 'x' })).toBe('revoked')
    expect(inviteStatus({ ...base, accepted_at: 'x' })).toBe('accepted')
  })
})

suite('errors', () => {
  it('turns technical errors into readable sentences', () => {
    expect(readableError(new Error('Failed to fetch'))).toMatch(/connection/)
    expect(readableError({ message: 'Invalid login credentials' })).toBe('That email and password don’t match.')
    expect(readableError({ message: 'Only owners and admins can invite people', code: '42501' })).toBe('Only owners and admins can invite people')
  })
})
