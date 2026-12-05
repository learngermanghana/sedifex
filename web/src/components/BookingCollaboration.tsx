import { useEffect, useState, type FormEvent } from 'react'
import { httpsCallable } from 'firebase/functions'
import { functions } from '../firebase'

type Collaboration = {
  assignedStaffUid: string
  assignedStaffName: string
  canAssign: boolean
  team: { uid: string; name: string }[]
  activity: { id: string; actor: string; message: string; createdAtMs: number | null }[]
}

const manage = httpsCallable<
  { storeId: string; bookingId: string; action: 'load' | 'note' | 'assign' | 'verify' | 'resend'; requestId?: string; kind?: string; note?: string; staffUid?: string },
  Collaboration | { ok: boolean } | { verified: boolean } | { accepted: boolean }
>(functions, 'manageBookingCollaboration')

export default function BookingCollaboration({ storeId, bookingId }: { storeId: string; bookingId: string }) {
  const [current, setCurrent] = useState<Collaboration | null>(null)
  const [revision, setRevision] = useState(0)
  const [note, setNote] = useState('')
  const [staffUid, setStaffUid] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [paymentMessage, setPaymentMessage] = useState('')
  const [emailKind, setEmailKind] = useState('update')
  const [emailMessage, setEmailMessage] = useState('')

  useEffect(() => {
    let active = true
    void manage({ storeId, bookingId, action: 'load' }).then(({ data }) => {
      if (active && 'team' in data) {
        setCurrent(data)
        setStaffUid(data.assignedStaffUid)
      }
    }).catch(error => {
      if (active) setError(error instanceof Error ? error.message : 'Unable to load booking activity.')
    })
    return () => { active = false }
  }, [storeId, bookingId, revision])

  async function save(event: FormEvent<HTMLFormElement>, action: 'note' | 'assign') {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await manage({ storeId, bookingId, action, note, staffUid })
      if (action === 'note') setNote('')
      setRevision(value => value + 1)
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Unable to update the booking.')
    } finally {
      setBusy(false)
    }
  }

  async function verify() {
    setBusy(true)
    setError('')
    setPaymentMessage('')
    try {
      const { data } = await manage({ storeId, bookingId, action: 'verify' })
      setPaymentMessage('verified' in data && data.verified ? 'Payment verified. Reopen this booking to see the updated balance.' : 'Paystack has not confirmed payment.')
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Unable to verify payment.')
    } finally {
      setBusy(false)
    }
  }
  async function resend(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setEmailMessage('')
    try {
      const { data } = await manage({ storeId, bookingId, action: 'resend', kind: emailKind, requestId: crypto.randomUUID() })
      setEmailMessage('accepted' in data && data.accepted ? 'Email accepted by the sender.' : 'Delivery was not confirmed. Check the email diagnostics before retrying.')
    } catch (error) {
      setEmailMessage(error instanceof Error ? error.message : 'Unable to resend the booking email.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="card stack gap-3" aria-label="Booking collaboration">
      <h2>Team handover</h2>
      {current && <button type="button" className="button button--outline" disabled={busy} onClick={() => void verify()}>Verify Paystack payment</button>}
      {paymentMessage && <p role="status">{paymentMessage}</p>}
      {current && <form className="stack gap-2" onSubmit={event => void resend(event)}>
        <label>Customer email <select value={emailKind} onChange={event => setEmailKind(event.target.value)}>
          <option value="update">Latest booking update or receipt</option>
          <option value="payment">Outstanding payment reminder</option>
          <option value="appointment">Appointment reminder</option>
        </select></label>
        <button type="submit" className="button button--outline" disabled={busy}>Resend customer email</button>
      </form>}
      {emailMessage && <p role="status">{emailMessage}</p>}
      {error && <p role="alert">{error}</p>}
      {current && (
        <>
          <p>{current.assignedStaffName ? `Assigned to ${current.assignedStaffName}` : 'Unassigned'}</p>
          {current.canAssign && (
            <form className="stack gap-2" onSubmit={event => void save(event, 'assign')}>
              <label>Assigned staff <select value={staffUid} onChange={event => setStaffUid(event.target.value)}>
                <option value="">Unassigned</option>
                {current.team.map(member => <option key={member.uid} value={member.uid}>{member.name}</option>)}
              </select></label>
              <button type="submit" className="button button--outline" disabled={busy || staffUid === current.assignedStaffUid}>Save assignment</button>
            </form>
          )}
          <form className="stack gap-2" onSubmit={event => void save(event, 'note')}>
            <label>Internal note <textarea value={note} onChange={event => setNote(event.target.value)} maxLength={1500} rows={3} required /></label>
            <button type="submit" className="button button--outline" disabled={busy || !note.trim()}>Add note</button>
          </form>
          {current.activity.length > 0 && (
            <ol className="stack gap-2">
              {current.activity.map(entry => (
                <li key={entry.id}><strong>{entry.actor}</strong>{entry.createdAtMs && <small> · {new Date(entry.createdAtMs).toLocaleString()}</small>}<p>{entry.message}</p></li>
              ))}
            </ol>
          )}
        </>
      )}
    </section>
  )
}
