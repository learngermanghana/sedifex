import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router-dom'
import SafeFirebaseImage from '../components/SafeFirebaseImage'
import './PublicQuickPayCheckout.css'

type Slot = {
  id: string; name: string; description: string; price: number; currency: string
  startAt: number | null; date: string; time: string; location: string
}
type Catalog = {
  storeId: string; name: string; logoUrl: string | null; offers: Slot[]
  contactEmail: string; contactPhone: string; bookingPolicy: string
}
type BookingResult = {
  ok?: boolean; reference?: string; checkoutUrl?: string; recoveryUrl?: string
  error?: string; message?: string; paymentInitializationStatus?: string
}

const endpoint = (import.meta.env.VITE_FIREBASE_FUNCTIONS_BASE_URL || import.meta.env.VITE_SEDIFEX_FUNCTIONS_BASE_URL || 'https://us-central1-sedifex-web.cloudfunctions.net').replace(/\/$/, '') + '/v1IntegrationBookings'

export default function PublicBookingPage() {
  const { slug = '' } = useParams()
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
        setCatalog(await response.json() as Catalog)
      })
      .catch(error => { if (!controller.signal.aborted) setError(error.message || 'Unable to load appointments.') })
    return () => controller.abort()
  }, [slug])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!catalog || submittingRef.current) return
    const form = new FormData(event.currentTarget)
    const customer = {
      name: String(form.get('name')).trim(),
      email: String(form.get('email')).trim().toLowerCase(),
      phone: String(form.get('phone')).trim(),
    }
    const signature = JSON.stringify({ storeId: catalog.storeId, slotId, customer })
    if (pendingRequest.current?.signature !== signature) pendingRequest.current = { signature, key: crypto.randomUUID() }
    submittingRef.current = true
    setSubmitting(true)
    setError('')
    try {
      const response = await fetch(`${endpoint}?publicSlot=1&storeId=${encodeURIComponent(catalog.storeId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slotId, customer, idempotencyKey: pendingRequest.current.key }),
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
  const visibleSlots = catalog?.offers.filter(slot => slot.name === service) || []
  const chosen = visibleSlots.find(slot => slot.id === slotId)
  const isBookingHost = window.location.hostname === 'book.sedifex.com'
  const amount = (slot: Slot) => new Intl.NumberFormat('en-GH', { style: 'currency', currency: slot.currency }).format(slot.price)
  const schedule = (slot: Slot) => slot.startAt
    ? new Date(slot.startAt).toLocaleString('en-GH', { timeZone: 'Africa/Accra', dateStyle: 'medium', timeStyle: 'short' })
    : [slot.date, slot.time].filter(Boolean).join(' · ')
  return (
    <main className="qp-checkout-root qp-success-shell">
      <section className="qp-success-card stack gap-3">
        {isBookingHost && <Link to="/">← Find another business</Link>}
        {catalog?.logoUrl && <SafeFirebaseImage src={catalog.logoUrl} width={72} height={72} alt="" />}
        <h1>{catalog ? `Book with ${catalog.name}` : 'Book an appointment'}</h1>
        {error && <p role="alert">{error}</p>}
        {!catalog && !error && <p role="status">Loading appointments…</p>}
        {catalog && !catalog.offers.length && <p>There are no published appointments available for online payment.</p>}
        {catalog && !saved && catalog.offers.length > 0 && (
          <form className="stack gap-3" onSubmit={event => void submit(event)}>
            <label>Service <select value={service} onChange={event => { setService(event.target.value); setSlotId('') }} required>
              <option value="">Choose a service</option>
              {services.map(name => <option key={name} value={name}>{name}</option>)}
            </select></label>
            <label>Appointment <select disabled={!service} value={slotId} onChange={event => setSlotId(event.target.value)} required>
              <option value="">Select a time</option>
              {visibleSlots.map(slot => <option key={slot.id} value={slot.id}>
                {[slot.name, schedule(slot), slot.location, amount(slot)].filter(Boolean).join(' · ')}
              </option>)}
            </select></label>
            {chosen?.description && <p>{chosen.description}</p>}
            <label>Full name <input name="name" autoComplete="name" required maxLength={120} /></label>
            <label>Email <input name="email" type="email" autoComplete="email" required maxLength={240} /></label>
            <label>Phone <input name="phone" type="tel" autoComplete="tel" maxLength={40} /></label>
            {catalog.bookingPolicy && <p>{catalog.bookingPolicy}</p>}
            <button className="qp-pay-button" type="submit" disabled={submitting || !chosen}>
              {submitting ? 'Saving booking…' : 'Book and continue to payment'}
            </button>
          </form>
        )}
        {saved && (
          <div role="status">
            <h2>Booking saved</h2>
            <p>Reference {saved.reference}</p>
            <p>{saved.message || 'Payment and appointment confirmation are still pending.'}</p>
            {(saved.recoveryUrl || saved.checkoutUrl) && <a href={saved.recoveryUrl || saved.checkoutUrl}>Continue to payment</a>}
          </div>
        )}
        {catalog?.contactEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(catalog.contactEmail) && <a href={`mailto:${catalog.contactEmail}`}>Email the business</a>}
        {catalog?.contactPhone && /^\+?[\d ()-]{7,25}$/.test(catalog.contactPhone) && <a href={`tel:${catalog.contactPhone.replace(/[^\d+]/g, '')}`}>Call the business</a>}
      </section>
    </main>
  )
}
