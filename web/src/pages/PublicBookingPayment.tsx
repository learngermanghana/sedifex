import { useEffect, useState } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import { httpsCallable } from 'firebase/functions'
import { functions } from '../firebase'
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
  payable: boolean
  checkoutUrl: string | null
}

const openPayment = httpsCallable<{ token: string; start?: boolean }, BookingPayment>(functions, 'openBookingPaymentLink')

export default function PublicBookingPayment() {
  const { token = '' } = useParams()
  const [searchParams] = useSearchParams()
  const returning = searchParams.get('returning') === '1'
  const [payment, setPayment] = useState<BookingPayment | null>(null)
  const [error, setError] = useState('')
  const [opening, setOpening] = useState(false)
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
    setOpening(true)
    setError('')
    try {
      const { data } = await openPayment({ token, start: true })
      setPayment(data)
      if (data.checkoutUrl) window.location.assign(data.checkoutUrl)
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Unable to open checkout.')
    } finally {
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
            {payment.paid && <p>Your payment has been confirmed.</p>}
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
