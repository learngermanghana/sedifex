import { useEffect, useRef, useState } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import { firebaseConfig, FUNCTIONS_REGION } from '../firebase'
import './PublicQuickPayCheckout.css'

type BookingPayment = {
  business: string
  service: string
  date: string
  time: string
  reference: string
  amount: number
  outstanding: number
  contactEmail: string
  contactPhone: string
  currency: string
  paid: boolean
  holdExpired?: boolean
  timeReleased?: boolean
  awaitingConfirmation?: boolean
  payable: boolean
  checkoutUrl: string | null
}

// The public link token is the authorization. Use the callable wire protocol
// explicitly without attaching unrelated dashboard authentication or App Check headers.
async function openPayment(input: { token: string; start?: boolean }): Promise<{ data: BookingPayment }> {
  const endpoint = `https://${FUNCTIONS_REGION}-${firebaseConfig.projectId}.cloudfunctions.net/openBookingPaymentLink`
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'omit',
    cache: 'no-store',
    body: JSON.stringify({ data: { token: input.token, start: input.start === true } }),
  })
  const payload = await response.json().catch(() => null)
  if (!response.ok || payload?.error || !payload?.result) {
    const error = payload?.error
    if (error?.status === 'INVALID_ARGUMENT' && error?.message === 'Bad Request') {
      throw new Error('The payment request was rejected. Refresh this page and try once more. If the problem persists, contact the business with your booking reference.')
    }
    throw new Error(typeof error?.message === 'string' ? error.message : 'Unable to connect to the payment service.')
  }
  return { data: payload.result as BookingPayment }
}

export default function PublicBookingPayment() {
  const { token = '' } = useParams()
  const [searchParams] = useSearchParams()
  const returning = searchParams.get('returning') === '1'
  const [payment, setPayment] = useState<BookingPayment | null>(null)
  const [error, setError] = useState('')
  const [opening, setOpening] = useState(false)
  const openingRef = useRef(false)
  const [checking, setChecking] = useState(returning)
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    let active = true
    setPayment(null)
    setError('')
    setChecking(returning)

    async function load() {
      try {
        const { data } = await openPayment({ token })
        if (!active) return
        setPayment(data)
        setChecking(false)
      } catch (error) {
        if (!active) return
        setChecking(false)
        setError(error instanceof Error ? error.message : 'Unable to load this payment link.')
      }
    }
    void load()
    return () => {
      active = false
    }
  }, [returning, token, revision])

  async function pay() {
    if (openingRef.current) return
    openingRef.current = true
    setOpening(true)
    setError('')
    try {
      const { data } = await openPayment({ token, start: true })
      setPayment(data)
      if (data.checkoutUrl) window.location.assign(data.checkoutUrl)
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Unable to open checkout.')
    } finally {
      openingRef.current = false
      setOpening(false)
    }
  }

  const money = (amount: number) => payment && new Intl.NumberFormat('en-GH', {
    style: 'currency',
    currency: payment.currency,
  }).format(amount)

  return (
    <main className="qp-checkout-root qp-success-shell">
      <section className="qp-success-card">
        <p className="qp-success-eyebrow">{payment?.business || 'Sedifex'}</p>
        <h1>{payment?.paid ? 'Payment received' : 'Booking payment'}</h1>
        {payment && (
          <>
            <h2>{payment.service}</h2>
            {(payment.date || payment.time) && <p>{[payment.date, payment.time].filter(Boolean).join(' · ')}</p>}
            <p>Booking {payment.reference}</p>
            <p>Total {money(payment.amount)}</p>
            <p>Outstanding <strong>{money(payment.outstanding)}</strong></p>
            {payment.paid && <p>{payment.timeReleased
              ? 'Payment received. The checkout hold expired, so the business needs to arrange a time with you.'
              : payment.awaitingConfirmation ? 'Payment received. Your appointment is awaiting confirmation.'
                : 'Your payment has been confirmed.'}</p>}
            {payment.holdExpired && !payment.paid && <p>This checkout hold expired. If you have not paid, go back and choose a new time. If you already paid, do not pay again; wait for verification or contact the business.</p>}
            {!payment.paid && returning && (
              <>
                <p role="status">{checking ? 'Checking payment confirmation…' : 'Payment confirmation is still pending. If you were charged, contact the business before trying again.'}</p>
                <button className="qp-pay-button" type="button" disabled={checking} onClick={() => setRevision(value => value + 1)}>Check payment status</button>
              </>
            )}
            {payment.contactEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payment.contactEmail) && (
              <p><a href={`mailto:${payment.contactEmail}`}>Email the business</a></p>
            )}
            {payment.contactPhone && /^\+?[\d ()-]{7,25}$/.test(payment.contactPhone) && (
              <p><a href={`tel:${payment.contactPhone.replace(/[^\d+]/g, '')}`}>Call the business</a></p>
            )}
            {!payment.paid && !returning && (
              payment.payable ? (
                <button type="button" className="qp-pay-button" disabled={opening} onClick={() => void pay()}>
                  {opening ? 'Opening Paystack…' : `Pay ${money(payment.outstanding)}`}
                </button>
              ) : <p>This booking is unavailable for payment. Contact the business for help.</p>
            )}
          </>
        )}
        {!payment && !error && <p role="status">Loading booking…</p>}
        {error && <p role="alert">{error}</p>}
      </section>
    </main>
  )
}
