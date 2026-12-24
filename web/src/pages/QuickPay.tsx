import { useEffect, useRef, useState, type FormEvent } from 'react'
import { httpsCallable } from 'firebase/functions'
import { Link } from 'react-router-dom'
import PaymentNavigation from '../components/PaymentNavigation'
import PageSection from '../layout/PageSection'
import { useActiveStore } from '../hooks/useActiveStore'
import { useMemberships } from '../hooks/useMemberships'
import { functions } from '../firebase'
import './QuickPay.css'

export type PaymentService = { id: string; name: string; currency: string; amountMinor: number }
type Catalog = { services: PaymentService[]; canEnterAmount: boolean; limited?: boolean }
type LinkResult = { url: string; reference: string; amountMinor: number | null; currency: string }
export type LinkInput = { storeId: string; requestId: string; mode: 'service' | 'manual' | 'donation'; serviceId?: string; description?: string; currency: string; amountMinor: number }

const listCatalog = (storeId: string) => httpsCallable<{ storeId: string }, Catalog>(functions, 'listMerchantPaymentServices')({ storeId }).then(r => r.data)
const generateLink = (input: LinkInput) => httpsCallable<LinkInput, LinkResult>(functions, 'createMerchantPaymentLink')(input).then(r => r.data)

function money(amountMinor: number, currency: string) {
  return new Intl.NumberFormat('en-GH', { style: 'currency', currency }).format(amountMinor / 100)
}

function customAmountMinor(value: string) {
  if (!/^\d{1,6}(?:\.\d{1,2})?$/.test(value)) return 0
  const minor = Math.round(Number(value) * 100)
  return minor >= 1 && minor <= 10_000_000 ? minor : 0
}

export function PaymentLinkForm({ storeId, catalog, generate = generateLink }: {
  storeId: string
  catalog: Catalog
  generate?: (input: LinkInput) => Promise<LinkResult>
}) {
  const [mode, setMode] = useState<'service' | 'manual' | 'donation'>('service')
  const [serviceId, setServiceId] = useState('')
  const [description, setDescription] = useState('')
  const [customAmount, setCustomAmount] = useState('')
  const [pending, setPending] = useState(false)
  const [result, setResult] = useState<LinkResult | null>(null)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const request = useRef<string | null>(null)
  const busy = useRef(false)
  const resultInput = useRef<HTMLInputElement>(null)
  const service = catalog.services.find(item => item.id === serviceId)
  const donation = mode === 'donation' && catalog.canEnterAmount
  const manual = (mode === 'manual' || donation) && catalog.canEnterAmount
  const amountMinor = manual ? customAmountMinor(customAmount) : service?.amountMinor ?? 0
  const currency = manual ? 'GHS' : service?.currency ?? 'GHS'

  function resetResult() {
    request.current = null
    setResult(null)
    setError('')
    setMessage('')
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy.current || result || amountMinor < 1 || (manual ? !description.trim() : !service)) return
    busy.current = true
    setPending(true)
    setError('')
    try {
      request.current ??= crypto.randomUUID()
      const next = await generate({ storeId, requestId: request.current, mode: donation ? 'donation' : manual ? 'manual' : 'service',
        description: manual ? description.trim() : undefined, serviceId: manual ? undefined : service?.id,
        currency, amountMinor })
      const url = new URL(next.url)
      if (url.origin !== 'https://checkout.paystack.com' || url.username || url.password) throw Error('The checkout link could not be verified.')
      setResult(next)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not generate a payment link. Try again.')
    } finally {
      busy.current = false
      setPending(false)
    }
  }

  async function copyLink() {
    if (!result) return
    try {
      await navigator.clipboard.writeText(result.url)
      setMessage('Payment link copied.')
    } catch {
      resultInput.current?.focus()
      resultInput.current?.select()
      setMessage('Link selected. Copy it to share.')
    }
  }

  return <section className="merchant-payment-link" aria-labelledby="quick-pay-form-heading">
    <h3 id="quick-pay-form-heading">Generate a payment link</h3>
    <form className="merchant-payment-link__form" onSubmit={handleSubmit}>
      <fieldset disabled={pending || !!result}>
        {catalog.canEnterAmount ? <label>Payment type
          <select value={mode} onChange={event => { setMode(event.target.value === 'donation' ? 'donation' : event.target.value === 'manual' ? 'manual' : 'service'); resetResult() }}>
            <option value="service">Select a service</option>
            <option value="manual">Custom charge</option>
            <option value="donation">Donation</option>
          </select>
        </label> : null}
        {manual ? <>
          <label>{donation ? 'Donation purpose' : 'What is this payment for?'}
            <input value={description} maxLength={160} required onChange={event => { setDescription(event.target.value); resetResult() }} placeholder={donation ? 'e.g. Community fund' : 'e.g. Project deposit'} />
          </label>
          <label>Amount (GHS)
            <input inputMode="decimal" required value={customAmount} onChange={event => { setCustomAmount(event.target.value); resetResult() }} placeholder="0.00" />
          </label>
        </> : <>
          <label>Service
            <select value={serviceId} required onChange={event => { setServiceId(event.target.value); resetResult() }}>
              <option value="">Choose a service</option>
              {catalog.services.map(item => <option key={item.id} value={item.id}>{item.name} · {money(item.amountMinor, item.currency)}</option>)}
            </select>
          </label>
          {!catalog.services.length ? <p>No priced services are available.</p> : null}
          {catalog.limited ? <p>Only the first catalog entries are shown.</p> : null}
        </>}
      </fieldset>
      {amountMinor > 0 ? <p className="merchant-payment-link__price">Amount <strong>{money(amountMinor, currency)}</strong></p> : null}
      {!result ? <>
        <p className="merchant-payment-link__note">{donation ? 'Paystack fees may apply. Paid donations appear in Donor Management.' : 'Paystack fees may apply. A payment link does not reserve an appointment.'}</p>
        <button className="button button--primary" type="submit" disabled={pending || !amountMinor || (manual && !description.trim())}>{pending ? 'Generating…' : 'Generate payment link'}</button>
      </> : null}
      {error ? <p role="alert">{error}</p> : null}
    </form>

    {result ? <div className="merchant-payment-link__result" aria-label="Checkout link ready">
      <strong>Link ready to share</strong>
      {result.amountMinor ? <p>Client pays {money(result.amountMinor, result.currency)} at checkout.</p> : null}
      <label>Paystack link <input ref={resultInput} value={result.url} readOnly /></label>
      <div className="merchant-payment-link__actions">
        <button className="button button--primary" type="button" onClick={copyLink}>Copy payment link</button>
        <button className="button button--secondary" type="button" onClick={resetResult}>Create another link</button>
      </div>
      <span role="status">{message}</span>
    </div> : null}
  </section>
}

function ReusableStorePaymentLink({ storeId }: { storeId: string }) {
  const url = 'https://pay.sedifex.com/s/' + encodeURIComponent(storeId) + '?mode=store'
  const linkInput = useRef<HTMLInputElement>(null)
  const [status, setStatus] = useState('')
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url)
      setStatus('Store payment link copied.')
    } catch {
      linkInput.current?.focus()
      linkInput.current?.select()
      setStatus('Link selected. Copy it to share.')
    }
  }
  return <section className="merchant-payment-link" aria-label="Store payment link">
    <h3>Share your store payment link</h3>
    <div className="merchant-payment-link__form">
      <p>Customers can choose an item or service and pay securely. No booking is needed to share this link.</p>
      <label>Store payment link<input ref={linkInput} value={url} readOnly /></label>
      <button className="button button--primary" type="button" onClick={copy}>Copy store payment link</button>
      <span role="status">{status}</span>
    </div>
  </section>
}

function WorkspacePaymentLinks({ storeId }: { storeId: string }) {
  const [catalog, setCatalog] = useState<Catalog | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    listCatalog(storeId).then(result => { if (active) setCatalog(result) }).catch(() => {
      if (active) setError('Could not load payment options. Refresh and try again.')
    })
    return () => { active = false }
  }, [storeId])
  if (error) return <p role="alert">{error}</p>
  return catalog ? <PaymentLinkForm storeId={storeId} catalog={catalog} /> : <p role="status">Loading payment options…</p>
}

export default function QuickPay() {
  const { storeId, isLoading } = useActiveStore()
  const { memberships } = useMemberships(storeId)
  const ownerTools = Boolean(storeId && memberships.some(member => member.storeId === storeId && member.role === 'owner'))

  return <PageSection title="Payments" subtitle="Create a link and let your client pay securely through Paystack.">
    <PaymentNavigation ownerTools={ownerTools} />
    {storeId ? (import.meta.env.VITE_SEDIFEX_MERCHANT_PAYMENT_LINKS_ENABLED === 'true'\n      ? <WorkspacePaymentLinks key={storeId} storeId={storeId} />\n      : <ReusableStorePaymentLink key={storeId} storeId={storeId} />) :
      <p role="status">{isLoading ? 'Loading workspace…' : 'Select a workspace to create a payment link.'}</p>}
    {ownerTools ? <p className="merchant-payment-link__history"><Link to="/reports/settlement">View payment history in Reports</Link></p> : null}
  </PageSection>
}
