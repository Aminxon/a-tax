import { Component, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'

/** One page failing shows a message on that page only; the menu and other pages keep working. */
export class PageErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }
  static getDerivedStateFromError(error: Error) { return { error } }
  componentDidCatch(error: Error) { console.error(error) }
  render() {
    if (!this.state.error) return this.props.children
    return (
      <div className="mx-auto max-w-md py-24 text-center">
        <h2 className="text-lg font-semibold">This page hit a problem</h2>
        <p className="mt-1 text-sm text-muted-foreground">Your data is safe. Reload to try again.</p>
        <Button className="mt-4" onClick={() => location.reload()}>Reload</Button>
      </div>
    )
  }
}
