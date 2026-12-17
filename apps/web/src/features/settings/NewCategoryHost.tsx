import { useEffect, useRef, useState } from 'react'
import { useRole } from '@/app/household'
import { registerNewCategory } from '@/lib/newCategory'
import { CategoryDialog } from './Categories'

/** Lets any category picker open the "New category" dialog. */
export function NewCategoryHost() {
  const { canManage } = useRole()
  const [open, setOpen] = useState(false)
  const resolver = useRef<((id: string | null) => void) | null>(null)
  useEffect(() => {
    registerNewCategory(() => new Promise((resolve) => { resolver.current = resolve; setOpen(true) }), canManage)
    return () => registerNewCategory(null, false)
  }, [canManage])
  const finish = (id: string | null) => { resolver.current?.(id); resolver.current = null }
  return <CategoryDialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) finish(null) }} onSaved={(id) => finish(id)} />
}
