import { describe, expect, it } from 'vitest'
import { safeNext } from '@/features/auth/Mfa'

describe('after the two-step code', () => {
  it('goes back to the page you wanted', () => { expect(safeNext('/reports/abc?x=1')).toBe('/reports/abc?x=1') })
  it('never loops back to the code page or leaves the site', () => {
    for (const n of [null, '', '/mfa', '/mfa?next=%2Fmfa', '/mfa/setup', '//evil.example', 'https://evil.example']) expect(safeNext(n)).toBe('/')
  })
})

import { tusEndpoint } from '@/lib/upload/tus'
describe('resumable upload address', () => {
  it('uses the storage host for Supabase projects', () => {
    expect(tusEndpoint('https://abc123.supabase.co')).toBe('https://abc123.storage.supabase.co/storage/v1/upload/resumable')
    expect(tusEndpoint('http://localhost:54321/')).toBe('http://localhost:54321/storage/v1/upload/resumable')
  })
})
