import { strToU8, zipSync } from 'fflate'
import { cellText, flattenGroups, GROUP_LABELS, names } from './build'
import { fmtDate } from './range'
import type { BuiltReport, Lookups } from './types'

/**
 * A minimal, dependency-light XLSX writer: a Summary sheet, a Details sheet with every row,
 * and a Statements sheet for the year-end package. Amounts are real numbers in a money format
 * and dates are real dates, so the accountant can sum and sort them.
 */
type Cell = { v: string | number | null; s?: number; date?: boolean }
type Sheet = { name: string; rows: Cell[][]; widths: number[]; freezeRow?: number; autoFilter?: boolean }

// styles: 0 normal, 1 bold, 2 money, 3 date, 4 bold money, 5 title, 6 muted, 7 header (bold, grey fill)
const S = { normal: 0, bold: 1, money: 2, date: 3, boldMoney: 4, title: 5, muted: 6, header: 7 }

const esc = (s: string) => s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const col = (i: number) => { let s = ''; i++; while (i) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26) } return s }
const serial = (d: string) => (Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) - Date.UTC(1899, 11, 30)) / 86_400_000

function sheetXml(sh: Sheet): string {
  const rows = sh.rows.map((r, ri) => {
    const cells = r.map((c, ci) => {
      if (c.v === null || c.v === '') return c.s ? `<c r="${col(ci)}${ri + 1}" s="${c.s}"/>` : ''
      const ref = `${col(ci)}${ri + 1}`
      if (c.date && typeof c.v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(c.v)) return `<c r="${ref}" s="${S.date}"><v>${serial(c.v)}</v></c>`
      if (typeof c.v === 'number') return `<c r="${ref}"${c.s ? ` s="${c.s}"` : ''}><v>${c.v}</v></c>`
      return `<c r="${ref}" t="inlineStr"${c.s ? ` s="${c.s}"` : ''}><is><t xml:space="preserve">${esc(c.v)}</t></is></c>`
    }).join('')
    return `<row r="${ri + 1}">${cells}</row>`
  }).join('')
  const lastCol = col(Math.max(1, ...sh.rows.map((r) => r.length)) - 1)
  const pane = sh.freezeRow ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="${sh.freezeRow}" topLeftCell="A${sh.freezeRow + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` : ''
  const filter = sh.autoFilter && sh.freezeRow ? `<autoFilter ref="A${sh.freezeRow}:${lastCol}${Math.max(sh.rows.length, sh.freezeRow)}"/>` : ''
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${pane}<cols>${sh.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${rows}</sheetData>${filter}</worksheet>`
}

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="2"><numFmt numFmtId="164" formatCode="&quot;$&quot;#,##0.00;[Red]\\-&quot;$&quot;#,##0.00"/><numFmt numFmtId="165" formatCode="yyyy\\-mm\\-dd"/></numFmts>
<fonts count="4"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="14"/><name val="Calibri"/></font><font><sz val="10"/><color rgb="FF71717A"/><name val="Calibri"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF4F4F5"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="8">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="164" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/>
<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`

const t = (v: string | null, s = 0): Cell => ({ v, s })
const $ = (cents: number, bold = false): Cell => ({ v: Math.round(cents) / 100, s: bold ? S.boldMoney : S.money })

export function buildSheets(report: BuiltReport, lookups: Lookups): Sheet[] {
  const n = names(lookups)
  const sum: Cell[][] = [
    [t(report.title, S.title)],
    [t([report.household, report.periodLabel].filter(Boolean).join(' · '))],
    [t(`Prepared ${fmtDate(report.generatedAt.slice(0, 10))} with A Tax`, S.muted)],
    [],
    ...report.filters.map((f) => [t(f, S.muted)]),
    [],
    [t('Transactions', S.bold), { v: report.totals.count, s: S.bold }],
    [t('Money in', S.bold), $(report.totals.inCents, true)],
    [t('Money out', S.bold), $(-report.totals.outCents, true)],
    [t('Net', S.bold), $(report.totals.netCents, true)],
    [],
  ]
  if (report.groups.length) {
    sum.push([t(report.groupBy.map((g) => GROUP_LABELS[g]).join(' › '), S.header), t('Transactions', S.header), t('Money in', S.header), t('Money out', S.header), t('Net', S.header)])
    for (const g of flattenGroups(report.groups)) {
      const bold = g.isParent
      sum.push([t(`${'    '.repeat(g.depth)}${g.label}`, bold ? S.bold : 0), { v: g.count, s: bold ? S.bold : 0 }, $(g.inCents, bold), $(-g.outCents, bold), $(g.netCents, bold)])
    }
    sum.push([t('Total', S.bold), { v: report.totals.count, s: S.bold }, $(report.totals.inCents, true), $(-report.totals.outCents, true), $(report.totals.netCents, true)])
    sum.push([])
  }
  if (report.scheduleC) {
    sum.push([t('Schedule C line', S.header), t('Categories', S.header), t('Transactions', S.header), t('Amount', S.header)])
    for (const l of report.scheduleC) sum.push([t(`${l.line} · ${l.label}`), t(l.categories.join(', ')), { v: l.count }, $(l.cents)])
    sum.push([t('Uncategorized and personal rows are in Details but not on a Schedule C line.', S.muted)])
  }

  const det: Cell[][] = [report.columns.map((c) => t(c.label, S.header))]
  for (const r of report.rows) {
    det.push(report.columns.map((c) => {
      if (c.id === 'amount') return $(r.amount_cents)
      if (c.id === 'txn_date' || c.id === 'posted_date') return { v: c.id === 'txn_date' ? r.txn_date : r.posted_date, date: true }
      if (c.id === 'source_page') return { v: r.source_page }
      return t(cellText(c.id, r, n))
    }))
  }
  const width = (id: string) => (id === 'description' || id === 'notes' || id === 'statement' ? 40 : id === 'merchant' || id === 'category' || id === 'account' || id === 'folder' ? 24 : id === 'amount' ? 14 : 13)
  const sheets: Sheet[] = [
    { name: 'Summary', rows: sum, widths: [48, 14, 16, 16, 16] },
    { name: 'Details', rows: det, widths: report.columns.map((c) => width(c.id)), freezeRow: 1, autoFilter: true },
  ]
  if (report.statements) {
    const st: Cell[][] = [[t('Statement', S.header), t('Account', S.header), t('Period start', S.header), t('Period end', S.header), t('Transactions', S.header), t('Net', S.header)]]
    for (const s of report.statements) st.push([t(s.name), t(s.account), { v: s.periodStart, date: true }, { v: s.periodEnd, date: true }, { v: s.count }, $(s.netCents)])
    sheets.push({ name: 'Statements', rows: st, widths: [40, 28, 13, 13, 13, 16], freezeRow: 1 })
  }
  return sheets
}

export function toXLSX(report: BuiltReport, lookups: Lookups): Uint8Array {
  const sheets = buildSheets(report, lookups)
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`),
    '_rels/.rels': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    'xl/workbook.xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets>${sheets.some((s) => s.autoFilter) ? `<definedNames>${sheets.map((s, i) => (s.autoFilter && s.freezeRow ? `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">'${esc(s.name)}'!$A$${s.freezeRow}:$${col(Math.max(1, s.rows[0]?.length ?? 1) - 1)}$${Math.max(s.rows.length, s.freezeRow)}</definedName>` : '')).join('')}</definedNames>` : ''}</workbook>`),
    'xl/_rels/workbook.xml.rels': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`),
    'xl/styles.xml': strToU8(STYLES),
  }
  sheets.forEach((s, i) => { files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(sheetXml(s)) })
  return zipSync(files, { level: 6 })
}
