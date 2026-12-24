import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useParams } from 'react-router-dom'
import SafeFirebaseImage from '../components/SafeFirebaseImage'
import './PublicBookingPage.css'

type Slot = {
  id: string; name: string; description: string; price: number; currency: string
  startAt: number | null; date: string; time: string; location: string; direct?: boolean; requiresAppointment?: boolean; appointmentMode?: 'none' | 'legacy_optional' | 'legacy_slots' | 'live_slots' | 'preferred_request'; requiresNotes?: boolean; quoteRequired?: boolean; appointmentWindowDays?: number
}
type Catalog = {
  storeId: string; name: string; logoUrl: string | null; offers: Slot[]; directServices?: Slot[]
  availability?: { days: number[]; start: string; end: string; duration: number; windowDays: number }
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
  const [serviceQuery, setServiceQuery] = useState('')
  const [step, setStep] = useState<1 | 2 | 3>(1)
  const [bookingDate, setBookingDate] = useState('')
  const [bookingTime, setBookingTime] = useState('')
  const [notes, setNotes] = useState('')
  const [customer, setCustomer] = useState({ name: '', email: '', phone: '' })
  const headingRef = useRef<HTMLDivElement>(null)
  const userNavigated = useRef(false)
  useEffect(() => { if (userNavigated.current) { headingRef.current?.focus(); headingRef.current?.scrollIntoView?.({ block: 'start' }) } }, [step])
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
    setServiceQuery('')
    setSaved(null)
    setStep(1)
    setBookingDate('')
    setBookingTime('')
    setNotes('')
    pendingRequest.current = null
    setCustomer({ name: '', email: '', phone: '' })
    userNavigated.current = false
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
    if (step === 2) { if (!chosen || (selectedDirect && (!appointmentComplete || (!preferredRequest && bookingTime && !timeOptions.includes(bookingTime))))) return; userNavigated.current = true; setStep(3); return }
    if (step !== 3) return
    const form = new FormData(event.currentTarget)
    const customer = {
      name: String(form.get('name')).trim(),
      email: String(form.get('email')).trim().toLowerCase(),
      phone: String(form.get('phone')).trim(),
    }
    if (!chosen) return
    const direct = chosen.direct === true

    const signature = JSON.stringify({ storeId: catalog.storeId, slotId, service, direct, customer, bookingDate, bookingTime, notes })
    if (pendingRequest.current?.signature !== signature) pendingRequest.current = { signature, key: crypto.randomUUID() }
    submittingRef.current = true
    setSubmitting(true)
    setError('')
    try {
      const response = await fetch(`${endpoint}?${direct ? 'publicService' : 'publicSlot'}=1&storeId=${encodeURIComponent(catalog.storeId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...(direct ? { serviceId: chosen.id, bookingDate, bookingTime, notes } : { slotId }), customer, idempotencyKey: pendingRequest.current.key }),
      })
      const result = await response.json() as BookingResult
      if (!response.ok || !result.ok) {
        if (['appointment-unavailable','invalid-appointment','service-changed'].includes(result.error || '')) {
          setBookingTime(''); setAvailable(null); setAvailabilityRevision(n=>n+1); setStep(2)
        }
        throw new Error(result.message || 'The booking could not be saved. Check availability or contact the business.')
      }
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
  const query = serviceQuery.trim().toLowerCase()
  const matchesQuery = (text: string) => text.toLowerCase().includes(query)
  const matchingDirectServices = directServices.filter(item =>
    matchesQuery(item.name) || matchesQuery(item.description || ''),
  )
  const matchingScheduledServices = services.filter(matchesQuery)
  const selectedDirect = directServices.find(item => service === `direct:${item.id}`)
  const visibleSlots = catalog?.offers.filter(slot => `scheduled:${slot.name}` === service) || []
  const chosen = selectedDirect || visibleSlots.find(slot => slot.id === slotId)
  const selectService = (value: string) => { userNavigated.current = true; setService(value); setSlotId(''); setBookingDate(''); setBookingTime(''); setNotes(''); setError(''); const direct = directServices.find(item => value === 'direct:'+item.id); setStep(direct && direct.requiresAppointment === false && !direct.requiresNotes ? 3 : 2) }
  const changeStep = (value: 1 | 2) => { userNavigated.current = true; setError(''); setStep(value) }
  const [available, setAvailable] = useState<{key:string;times:string[];error?:string} | null>(null)
  const [availabilityRevision,setAvailabilityRevision] = useState(0)
  const preferredRequest = selectedDirect?.appointmentMode === 'preferred_request'
  const noAppointment = selectedDirect?.appointmentMode === 'none'
  const appointmentComplete = selectedDirect?.requiresAppointment ? Boolean(bookingDate && bookingTime) : Boolean(bookingDate) === Boolean(bookingTime)
  const availabilityKey = catalog && selectedDirect && bookingDate && !preferredRequest && !noAppointment ? [catalog.storeId,selectedDirect.id,bookingDate].join('|') : ''
  useEffect(() => {
    if (!availabilityKey) return
    const [storeId,serviceId,date] = availabilityKey.split('|')
    const controller = new AbortController()
    setAvailable(null)
    fetch(endpoint+'?'+new URLSearchParams({publicAppointments:'1',storeId,serviceId,date}),{signal:controller.signal})
      .then(async response=>{
        const result=await response.json()
        if(!response.ok || !Array.isArray(result.times)) throw new Error('Unable to load available times.')
        if(!controller.signal.aborted) setAvailable({key:availabilityKey,times:result.times})
      }).catch(()=>{if(!controller.signal.aborted) setAvailable({key:availabilityKey,times:[],error:'Unable to load available times. Please try again.'})})
    return ()=>controller.abort()
  },[availabilityKey,availabilityRevision])
  const timeOptions = available?.key === availabilityKey ? available.times : []
  const availabilityLoading = Boolean(availabilityKey && available?.key !== availabilityKey)
  const isBookingHost = window.location.hostname === 'book.sedifex.com'
  const amount = (slot: Slot) => slot.quoteRequired ? 'Request a quote' : slot.price === 0 ? 'Free' : new Intl.NumberFormat('en', { style: 'currency', currency: slot.currency }).format(slot.price)
  const schedule = (slot: Slot) => slot.startAt
    ? new Date(slot.startAt).toLocaleString('en-GH', { timeZone: 'Africa/Accra', dateStyle: 'medium', timeStyle: 'short' })
    : [slot.date, slot.time].filter(Boolean).join(' · ')
  const email = catalog?.contactEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(catalog.contactEmail) ? catalog.contactEmail : ''
  const phone = catalog?.contactPhone && /^\+?[\d ()-]{7,25}$/.test(catalog.contactPhone) ? catalog.contactPhone.replace(/[^\d+]/g, '') : ''
  const backUrl = isBookingHost ? '/' : 'https://book.sedifex.com/'
  const shareBooking = async () => { try { if (navigator.share) await navigator.share({ title: catalog?.name || 'Book a service', url: window.location.href }); else await navigator.clipboard.writeText(window.location.href) } catch { /* user cancelled or sharing unavailable */ } }
  const contact = <div className="sbp-contact">
    {email && <a className="sbp-secondary" href={`mailto:${email}`}>Email the business</a>}
    {phone && <a className="sbp-secondary" href={`tel:${phone}`}>Call the business</a>}
  </div>
  return (
    <main className="public-light-page sbp-root">
      <header className="sbp-header">
        <a className="sbp-brand" href={backUrl}>Sedifex <span>Book</span></a>
        <div className="sbp-header-actions"><a className="sbp-back" href={backUrl}>← Find another business</a><button type="button" className="sbp-secondary" onClick={() => void shareBooking()}>Share booking link</button></div>
      </header>
      <div className="sbp-hero">
        <div className="sbp-avatar">
          {catalog?.logoUrl ? <SafeFirebaseImage src={catalog.logoUrl} width={72} height={72} alt="" /> : <span>{catalog?.name?.trim().charAt(0).toUpperCase() || 'S'}</span>}
        </div>
        <div>
          <p className="sbp-eyebrow">SERVICE BOOKING</p>
          <h1 className="sbp-business-name">{catalog ? catalog.name : 'Book a service'}</h1>
          <p>{catalog ? 'Choose a service, select an appointment and complete your booking.' : 'Find and book your service.'}</p>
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
            <nav className="sbp-progress" aria-label="Booking progress">{(['Service','Appointment','Your details'] as const).map((label,index) => <span key={label} aria-current={step === index+1 ? 'step' : undefined} className={step >= index+1 ? 'sbp-progress-active' : ''}>{index+1}. {label}</span>)}</nav>
            {step === 1 && <>
              <div ref={headingRef} tabIndex={-1} className="sbp-section-heading"><span>1</span><h2>Choose a service</h2></div>
              <label>
                Search services
                <input
                  className="sbp-search"
                  type="search"
                  value={serviceQuery}
                  onChange={event => setServiceQuery(event.target.value)}
                  placeholder="Search by service name"
                />
              </label>
              {matchingDirectServices.length === 0 && matchingScheduledServices.length === 0 ? (
                <p className="sbp-search-empty" role="status">No services match your search.</p>
              ) : (
                <div className="sbp-service-grid" role="group" aria-label="Available services">
                  {matchingDirectServices.map(item => <button type="button" className="sbp-service-card" aria-pressed={service === `direct:${item.id}`} key={item.id} onClick={() => selectService(`direct:${item.id}`)}><strong>{item.name}</strong><span>{amount(item)}</span>{item.description && <small>{item.description}</small>}</button>)}
                  {matchingScheduledServices.map(name => <button type="button" className="sbp-service-card" aria-pressed={service === `scheduled:${name}`} key={name} onClick={() => selectService(`scheduled:${name}`)}><strong>{name}</strong><span>Choose an available time</span></button>)}
                </div>
              )}
            </>}
            {step === 2 && <>
            <button className="sbp-text-button sbp-edit" type="button" onClick={() => changeStep(1)}>← Change service</button>
            <div ref={headingRef} tabIndex={-1} className="sbp-section-heading"><span>2</span><h2>{preferredRequest ? 'Request a time' : noAppointment ? 'Service details' : 'Choose date and time'}</h2></div>
            <p className="sbp-selected-name">{selectedDirect?.name || service.replace('scheduled:', '')}</p>
            {!selectedDirect && service.startsWith('scheduled:') && <div className="sbp-slot-grid" role="group" aria-label="Available appointment times">{visibleSlots.map(slot => <button type="button" className="sbp-service-card" aria-pressed={slotId === slot.id} key={slot.id} onClick={() => setSlotId(slot.id)}><strong>{schedule(slot) || 'Available appointment'}</strong><span>{amount(slot)}</span>{slot.location && <small>{slot.location}</small>}</button>)}</div>}
            {selectedDirect && <>{!noAppointment && <><p className="sbp-help">{preferredRequest ? 'Request a date and time in Ghana time. It is not reserved until the business confirms it. No payment is taken now.' : 'Choose an available appointment time. The business will confirm your booking.'}</p><div className="sbp-fields"><label>Preferred date {selectedDirect.requiresAppointment ? '' : '(optional)'}<input type="date" name="bookingDate" value={bookingDate} onChange={event => {setBookingDate(event.target.value);setBookingTime('')}} min={new Date().toISOString().slice(0,10)} max={new Date(Date.now()+(selectedDirect.appointmentWindowDays || catalog?.availability?.windowDays || 30)*86400000).toISOString().slice(0,10)} required={selectedDirect.requiresAppointment} /></label><label>Preferred time {selectedDirect.requiresAppointment ? '' : '(optional)'}{preferredRequest ? <input type="time" name="bookingTime" value={bookingTime} onChange={event => setBookingTime(event.target.value)} required /> : <select name="bookingTime" value={bookingTime} onChange={event => setBookingTime(event.target.value)} required={selectedDirect.requiresAppointment}><option value="">{availabilityLoading ? "Loading times…" : "Choose time"}</option>{timeOptions.map(t=><option key={t} value={t}>{t}</option>)}</select>}</label></div>{!preferredRequest && bookingDate && !availabilityLoading && !timeOptions.length && <p role="status">{available?.error || "No available times on this date."} {available?.error && <button type="button" onClick={()=>{setAvailable(null);setAvailabilityRevision(n=>n+1)}}>Retry</button>}</p>}</>}<label>Service details {selectedDirect.requiresNotes ? '' : '(optional)'}<textarea name="notes" value={notes} onChange={event => setNotes(event.target.value)} maxLength={2000} required={selectedDirect.requiresNotes} placeholder="Tell the business what you need" /></label></>}
            <button className="sbp-primary" type="submit" disabled={!chosen || Boolean(selectedDirect && !appointmentComplete)}>Continue</button>
            </>}
            {step === 3 && <>
            <button className="sbp-text-button sbp-edit" type="button" onClick={() => changeStep(selectedDirect && selectedDirect.requiresAppointment === false && !selectedDirect.requiresNotes ? 1 : 2)} disabled={submitting}>← Change selection</button>
            {chosen && <div className="sbp-summary"><strong>{chosen.name}</strong><span>{chosen.direct ? [bookingDate, bookingTime].filter(Boolean).join(' · ') || (chosen.requiresAppointment ? 'Appointment time not selected' : 'No appointment required') : schedule(chosen)}{chosen.location && ` · ${chosen.location}`}</span>{chosen.description && <p>{chosen.description}</p>}<strong>{amount(chosen)}</strong></div>}
            <div ref={headingRef} tabIndex={-1} className="sbp-section-heading"><span>3</span><h2>Your details</h2></div>
            <label>Full name <input name="name" value={customer.name} onChange={event => setCustomer(previous => ({ ...previous, name: event.target.value }))} autoComplete="name" required maxLength={120} /></label>
            <div className="sbp-fields">
              <label>Email <input name="email" value={customer.email} onChange={event => setCustomer(previous => ({ ...previous, email: event.target.value }))} type="email" autoComplete="email" required maxLength={240} /></label>
              <label>Phone (optional) <input name="phone" value={customer.phone} onChange={event => setCustomer(previous => ({ ...previous, phone: event.target.value }))} type="tel" autoComplete="tel" maxLength={40} /></label>
            </div>
            {catalog.bookingPolicy && <p className="sbp-policy">{catalog.bookingPolicy}</p>}
            <button className="sbp-primary" type="submit" disabled={submitting || !chosen}>
              {submitting ? 'Saving booking…' : chosen?.quoteRequired ? 'Request a quote' : preferredRequest ? 'Request this time' : chosen?.price === 0 ? 'Confirm booking request' : 'Book and continue to payment'}
            </button>
            <p className="sbp-help">{preferredRequest ? 'The business reviews your requested time before asking you to pay.' : 'Your booking and payment are subject to confirmation.'}</p>
            </>}
          </form>
        )}
        {saved && (
          <div className="sbp-empty" role="status">
            <span className="sbp-calendar" aria-hidden="true">✓</span>
            <h2>Booking saved</h2>
            <p>Reference <strong>{saved.reference}</strong></p>
            <p>{saved.message || 'The business will confirm your request. If payment is required, follow the payment instructions.'}</p>
            {(saved.recoveryUrl || saved.checkoutUrl) && <a className="sbp-primary" href={saved.recoveryUrl || saved.checkoutUrl}>Continue to payment</a>}
          </div>
        )}
      </section>
      {catalog && hasOffers && (email || phone) && <aside className="sbp-support"><h2>Need help with your booking?</h2>{contact}</aside>}
      <footer className="sbp-footer">Powered by <strong>Sedifex</strong> · Online booking</footer>
    </main>
  )
}
