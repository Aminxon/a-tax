import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { useMemberships } from '@/lib/queries'
import type { Membership } from '@/lib/types'

interface HouseholdState {
  memberships: Membership[]
  current: Membership | null
  setCurrent: (householdId: string) => void
  loading: boolean
}
const HouseholdContext = createContext<HouseholdState | null>(null)

export function HouseholdProvider({ children }: { children: React.ReactNode }) {
  const { data, isLoading } = useMemberships()
  const [currentId, setCurrentId] = useState<string | null>(() => localStorage.getItem('atax-household'))
  const memberships = useMemo(() => data ?? [], [data])
  const current = memberships.find((m) => m.household_id === currentId) ?? memberships[0] ?? null
  useEffect(() => { if (current) localStorage.setItem('atax-household', current.household_id) }, [current])
  return (
    <HouseholdContext.Provider value={{ memberships, current, setCurrent: setCurrentId, loading: isLoading }}>
      {children}
    </HouseholdContext.Provider>
  )
}

export function useHousehold() {
  const ctx = useContext(HouseholdContext)
  if (!ctx) throw new Error('useHousehold must be used inside HouseholdProvider')
  return ctx
}

export function useRole() {
  const { current } = useHousehold()
  const role = current?.role
  return {
    role,
    isOwner: role === 'owner',
    canManage: role === 'owner' || role === 'admin',
    canUpload: role === 'owner' || role === 'admin' || role === 'member',
  }
}
