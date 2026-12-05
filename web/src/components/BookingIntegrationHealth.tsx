import { useState } from 'react'
import { httpsCallable } from 'firebase/functions'
import { functions } from '../firebase'

type Health = {
  checked: number
  lastWebsiteBookingAtMs: number | null
  checkoutFailures: number
  syncFailures: number
  routingConfigured: boolean
  paymentVerified: boolean
  emailDeliveryStatuses: string[]
}

const loadHealth = httpsCallable<{ storeId: string; action: 'health' }, Health>(functions, 'manageBookingCollaboration')

export default function BookingIntegrationHealth({ storeId }: { storeId: string }) {
  const [health, setHealth] = useState<Health | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  async function load() {
    setLoading(true)
    setError('')
    try {
      const { data } = await loadHealth({ storeId, action: 'health' })
      setHealth(data)
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Unable to load diagnostics.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <section className="card stack gap-3">
      <h3>Booking integration health</h3>
      <button type="button" className="button button--outline" disabled={loading} onClick={() => void load()}>
        {loading ? 'Checking…' : 'Check recent booking activity'}
      </button>
      {error && <p role="alert">{error}</p>}
      {health && (
        <>
          <p>Based on the {health.checked} latest bookings loaded.</p>
          <ul>
            <li>Last website booking {health.lastWebsiteBookingAtMs ? new Date(health.lastWebsiteBookingAtMs).toLocaleString() : 'No recent activity'}</li>
            <li>Checkout failures {health.checkoutFailures}. Open the booking to review the balance and copy a recovery link.</li>
            <li>Merchant routing {health.routingConfigured ? 'Subaccount configured' : 'No subaccount found. Check Payment Settlement.'}</li>
            <li>Latest website booking payment {health.paymentVerified ? 'Verified' : 'No verification recorded'}</li>
            <li>Email delivery {health.emailDeliveryStatuses.length ? health.emailDeliveryStatuses.map(value => value.replace(/_/g, ' ')).join(', ') : 'No recent delivery record'}</li>
            <li>Sheet sync failures {health.syncFailures}. Check the Apps Script URL and matching webhook secret if failures recur.</li>
          </ul>
        </>
      )}
    </section>
  )
}
