import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import type { User } from 'firebase/auth'
import { doc, onSnapshot } from 'firebase/firestore'
import { db } from '../firebase'
import { readActiveStoreId } from '../utils/activeStoreStorage'

export function pendingSidebarStore(uid: string, member: Record<string, unknown> | undefined) {
  if (member?.uid !== uid || member.role !== 'owner' || member.storeId !== uid
    || member.onboardingFlow !== 'sidebar-pages' || member.onboardingStatus !== 'pending') return null
  return uid
}

export function useSidebarOnboarding(uid: string | null) {
  const [state, setState] = useState<{ uid: string; storeId: string | null } | null>(null)
  useEffect(() => {
    if (!uid) { setState(null); return }
    let active = true
    const finish = (storeId: string | null) => { if (active) setState({ uid, storeId }) }
    const unsubscribe = onSnapshot(doc(db, 'teamMembers', uid),
      snapshot => finish(pendingSidebarStore(uid, snapshot.data())),
      () => finish(null),
    )
    return () => { active = false; unsubscribe() }
  }, [uid])
  return { loading: Boolean(uid && state?.uid !== uid), storeId: uid && state?.uid === uid ? state.storeId : null }
}

export function useOnboardingRedirect(user: User | null, enabled = true) {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  // Do not interrupt an explicit deep link, a public route, or recovery/billing.
  const isHomeEntry = pathname === '/' || pathname === '/dashboard'
  const selection = readActiveStoreId(user?.uid)
  const active = enabled && isHomeEntry && (!selection || selection === user?.uid)
  const { loading, storeId } = useSidebarOnboarding(active ? user?.uid ?? null : null)
  useEffect(() => {
    if (storeId && active) navigate('/onboarding', { replace: true })
  }, [active, navigate, storeId])
  return loading ? 'checking' : storeId ? 'redirecting' : 'idle'
}
