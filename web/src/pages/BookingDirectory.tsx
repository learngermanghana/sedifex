import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import SafeFirebaseImage from '../components/SafeFirebaseImage'
import './BookingDirectory.css'

type Business = { slug: string; name: string; logoUrl: string | null; category?: string }
type Cursors = { websiteCursor: string; enabledCursor: string; slotCursor: string }
const base = (import.meta.env.VITE_FIREBASE_FUNCTIONS_BASE_URL || import.meta.env.VITE_SEDIFEX_FUNCTIONS_BASE_URL || 'https://us-central1-sedifex-web.cloudfunctions.net').replace(/\/$/, '')

export default function BookingDirectory() {
  const [query, setQuery] = useState('')
  const [businesses, setBusinesses] = useState<Business[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [cursor, setCursor] = useState<Cursors | null>(null)
  const [next, setNext] = useState<Cursors | null>(null)
  useEffect(() => {
    document.title = 'Sedifex Book | Find a business and book an appointment'
    const controller = new AbortController()
    setLoading(true)
    setError(false)
    const params = new URLSearchParams({ publicDirectory: '1', ...(cursor || {}) })
    fetch(base + '/v1IntegrationBookings?' + params.toString(), { signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error('Directory unavailable')
        const data = await response.json() as { businesses?: Business[]; cursors?: Cursors }
        if (!Array.isArray(data.businesses)) throw new Error('Directory unavailable')
        if (!controller.signal.aborted) {
          const incoming = data.businesses
          setBusinesses(previous => Array.from(new Map([...(cursor ? previous : []), ...incoming].map(business => [business.slug, business])).values()).sort((a, b) => a.name.localeCompare(b.name)))
          setNext(data.cursors && Object.values(data.cursors).some(value => value !== 'done') ? data.cursors : null)
        }
      })
      .catch(() => { if (!controller.signal.aborted) setError(true) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [attempt, cursor])
  const matches = useMemo(() => {
    const search = query.trim().toLocaleLowerCase()
    return businesses.filter(business => (business.name + ' ' + business.slug.replace(/-/g, ' ') + ' ' + (business.category || '')).toLocaleLowerCase().includes(search))
  }, [businesses, query])
  return (
    <main className="sb-root">
      <header className="sb-header">
        <Link to="/" className="sb-brand">Sedifex <span>Book</span></Link>
        <a href="https://pay.sedifex.com">Make a payment</a>
      </header>
      <section className="sb-hero">
        <p className="sb-eyebrow">BOOK WITH A BUSINESS</p>
        <h1>Find a service.<br />Book your appointment.</h1>
        <p>Choose a business, select an available appointment and book online.</p>
        <label htmlFor="sb-search">Find a business</label>
        <input id="sb-search" type="search" placeholder="Search by business name or category" value={query} onChange={event => setQuery(event.target.value)} />
        <div className="sb-steps"><span>1. Find a business</span><span>2. Choose a service and time</span><span>3. Book and pay</span></div>
      </section>
      <section className="sb-list" aria-labelledby="sb-results">
        <h2 id="sb-results">{query.trim() ? 'Search results' : 'Explore businesses'}</h2>
        {loading && <p role="status">Loading businesses…</p>}
        {error && <div role="alert"><p>We could not load businesses. Please try again.</p><button type="button" onClick={() => setAttempt(value => value + 1)}>Try again</button></div>}
        {!loading && !error && <p role="status">{matches.length ? matches.length + (matches.length === 1 ? ' business' : ' businesses') : 'No matching businesses found.'}</p>}
        {!loading && !error && <div className="sb-grid">
          {matches.map(business => <Link className="sb-business" key={business.slug} to={'/book/' + encodeURIComponent(business.slug)}>
            <span className="sb-avatar">{business.logoUrl ? <SafeFirebaseImage src={business.logoUrl} alt="" /> : business.name.charAt(0).toUpperCase()}</span>
            <span><strong>{business.name}</strong><small>{business.category || 'View services and availability'}</small></span><span aria-hidden="true" className="sb-arrow">→</span>
          </Link>)}
        </div>}
        {next && !loading && !error && <p><button type="button" onClick={() => setCursor(next)}>Load more businesses</button>{query.trim() && ' · Search covers loaded businesses; load more to search additional stores.'}</p>}
      </section>
      <footer className="sb-footer">Powered by Sedifex · <a href="https://sedifex.com/legal/privacy">Privacy</a> · <a href="https://sedifex.com/legal/terms">Terms</a></footer>
    </main>
  )
}
