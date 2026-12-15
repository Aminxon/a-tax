import { cellText, names } from './build'
import type { BuiltReport, Lookups } from './types'

/** Spreadsheet apps run cells that start with these as formulas; text cells get a leading quote. */
const risky = /^[=+\-@\t\r]/

function cell(v: string, isNumber: boolean): string {
  let s = v
  if (!isNumber && risky.test(s)) s = `'${s}`
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/** Every transaction in the report, one per line, with the report's columns. UTF-8 with a BOM so Excel reads names correctly. */
export function toCSV(report: BuiltReport, lookups: Lookups): string {
  const n = names(lookups)
  const lines = [report.columns.map((c) => cell(c.label, false)).join(',')]
  for (const r of report.rows) {
    lines.push(report.columns.map((c) => cell(cellText(c.id, r, n), c.id === 'amount' || c.id === 'source_page')).join(','))
  }
  return '﻿' + lines.join('\r\n') + '\r\n'
}
