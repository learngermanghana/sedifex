import React, { useEffect, useMemo, useState } from 'react'
import { addDoc, collection, onSnapshot, orderBy, query, serverTimestamp, where } from 'firebase/firestore'
import { db } from '../firebase'
import { useActiveStore } from '../hooks/useActiveStore'
import { useAuthUser } from '../hooks/useAuthUser'
import './DonorManagement.css'

type DonorProfile = { id: string; name: string; email: string; phone: string; lifetimeGiving: number }
type DonationTx = { id: string; donorId: string; amount: number; date: string; status: string; reference: string; currency?: string }
type Pledge = { id: string; donorId: string; amount: number; cadence: string; nextDueOn: string; status: string }
type Ack = { id: string; donorId: string; channel: string; status: string; sentAt: string }
type Pipeline = { id: string; donorId: string; stage: string; value: number; nextStep: string }

const STAGES = ['identified', 'cultivation', 'proposal', 'committed', 'stewardship']

export default function Expenses() {
  const { storeId } = useActiveStore()
  const user = useAuthUser()
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [donors, setDonors] = useState<DonorProfile[]>([])
  const [history, setHistory] = useState<DonationTx[]>([])
  const [pledges, setPledges] = useState<Pledge[]>([])
  const [acks, setAcks] = useState<Ack[]>([])
  const [pipeline, setPipeline] = useState<Pipeline[]>([])
  const [selectedDonorId, setSelectedDonorId] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [saveNotice, setSaveNotice] = useState('')

  useEffect(() => {
    if (!storeId) return
    const q1 = query(collection(db, 'donor_profiles'), where('storeId', '==', storeId), orderBy('createdAt', 'desc'))
    const q2 = query(collection(db, 'fund_transactions'), where('storeId', '==', storeId), orderBy('createdAt', 'desc'))
    const q3 = query(collection(db, 'donor_pledges'), where('storeId', '==', storeId), orderBy('createdAt', 'desc'))
    const q4 = query(collection(db, 'donor_receipts'), where('storeId', '==', storeId), orderBy('createdAt', 'desc'))
    const q5 = query(collection(db, 'donor_pipeline'), where('storeId', '==', storeId), orderBy('createdAt', 'desc'))
    const u1 = onSnapshot(q1, s => setDonors(s.docs.map(d => ({ id: d.id, ...(d.data() as any) }))))
    const u2 = onSnapshot(q2, s => setHistory(s.docs.map(d => ({ id: d.id, ...(d.data() as any) }))))
    const u3 = onSnapshot(q3, s => setPledges(s.docs.map(d => ({ id: d.id, ...(d.data() as any) }))))
    const u4 = onSnapshot(q4, s => setAcks(s.docs.map(d => ({ id: d.id, ...(d.data() as any) }))))
    const u5 = onSnapshot(q5, s => setPipeline(s.docs.map(d => ({ id: d.id, ...(d.data() as any) }))))
    return () => { u1(); u2(); u3(); u4(); u5() }
  }, [storeId])

  async function addDonor(e: React.FormEvent) {
    e.preventDefault()
    if (!storeId || !user || !name.trim()) return
    setSaving(true)
    setSaveError('')
    setSaveNotice('')
    try {
      await addDoc(collection(db, 'donor_profiles'), {
        storeId, name: name.trim(), email: email.trim().toLowerCase(), phone: phone.trim(), lifetimeGiving: 0,
        createdAt: serverTimestamp(), createdBy: user.uid,
      })
      setName(''); setEmail(''); setPhone('')
      setSaveNotice('Donor saved.')
    } catch {
      setSaveError('Could not save this donor. Please try again.')
    } finally {
      setSaving(false)
    }
  }

  const donorNames = useMemo(() => new Map(donors.map(donor => [donor.id, donor.name])), [donors])
  const selectedHistory = useMemo(() => history.filter(h => !selectedDonorId || h.donorId === selectedDonorId), [history, selectedDonorId])

  return (
    <section className="page donor-management" aria-label="Donor management">
      <header>
        <h2 className="page__title">Donor Management</h2>
        <p className="page__subtitle">Review giving history and keep track of your donors.</p>
      </header>

      <section className="card donor-management__history" aria-labelledby="donor-history-heading">
        <div className="donor-management__history-header">
          <div>
            <h3 className="card__title" id="donor-history-heading">Giving history</h3>
            <p className="card__subtitle">Latest records, up to 25 per view.</p>
          </div>
          <label className="field donor-management__filter">
            <span className="field__label">Filter by donor</span>
            <select className="input" value={selectedDonorId} onChange={e => setSelectedDonorId(e.target.value)}>
              <option value="">All donors</option>
              {donors.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </label>
        </div>

        {!storeId ? <p className="donor-management__empty">Select a workspace to view giving history.</p>
          : selectedHistory.length === 0 ? <p className="donor-management__empty">{selectedDonorId ? 'No giving records for this donor.' : 'No giving records yet.'}</p>
          : <ul className="donor-management__records" aria-label="Giving records">
            {selectedHistory.slice(0, 25).map(h => (
              <li className="donor-management__record" key={h.id}>
                <div className="donor-management__person">
                  <strong>{donorNames.get(h.donorId) || 'Donor not linked'}</strong>
                  <span>{h.date || 'Date unavailable'}</span>
                </div>
                <div className="donor-management__amount">
                  <strong>{h.currency || 'GHS'} {Number(h.amount || 0).toFixed(2)}</strong>
                  <span className="donor-management__status">{(h.status || 'pending').replace(/[_-]+/g, ' ')}</span>
                </div>
                <span className="donor-management__reference">Ref: {h.reference || 'Not available'}</span>
              </li>
            ))}
          </ul>}
      </section>

      <details className="card donor-management__details">
        <summary><strong>Add donor</strong><span>{donors.length} saved</span></summary>
        <form onSubmit={addDonor} className="donor-management__form">
          <label className="field"><span className="field__label">Donor name</span>
            <input className="input" autoComplete="off" value={name} onChange={e => setName(e.target.value)} required />
          </label>
          <label className="field"><span className="field__label">Email (optional)</span>
            <input className="input" type="email" value={email} onChange={e => setEmail(e.target.value)} />
          </label>
          <label className="field"><span className="field__label">Phone (optional)</span>
            <input className="input" type="tel" value={phone} onChange={e => setPhone(e.target.value)} />
          </label>
          <button className="button button--primary" type="submit" disabled={saving || !storeId || !user}>{saving ? 'Saving…' : 'Save donor'}</button>
          {saveError && <p role="alert">{saveError}</p>}
          {saveNotice && <p role="status">{saveNotice}</p>}
        </form>
      </details>

      <details className="card donor-management__details">
        <summary><strong>More donor tools</strong><span>Pledges, receipts &amp; pipeline</span></summary>
        <div className="donor-management__tools">
          <section><h3>Recurring pledges</h3><p>{pledges.length} saved</p></section>
          <section><h3>Acknowledgements &amp; receipts</h3><p>{acks.length} records</p></section>
          <section><h3>Major donor pipeline</h3><p>{pipeline.length} opportunities</p><p>Stages: {STAGES.join(' → ')}</p></section>
        </div>
      </details>
    </section>
  )
}
