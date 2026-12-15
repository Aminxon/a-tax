import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Toaster } from 'sonner'
import '@fontsource-variable/inter'
import './index.css'
import { supabaseConfigured } from '@/lib/supabase'
import { AuthProvider } from '@/app/auth'
import { ThemeProvider, useTheme } from '@/app/theme'
import { Router } from '@/app/Router'
import { Alert } from '@/components/ui/alert'

// After a new release the old screen files are gone. If one fails to load, reload once to get the new ones.
window.addEventListener('vite:preloadError', (event) => {
  const last = Number(sessionStorage.getItem('atax-reloaded') ?? 0)
  if (Date.now() - last < 60_000) return // already tried; let the error show
  event.preventDefault()
  sessionStorage.setItem('atax-reloaded', String(Date.now()))
  location.reload()
})

const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 30_000, retry: (n, err) => n < 2 && !/permission|JWT/i.test(String((err as Error)?.message)) } },
})

function ThemedToaster() {
  const { theme } = useTheme()
  return <Toaster theme={theme} position="bottom-right" richColors closeButton />
}

function MissingConfig() {
  return (
    <div className="mx-auto flex min-h-svh max-w-md items-center p-6">
      <Alert variant="error" title="This site isn’t connected to its database yet">
        Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in Netlify’s environment variables, then redeploy. See DEPLOY.md.
      </Alert>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ThemeProvider>
      {supabaseConfigured ? (
        <QueryClientProvider client={queryClient}>
          <AuthProvider><Router /></AuthProvider>
        </QueryClientProvider>
      ) : <MissingConfig />}
      <ThemedToaster />
    </ThemeProvider>
  </StrictMode>,
)
