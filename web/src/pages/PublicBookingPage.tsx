import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useParams } from 'react-router-dom'
import SafeFirebaseImage from '../components/SafeFirebaseImage'
import './PublicBookingPage.css'

type Slot = {
  id: string; name: string; description: string; price: number; currency: string
  startAt: number | null; date: string; time: string; location: string; direct?: boolean
}
type Catalog = {
  storeId: string; name: string; logoUrl: string | null; offers: Slot[]; directServices?: Slot[]
  contactEmail: string; contactPhone: string; bookingPolicy: string
}
type BookingResult = {
  ok?: boolean; reference?: string; checkoutUrl?: string; recoveryUrl?: string
  error?: string; message?: string; paymentInitializationStatus?: string
}

const endpoint = (import.meta.env.VITE_FIREBASE_FUNCTIONS_BASE_URL || import.meta.env.VITE_SEDIFEX_FUNCTIONS_BASE_URL || 'https://us-central1-sedifex-web.cloudfunctions.net').replace(/\/$/, '') + '/v1IntegrationBookings'

export default function PublicBookingPage() {
  const { slug = '' } = useParams()
  const [revision, setRevision] = useState(0)
  const [catalog, setCatalog] = useState<Catalog | null>(null)
  const [slotId, setSlotId] = useState('')
  const [service, setService] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState<BookingResult | null>(null)
  const pendingRequest = useRef<{ signature: string; key: string } | null>(null)
  const submittingRef = useRef(false)

  useEffect(() => {
    const controller = new AbortController()
    setCatalog(null)
    setSlotId('')
    setService('')
    setSaved(null)
    setError('')
    fetch(`${endpoint}?publicCatalog=1&slug=${encodeURIComponent(slug)}`, { signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error('This booking page is unavailable.')
        const data = await response.json() as Catalog
        if (!controller.signal.aborted) setCatalog(data)
      })
      .catch(error => { if (!controller.signal.aborted) setError(error.message || 'Unable to load appointments.') })
    return () => controller.abort()
  }, [slug, revision])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!catalog || submittingRef.current) return
    const form = new FormData(event.currentTarget)
    const customer = {
      name: String(form.get('name')).trim(),
      email: String(form.get('email')).trim().toLowerCase(),
      phone: String(form.get('phone')).trim(),
    }
    if (!chosen) return
    const direct = chosen.direct === true
    const signature = JSON.stringify({ storeId: catalog.storeId, slotId, service, direct, customer })
    if (pendingRequest.current?.signature !== signature) pendingRequest.current = { signature, key: crypto.randomUUID() }
    submittingRef.current = true
    setSubmitting(true)
    setError('')
    try {
      const response = await fetch(`${endpoint}?${direct ? 'publicService' : 'publicSlot'}=1&storeId=${encodeURIComponent(catalog.storeId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...(direct ? { serviceId: chosen.id } : { slotId }), customer, idempotencyKey: pendingRequest.current.key }),
      })
      const result = await response.json() as BookingResult
      if (!response.ok || !result.ok) throw new Error(result.message || 'The booking could not be saved. Check availability or contact the business.')
      setSaved(result)
      if (result.checkoutUrl) window.location.assign(result.checkoutUrl)
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Unable to save the booking.')
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  const services = Array.from(new Set(catalog?.offers.map(slot => slot.name) || []))
  const directServices = catalog?.directServices || []
  const hasOffers = Boolean(catalog?.offers.length || directServices.length)
  const selectedDirect = directServices.find(item => service === `direct:${item.id}`)
  const visibleSlots = catalog?.offers.filter(slot => `scheduled:${slot.name}` === service) || []
  const chosen = selectedDirect || visibleSlots.find(slot => slot.id === slotId)
  const isBookingHost = window.location.hostname === 'book.sedifex.com'
  const amount = (slot: Slot) => new Intl.NumberFormat('en-GH', { style: 'currency', currency: slot.currency }).format(slot.price)
  const schedule = (slot: Slot) => slot.startAt
    ? new Date(slot.startAt).toLocaleString('en-GH', { timeZone: 'Africa/Accra', dateStyle: 'medium', timeStyle: 'short' })
    : [slot.date, slot.time].filter(Boolean).join(' · ')
  const email = catalog?.contactEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(catalog.contactEmail) ? catalog.contactEmail : ''
  const phone = catalog?.contactPhone && /^\+?[\d ()-]{7,25}$/.test(catalog.contactPhone) ? catalog.contactPhone.replace(/[^\d+]/g, '') : ''
  const backUrl = isBookingHost ? '/' : 'https://book.sedifex.com/'
  const contact = <div className="sbp-contact">
    {email && <a className="sbp-secondary" href={`mailto:${email}`}>Email the business</a>}
    {phone && <a className="sbp-secondary" href={`tel:${phone}`}>Call the business</a>}
  </div>
  return (
    <main className="sbp-root">
      <header className="sbp-header">
        <a className="sbp-brand" href={backUrl}>Sedifex <span>Book</span></a>
        <a className="sbp-back" href={backUrl}>← Find another business</a>
      </header>
      <div className="sbp-hero">
        <div className="sbp-avatar">
          {catalog?.logoUrl ? <SafeFirebaseImage src={catalog.logoUrl} width={72} height={72} alt="" /> : <span>{catalog?.name?.trim().charAt(0).toUpperCase() || 'S'}</span>}
        </div>
        <div>
          <p className="sbp-eyebrow">SERVICE BOOKING</p>
          <h1>{catalog ? catalog.name : 'Book a service'}</h1>
          <p>{catalog ? 'Choose a service and select a time only when needed.' : 'Find and book your service.'}</p>
        </div>
      </div>
      <section className="sbp-panel" aria-label="Booking details">
        {error && <div className="sbp-error" role="alert">{error}{!catalog && <button type="button" className="sbp-secondary" onClick={() => setRevision(value => value + 1)}>Try again</button>}</div>}
        {!catalog && !error && <p className="sbp-loading" role="status">Loading services…</p>}
        {catalog && !hasOffers && (
          <div className="sbp-empty">
            <span className="sbp-calendar" aria-hidden="true"><svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18"/></svg></span>
            <h2>No services available online</h2>
            <p>{email || phone ? 'Contact the business to ask about services and appointment times.' : 'Please check back later or browse another business.'}</p>
            {contact}
            <button type="button" className="sbp-text-button" onClick={() => setRevision(value => value + 1)}>Check services again</button>
          </div>
        )}
        {catalog && !saved && hasOffers && (
          <form className="sbp-form" onSubmit={event => void submit(event)}>
            <div className="sbp-section-heading"><span>1</span><h2>Choose a service</h2></div>
            <label>Service <select value={service} onChange={event => { setService(event.target.value); setSlotId('') }} required>
              <option value="">Choose a service</option>
              {directServices.map(item => <option key={`direct:${item.id}`} value={`direct:${item.id}`}>{item.name} · {amount(item)}</option>)}
              {services.map(name => <option key={`scheduled:${name}`} value={`scheduled:${name}`}>{name} — choose a time</option>)}
            </select></label>
            {!selectedDirect && service.startsWith('scheduled:') && <label>Appointment <select disabled={!service} value={slotId} onChange={event => setSlotId(event.target.value)} required>
              <option value="">Select a time</option>
              {visibleSlots.map(slot => <option key={slot.id} value={slot.id}>
                {[schedule(slot), slot.location, amount(slot)].filter(Boolean).join(' · ')}
              </option>)}
            </select></label>}
            {chosen && <div className="sbp-summary"><strong>{chosen.name}</strong><span>{chosen.direct ? 'No appointment time required' : schedule(chosen)}{chosen.location && ` · ${chosen.location}`}</span>{chosen.description && <p>{chosen.description}</p>}<strong>{amount(chosen)}</strong></div>}
            <div className="sbp-section-heading"><span>2</span><h2>Your details</h2></div>
            <label>Full name <input name="name" autoComplete="name" required maxLength={120} /></label>
            <div className="sbp-fields">
              <label>Email <input name="email" type="email" autoComplete="email" required maxLength={240} /></label>
              <label>Phone (optional) <input name="phone" type="tel" autoComplete="tel" maxLength={40} /></label>
            </div>
            {catalog.bookingPolicy && <p className="sbp-policy">{catalog.bookingPolicy}</p>}
            <button className="sbp-primary" type="submit" disabled={submitting || !chosen}>
              {submitting ? 'Saving booking…' : 'Book and continue to payment'}
            </button>
            <p className="sbp-help">Your booking and payment are subject to confirmation.</p>
          </form>
        )}
        {saved && (
          <div className="sbp-empty" role="status">
            <span className="sbp-calendar" aria-hidden="true">✓</span>
            <h2>Booking saved</h2>
            <p>Reference <strong>{saved.reference}</strong></p>
            <p>{saved.message || 'Payment and appointment confirmation are still pending.'}</p>
            {(saved.recoveryUrl || saved.checkoutUrl) && <a className="sbp-primary" href={saved.recoveryUrl || saved.checkoutUrl}>Continue to payment</a>}
          </div>
        )}
      </section>
      {catalog && hasOffers && (email || phone) && <aside className="sbp-support"><h2>Need help with your booking?</h2>{contact}</aside>}
      <footer className="sbp-footer">Powered by <strong>Sedifex</strong> · Online booking</footer>
    </main>
  )
}
