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

  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout>
    setPayment(null)
    setError('')
    setChecking(returning)

    async function load(attempt = 0) {
      try {
        const { data } = await openPayment({ token })
        if (!active) return
        setPayment(data)
        if (returning && !data.paid && attempt < 8) {
          timer = setTimeout(() => void load(attempt + 1), 2500)
        } else {
          setChecking(false)
        }
      } catch (error) {
        if (!active) return
        setChecking(false)
        setError(error instanceof Error ? error.message : 'Unable to load this payment link.')
      }
    }
    void load()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [returning, token])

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

  const total = payment && new Intl.NumberFormat('en-GH', {
    style: 'currency',
    currency: payment.currency,
  }).format(payment.amount)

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
            <p><strong>{total}</strong></p>
            {payment.paid && <p>Your payment has been confirmed.</p>}
            {!payment.paid && returning && (
              <p role="status">{checking ? 'Checking payment confirmation…' : 'Payment confirmation is still pending. If you were charged, contact the business before trying again.'}</p>
            )}
            {!payment.paid && !returning && (
              payment.payable ? (
                <button type="button" className="qp-pay-button" disabled={opening} onClick={() => void pay()}>
                  {opening ? 'Opening Paystack…' : `Pay ${total}`}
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
