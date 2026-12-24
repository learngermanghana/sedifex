import { useEffect, useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useActiveStore } from '../hooks/useActiveStore'
import { useAuthUser } from '../hooks/useAuthUser'
import './StudentIdCard.css'

type Card = { studentName: string; schoolName: string; studentCode: string; course: string; photoBase64: string | null }
const MAX_INPUT_BYTES = 8 * 1024 * 1024
const MAX_PHOTO_BYTES = 220 * 1024

export async function prepareCardPhoto(file: File): Promise<string> {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || !file.size || file.size > MAX_INPUT_BYTES) {
    throw new Error('Choose a JPEG, PNG or WebP photo under 8 MB.')
  }
  const image = await createImageBitmap(file)
  try {
    if (!image.width || !image.height || image.width * image.height > 25_000_000) throw new Error('Choose a smaller photo.')
    const ratio = Math.min(1, 640 / Math.max(image.width, image.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(image.width * ratio))
    canvas.height = Math.max(1, Math.round(image.height * ratio))
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Photo conversion is unavailable. Try a supported browser.')
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    for (const quality of [0.86, 0.7, 0.53, 0.38]) {
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', quality))
      if (!blob || blob.type !== 'image/jpeg' || blob.size > MAX_PHOTO_BYTES) continue
      return await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => {
          const data = typeof reader.result === 'string' && /^data:image\/jpeg;base64,(.+)$/.exec(reader.result)?.[1]
          data ? resolve(data) : reject(new Error('Could not prepare photo.'))
        }
        reader.onerror = () => reject(new Error('Could not read the photo.'))
        reader.readAsDataURL(blob)
      })
    }
    throw new Error('The photo is too large after conversion. Crop it and try again.')
  } finally { image.close() }
}

function PrivateCard({ storeId, studentId, getToken }: {
  storeId: string; studentId: string; getToken: () => Promise<string>
}) {
  const [card, setCard] = useState<Card | null>(null)
  const [prepared, setPrepared] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [confirmRemoval, setConfirmRemoval] = useState(false)
  const url = '/api/private-student-card?' + new URLSearchParams({ storeId, studentId })

  async function request(method = 'GET', photoBase64?: string, signal?: AbortSignal) {
    const response = await fetch(url, { method, signal, cache: 'no-store', headers: {
      Authorization: 'Bearer ' + await getToken(), ...(photoBase64 ? { 'Content-Type': 'application/json' } : {}),
    }, body: photoBase64 ? JSON.stringify({ photoBase64 }) : undefined })
    const result = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(result.error || 'Could not open the private card.')
    return result
  }

  useEffect(() => {
    const controller = new AbortController()
    void request('GET', undefined, controller.signal).then(data => { if (!controller.signal.aborted) setCard(data) })
      .catch(reason => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'Could not open the private card.') })
    return () => controller.abort()
    // Component is keyed by user, store and student so profile switches reset all private state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function save(event: FormEvent) {
    event.preventDefault()
    if (!card || !prepared || busy) return
    setBusy(true); setError(''); setMessage('')
    try {
      await request('POST', prepared)
      setCard({ ...card, photoBase64: prepared })
      setPrepared(null)
      setMessage('Photo saved privately.')
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not save the photo.') }
    finally { setBusy(false) }
  }

  async function remove() {
    if (!card || !confirmRemoval || busy) return
    setBusy(true); setError(''); setMessage('')
    try {
      await request('DELETE')
      setCard({ ...card, photoBase64: null })
      setPrepared(null); setConfirmRemoval(false)
      setMessage('Private photo removed.')
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not remove the photo.') }
    finally { setBusy(false) }
  }

  return <main className="student-id-workspace">
    <Link to="/students">Back to Students</Link>
    <h1>Private student ID card</h1>
    <p>This card is visible only to the store owner. Nothing is shared or issued automatically.</p>
    {error && <p role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    {!card && !error && <p role="status">Opening the private card…</p>}
    {card && <>
      <article className="student-id-print" aria-label="Student ID card preview">
        <header><strong>{card.schoolName || 'School'}</strong><span>Student ID card</span></header>
        <div className="student-id-details">
          {card.photoBase64 ? <img src={'data:image/jpeg;base64,' + card.photoBase64} alt="Student portrait"/> :
            <div className="student-id-placeholder">No photo</div>}
          <div><strong>{card.studentName || 'Student'}</strong><p>ID: {card.studentCode || 'Not set'}</p>
            {card.course && <p>{card.course}</p>}
          </div>
        </div>
      </article>
      <p className="student-id-private-note">Only school, name, student code, course and photo appear on the card.</p>
      <form onSubmit={save}>
        <label htmlFor="student-id-photo">Upload a student photo</label>
        <input id="student-id-photo" type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={e => {
          const file = e.currentTarget.files?.[0]
          e.currentTarget.value = ''
          setPrepared(null); setError(''); setMessage(''); setConfirmRemoval(false)
          if (!file) return
          setBusy(true)
          void prepareCardPhoto(file).then(setPrepared)
            .catch(reason => setError(reason instanceof Error ? reason.message : 'Could not prepare a photo.'))
            .finally(() => setBusy(false))
        }}/>
        {prepared && <><img className="student-id-pending-photo" src={'data:image/jpeg;base64,' + prepared} alt="New photo, not yet saved"/>
          <button className="button" type="submit" disabled={busy}>Save photo privately</button>
          <button className="button" type="button" disabled={busy} onClick={() => setPrepared(null)}>Cancel photo change</button></>}
      </form>
      {card.photoBase64 && (confirmRemoval
        ? <div><p>Remove this saved photo from the card?</p>
          <button className="button" type="button" onClick={() => void remove()} disabled={busy}>Confirm remove photo</button>{' '}
          <button className="button" type="button" onClick={() => setConfirmRemoval(false)} disabled={busy}>Keep photo</button></div>
        : <button className="button" type="button" onClick={() => setConfirmRemoval(true)} disabled={busy}>Remove saved photo</button>)}
      <button className="button button--primary" type="button" disabled={busy || !card.studentCode || !card.studentName || !card.schoolName || !card.photoBase64 || !!prepared}
        onClick={() => window.print()}>Print card / Save PDF</button>
      {(!card.studentCode || !card.studentName || !card.schoolName || !card.photoBase64) &&
        <p>Add a saved photo and make sure the school name, student name and code are set before printing.</p>}
    </>}
  </main>
}

export default function StudentIdCard() {
  const { studentId } = useParams()
  const { storeId, isLoading, error } = useActiveStore()
  const user = useAuthUser()
  if (isLoading) return <main><p role="status">Loading the workspace…</p></main>
  if (error || !user || !storeId || !studentId) return <main><p role="alert">Select the student’s owned workspace first.</p><Link to="/students">Back to Students</Link></main>
  return <PrivateCard key={user.uid + ':' + storeId + ':' + studentId} storeId={storeId} studentId={studentId} getToken={() => user.getIdToken()}/>
}
