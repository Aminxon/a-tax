import { jsPDF } from 'jspdf'
import { autoTable } from 'jspdf-autotable'
import { cellText, flattenGroups, GROUP_LABELS, names } from './build'
import { fmtDate } from './range'
import type { BuiltReport, Lookups } from './types'

// The standard PDF fonts only cover Latin-1, so a few typographic characters are swapped.
const safe = (s: string) => s.replace(/[−–—]/g, '-').replace(/›/g, '>').replace(/•/g, '*').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/…/g, '...')
  .replace(/[^\x20-\x7E\xA0-\xFF]/g, '?')
const usd = (cents: number) => `${cents < 0 ? '-' : ''}$${(Math.abs(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

const INK: [number, number, number] = [24, 24, 27]
const MUTED: [number, number, number] = [113, 113, 122]
const LINE: [number, number, number] = [228, 228, 231]
const BAR: [number, number, number] = [37, 125, 224] // series-1 blue

/** A print-ready report: header, totals, groups with subtotals, a spending chart, Schedule C, statements, then every transaction. */
export function toPDF(report: BuiltReport, lookups: Lookups): Uint8Array {
  const n = names(lookups)
  const doc = new jsPDF({ orientation: report.columns.length > 7 ? 'landscape' : 'portrait', unit: 'pt', format: 'letter' })
  const W = doc.internal.pageSize.getWidth()
  const M = 40
  let y = M

  doc.setFont('helvetica', 'bold').setFontSize(18).setTextColor(...INK).text(safe(report.title), M, y + 8)
  y += 26
  doc.setFont('helvetica', 'normal').setFontSize(10).setTextColor(...MUTED)
  doc.text(safe([report.household, report.periodLabel].filter(Boolean).join('  ·  ').replace('·', '-')), M, y)
  y += 14
  doc.text(`Prepared ${fmtDate(report.generatedAt.slice(0, 10))} with A Tax`, M, y)
  y += 16
  doc.setFontSize(8.5)
  for (const line of doc.splitTextToSize(safe(report.filters.join('  |  ')), W - 2 * M) as string[]) { doc.text(line, M, y); y += 11 }
  y += 8

  // totals as four tiles
  const tiles: [string, string][] = [['Transactions', report.totals.count.toLocaleString('en-US')], ['Money in', usd(report.totals.inCents)], ['Money out', usd(-report.totals.outCents)], ['Net', usd(report.totals.netCents)]]
  const tw = (W - 2 * M - 3 * 10) / 4
  tiles.forEach(([label, value], i) => {
    const x = M + i * (tw + 10)
    doc.setDrawColor(...LINE).setLineWidth(0.8).roundedRect(x, y, tw, 46, 6, 6)
    doc.setFont('helvetica', 'normal').setFontSize(8.5).setTextColor(...MUTED).text(label, x + 10, y + 16)
    doc.setFont('helvetica', 'bold').setFontSize(13).setTextColor(...INK).text(value, x + 10, y + 35)
  })
  y += 62

  const table = (head: string[], body: (string | { content: string; styles?: object })[][], opts: { money?: number[]; boldRows?: Set<number> } = {}) => {
    autoTable(doc, {
      startY: y, margin: { left: M, right: M }, head: [head], body,
      theme: 'plain', styles: { font: 'helvetica', fontSize: 8.5, textColor: INK, cellPadding: { top: 3, bottom: 3, left: 4, right: 4 }, overflow: 'linebreak' },
      headStyles: { fillColor: [244, 244, 245], fontStyle: 'bold' },
      columnStyles: Object.fromEntries((opts.money ?? []).map((i) => [i, { halign: 'right' }])),
      didParseCell: (d) => {
        if (d.section === 'body' && opts.boldRows?.has(d.row.index)) d.cell.styles.fontStyle = 'bold'
        if (d.section === 'head' && opts.money?.includes(d.column.index)) d.cell.styles.halign = 'right'
      },
      didDrawCell: (d) => { if (d.section === 'body') doc.setDrawColor(...LINE).setLineWidth(0.4).line(d.cell.x, d.cell.y + d.cell.height, d.cell.x + d.cell.width, d.cell.y + d.cell.height) },
    })
    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 18
  }
  const heading = (s: string) => {
    if (y > doc.internal.pageSize.getHeight() - 90) { doc.addPage(); y = M }
    doc.setFont('helvetica', 'bold').setFontSize(11).setTextColor(...INK).text(s, M, y); y += 8
  }

  if (report.groups.length) {
    heading(safe(`By ${report.groupBy.map((g) => GROUP_LABELS[g].toLowerCase()).join(', then ')}`))
    const flat = flattenGroups(report.groups)
    const bold = new Set<number>()
    const body = flat.map((g, i) => { if (g.isParent) bold.add(i); return [safe(`${'   '.repeat(g.depth)}${g.label}`), g.count.toLocaleString('en-US'), usd(g.inCents), usd(-g.outCents), usd(g.netCents)] })
    bold.add(body.length)
    body.push(['Total', report.totals.count.toLocaleString('en-US'), usd(report.totals.inCents), usd(-report.totals.outCents), usd(report.totals.netCents)])
    table([safe(report.groupBy.map((g) => GROUP_LABELS[g]).join(' > ')), 'Transactions', 'Money in', 'Money out', 'Net'], body, { money: [1, 2, 3, 4], boldRows: bold })
  }

  // One-series bar chart: spending by category, labels and values in text ink, bars in one hue.
  const bars = report.series.byCategory.filter((s) => s.outCents > 0)
  if (report.charts !== false && bars.length > 1) {
    heading('Spending by category')
    y += 6
    const labelW = 150, valueW = 70, barMax = W - 2 * M - labelW - valueW, h = 9, gap = 7
    const max = Math.max(...bars.map((b) => b.outCents))
    for (const b of bars) {
      if (y > doc.internal.pageSize.getHeight() - M) { doc.addPage(); y = M }
      doc.setFont('helvetica', 'normal').setFontSize(8.5).setTextColor(...INK)
      doc.text(safe(b.label).slice(0, 34), M, y + h - 1.5)
      const w = Math.max(1.5, (b.outCents / max) * barMax)
      doc.setFillColor(...BAR).roundedRect(M + labelW, y, w, h, 2, 2, 'F')
      doc.rect(M + labelW, y, Math.min(2, w), h, 'F') // square at the baseline
      doc.setTextColor(...MUTED).text(usd(b.outCents), M + labelW + w + 5, y + h - 1.5)
      y += h + gap
    }
    y += 12
  }

  if (report.scheduleC?.length) {
    heading('Schedule C line totals')
    table(['Line', 'Categories', 'Transactions', 'Amount'], report.scheduleC.map((l) => [safe(`${l.line}  ${l.label}`), safe(l.categories.join(', ')), String(l.count), usd(l.cents)]), { money: [2, 3] })
  }
  if (report.statements?.length) {
    heading('Source statements')
    table(['Statement', 'Account', 'Period', 'Transactions', 'Net'], report.statements.map((s) => [safe(s.name), safe(s.account), s.periodStart && s.periodEnd ? `${s.periodStart} to ${s.periodEnd}` : '', String(s.count), usd(s.netCents)]), { money: [3, 4] })
  }

  heading(`All transactions (${report.rows.length.toLocaleString('en-US')})`)
  const moneyCols = report.columns.map((c, i) => (c.id === 'amount' ? i : -1)).filter((i) => i >= 0)
  table(report.columns.map((c) => c.label), report.rows.map((r) => report.columns.map((c) => (c.id === 'amount' ? usd(r.amount_cents) : safe(cellText(c.id, r, n))))), { money: moneyCols })

  const pages = doc.getNumberOfPages()
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i)
    doc.setFont('helvetica', 'normal').setFontSize(8).setTextColor(...MUTED)
    doc.text(safe(report.title), M, doc.internal.pageSize.getHeight() - 20)
    doc.text(`Page ${i} of ${pages}`, W - M, doc.internal.pageSize.getHeight() - 20, { align: 'right' })
  }
  return new Uint8Array(doc.output('arraybuffer'))
}
