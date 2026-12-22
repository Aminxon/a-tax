import { describe, expect, it } from 'vitest'
import { typeName, withExtension } from '@/lib/documents'

describe('document names and types', () => {
  it('keeps the file extension when someone renames a file', () => {
    expect(withExtension('2025 K-1 Smith LLC', 'scan 12-21.pdf')).toBe('2025 K-1 Smith LLC.pdf')
    expect(withExtension('receipt.PDF', 'x.pdf')).toBe('receipt.PDF')
    expect(withExtension('  ', 'CamScanner 12-21.jpg')).toBe('CamScanner 12-21.jpg')
  })
  it('shows a custom type in place of the built-in one', () => {
    expect(typeName({ doc_type: 'other', type_label: 'K-1' })).toBe('K-1')
    expect(typeName({ doc_type: 'w2', type_label: null })).toBe('W-2')
  })
})
