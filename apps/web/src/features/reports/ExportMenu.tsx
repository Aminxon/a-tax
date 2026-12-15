import { useState } from 'react'
import { Download, FileSpreadsheet, FileText, Table } from 'lucide-react'
import { toast } from 'sonner'
import { fileBase, type BuiltReport, type Lookups } from '@a-tax/reports'
import { download } from '@/lib/reports'
import { readableError } from '@/lib/errors'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'

export type ExportFormat = 'csv' | 'xlsx' | 'pdf'

/** Builds the file in the browser (no upload, no server), then saves it. */
export function ExportMenu({ report, lookups, disabled, onExported }: { report: BuiltReport | null; lookups: Lookups; disabled?: boolean; onExported?: (f: ExportFormat) => void }) {
  const [busy, setBusy] = useState<ExportFormat | null>(null)
  const run = async (f: ExportFormat) => {
    if (!report) return
    setBusy(f)
    try {
      const base = fileBase(report)
      if (f === 'csv') {
        const { toCSV } = await import('@a-tax/reports/csv')
        download(toCSV(report, lookups), `${base}.csv`, 'text/csv;charset=utf-8')
      } else if (f === 'xlsx') {
        const { toXLSX } = await import('@a-tax/reports/xlsx')
        download(toXLSX(report, lookups), `${base}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      } else {
        const { toPDF } = await import('@a-tax/reports/pdf')
        download(toPDF(report, lookups), `${base}.pdf`, 'application/pdf')
      }
      onExported?.(f)
    } catch (e) {
      toast.error(`Couldn’t export: ${readableError(e)}`)
    } finally { setBusy(null) }
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" disabled={disabled || !report} loading={busy !== null}><Download /> Export</Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => run('xlsx')}><FileSpreadsheet /> Excel (summary and details)</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => run('pdf')}><FileText /> PDF</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => run('csv')}><Table /> CSV (every transaction)</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
