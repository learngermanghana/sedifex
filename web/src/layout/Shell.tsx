import { triggerQueueProcessing } from '../utils/offlineQueue'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom'
import { signOut } from 'firebase/auth'
import { doc, getDoc } from 'firebase/firestore'
import { auth, db } from '../firebase'
import { useAuthUser } from '../hooks/useAuthUser'
import { useConnectivityStatus } from '../hooks/useConnectivityStatus'
import { useStoreBilling } from '../hooks/useStoreBilling'
import { useActiveStore } from '../hooks/useActiveStore'
import { useMemberships } from '../hooks/useMemberships'
import SupportTicketLauncher from '../components/SupportTicketLauncher'
import { NavRole, resolveNavItems } from '../config/navigation'
import './Shell.css'
import './Workspace.css'
import './ShellNavigationEnhancements.css'
import { usePwaContext } from '../context/PwaContext'
import { useStorePreferences } from '../hooks/useStorePreferences'

function navLinkClass(isActive: boolean, isSubItem: boolean) {
  return `shell__nav-link${isSubItem ? ' shell__nav-link--sub' : ''}${isActive ? ' is-active' : ''}`
}

type BannerVariant = 'offline' | 'degraded' | 'pending' | 'processing' | 'error'

const BADGE_LABELS: Record<BannerVariant, string> = {
  offline: 'Offline',
  degraded: 'Connection issues',
  pending: 'Sync pending',
  processing: 'Syncing…',
  error: 'Sync error',
}

type BannerState =
  | { variant: BannerVariant; message: string; pulse?: boolean }
  | null

type BillingNotice = {
  tone: 'warning' | 'critical'
  title: string
  message: string
}

const CONTRACT_END_WARNING_DAYS = 14
const DISMISS_KEY_PREFIX = 'sedifex-billing-dismissed-'
const LAST_PATH_KEY_PREFIX = 'sedifex-last-path-'
const NAV_COLLAPSED_KEY_PREFIX = 'sedifex-nav-collapsed-'
const NAV_GROUPS_KEY_PREFIX = 'sedifex-nav-groups-'

type NavGroupId = 'daily' | 'money' | 'website' | 'manage'

const CREATE_ACTIONS = [
  { id: 'products', label: 'Item', target: '/products/new' },
  { id: 'customers', label: 'Customer', target: '/customers/manage?mode=add' },
  { id: 'bookings', label: 'Booking', target: '/bookings/new' },
  { id: 'invoices', label: 'Invoice', target: '/invoices' },
  { id: 'expenses', label: 'Expense', target: '/expenses?mode=add' },
  { id: 'sell', label: 'Sale', target: '/sell' },
] as const

const NAV_GROUPS: Array<{ id: NavGroupId; label: string; itemIds: string[] }> = [
  {
    id: 'daily',
    label: 'Daily work',
    itemIds: ['dashboard', 'products', 'inventory', 'sell', 'customers', 'students', 'bookings', 'events', 'upcoming-events', 'student-registration'],
  },
  {
    id: 'money',
    label: 'Payments',
    itemIds: ['reports', 'quick-pay', 'invoices', 'receipts', 'expenses', 'settlement', 'funds-ledger'],
  },
  {
    id: 'website',
    label: 'Website',
    itemIds: ['integrations', 'media-library', 'design-studio', 'blog', 'bulk-email', 'bulk-messaging', 'automations'],
  },
  {
    id: 'manage',
    label: 'Settings & management',
    itemIds: ['donor-management', 'volunteers', 'support-requests', 'account'],
  },
]

function formatRequestCount(count: number) {
  if (count <= 0) return 'queued request'
  return count === 1 ? 'queued request' : 'queued requests'
}

function buildBannerMessage(queueStatus: ReturnType<typeof useConnectivityStatus>['queue']) {
  const pendingCount = queueStatus.pending
  if (queueStatus.status === 'error') {
    const baseMessage =
      pendingCount > 0
        ? `We couldn’t sync ${pendingCount} ${formatRequestCount(
            pendingCount,
          )}. Your work is saved on this device; retry sync when ready.`
        : 'We hit a snag syncing recent work. Retry sync when ready.'

    if (queueStatus.lastError) {
      return `${baseMessage} (${queueStatus.lastError})`
    }

    return baseMessage
  }

  if (queueStatus.status === 'processing' && pendingCount > 0) {
    return `Syncing ${pendingCount} ${formatRequestCount(pendingCount)}…`
  }

  if (queueStatus.status === 'pending' && pendingCount > 0) {
    return `Waiting to sync ${pendingCount} ${formatRequestCount(
      pendingCount,
    )}. We’ll send them once the connection stabilizes.`
  }

  return null
}

export default function Shell({ children }: { children: React.ReactNode }) {
  const { storeId, setActiveStoreId } = useActiveStore()
  const { memberships, loading: membershipsLoading } = useMemberships()
  const user = useAuthUser()
  const { isPwaApp } = usePwaContext()
  const userEmail = user?.email ?? 'Account'
  const connectivity = useConnectivityStatus()
  const { billing } = useStoreBilling()
  const location = useLocation()
  const navigate = useNavigate()

  const { isOnline, isReachable, queue } = connectivity
  const { preferences } = useStorePreferences(storeId)

  const [dismissedOn, setDismissedOn] = useState<string | null>(null)
  const mobileMenuButton = useRef<HTMLButtonElement>(null)
  const [navSearchQuery, setNavSearchQuery] = useState('')
  const [resumePath, setResumePath] = useState<string | null>(null)
  const [dismissedResumePath, setDismissedResumePath] = useState<string | null>(null)
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false)
  const [isDesktopNavCollapsed, setIsDesktopNavCollapsed] = useState(false)
  const [collapsedNavGroups, setCollapsedNavGroups] = useState<NavGroupId[]>([])
  const [workspaceNames, setWorkspaceNames] = useState<Record<string, string>>({})
  const shouldSkipInitialPathPersist = useRef(true)

  const trialEndsAt = billing?.trialEndsAt?.toDate?.() ?? null
  const hasTrialEnded = Boolean(
    billing?.paymentStatus === 'trial' &&
      trialEndsAt &&
      trialEndsAt.getTime() <= Date.now(),
  )

  const activeMembership = useMemo(
    () =>
      storeId
        ? memberships.find(membership => membership.storeId === storeId) ?? null
        : null,
    [memberships, storeId],
  )

  const isStaff = activeMembership?.role === 'staff'
  const role: NavRole = isStaff ? 'staff' : 'owner'
  const navItems = useMemo(() => {
    if (hasTrialEnded) {
      return [
        {
          id: 'blog',
          type: 'module',
          target: '/blog',
          sortOrder: 10,
          label: 'Blog',
          rolesAllowed: [role],
        },
        {
          id: 'account',
          type: 'module',
          target: '/account',
          sortOrder: 20,
          label: 'Settings',
          end: true,
          rolesAllowed: [role],
        },
      ]
    }

    return resolveNavItems(role, preferences.navigation)
  }, [hasTrialEnded, role, preferences.navigation])

  const filteredNavItems = useMemo(() => {
    const normalizedQuery = navSearchQuery.trim().toLowerCase()
    if (!normalizedQuery) return navItems
    return navItems.filter(item => {
      const group = NAV_GROUPS.find(group => group.itemIds.includes(item.id))
      return `${item.label} ${group?.label || ''}`.toLowerCase().includes(normalizedQuery)
    })
  }, [navItems, navSearchQuery])

  const groupedNavItems = useMemo(() => {
    const assigned = new Set<string>()
    const groups = NAV_GROUPS.map(group => {
      const items = filteredNavItems.filter(item => group.itemIds.includes(item.id))
      items.forEach(item => assigned.add(item.id))
      return { ...group, items }
    }).filter(group => group.items.length > 0)

    const remaining = filteredNavItems.filter(item => !assigned.has(item.id))
    if (remaining.length > 0) {
      const manageGroup = groups.find(group => group.id === 'manage')
      if (manageGroup) {
        manageGroup.items.push(...remaining)
      } else {
        groups.push({ id: 'manage', label: 'Settings & management', itemIds: [], items: remaining } as (typeof groups)[number])
      }
    }
    return groups
  }, [filteredNavItems])

  const billingNotice = useMemo<BillingNotice | null>(() => {
    if (!billing) return null

    if (hasTrialEnded) {
      return {
        tone: 'critical',
        title: 'Trial ended',
        message:
          'Your Sedifex trial has ended. Update payment to continue using the app.',
      }
    }

    if (billing.paymentStatus === 'past_due') {
      return {
        tone: 'critical',
        title: 'Billing past due',
        message:
          'Your Sedifex billing is past due. Update your payment method to avoid workspace interruptions.',
      }
    }

    const contractEndDate = billing.contractEnd?.toDate?.()
    if (contractEndDate) {
      const today = new Date()
      const timeRemainingMs = contractEndDate.getTime() - today.getTime()
      const daysRemaining = Math.floor(timeRemainingMs / (1000 * 60 * 60 * 24))

      if (daysRemaining <= CONTRACT_END_WARNING_DAYS) {
        const formattedDate = contractEndDate.toLocaleDateString()
        return {
          tone: 'warning',
          title: 'Contract ending soon',
          message: `Your workspace contract ends on ${formattedDate}. Confirm billing to avoid service interruptions.`,
        }
      }
    }

    return null
  }, [billing, hasTrialEnded])

  useEffect(() => {
    if (!storeId) {
      setDismissedOn(null)
      return
    }

    const key = `${DISMISS_KEY_PREFIX}${storeId}`
    const stored = typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null
    setDismissedOn(stored)
  }, [storeId])

  useEffect(() => {
    const key = `${NAV_COLLAPSED_KEY_PREFIX}${user?.uid || 'guest'}`
    try {
      setIsDesktopNavCollapsed(localStorage.getItem(key) === 'true')
    } catch (error) {
      console.warn('[shell] Unable to load navigation collapsed preference', error)
    }
  }, [user?.uid])

  useEffect(() => {
    const key = `${NAV_COLLAPSED_KEY_PREFIX}${user?.uid || 'guest'}`
    try {
      localStorage.setItem(key, String(isDesktopNavCollapsed))
    } catch (error) {
      console.warn('[shell] Unable to persist navigation collapsed preference', error)
    }
  }, [isDesktopNavCollapsed, user?.uid])

  useEffect(() => {
    const key = `${NAV_GROUPS_KEY_PREFIX}${user?.uid || 'guest'}`
    try {
      const stored = JSON.parse(localStorage.getItem(key) || '[]')
      if (Array.isArray(stored)) {
        setCollapsedNavGroups(stored.filter((value): value is NavGroupId => ['daily', 'money', 'website', 'manage'].includes(value)))
      }
    } catch (error) {
      console.warn('[shell] Unable to load navigation group preference', error)
    }
  }, [user?.uid])

  useEffect(() => {
    const key = `${NAV_GROUPS_KEY_PREFIX}${user?.uid || 'guest'}`
    try {
      localStorage.setItem(key, JSON.stringify(collapsedNavGroups))
    } catch (error) {
      console.warn('[shell] Unable to persist navigation group preference', error)
    }
  }, [collapsedNavGroups, user?.uid])

  const todayStamp = useMemo(
    () => new Date().toISOString().slice(0, 10),
    [],
  )
  const isBillingNoticeDismissed = dismissedOn === todayStamp

  const showBillingNotice = Boolean(
    billingNotice && !isBillingNoticeDismissed && !isStaff,
  )

  useEffect(() => {
    setIsMobileMenuOpen(false)
    setNavSearchQuery('')
  }, [location.pathname, location.search])

  useEffect(() => {
    if (!isMobileMenuOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsMobileMenuOpen(false)
        mobileMenuButton.current?.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [isMobileMenuOpen])

  useEffect(() => {
    shouldSkipInitialPathPersist.current = true
  }, [user?.uid])

  useEffect(() => {
    if (!user?.uid) return
    if (shouldSkipInitialPathPersist.current) {
      shouldSkipInitialPathPersist.current = false
      return
    }

    const currentPath = `${location.pathname}${location.search}${location.hash}`
    if (!currentPath.startsWith('/')) return

    try {
      localStorage.setItem(`${LAST_PATH_KEY_PREFIX}${user.uid}`, currentPath)
    } catch (error) {
      console.warn('[shell] Unable to persist last visited path', error)
    }
  }, [location.hash, location.pathname, location.search, user?.uid])

  useEffect(() => {
    if (!user?.uid) {
      setResumePath(null)
      return
    }

    const key = `${LAST_PATH_KEY_PREFIX}${user.uid}`
    const storedPath = localStorage.getItem(key)
    if (!storedPath || !storedPath.startsWith('/')) {
      setResumePath(null)
      return
    }

    const currentPath = `${location.pathname}${location.search}${location.hash}`
    if (storedPath === currentPath) {
      setResumePath(null)
      return
    }

    if (dismissedResumePath === storedPath) {
      setResumePath(null)
      return
    }

    setResumePath(storedPath)
  }, [dismissedResumePath, location.hash, location.pathname, location.search, user?.uid])

  useEffect(() => {
    document.body.classList.toggle('shell--menu-open', isMobileMenuOpen)

    return () => {
      document.body.classList.remove('shell--menu-open')
    }
  }, [isMobileMenuOpen])

  useEffect(() => {
    if (membershipsLoading || !isStaff) return

    const isAllowed = navItems.some(
      item =>
        location.pathname === item.target ||
        location.pathname.startsWith(`${item.target}/`),
    )

    if (!isAllowed) {
      navigate('/sell', { replace: true })
    }
  }, [isStaff, location.pathname, membershipsLoading, navigate, navItems])

  useEffect(() => {
    if (!hasTrialEnded) return

    const isAccountRoute = location.pathname.startsWith('/account')

    if (!isAccountRoute) {
      navigate('/account', { replace: true })
    }
  }, [hasTrialEnded, location.pathname, navigate])

  function handleDismissBillingNotice() {
    setDismissedOn(todayStamp)

    if (storeId) {
      try {
        localStorage.setItem(`${DISMISS_KEY_PREFIX}${storeId}`, todayStamp)
      } catch (error) {
        console.warn('[shell] Unable to persist billing notice dismissal', error)
      }
    }
  }

  const banner = useMemo<BannerState>(() => {
    if (!isOnline) {
      return {
        variant: 'offline',
        message:
          'You appear to be offline. We’ll sync pending work when the connection returns.',
      }
    }

    if (!isReachable) {
      return {
        variant: 'degraded',
        message:
          'We’re having trouble reaching the network. We’ll keep retrying and sync queued work automatically.',
        pulse: true,
      }
    }

    const queueMessage = buildBannerMessage(queue)
    if (queueMessage) {
      const variant: BannerVariant =
        queue.status === 'processing'
          ? 'processing'
          : queue.status === 'error'
          ? 'error'
          : 'pending'
      return {
        variant,
        message: queueMessage,
        pulse: queue.status === 'processing',
      }
    }

    return null
  }, [isOnline, isReachable, queue, queue.lastError, queue.pending, queue.status])

  const workspaceStatus = billing?.planKey ?? 'Workspace ready'
  const selectableMemberships = useMemo(() => {
    const byStore = new Map<string, (typeof memberships)[number]>()

    memberships.forEach(membership => {
      const normalizedStoreId =
        typeof membership.storeId === 'string' ? membership.storeId.trim() : ''

      if (!normalizedStoreId || membership.uid !== user?.uid) return

      const existing = byStore.get(normalizedStoreId)
      if (!existing) {
        byStore.set(normalizedStoreId, membership)
        return
      }

      if (existing.role !== 'owner' && membership.role === 'owner') {
        byStore.set(normalizedStoreId, membership)
      }
    })

    return Array.from(byStore.values())
  }, [memberships, user?.uid])

  useEffect(() => {
    let cancelled = false

    async function loadWorkspaceNames() {
      const entries = await Promise.all(
        selectableMemberships.map(async membership => {
          const currentStoreId = membership.storeId?.trim() ?? ''
          if (!currentStoreId) return null

          const [storeSnapshot, workspaceSnapshot] = await Promise.all([
            getDoc(doc(db, 'stores', currentStoreId)).catch(() => null),
            getDoc(doc(db, 'workspaces', currentStoreId)).catch(() => null),
          ])
          const data = storeSnapshot?.data() ?? workspaceSnapshot?.data() ?? {}
          const candidates = [data.displayName, data.company, data.name, data.companyName, data.storeName, data.businessName]
          const name = candidates.find(value => typeof value === 'string' && value.trim())
          return [currentStoreId, typeof name === 'string' ? name.trim() : 'Store workspace'] as const
        }),
      )

      if (!cancelled) {
        setWorkspaceNames(Object.fromEntries(entries.filter((entry): entry is readonly [string, string] => entry !== null)))
      }
    }

    void loadWorkspaceNames()
    return () => {
      cancelled = true
    }
  }, [selectableMemberships])

  const activeWorkspaceName = storeId ? workspaceNames[storeId] || `Workspace ${storeId}` : 'Select a workspace'

  const renderNavSection = (surface: 'mobile' | 'desktop') => (
    <div className="shell__nav-group">
      <nav
        className="shell__nav"
        aria-label="Primary"
        id={`primary-nav-${surface}`}
      >
        <div className="shell__nav-workspace"><span>Current workspace</span><strong>{activeWorkspaceName}</strong></div>
        {surface === 'mobile' && <button type="button" className="shell__drawer-close" onClick={() => { setIsMobileMenuOpen(false); mobileMenuButton.current?.focus() }}>Close menu</button>}
        <div className="shell__nav-search-tools"><label className="shell__nav-search">
          <span className="shell__nav-search-label">Search pages</span>
          <input
            type="search"
            placeholder="Find a page…"
            value={navSearchQuery}
            onChange={event => setNavSearchQuery(event.target.value)}
            className="shell__nav-search-input"
          />
        </label>
        {navSearchQuery && <button type="button" className="shell__nav-search-clear" onClick={() => setNavSearchQuery('')}>Clear search</button>}
        </div>

        {groupedNavItems.map(group => {
          const isSearchActive = Boolean(navSearchQuery.trim())
          const isCollapsed = !isSearchActive && collapsedNavGroups.includes(group.id)
          return (
            <section className="shell__nav-section" key={group.id}>
              <button
                type="button"
                className="shell__nav-section-toggle"
                aria-expanded={!isCollapsed}
                aria-controls={`nav-${surface}-${group.id}`}
                onClick={() => {
                  setCollapsedNavGroups(current =>
                    current.includes(group.id)
                      ? current.filter(id => id !== group.id)
                      : [...current, group.id],
                  )
                }}
              >
                <span>{group.label}</span>
                <span aria-hidden="true">{isCollapsed ? '+' : '−'}</span>
              </button>
              {!isCollapsed ? (
                <div className="shell__nav-section-links" id={`nav-${surface}-${group.id}`}>
                  {group.items.map(item => (
                    <NavLink
                      key={item.id}
                      to={item.target}
                      end={item.end}
                      onClick={() => { setIsMobileMenuOpen(false); setNavSearchQuery('') }}
                      className={({ isActive }) => navLinkClass(isActive, Boolean('parentTarget' in item && item.parentTarget))}
                    >
                      {item.label}
                    </NavLink>
                  ))}
                </div>
              ) : null}
            </section>
          )
        })}

        {filteredNavItems.length === 0 && (
          <p className="shell__nav-empty" role="status">
            No pages match “{navSearchQuery.trim()}”.
          </p>
        )}
      </nav>
    </div>
  )

  const availableCreateActions = CREATE_ACTIONS.filter(action =>
    navItems.some(item => item.id === action.id),
  )

  const controlsSection = (
    <div className="shell__controls">
      {availableCreateActions.length > 0 ? (
        <details className="shell__create-menu">
          <summary className="button button--primary button--small">+ Create</summary>
          <div className="shell__create-menu-panel">
            <span className="shell__create-menu-label">Create new</span>
            {availableCreateActions.map(action => (
              <Link key={action.id} to={action.target} className="shell__create-menu-link">
                {action.label}
              </Link>
            ))}
          </div>
        </details>
      ) : null}
      <div
        className="shell__store-switcher"
        role="status"
        aria-live="polite"
      >
        <span className="shell__store-label">Workspace</span>
        {selectableMemberships.length > 1 ? (
          <select
            className="shell__store-select"
            value={storeId ?? ''}
            onChange={event => setActiveStoreId(event.target.value)}
            aria-label="Select workspace"
          >
            {selectableMemberships.map((membership, index) => (
              <option
                key={membership.id}
                value={membership.storeId ?? ''}
              >
                {workspaceNames[membership.storeId ?? ''] || `Store ${index + 1}`}
                {membership.role === 'owner' ? ' (Owner)' : ''}
              </option>
            ))}
          </select>
        ) : (
          <span
            className="shell__store-select"
            data-readonly
          >
            {activeWorkspaceName}
            <small className="shell__workspace-plan">{workspaceStatus}</small>
          </span>
        )}
      </div>
      {selectableMemberships.length <= 1 && (
        <p className="shell__store-link-hint">
          To link more stores, create a Master Invite Link in Staff Management and ask the other workspace owner to accept it.
        </p>
      )}

      {banner && (
        <div
          className="shell__status-badge"
          data-variant={banner.variant}
          role="status"
          aria-live="polite"
          title={banner.message}
        >
          <span
            className={`shell__status-dot${
              banner.pulse ? ' is-pulsing' : ''
            }`}
            aria-hidden="true"
          />
          <span className="shell__status-label">
            {BADGE_LABELS[banner.variant]}
          </span>
          <span className="shell__sr-only">
            {banner.message}
          </span>
        </div>
      )}

      {queue.status === 'error' && queue.pending > 0 ? (
        <button type="button" className="button button--small" disabled={!isOnline || !isReachable} onClick={() => void triggerQueueProcessing(true)}>
          Retry sync ({queue.pending})
        </button>
      ) : null}

      <SupportTicketLauncher />

      <div className="shell__account">
        <span className="shell__account-email">
          {userEmail}
        </span>
        <button
          type="button"
          className="button button--primary button--small"
          onClick={() => signOut(auth)}
        >
          Sign out
        </button>
      </div>
    </div>
  )

  if (location.pathname === '/quick-pay/print') {
    return <div className="shell shell--standalone-print">{children}</div>
  }

  return (
    <div className={`shell shell--top-navigation${location.pathname === '/design-studio' ? ' shell--design-studio' : ''}${isDesktopNavCollapsed ? ' shell--nav-collapsed' : ''}`}>
      {isMobileMenuOpen && (
        <button
          type="button"
          className="shell__backdrop"
          aria-label="Close navigation"
          onClick={() => setIsMobileMenuOpen(false)}
        />
      )}
      <header className="shell__header">
        <div className="shell__container">
          <div className="shell__header-inner">
            <div className="shell__brand">
              <div className="shell__logo">Sedifex</div>
              <span className="shell__tagline">Sell faster. Count smarter.</span>
              <span className="shell__brand-workspace">{activeWorkspaceName}</span>
            </div>

            <div className="shell__header-controls">
              {controlsSection}
            </div>

            <button
              type="button"
              className="shell__mobile-menu-toggle"
              aria-expanded={isMobileMenuOpen}
              ref={mobileMenuButton}
              aria-controls="primary-nav-mobile"
              onClick={() => setIsMobileMenuOpen(open => !open)}
            >
              <span className="shell__menu-icon" aria-hidden="true">
                <span />
                <span />
                <span />
              </span>
              <span className="shell__menu-label">
                {isMobileMenuOpen ? 'Close' : 'Menu'}
              </span>
              <span className="shell__sr-only">Toggle navigation</span>
            </button>
          </div>

          <div
            className={`shell__toolbar${
              isMobileMenuOpen ? ' is-open' : ''
            }`}
          >
            {renderNavSection('mobile')}
            {controlsSection}
          </div>
        </div>

        {showBillingNotice && billingNotice && (
          <div
            className="shell__billing-banner-wrapper"
            data-tone={billingNotice.tone}
          >
            <div
              className="shell__billing-banner shell__container"
              role="status"
              aria-live="polite"
            >
              <div>
                <p className="shell__billing-title">
                  {billingNotice.title}
                </p>
                <p className="shell__billing-message">
                  {billingNotice.message}
                </p>
              </div>
              {!isPwaApp ? (
                <div className="shell__billing-actions">
                  <Link
                    className="button button--primary button--small"
                    to="/account"
                  >
                    Update payment
                  </Link>
                  <button
                    type="button"
                    className="button button--ghost button--small"
                    onClick={handleDismissBillingNotice}
                  >
                    Dismiss reminder
                  </button>
                </div>
              ) : (
                <div className="shell__billing-actions">
                  <p className="text-sm text-gray-100">
                    To manage your subscription, please visit sedifex.com in your browser.
                  </p>
                </div>
              )}
            </div>
          </div>
        )}
      </header>

      <main className="shell__main">
        <div className="shell__container shell__layout">
          {isDesktopNavCollapsed ? (
            <aside className="shell__nav-rail" aria-label="Collapsed navigation">
              <button
                type="button"
                className="shell__nav-rail-button"
                onClick={() => setIsDesktopNavCollapsed(false)}
                aria-label="Show navigation"
                title="Show the navigation sidebar"
              >
                <span className="shell__menu-icon" aria-hidden="true">
                  <span />
                  <span />
                  <span />
                </span>
                <span>Show navigation</span>
              </button>
            </aside>
          ) : (
            <aside className="shell__sidebar">
              <div className="shell__sidebar-tools">
                <button
                  type="button"
                  className="shell__nav-collapse-button"
                  onClick={() => setIsDesktopNavCollapsed(true)}
                  aria-label="Expand workspace"
                  title="Hide navigation to use the full page width"
                >
                  <span aria-hidden="true">⛶</span>
                  <span>Expand workspace</span>
                </button>
              </div>
              {renderNavSection('desktop')}
            </aside>
          )}
          <section className="shell__content">
            {resumePath && (
              <div className="shell__resume-banner" role="status" aria-live="polite">
                <span>Return to where you left off?</span>
                <div className="shell__resume-actions">
                  <button
                    type="button"
                    className="button button--primary button--small"
                    onClick={() => {
                      const targetPath = resumePath
                      setResumePath(null)
                      setDismissedResumePath(targetPath)
                      navigate(targetPath)
                    }}
                  >
                    Return
                  </button>
                  <button
                    type="button"
                    className="button button--ghost button--small"
                    onClick={() => {
                      setDismissedResumePath(resumePath)
                      setResumePath(null)
                    }}
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            )}
            {preferences.navigation.showCustomizationBanner && (
              <div className="shell__resume-banner" role="status" aria-live="polite">
                <span>Your navigation can now be customized.</span>
                {preferences.navigation.requiresIndustryReview && (
                  <span> We detected heavy bookings usage; industry profile review is recommended.</span>
                )}
              </div>
            )}
            <div className="shell__content-inner">{children}</div>
          </section>
        </div>
      </main>
    </div>
  )
}
