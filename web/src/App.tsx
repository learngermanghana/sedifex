// web/src/App.tsx
import React, { useEffect, useMemo, useState } from 'react'
import type { User } from 'firebase/auth'
import { onAuthStateChanged } from 'firebase/auth'
import { Link, matchPath, Outlet, useLocation } from 'react-router-dom'
import './App.css'
import './pwa'
import { auth } from './firebase'
import { configureAuthPersistence } from './controllers/sessionController'
import { bootstrapStoreContext } from './controllers/accessController'
import { AuthUserContext } from './hooks/useAuthUser'
import AuthPage from './pages/AuthPage'
import QuickPayLanding from './pages/QuickPayLanding'
import { useOnboardingRedirect } from './hooks/useOnboardingRedirect'
import { useSessionHeartbeat } from './hooks/useSessionHeartbeat'
import { useQueueMessageToasts } from './hooks/useQueueMessageToasts'
import { PwaProvider } from './context/PwaContext'
import { CanonicalLink } from './components/CanonicalLink'
import EventPdfExportDock from './components/EventPdfExportDock'

export default function App() {
  const [user, setUser] = useState<User | null>(null)
  const [isAuthReady, setIsAuthReady] = useState(false)
  const [storeAccessStatus, setStoreAccessStatus] = useState<
    'idle' | 'pending' | 'ready' | 'failed'
  >('idle')
  const [storeAccessError, setStoreAccessError] = useState<string | null>(null)
  const location = useLocation()

  const isQuickPayHost =
    typeof window !== 'undefined' && window.location.hostname === 'pay.sedifex.com'

  const isPwaApp = useMemo(() => {
    const urlParams = new URLSearchParams(window.location.search)
    return urlParams.get('source') === 'pwa'
  }, [])

  const publicPaths = [
    '/reset-password',
    '/verify-email',
    '/billing/verify',
    '/inventory-management-software',
    '/inventory-system-ghana',
    '/inventory-management-software-ghana',
    '/event-management-software',
    '/wedding-planning-software',
    '/pricing',
    '/booking-management-software',
    '/appointment-scheduling-software',
    '/small-business-management-software',
    '/website-integration',
    '/retail-management-software',
    '/online-payment-links',
    '/salon-management-software',
    '/docs',
    '/how-to-use-sedifex',
    '/legal/privacy',
    '/legal/cookies',
    '/legal/refund',
    '/legal/terms',
    '/privacy',
    '/terms',
    '/cookies',
    '/refund',
    '/return-policy',
  ]

  const isPublicRoute =
    (isQuickPayHost && location.pathname === '/') ||
    publicPaths.some(path => location.pathname.startsWith(path))
  const isAccountRoute = location.pathname.startsWith('/account')
  const isEventPlanningListRoute = Boolean(matchPath({ path: '/event-planning/classic', end: true }, location.pathname))

  useEffect(() => {
    configureAuthPersistence(auth).catch(error => {
      console.warn('[auth] Unable to configure persistence', error)
    })

    let activeUid: string | null = null
    let generation = 0
    let storeReady = false
    const bootstrap = async (uid: string) => {
      const request = ++generation
      storeReady = false
      setStoreAccessError(null)
      setStoreAccessStatus('pending')
      try {
        await bootstrapStoreContext()
        if (request !== generation || activeUid !== uid) return
        storeReady = true
        setStoreAccessStatus('ready')
      } catch (error) {
        if (request !== generation || activeUid !== uid) return
        console.error('Store access resolution failed:', error)
        setStoreAccessStatus('failed')
        const message =
          error instanceof Error && error.message
            ? error.message
            : 'Your Sedifex workspace is unavailable.'
        setStoreAccessError(message)
        if (!message.includes('trial or subscription has expired')) {
          localStorage.removeItem('storeId')
          localStorage.removeItem('workspaceSlug')
        }
      }
    }
    const onWorkspaceInitialized = (event: Event) => {
      const uid = (event as CustomEvent<{ uid: string }>).detail?.uid
      // Auth may fire before signup has created the store. Recheck the real
      // server after initialization instead of treating the event as access.
      if (uid && uid === activeUid && !storeReady) void bootstrap(uid)
    }
    window.addEventListener('sedifex:workspace-initialized', onWorkspaceInitialized)
    const unsubscribe = onAuthStateChanged(auth, nextUser => {
      activeUid = nextUser?.uid ?? null
      setUser(nextUser)
      setIsAuthReady(true)
      if (!nextUser) {
        generation += 1
        storeReady = false
        setStoreAccessStatus(previous => (previous === 'failed' ? 'failed' : 'idle'))
        return
      }
      void bootstrap(nextUser.uid)
    })
    return () => {
      generation += 1
      window.removeEventListener('sedifex:workspace-initialized', onWorkspaceInitialized)
      unsubscribe()
    }
  }, [])

  useSessionHeartbeat(user)
  const onboardingRedirect = useOnboardingRedirect(user, storeAccessStatus === 'ready' && !isPublicRoute)
  useQueueMessageToasts()

  const appStyle: React.CSSProperties = { minHeight: '100dvh' }

  let content: React.ReactNode

  if (isQuickPayHost && location.pathname === '/') {
    content = <QuickPayLanding />
  } else if (!isAuthReady && !isPublicRoute) {
    content = (
      <main className="app" style={appStyle}>
        <div className="app__card">
          <p className="form__hint">Checking your session…</p>
        </div>
      </main>
    )
  } else if (storeAccessStatus === 'pending' && user && !isPublicRoute) {
    content = (
      <main className="app" style={appStyle}>
        <div className="app__card">
          <p className="form__hint">Preparing your workspace…</p>
        </div>
      </main>
    )
  } else if (storeAccessStatus === 'failed' && !isPublicRoute && !isAccountRoute) {
    const normalizedStoreAccessError = storeAccessError?.toLowerCase() ?? ''
    const hasBillingRelatedError =
      normalizedStoreAccessError.includes('bill') ||
      normalizedStoreAccessError.includes('payment') ||
      normalizedStoreAccessError.includes('subscription') ||
      normalizedStoreAccessError.includes('plan')

    content = (
      <main className="app" style={appStyle}>
        <div className="app__card">
          <h1 className="app__heading">Workspace access blocked</h1>
          <p className="form__hint">
            {storeAccessError ??
              'Your Sedifex workspace is unavailable. Please upgrade your plan or contact support to restore access.'}
          </p>
          {hasBillingRelatedError ? (
            <p className="form__hint">
              Billing issues can block workspace access. Update your subscription to restore it.
            </p>
          ) : (
            <p className="form__hint">
              This looks like an internal workspace setup issue. Please contact support to restore access.
            </p>
          )}
          <div className="flex gap-3 mt-4">
            <Link className="button button--primary" to="/account?tab=billing">
              Go to billing
            </Link>

          </div>
        </div>
      </main>
    )
  } else if (onboardingRedirect !== 'idle') {
    content = <main className="app" style={appStyle}><div className="app__card"><p role="status">Preparing your workspace…</p></div></main>
  } else if (!user && !isPublicRoute) {
    content = <AuthPage />
  } else {
    content = (
      <AuthUserContext.Provider value={user}>
        <Outlet />
        {isEventPlanningListRoute ? <EventPdfExportDock /> : null}
      </AuthUserContext.Provider>
    )
  }

  return (
    <PwaProvider isPwaApp={isPwaApp}>
      <CanonicalLink />
      {content}
    </PwaProvider>
  )
}
