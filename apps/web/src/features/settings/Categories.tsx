import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Archive, Pencil, Plus, RotateCcw } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { readableError } from '@/lib/errors'
import { KIND_LABEL, type Category, type CategoryKind } from '@/lib/types'
import { useHousehold, useRole } from '@/app/household'
import { Section } from '@/app/Layout'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field } from '@/features/auth/AuthLayout'

const KINDS: CategoryKind[] = ['expense', 'personal', 'income', 'transfer']

/** Every category the household can use, archived household ones included (for this page only). */
export function useAllCategories(hh: string) {
  return useQuery({
    queryKey: ['categories-all', hh],
    queryFn: async () => {
      const r = await supabase.from('categories').select('*').or(`household_id.is.null,household_id.eq.${hh}`).order('sort').order('name')
      if (r.error) throw r.error
      return r.data as Category[]
    },
  })
}

function useSaveCategory(hh: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (c: { id?: string; name: string; kind: CategoryKind; line: string; archived?: boolean }) => {
      const r = c.id
        ? await supabase.rpc('update_category', { p_id: c.id, p_name: c.name, p_kind: c.kind, p_schedule_c_line: c.line || null, p_archived: c.archived ?? false })
        : await supabase.rpc('create_category', { p_household: hh, p_name: c.name, p_kind: c.kind, p_schedule_c_line: c.line || null })
      if (r.error) throw r.error
      return (r.data as string | null) ?? c.id ?? null
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['categories', hh] })
      void qc.invalidateQueries({ queryKey: ['categories-all', hh] })
    },
  })
}

export function CategoryDialog({ open, onOpenChange, initial, onSaved }: {
  open: boolean; onOpenChange: (o: boolean) => void
  initial?: Category | null; onSaved?: (id: string) => void
}) {
  const { current } = useHousehold()
  const hh = current!.household_id
  const save = useSaveCategory(hh)
  const [name, setName] = useState('')
  const [kind, setKind] = useState<CategoryKind>('expense')
  const [line, setLine] = useState('')
  useEffect(() => {
    if (!open) return
    setName(initial?.name ?? ''); setKind(initial?.kind ?? 'expense'); setLine(initial?.schedule_c_line ?? '')
  }, [open, initial])
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{initial ? 'Change category' : 'New category'}</DialogTitle>
          <DialogDescription>Everyone in the household can use it. Reports group by it.</DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={async (e) => {
          e.preventDefault()
          try {
            const id = await save.mutateAsync({ id: initial?.id, name: name.trim(), kind, line: kind === 'expense' ? line.trim() : '', archived: initial?.archived })
            toast.success(initial ? 'Category saved' : `Added “${name.trim()}”`)
            if (id) onSaved?.(id)
            onOpenChange(false)
          } catch (err) { toast.error(readableError(err)) }
        }}>
          <Field label="Name" htmlFor="cat-name"><Input id="cat-name" autoFocus required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Truck repairs" /></Field>
          <Field label="Type" htmlFor="cat-kind">
            <Select value={kind} onValueChange={(v) => setKind(v as CategoryKind)}>
              <SelectTrigger id="cat-kind"><SelectValue /></SelectTrigger>
              <SelectContent>{KINDS.map((k) => <SelectItem key={k} value={k}>{KIND_LABEL[k]}</SelectItem>)}</SelectContent>
            </Select>
          </Field>
          {kind === 'expense' && (
            <Field label="Schedule C line (optional)" htmlFor="cat-line" hint="For example 9 for car and truck expenses, or 27a for other expenses. Leave empty if unsure.">
              <Input id="cat-line" maxLength={6} value={line} onChange={(e) => setLine(e.target.value)} placeholder="e.g. 27a" />
            </Field>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" loading={save.isPending}>{initial ? 'Save' : 'Add category'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function CategoriesSection() {
  const { current } = useHousehold()
  const { canManage } = useRole()
  const hh = current!.household_id
  const all = useAllCategories(hh)
  const save = useSaveCategory(hh)
  const [dialog, setDialog] = useState<{ initial: Category | null } | null>(null)
  const groups = useMemo(() => KINDS.map((k) => [k, (all.data ?? []).filter((c) => c.kind === k)] as const), [all.data])
  const archive = async (c: Category, archived: boolean) => {
    try { await save.mutateAsync({ id: c.id, name: c.name, kind: c.kind, line: c.schedule_c_line ?? '', archived }); toast.success(archived ? `Archived “${c.name}”` : `Restored “${c.name}”`) }
    catch (err) { toast.error(readableError(err)) }
  }
  return (
    <Section title="Categories" description={canManage
      ? 'Built-in categories follow the Schedule C lines. Add your own for anything else; archiving hides one from pickers but keeps it on past rows.'
      : 'The categories this household uses. Owners and admins can add more.'}>
      {canManage && <Button size="sm" className="mb-4" onClick={() => setDialog({ initial: null })}><Plus /> New category</Button>}
      {all.isLoading ? <Skeleton className="h-64" /> : (
        <div className="grid gap-6">
          {groups.map(([k, cats]) => (
            <div key={k}>
              <h3 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">{KIND_LABEL[k]}</h3>
              <ul className="divide-y rounded-lg border">
                {cats.map((c) => (
                  <li key={c.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                    <span className={c.archived ? 'text-muted-foreground line-through' : ''}>{c.name}</span>
                    {c.schedule_c_line && <span className="text-xs text-muted-foreground">Line {c.schedule_c_line}</span>}
                    {c.household_id ? <Badge variant="secondary">Yours</Badge> : null}
                    {c.archived && <Badge variant="outline">Archived</Badge>}
                    {canManage && c.household_id && (
                      <span className="ml-auto flex gap-1">
                        <Button size="sm" variant="ghost" aria-label={`Change ${c.name}`} onClick={() => setDialog({ initial: c })}><Pencil /></Button>
                        {c.archived
                          ? <Button size="sm" variant="ghost" onClick={() => void archive(c, false)}><RotateCcw /> Restore</Button>
                          : <Button size="sm" variant="ghost" aria-label={`Archive ${c.name}`} onClick={() => void archive(c, true)}><Archive /></Button>}
                      </span>
                    )}
                  </li>
                ))}
                {!cats.length && <li className="px-3 py-2 text-sm text-muted-foreground">None</li>}
              </ul>
            </div>
          ))}
        </div>
      )}
      <CategoryDialog open={Boolean(dialog)} onOpenChange={(o) => !o && setDialog(null)} initial={dialog?.initial ?? null} />
    </Section>
  )
}
