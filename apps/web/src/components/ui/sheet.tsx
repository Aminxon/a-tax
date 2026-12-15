import * as React from 'react'
import { Dialog as D } from 'radix-ui'
import { X } from 'lucide-react'
import { cn } from '@/lib/utils'
const Sheet = D.Root
function SheetContent({ className, children, title, ...props }: React.ComponentProps<typeof D.Content> & { title: string }) {
  return (
    <D.Portal>
      <D.Overlay className="fixed inset-0 z-50 bg-black/40" />
      <D.Content className={cn('fixed inset-y-0 right-0 z-50 flex h-full w-[min(26rem,100%)] flex-col border-l bg-background shadow-lg data-[state=open]:animate-in data-[state=open]:slide-in-from-right', className)} {...props}>
        <D.Title className="sr-only">{title}</D.Title>
        {children}
        <D.Close className="absolute top-3.5 right-3 rounded-sm opacity-70 hover:opacity-100" aria-label="Close"><X className="size-4" /></D.Close>
      </D.Content>
    </D.Portal>
  )
}
export { Sheet, SheetContent }
