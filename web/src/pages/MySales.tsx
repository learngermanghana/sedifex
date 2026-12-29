import { useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { httpsCallable } from 'firebase/functions'
import { functions } from '../firebase'
import { useActiveStore } from '../hooks/useActiveStore'
import StaffQuickPayButton from '../components/StaffQuickPayButton'
import './Sell.css'

type Sale = {
  reference: string
  source: 'pos' | 'quick_pay'
  date: number
  item: string
  amount: number
  currency: string
  paid: boolean
  collected?: number
  outstanding?: number
  status: string
}

type Sales = { rows: Sale[]; team: { uid: string; name: string }[] }

const listSales = httpsCallable<{ storeId: string; reference: string }, Sales>(functions, 'listMySales')
const assignSale = httpsCallable<{ storeId: string; reference: string; staffUid: string }, { ok: boolean }>(functions, 'assignStaffQuickPay')

export default function MySales() {
  const { storeId } = useActiveStore()
  const [sales, setSales] = useState<Sales | null>(null)
  const [reference, setReference] = useState('')
  const [search, setSearch] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [source, setSource] = useState('all')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [assigning, setAssigning] = useState(false)
  const [assignmentMessage, setAssignmentMessage] = useState('')

  useEffect(() => {
    let active = true
    setSales(null)
    setError('')
    setLoading(Boolean(storeId))
    if (storeId) {
      void listSales({ storeId, reference: search }).then(({ data }) => {
        if (active) setSales(data)
      }).catch(error => {
        if (active) setError(error instanceof Error ? error.message : 'Unable to load sales.')
      }).finally(() => {
        if (active) setLoading(false)
      })
    }
    return () => { active = false }
  }, [storeId, search, refresh])

  async function assign(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!storeId || assigning) return
    const form = event.currentTarget
    const fields = new FormData(form)
    setAssigning(true)
    setAssignmentMessage('')
    try {
      await assignSale({ storeId, reference: String(fields.get('reference')).trim(), staffUid: String(fields.get('staffUid')) })
      setAssignmentMessage('Quick Pay record assigned.')
      form.reset()
      setRefresh(value => value + 1)
    } catch (error) {
      setAssignmentMessage(error instanceof Error ? error.message : 'Assignment failed.')
    } finally {
      setAssigning(false)
    }
  }

  const rows = sales?.rows.filter(sale => source === 'all' || source === sale.source) ?? []
  const collected = new Map<string, number>()
  for (const sale of rows) {
    const received = sale.collected ?? (sale.paid ? sale.amount : 0)
    collected.set(sale.currency, (collected.get(sale.currency) ?? 0) + Math.round(received * 100))
  }

  return (
    <main className="page sell-page">
      <header className="page__header">
        <h1 className="page__title">My Sales</h1>
        <p className="page__subtitle">Your POS sales and Quick Pay transactions for the active store.</p>
      </header>
      <nav className="sell-page__workspace-tabs" aria-label="Sales workspace">
        <Link className="sell-page__workspace-tab" to="/sell">Sell</Link>
        <Link className="sell-page__workspace-tab is-active" to="/sell/history" aria-current="page">My Sales</Link>
        <StaffQuickPayButton storeId={storeId} />
      </nav>
      <form className="sell-page__workspace-tabs" onSubmit={event => {
        event.preventDefault()
        setSearch(reference.trim())
        setRefresh(value => value + 1)
      }}>
        <label>Payment reference <input type="search" value={reference} onChange={event => setReference(event.target.value)} /></label>
        <button className="btn btn-secondary" type="submit">Search</button>
        <label>Source <select value={source} onChange={event => setSource(event.target.value)}>
          <option value="all">All activity</option>
          <option value="pos">POS</option>
          <option value="quick_pay">Quick Pay</option>
        </select></label>
        <button className="btn btn-secondary" type="button" onClick={() => setRefresh(value => value + 1)}>Refresh</button>
      </form>
      {loading && <p role="status">Loading your sales…</p>}
      {error && <p role="alert">{error}</p>}
      {!loading && !error && !rows.length && <p>{search ? 'No matching transaction in your sales.' : 'No sales to show for this store.'}</p>}
      {rows.length > 0 && (
        <div style={{ overflowX: 'auto' }}>
          <p>Collected in these results {Array.from(collected, ([currency, amount]) =>
            new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(amount / 100)).join(' · ') || '0'}</p>
          <table className="table">
            <caption>{search ? 'Matching transaction' : 'Recent sales and payments'}</caption>
            <thead><tr><th>Reference</th><th>Item</th><th>Source</th><th>Date</th><th>Amount</th><th>Status</th></tr></thead>
            <tbody>{rows.map(sale => (
              <tr key={`${sale.source}:${sale.reference}`}>
                <td>{sale.reference}</td>
                <td>{sale.item}</td>
                <td>{sale.source === 'pos' ? 'POS' : 'Quick Pay'}</td>
                <td>{sale.date ? new Date(sale.date).toLocaleString() : '—'}</td>
                <td>{new Intl.NumberFormat(undefined, { style: 'currency', currency: sale.currency }).format(sale.amount)}</td>
                <td>
                  {sale.status}
                  {sale.outstanding != null && sale.outstanding > 0 && (
                    <div style={{ fontSize: '0.85rem', marginTop: 4 }}>
                      Collected {sale.currency} {(sale.collected ?? 0).toFixed(2)}
                      <br />Outstanding {sale.currency} {sale.outstanding.toFixed(2)}
                    </div>
                  )}
                </td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {Boolean(sales?.team.length) && (
        <section>
          <h2>Assign a Quick Pay record</h2>
          <form className="sell-page__workspace-tabs" onSubmit={event => void assign(event)}>
            <label>Payment reference <input name="reference" required /></label>
            <label>Team member <select name="staffUid" required defaultValue="">
              <option value="" disabled>Select team member</option>
              {sales?.team.map(member => <option key={member.uid} value={member.uid}>{member.name}</option>)}
            </select></label>
            <button className="btn btn-secondary" type="submit" disabled={assigning}>{assigning ? 'Assigning…' : 'Assign record'}</button>
          </form>
          {assignmentMessage && <p role="status">{assignmentMessage}</p>}
          <Link to="/reports/pos-sales">Open store POS report</Link>
        </section>
      )}
    </main>
  )
}
