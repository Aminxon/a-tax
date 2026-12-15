import { describe, expect, it } from 'vitest'
import { parseMoney } from '@/lib/types'
import { balanceDiff } from '@/lib/transactions'
import { boxesFor } from '@/features/review/PdfPane'

describe('review helpers', () => {
  it('reads amounts the way people type them', () => {
    expect(parseMoney('-12.34')).toBe(-1234)
    expect(parseMoney('$1,234.5')).toBe(123450)
    expect(parseMoney('(7.00)')).toBe(-700)
    expect(parseMoney('−3')).toBe(-300)
    expect(parseMoney('12.345')).toBeNull()
    expect(parseMoney('abc')).toBeNull()
  })
  it('balance difference ignores removed rows', () => {
    const s = { opening_cents: 1000, closing_cents: 1500 } as never
    const rows = [{ amount_cents: 700, deleted_at: null }, { amount_cents: -200, deleted_at: null }, { amount_cents: 99, deleted_at: '2026-01-01' }] as never
    expect(balanceDiff(s, rows)).toBe(0)
    expect(balanceDiff({ opening_cents: null, closing_cents: 1 } as never, rows)).toBeNull()
  })
  it('places highlight boxes on the right line of the right page, inside the page', () => {
    const layout = [{ page_no: 3, width: 612, height: 792, items: [
      { str: '01/02/26 PAYROLL', x: 36, y: 700, w: 100, h: 8 }, { str: '1,750.00', x: 540, y: 700, w: 40, h: 8 },
      { str: 'ID:9P CCD', x: 91, y: 690, w: 60, h: 8 },
    ] }]
    const boxes = boxesFor(['3:0', '3:1'], layout)
    expect(boxes).toHaveLength(2)
    expect(boxes[0].page).toBe(3)
    expect(boxes[0].y).toBeLessThan(boxes[1].y) // first line sits above the second
    expect(boxes[0].x + boxes[0].w).toBeLessThanOrEqual(612)
    expect(boxesFor(['9:0'], layout)).toEqual([])
  })
})
