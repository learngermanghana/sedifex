import { useState } from 'react'
import { Link } from 'react-router-dom'
import { httpsCallable } from 'firebase/functions'
import { functions } from '../firebase'
import { useActiveStore } from '../hooks/useActiveStore'
import { useAuthUser } from '../hooks/useAuthUser'

const sources = [
  ['storeBookings', 'Workspace bookings'],
  ['rootBookings', 'Central booking copies'],
  ['storeOrders', 'Workspace service orders'],
  ['rootOrders', 'Central service-order copies'],
] as const
type Source = typeof sources[number][0]
type Counts = { scanned: number; protected: number; notDue: number; notesDue: number; contactDue: number }
type Preview = Counts & { nextCursor: string | null }
type Audit = Omit<Counts, 'notDue'> & { source: Source; createdAt: string }
const blank = (): Counts => ({ scanned: 0, protected: 0, notDue: 0, notesDue: 0, contactDue: 0 })

function PrivacyWorkspace({ storeId }: { storeId: string }) {
  const [source, setSource] = useState<Source>('storeBookings')
  const [counts, setCounts] = useState<Counts>(blank)
  const [cursor, setCursor] = useState<string | null>(null)
  const [started, setStarted] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [history, setHistory] = useState<Audit[] | null>(null)

  async function preview(reset: boolean) {
    if (busy) return
    setBusy(true); setError('')
    try {
      const call = httpsCallable<{ storeId: string; action: string; source: Source; cursor: string | null }, Preview>(functions, 'previewBookingPrivacy')
      const { data } = await call({ storeId, action: 'preview', source, cursor: reset ? null : cursor })
      setCounts(prev => {
        const prior = reset ? blank() : prev
        return { scanned: prior.scanned + data.scanned, protected: prior.protected + data.protected,
          notDue: prior.notDue + data.notDue, notesDue: prior.notesDue + data.notesDue,
          contactDue: prior.contactDue + data.contactDue }
      })
      setCursor(data.nextCursor); setStarted(true); setHistory(null)
    } catch {
      setError('Preview could not be loaded. Verify workspace owner access and that the privacy function is deployed.')
    } finally { setBusy(false) }
  }

  async function loadHistory() {
    if (busy) return
    setBusy(true); setError('')
    try {
      const call = httpsCallable<{ storeId: string; action: string }, { history: Audit[] }>(functions, 'previewBookingPrivacy')
      const { data } = await call({ storeId, action: 'history' })
      setHistory(data.history)
    } catch { setError('Could not load preview history. Workspace owner access is required.') }
    finally { setBusy(false) }
  }

  return (
    <main className="mx-auto max-w-4xl space-y-6 p-4 sm:p-6">
      <Link to="/account" className="text-sm font-medium text-violet-700">Back to Account</Link>
      <header><h1 className="text-2xl font-bold">Privacy &amp; Data Management</h1>
        <p className="mt-2 text-slate-600">Owner-only booking retention review. Run a preview monthly; no automatic deletion is enabled.</p></header>
      <section className="rounded-xl border bg-white p-4 space-y-3">
        <h2 className="font-semibold">Proposed retention periods</h2>
        <p>Optional notes: 90 days after closure. Contact information: 365 days after closure.</p>
        <p className="text-sm text-slate-600">Active bookings, outstanding balances, disputes, legal holds, ambiguous legacy data and missing closure dates are protected. Recent updates delay eligibility. Financial records are not deleted.</p>
        <p className="text-sm font-medium">Preview only — these periods are not yet enforced.</p>
      </section>
      <section className="rounded-xl border bg-white p-4 space-y-4">
        <h2 className="font-semibold">Retention preview</h2>
        <label className="block text-sm font-medium">Booking source
          <select className="mt-1 block w-full rounded-lg border p-2" value={source} disabled={busy}
            onChange={e => { setSource(e.target.value as Source); setCounts(blank()); setCursor(null); setStarted(false); setError('') }}>
            {sources.map(([value,label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="button button--primary" disabled={busy} onClick={() => void preview(true)}>{busy ? 'Working…' : 'Run preview'}</button>
          {cursor && <button type="button" className="button button--ghost" disabled={busy} onClick={() => void preview(false)}>Scan next page</button>}
        </div>
        {started && <>
          <p role="status" className="text-sm">{cursor ? 'Partial scan — more records available.' : 'Reached the end of this source.'} No booking records changed.</p>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {([['Scanned record copies', counts.scanned], ['Protected / review', counts.protected], ['Not due', counts.notDue], ['Notes only due', counts.notesDue], ['Contact & notes due', counts.contactDue]] as const).map(([label,n]) => <div className="rounded-lg bg-slate-50 p-3" key={label}><dt className="text-sm">{label}</dt><dd className="text-xl font-semibold">{n}</dd></div>)}
          </dl>
        </>}
        <p className="text-xs text-slate-600">Up to 100 records per request. Counts are record copies, not unique customers or bookings; mirrors may differ. Eligibility is a review indicator, not a deletion authorization.</p>
      </section>
      <section className="rounded-xl border bg-white p-4 space-y-3">
        <h2 className="font-semibold">Customer privacy requests</h2>
        <p className="text-sm">Verify the requester’s identity and booking reference before exporting, correcting or deleting information. Review associated customer records, all booking copies, payment obligations and configured external integrations.</p>
        <div className="flex flex-wrap gap-3"><Link to="/data-transfer" className="button button--ghost">Existing data export tools</Link><a className="button button--ghost" href="mailto:info@sedifex.com?subject=Booking%20privacy%20request">Request privacy assistance</a></div>
        <p className="text-xs text-slate-600">The export tools are workspace-level exports, not a complete individual data-access response. Do not send another customer’s information.</p>
      </section>
      <section className="rounded-xl border bg-white p-4 space-y-3">
        <h2 className="font-semibold">Preview audit history</h2>
        <button type="button" className="button button--ghost" disabled={busy} onClick={() => void loadHistory()}>Load latest previews</button>
        {history && (history.length ? <ul className="space-y-2">{history.map((entry,i) => <li key={i} className="rounded-lg bg-slate-50 p-3 text-sm"><strong>{sources.find(([id]) => id === entry.source)?.[1] ?? entry.source}</strong> · {new Date(entry.createdAt).toLocaleString()}<p>{entry.scanned} scanned · {entry.protected} protected · {entry.notesDue} notes due · {entry.contactDue} contact due</p></li>)}</ul> : <p>No previews recorded.</p>)}
      </section>
      {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-800">{error}</p>}
      <Link to="/privacy" className="text-sm text-violet-700">Read public privacy policy</Link>
    </main>
  )
}
export default function BookingPrivacyPage() {
  const { storeId, isLoading } = useActiveStore()
  const user = useAuthUser()
  if (isLoading) return <p className="p-4" role="status">Loading workspace…</p>
  if (!storeId || !user) return <p className="p-4">Select a workspace and sign in.</p>
  return <PrivacyWorkspace key={user.uid + ':' + storeId} storeId={storeId} />
}
