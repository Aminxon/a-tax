import { AlertCircle, CheckCircle2, Info } from 'lucide-react'
import { cn } from '@/lib/utils'

export function Alert({ variant = 'info', title, children, className }: { variant?: 'info' | 'error' | 'success'; title?: string; children?: React.ReactNode; className?: string }) {
  const Icon = variant === 'error' ? AlertCircle : variant === 'success' ? CheckCircle2 : Info
  return (
    <div role={variant === 'error' ? 'alert' : 'status'} className={cn('flex gap-3 rounded-lg border px-4 py-3 text-sm',
      variant === 'error' && 'border-destructive/30 bg-destructive/5 text-destructive',
      variant === 'success' && 'border-success/30 bg-success/5', className)}>
      <Icon className="mt-0.5 size-4 shrink-0" />
      <div className="grid gap-1">{title && <p className="font-medium">{title}</p>}{children && <div className={cn(variant !== 'error' && 'text-muted-foreground')}>{children}</div>}</div>
    </div>
  )
}
