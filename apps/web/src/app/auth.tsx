import { createContext, useContext, useEffect, useState, useCallback } from 'react'
import type { Session } from '@supabase/supabase-js'
import { supabase } from '@/lib/supabase'

type Aal = { current: 'aal1' | 'aal2' | null; next: 'aal1' | 'aal2' | null }
interface AuthState {
  session: Session | null
  loading: boolean
  aal: Aal
  hasVerifiedTotp: boolean
  refreshAal: () => Promise<void>
  signOut: () => Promise<void>
}

const AuthContext = createContext<AuthState | null>(null)

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [loading, setLoading] = useState(true)
  const [aal, setAal] = useState<Aal>({ current: null, next: null })
  const [hasVerifiedTotp, setHasVerifiedTotp] = useState(false)

  const refreshAal = useCallback(async () => {
    const { data } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel()
    setAal({ current: (data?.currentLevel as Aal['current']) ?? null, next: (data?.nextLevel as Aal['next']) ?? null })
    const factors = await supabase.auth.mfa.listFactors()
    setHasVerifiedTotp(Boolean(factors.data?.totp?.some((f) => f.status === 'verified')))
  }, [])

  useEffect(() => {
    let active = true
    supabase.auth.getSession().then(async ({ data }) => {
      if (!active) return
      setSession(data.session)
      if (data.session) await refreshAal()
      setLoading(false)
    })
    const { data: sub } = supabase.auth.onAuthStateChange((_event, s) => {
      setSession(s)
      // run outside the auth callback to avoid deadlocks inside supabase-js
      setTimeout(() => { if (s) void refreshAal() }, 0)
    })
    return () => { active = false; sub.subscription.unsubscribe() }
  }, [refreshAal])

  const signOut = useCallback(async () => {
    await supabase.auth.signOut()
    localStorage.removeItem('atax-household')
  }, [])

  return <AuthContext.Provider value={{ session, loading, aal, hasVerifiedTotp, refreshAal, signOut }}>{children}</AuthContext.Provider>
}

export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider')
  return ctx
}
