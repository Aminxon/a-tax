import { describe, expect, it } from 'vitest'
import { zipNames } from '@/lib/download'

describe('ZIP file names', () => {
  it('keeps folders and makes repeated names unique', () => {
    expect(zipNames([
      { name: 'eStmt_2026-01-23.pdf', folder: '2026 Aminxon/debit personal 2386' },
      { name: 'eStmt_2026-01-23.pdf', folder: '2026 Aminxon/debit personal 2386' },
      { name: 'W-2.pdf' },
      { name: 'a:b?.pdf' },
    ])).toEqual(['2026 Aminxon/debit personal 2386/eStmt_2026-01-23.pdf', '2026 Aminxon/debit personal 2386/eStmt_2026-01-23 (2).pdf', 'W-2.pdf', 'a_b_.pdf'])
  })
})
