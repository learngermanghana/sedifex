import { useEffect, useState, type FormEvent } from 'react'
import { httpsCallable } from 'firebase/functions'
import { functions } from '../firebase'

const host = 'https://book.sedifex.com'
const valid = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) && value.length >= 3 && value.length <= 63
type LinkResult = { slug: string | null; suggestedSlug?: string }

export default function BookingShareLink({ storeId, canManage }: { storeId: string | null; canManage: boolean }) {
  const [slug, setSlug] = useState('')
  const [draft, setDraft] = useState('')
  const [ready, setReady] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [message, setMessage] = useState('')
  const bookingUrl = slug ? host + '/' + slug : storeId ? host + '/book/~' + encodeURIComponent(storeId) : ''
  useEffect(() => {
    if (!storeId || !canManage) return
    let active = true
    const load = httpsCallable<{ storeId: string; action: string }, LinkResult>(functions, 'manageBookingCollaboration')
    load({ storeId, action: 'bookingLink' }).then(({ data }) => {
      if (!active) return
      setSlug(valid(data.slug) ? data.slug : '')
      setDraft(valid(data.suggestedSlug) ? data.suggestedSlug : '')
      setReady(true)
    }).catch(() => {
      if (active) setMessage('A named link could not be loaded. You can still use the existing booking link.')
    })
    return () => { active = false }
  }, [storeId, canManage])
  async function claim(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canManage || !storeId || !ready || slug || submitting) return
    const requested = draft.trim()
    if (!valid(requested)) { setMessage('Use 3–63 lowercase letters, numbers and single hyphens.'); return }
    setSubmitting(true)
    setMessage('')
    try {
      const create = httpsCallable<{ storeId: string; action: string; slug: string }, LinkResult>(functions, 'manageBookingCollaboration')
      const { data } = await create({ storeId, action: 'claimBookingLink', slug: requested })
      if (data.slug !== requested) throw new Error('Invalid link result')
      setSlug(requested)
      setMessage('Named link saved. Your original booking link still works.')
    } catch (error) {
      setMessage(error instanceof Error && ['functions/already-exists','functions/failed-precondition','functions/invalid-argument'].includes((error as Error & {code?: string}).code || '')
        ? error.message
        : 'Could not save a named link. Your original booking link still works.')
    } finally {
      setSubmitting(false)
    }
  }
  return <section className="booking-share-panel">
    <h2>Your booking link</h2>
    <p>Share this link so customers can select a service and book directly.</p>
    <input aria-label="Your booking link" readOnly value={bookingUrl} />
    <div className="booking-share-actions">
      <button type="button" className="btn btn-secondary" disabled={!bookingUrl} onClick={async () => {
        try { await navigator.clipboard.writeText(bookingUrl); setMessage('Link copied.') }
        catch { setMessage('Select and copy the link manually.') }
      }}>Copy link</button>
      {bookingUrl && <>
        <a className="btn btn-secondary" href={bookingUrl} target="_blank" rel="noreferrer">Preview page</a>
        <a className="btn btn-secondary" href={'https://wa.me/?text=' + encodeURIComponent(bookingUrl)} target="_blank" rel="noreferrer">WhatsApp</a>
      </>}
    </div>
    {canManage && ready && !slug && <form className="booking-public-settings" onSubmit={event => void claim(event)}>
      <h3>Choose a named booking link</h3>
      <p>Use a recognisable name for your business. The named link is permanent and the old link will still work.</p>
      <label>Booking link name <input value={draft} onChange={event => setDraft(event.target.value)} maxLength={63}
        autoComplete="off" required disabled={submitting} placeholder="my-business" /></label>
      <button type="submit" className="btn btn-primary" disabled={submitting || !draft.trim()}>{submitting ? 'Saving…' : 'Save named link'}</button>
    </form>}
    <p role="status">{message}</p>
  </section>
}
