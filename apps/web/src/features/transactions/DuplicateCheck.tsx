import { useMemo, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { CopyCheck, Download } from 'lucide-react'
import { toast } from 'sonner'
import { supabase } from '@/lib/supabase'
import { readableError } from '@/lib/errors'
import { money } from '@/lib/types'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Alert } from '@/components/ui/alert'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

export type SweepKind = 'confirmed' | 'cleared_needed' | 'new'
export interface SweepRow {
  kind: SweepKind; txn_id: string; twin_id: string | null; txn_date: string; amount_cents: number
  description: string; statement_name: string; twin_statement_name: string | null
}

const SECTION: Record<SweepKind, { title: string; help: string }> = {
  cleared_needed: { title: 'Marked as duplicates, but no copy exists any more', help: 'The other statement was deleted or the copy changed. These are now the only record, so the label should come off.' },
  new: { title: 'Possible duplicates not yet marked', help: 'Same account, day, amount and description on another statement. Check each one before you mark it.' },
  confirmed: { title: 'Duplicates confirmed', help: 'Still have a matching copy on another statement. They stay out of totals and reports.' },
}

/** Re-checks every row for duplicates, shows a report, and lets owners and admins fix the labels. */
export function DuplicateCheck({ hh }: { hh: string }) {
  const qc = useQueryClient()
  const [open, setOpen] = useState(false)
  const [rows, setRows] = useState<SweepRow[] | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [ranAt, setRanAt] = useState<Date | null>(null)

  const sweep = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.rpc('duplicate_sweep', { p_household: hh })
      if (error) throw error
      return (data ?? []) as SweepRow[]
    },
    onSuccess: (r) => {
      setRows(r); setRanAt(new Date())
      // the ones that need a fix start ticked
      setPicked(new Set(r.filter((x) => x.kind === 'cleared_needed').map((x) => x.txn_id)))
      void qc.invalidateQueries({ queryKey: ['activity', hh] })
    },
    onError: (e) => toast.error(readableError(e)),
  })
  const refresh = () => Promise.all(['grid-rows', 'grid-size', 'transactions', 'statements'].map((k) => qc.invalidateQueries({ queryKey: [k] })))
  const clear = useMutation({
    mutationFn: async (ids: string[]) => { const { data, error } = await supabase.rpc('clear_duplicate_marks', { p_household: hh, p_ids: ids }); if (error) throw error; return data as number },
    onSuccess: async (n) => { toast.success(`Removed the duplicate label from ${n} row${n === 1 ? '' : 's'}`); await refresh(); sweep.mutate() },
    onError: (e) => toast.error(readableError(e)),
  })
  const mark = useMutation({
    mutationFn: async (ids: string[]) => { const { data, error } = await supabase.rpc('mark_duplicates', { p_household: hh, p_ids: ids }); if (error) throw error; return data as number },
    onSuccess: async (n) => { toast.success(`Marked ${n} row${n === 1 ? '' : 's'} as duplicates`); await refresh(); sweep.mutate() },
    onError: (e) => toast.error(readableError(e)),
  })

  const by = useMemo(() => {
    const m: Record<SweepKind, SweepRow[]> = { cleared_needed: [], new: [], confirmed: [] }
    for (const r of rows ?? []) m[r.kind].push(r)
    return m
  }, [rows])
  const pickedOf = (k: SweepKind) => by[k].filter((r) => picked.has(r.txn_id)).map((r) => r.txn_id)
  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const toggleAll = (k: SweepKind, on: boolean) => setPicked((p) => { const n = new Set(p); for (const r of by[k]) { if (on) n.add(r.txn_id); else n.delete(r.txn_id) } return n })

  const downloadCsv = () => {
    const esc = (v: string) => `"${v.replace(/"/g, '""')}"`
    const label: Record<SweepKind, string> = { confirmed: 'Duplicate (confirmed)', cleared_needed: 'No longer a duplicate', new: 'Possible duplicate' }
    const lines = ['Result,Date,Amount,Description,Statement,Matching statement',
      ...(rows ?? []).map((r) => [label[r.kind], r.txn_date, (r.amount_cents / 100).toFixed(2), esc(r.description), esc(r.statement_name), esc(r.twin_statement_name ?? '')].join(','))]
    const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv' }))
    const a = document.createElement('a'); a.href = url; a.download = `duplicate-check-${new Date().toISOString().slice(0, 10)}.csv`; a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return (
    <>
      <Button variant="outline" size="sm" onClick={() => { setOpen(true); sweep.mutate() }}><CopyCheck /> Check duplicates</Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>Duplicate check</DialogTitle>
            <DialogDescription>Looks at every transaction again for the same account, day, amount and description on two different statements (for example, a statement uploaded twice in different files).</DialogDescription>
          </DialogHeader>
          {sweep.isPending && !rows ? <p className="py-6 text-center text-sm text-muted-foreground">Checking every transaction…</p>
            : sweep.error && !rows ? <Alert variant="error" title="The check didn’t run">{readableError(sweep.error)}</Alert>
            : rows && (
              <div className="grid gap-4">
                <div className="grid grid-cols-3 gap-2 text-center" aria-label="Summary">
                  {(['confirmed', 'cleared_needed', 'new'] as const).map((k) => (
                    <div key={k} className="rounded-md border p-3">
                      <div className={cn('text-2xl font-semibold tabular-nums', k !== 'confirmed' && by[k].length > 0 && 'text-amber-600')}>{by[k].length}</div>
                      <div className="text-xs text-muted-foreground">{k === 'confirmed' ? 'Confirmed duplicates' : k === 'cleared_needed' ? 'No longer duplicates' : 'Possible new duplicates'}</div>
                    </div>
                  ))}
                </div>
                {rows.length === 0 && <Alert variant="success" title="No duplicates found">Nothing is marked as a duplicate and no repeated rows were found.</Alert>}
                {by.cleared_needed.length === 0 && by.new.length === 0 && rows.length > 0 && <Alert variant="success" title="Everything checks out">Every row marked as a duplicate still has its matching copy, and no new repeats were found.</Alert>}
                {(['cleared_needed', 'new', 'confirmed'] as const).filter((k) => by[k].length > 0).map((k) => (
                  <section key={k} className="grid gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-medium">{SECTION[k].title} ({by[k].length})</h3>
                      <div className="ml-auto flex gap-2">
                        <Button size="sm" variant="ghost" onClick={() => toggleAll(k, pickedOf(k).length < by[k].length)}>{pickedOf(k).length < by[k].length ? 'Select all' : 'Select none'}</Button>
                        {k === 'new'
                          ? <Button size="sm" disabled={!pickedOf(k).length} loading={mark.isPending} onClick={() => mark.mutate(pickedOf(k))}>Mark {pickedOf(k).length || ''} as duplicates</Button>
                          : <Button size="sm" variant={k === 'cleared_needed' ? 'default' : 'outline'} disabled={!pickedOf(k).length} loading={clear.isPending} onClick={() => clear.mutate(pickedOf(k))}>Remove label from {pickedOf(k).length || ''}</Button>}
                      </div>
                    </div>
                    <p className="text-xs text-muted-foreground">{SECTION[k].help}</p>
                    <ul className="max-h-64 divide-y overflow-y-auto rounded-md border text-sm">
                      {by[k].map((r) => (
                        <li key={r.txn_id}>
                          <label className="flex cursor-pointer items-start gap-3 px-3 py-2 hover:bg-accent">
                            <input type="checkbox" className="mt-1" checked={picked.has(r.txn_id)} onChange={() => toggle(r.txn_id)} aria-label={`Select ${r.description}`} />
                            <span className="w-24 shrink-0 tabular-nums text-muted-foreground">{r.txn_date}</span>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate">{r.description}</span>
                              <span className="block truncate text-xs text-muted-foreground">{r.statement_name}{r.twin_statement_name ? ` · matches ${r.twin_statement_name}` : ''}</span>
                            </span>
                            <span className={cn('shrink-0 tabular-nums', r.amount_cents > 0 && 'text-emerald-600')}>{money(r.amount_cents, { sign: true })}</span>
                          </label>
                        </li>
                      ))}
                    </ul>
                  </section>
                ))}
              </div>
            )}
          <DialogFooter className="items-center gap-2 sm:justify-between">
            <span className="text-xs text-muted-foreground">{ranAt && `Checked at ${ranAt.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}. Saved to Activity.`}</span>
            <div className="flex gap-2">
              {rows && rows.length > 0 && <Button variant="outline" onClick={downloadCsv}><Download /> Download report</Button>}
              <Button variant="outline" loading={sweep.isPending} onClick={() => sweep.mutate()}>Check again</Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
