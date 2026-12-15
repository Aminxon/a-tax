import { describe, expect, it } from 'vitest'
import { zipSync, strToU8 } from 'fflate'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { collect } from '@/lib/upload/collect'
import { pool, precheck, sha256 } from '@/lib/upload/checks'

const realPdf = readFileSync(join(import.meta.dirname, '../../../../fixtures/bofa/bofa-business-checking-2026-01.pdf'))
const pdf = (name: string, body = realPdf) => new File([new Uint8Array(body)], name, { type: 'application/pdf' })

describe('collecting dropped files', () => {
  it('keeps PDFs, unpacks ZIPs (including nested folders and ZIPs), and reports the rest', async () => {
    const inner = zipSync({ 'march.pdf': new Uint8Array(realPdf) })
    const zip = zipSync({
      '2026/jan.pdf': new Uint8Array(realPdf),
      '2026/feb.PDF': new Uint8Array(realPdf),
      '2026/notes.txt': strToU8('hi'),
      '__MACOSX/2026/._jan.pdf': strToU8('junk'),
      'more.zip': inner,
    })
    const { picked, skipped } = await collect([
      pdf('april.pdf'),
      new File([zip], 'statements.zip', { type: 'application/zip' }),
      new File(['x'], 'photo.jpg', { type: 'image/jpeg' }),
    ])
    expect(picked.map((p) => p.path).sort()).toEqual(['april.pdf', 'statements.zip/2026/feb.PDF', 'statements.zip/2026/jan.pdf', 'statements.zip/more.zip/march.pdf'].sort())
    expect(skipped).toEqual([{ name: 'photo.jpg', reason: 'Not a PDF' }])
    expect(picked.every((p) => p.file.size === realPdf.length)).toBe(true)
  })

  it('handles 60 files at once', async () => {
    const files = Array.from({ length: 60 }, (_, i) => pdf(`s${i}.pdf`))
    expect((await collect(files)).picked).toHaveLength(60)
  })

  it('explains a damaged ZIP instead of failing silently', async () => {
    const { skipped } = await collect([new File([new Uint8Array([80, 75, 3, 4, 1, 2, 3])], 'broken.zip', { type: 'application/zip' })])
    expect(skipped[0].reason).toMatch(/damaged/)
  })
})

describe('pre-upload checks', () => {
  it('accepts a real PDF and rejects fakes, empty and oversized files', async () => {
    expect(await precheck(pdf('ok.pdf'))).toBeNull()
    expect(await precheck(new File(['MZ executable'], 'evil.pdf'))).toMatch(/Not a real PDF/)
    expect(await precheck(new File([], 'empty.pdf'))).toMatch(/empty/)
    expect(await precheck(new File([new Uint8Array(51 * 1024 * 1024)], 'big.pdf'))).toMatch(/50 MB/)
  })

  it('computes SHA-256 like the server does', async () => {
    expect(await sha256(new Blob(['abc']))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  })

  it('never runs more than the limit at once, and runs everything', async () => {
    let running = 0, peak = 0
    const done: number[] = []
    await pool(Array.from({ length: 20 }, (_, i) => i), 4, async (i) => {
      running++; peak = Math.max(peak, running)
      await new Promise((r) => setTimeout(r, 5))
      running--; done.push(i)
    })
    expect(peak).toBe(4)
    expect(done.sort((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, i) => i))
  })
})
