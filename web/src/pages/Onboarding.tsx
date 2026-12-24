import { useRef, useState, type FormEvent } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import { useActiveStore } from '../hooks/useActiveStore'
import { useAuthUser } from '../hooks/useAuthUser'
import { useSidebarOnboarding } from '../hooks/useOnboardingRedirect'
import { useStorePreferences, type StorePreferences } from '../hooks/useStorePreferences'
import { INDUSTRY_ENABLED_MODULE_PRESETS, NAV_ITEMS, resolveNavItems, type Industry } from '../config/navigation'
import { setOnboardingStatus } from '../utils/onboarding'
import './Onboarding.css'

const industries: ReadonlyArray<[Industry, string]> = [
  ['shop', 'Shop / retail'], ['travel', 'Travel / appointments'], ['ngo', 'NGO / foundation'],
  ['school', 'School / training'], ['event', 'Event planning'], ['cleaning', 'Cleaning services'],
]
const required = ['dashboard', 'account']
const guaranteed = ['settlement', 'design-studio']
const groups: ReadonlyArray<[string, string[]]> = [
  ['Daily work', ['products', 'customers', 'sell', 'bookings', 'events', 'upcoming-events', 'reports']],
  ['Documents & money', ['quick-pay', 'invoices', 'receipts', 'expenses', 'donor-management', 'funds-ledger']],
  ['More tools', ['integrations', 'blog', 'bulk-email', 'students', 'student-registration', 'volunteers', 'support-requests']],
]

const unique = (values: string[]) => [...new Set(values)]
const defaults = (industry: Industry) => unique([...required, ...INDUSTRY_ENABLED_MODULE_PRESETS[industry]])
const pickerPage = (id: string, industry: Industry) => NAV_ITEMS.find(item => item.id === id
  && groups.some(([, ids]) => ids.includes(id)) && !item.hideFromPrimaryNav && (!item.industries || item.industries.includes(industry)))

function WorkspacePlayground({ uid, storeId, preferences, updatePreferences }: {
  uid: string; storeId: string; preferences: StorePreferences
  updatePreferences: (changes: Partial<StorePreferences>) => Promise<void>
}) {
  const nav = useNavigate()
  const [industry, setIndustry] = useState(preferences.navigation.industry)
  const [selected, setSelected] = useState(() => preferences.navigation.enabledModules.some(id => !required.includes(id))
    ? unique([...required, ...preferences.navigation.enabledModules]) : defaults(preferences.navigation.industry))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const inFlight = useRef(false)
  const navigation = {
    ...preferences.navigation, industry,
    labelPolicy: industry === 'cleaning' ? 'industry_aliases' as const : preferences.navigation.labelPolicy,
    enabledModules: unique([...required, ...selected.filter(id => required.includes(id) || guaranteed.includes(id) || pickerPage(id, industry))]),
  }
  const preview = resolveNavItems('owner', navigation)
  const itemNames = new Map(resolveNavItems('owner', { ...navigation, enabledModules: NAV_ITEMS.map(item => item.id) }).map(item => [item.id, item.label]))
  const goHome = async (event: FormEvent) => {
    event.preventDefault()
    if (inFlight.current) return
    inFlight.current = true
    setSaving(true); setError('')
    try {
      await updatePreferences({ navigation })
      await setOnboardingStatus(uid, 'completed', { requireRemote: true })
      nav('/dashboard', { replace: true })
    } catch {
      setError('We couldn’t finish saving your setup. Your selection is still here. Please try again.')
    } finally {
      inFlight.current = false
      setSaving(false)
    }
  }
  return <main className="page onboarding-page" aria-labelledby="onboarding-title">
    <header className="onboarding-header">
      <p className="onboarding-eyebrow">Welcome to Sedifex</p>
      <h1 id="onboarding-title">Choose the pages you need</h1>
      <p>Make this workspace yours. You can change these choices later in Settings → Navigation.</p>
    </header>
    <form onSubmit={goHome}>
      <div className="onboarding-layout">
        <section className="onboarding-panel" aria-labelledby="page-picker-title">
          <h2 id="page-picker-title">Your sidebar pages</h2>
          <section className="onboarding-always-on" aria-labelledby="onboarding-always-on-title">
            <h3 id="onboarding-always-on-title">Always on</h3>
            <p>These pages are already in your menu.</p>
            <ul>
              {preview.filter(item => required.includes(item.id) || guaranteed.includes(item.id)).map(item => <li key={item.id}>{item.label}</li>)}
            </ul>
          </section>
          <fieldset disabled={saving}>
            <legend>Starter suggestions (optional)</legend>
            <label className="onboarding-preset">Business type
              <select value={industry} onChange={event => {
                const next = event.target.value as Industry
                if (!industries.some(([id]) => id === next)) return
                setIndustry(next)
                // A preset is a suggestion, not permission to discard selections.
                setSelected(current => unique([...current, ...defaults(next)]))
              }}>{industries.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select>
            </label>
          </fieldset>
          {groups.map(([title, ids]) => <fieldset key={title} disabled={saving}>
            <legend>{title}</legend>
            <div className="onboarding-page-options">{ids.flatMap(id => {
              const item = pickerPage(id, industry)
              if (!item) return []
              const checked = selected.includes(id)
              return [<label key={id}>
                <input type="checkbox" checked={checked} onChange={() => setSelected(current =>
                  current.includes(id) ? current.filter(value => value !== id) : [...current, id]
                )} />
                <span>{itemNames.get(id) ?? item.label}{id === 'quick-pay' ? ' (staff)' : ''}</span>
              </label>]
            })}</div>
          </fieldset>)}
        </section>
        <aside className="onboarding-preview" aria-labelledby="onboarding-preview-title">
          <h2 id="onboarding-preview-title">Preview your menu</h2>
          <p>This updates as you choose pages.</p>
          <ul>{preview.map(item => <li key={item.id}>{item.label}</li>)}</ul>
          <small>This only changes the workspace menu, not access permissions or your public website.</small>
        </aside>
      </div>
      <div className="onboarding-actions">
        {error && <p className="onboarding-error" role="alert">{error}</p>}
        <button className="onboarding-primary" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save and go to dashboard'}</button>
      </div>
    </form>
  </main>
}

export default function Onboarding() {
  const user = useAuthUser()
  const { storeId, isLoading, error } = useActiveStore()
  const onboarding = useSidebarOnboarding(user?.uid ?? null)
  // Never load or write to a linked workspace from the onboarding route.
  const eligible = Boolean(user && storeId && storeId === onboarding.storeId)
  const { preferences, loading, updatePreferences } = useStorePreferences(eligible ? storeId : null)
  if (error) return <main className="page onboarding-page"><p role="alert">{error}</p></main>
  if (isLoading || onboarding.loading || loading) return <main className="page onboarding-page"><p role="status">Loading your workspace…</p></main>
  if (!eligible || !user || !storeId) return <Navigate to="/dashboard" replace />
  return <WorkspacePlayground key={storeId} uid={user.uid} storeId={storeId} preferences={preferences} updatePreferences={updatePreferences} />
}
