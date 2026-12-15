import { useCallback, useEffect, useMemo, useState } from 'react'
import { useMemberships } from './useMemberships'
import { useAuthUser } from './useAuthUser'
import {
  ACTIVE_STORE_UPDATED_EVENT,
  persistActiveStoreIdForUser,
  readActiveStoreId,
} from '../utils/activeStoreStorage'

interface ActiveStoreState {
  storeId: string | null
  isLoading: boolean
  error: string | null
  setActiveStoreId: (storeId: string | null) => void
}

const STORE_ERROR_MESSAGE = 'We could not load your workspace access. Some features may be limited.'

export function useActiveStore(): ActiveStoreState {
  const user = useAuthUser()
  const [selectedStoreId, setSelectedStoreId] = useState<string | null>(() => readActiveStoreId(user?.uid))
  const { memberships, loading, error, linkedLoadFailed } = useMemberships(selectedStoreId)

  const membershipStoreIds = useMemo(
    () => memberships.map(m => m.storeId).filter((storeId): storeId is string => Boolean(storeId)),
    [memberships],
  )
  const fallbackStoreId = membershipStoreIds[0] ?? null
  // Do not silently switch a selected linked workspace when discovery failed.
  const unresolvedSelection = Boolean(linkedLoadFailed && selectedStoreId && !membershipStoreIds.includes(selectedStoreId))
  const activeStoreId = unresolvedSelection ? null : selectedStoreId ?? fallbackStoreId
  const hasError = error != null || unresolvedSelection

  useEffect(() => {
    setSelectedStoreId(readActiveStoreId(user?.uid))
  }, [user?.uid])

  useEffect(() => {
    if (typeof window === 'undefined' || !user?.uid) {
      return
    }

    const syncFromStorage = () => {
      const persistedStoreId = readActiveStoreId(user.uid)
      setSelectedStoreId(previous => (previous === persistedStoreId ? previous : persistedStoreId))
    }

    const handleStorage = (event: StorageEvent) => {
      if (event.storageArea !== window.localStorage) {
        return
      }

      if (event.key && !event.key.endsWith(user.uid)) {
        return
      }

      syncFromStorage()
    }

    const handleActiveStoreUpdated = (event: Event) => {
      const detail = (event as CustomEvent<{ uid?: string; storeId?: string }>).detail
      if (detail?.uid !== user.uid) {
        return
      }

      syncFromStorage()
    }

    window.addEventListener('storage', handleStorage)
    window.addEventListener(ACTIVE_STORE_UPDATED_EVENT, handleActiveStoreUpdated)

    return () => {
      window.removeEventListener('storage', handleStorage)
      window.removeEventListener(ACTIVE_STORE_UPDATED_EVENT, handleActiveStoreUpdated)
    }
  }, [user?.uid])

  useEffect(() => {
    if (!user?.uid || loading || unresolvedSelection) return

    if (!selectedStoreId && fallbackStoreId) {
      setSelectedStoreId(fallbackStoreId)
      persistActiveStoreIdForUser(user.uid, fallbackStoreId)
      return
    }

    if (selectedStoreId && membershipStoreIds.length > 0 && !membershipStoreIds.includes(selectedStoreId)) {
      setSelectedStoreId(fallbackStoreId)
      persistActiveStoreIdForUser(user.uid, fallbackStoreId)
    }
  }, [fallbackStoreId, membershipStoreIds, selectedStoreId, user?.uid, loading, unresolvedSelection])

  const setActiveStoreId = useCallback(
    (storeId: string | null) => {
      if (!user?.uid) return
      const normalized = typeof storeId === 'string' ? storeId.trim() : ''
      if (!normalized || membershipStoreIds.length === 0 || !membershipStoreIds.includes(normalized)) {
        return
      }
      setSelectedStoreId(normalized)
      persistActiveStoreIdForUser(user.uid, normalized)
    },
    [membershipStoreIds, user?.uid],
  )

  return useMemo(
    () => ({
      storeId: activeStoreId,
      isLoading: loading,
      error: hasError ? STORE_ERROR_MESSAGE : null,
      setActiveStoreId,
    }),
    [activeStoreId, hasError, loading, setActiveStoreId],
  )
}
