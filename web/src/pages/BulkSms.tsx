import { useRef, useState, type FormEvent } from 'react'
import { auth } from '../firebase'
import { useActiveStore } from '../hooks/useActiveStore'
import PageSection from '../layout/PageSection'

type Preview = { storeId:string; recipients:string[]; message:string; sender:string; credits:number; balance:number; segments:number; previewAtMs:number; previewSignature:string }
type Result = { providerStatus:string; accepted?:number; rejected?:number; unverified?:number; message?:string; batchReference?:string; recipientOutcomes?:{recipient:string; status:'accepted'|'rejected'|'unverified'; providerMessageId?:string}[] }

async function request<T>(data: object): Promise<T> {
  const token = await auth.currentUser?.getIdToken()
  if (!token) throw new Error('Sign in again.')
  const response = await fetch('/api/chatgpt?endpoint=manual-sms', {
    method:'POST', headers:{'Content-Type':'application/json', Authorization:'Bearer '+token},
    body:JSON.stringify(data),
  })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error || 'SMS request could not be verified.')
  return result
}

function SmsComposer({storeId}:{storeId:string}) {
  const [recipients, setRecipients] = useState('')
  const [message, setMessage] = useState('')
  const [review, setReview] = useState<Preview | null>(null)
  const [permission, setPermission] = useState(false)
  const [result, setResult] = useState<Result | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const submitting = useRef(false)
  async function act(event: FormEvent, send: boolean) {
    event.preventDefault()
    if (submitting.current || (send && (!review || !permission))) return
    submitting.current = true
    setBusy(true); setError('')
    try {
      if (send && review) {
        setReview(null); setPermission(false)
        setResult(await request<Result>({ ...review, action:'send', confirmed:true, authorizedRecipients:true }))
      } else {
        setResult(null)
        setReview(await request<Preview>({ storeId, action:'preview', message, recipients:recipients.split(/[\n,;]+/).map(x=>x.trim()).filter(Boolean) }))
      }
    } catch (e) {
      setError(send ? ((e instanceof Error ? e.message : 'SMS status unknown.') + ' Check before trying again.') : e instanceof Error ? e.message : 'Could not preview SMS.')
    } finally { setBusy(false); submitting.current = false }
  }
  return <div className="workspace-card">
    <p>Send a one-time text to one person or a list. Nothing is scheduled.</p>
    {error && <p role="alert">{error}</p>}
    {result && <section aria-label="SMS send results">
      <p role="status">{result.accepted != null ? `${result.accepted} accepted by the provider. ${result.rejected ?? 0} rejected. ${result.unverified} unverified. ` : ''}{result.message}</p>
      {result.recipientOutcomes && <ul>{result.recipientOutcomes.map(({recipient, status, providerMessageId}) =>
        <li key={recipient}>{recipient}: {status === 'accepted' ? 'Accepted by provider (delivery not confirmed)' : status === 'rejected' ? 'Rejected by provider' : 'Unverified; check before resending'}{providerMessageId && ` · Provider reference: ${providerMessageId}`}</li>
      )}</ul>}
      {result.batchReference && <details><summary>Batch reference for support</summary><code>{result.batchReference}</code></details>}
    </section>}
    {review ? <form onSubmit={e=>void act(e,true)}>
      <h2>Review SMS</h2>
      <p>From {review.sender} to {review.recipients.length} recipient(s). {review.credits} credits from a balance of {review.balance}.</p>
      <ul>{review.recipients.map(phone=><li key={phone}>{phone}</li>)}</ul>
      <p style={{whiteSpace:'pre-wrap'}}>{review.message}</p>
      <label><input type="checkbox" required checked={permission} onChange={e=>setPermission(e.target.checked)} /> These recipients may receive this text from my business.</label>
      <p><button type="button" className="button button--secondary" onClick={()=>{setReview(null);setPermission(false)}}>Edit</button>{' '}
      <button type="submit" className="button" disabled={!permission || busy}>Send SMS now</button></p>
    </form> : <form onSubmit={e=>void act(e,false)}>
      <p><label>Phone numbers (one per line, with country code)<br/><textarea rows={5} required value={recipients} onChange={e=>setRecipients(e.target.value)} placeholder="+233…" /></label></p>
      <p><label>Message<br/><textarea rows={5} required maxLength={480} value={message} onChange={e=>setMessage(e.target.value)} /></label></p>
      <button type="submit" className="button" disabled={busy}>{busy ? 'Working…' : 'Preview SMS'}</button>
    </form>}
  </div>
}

export default function BulkSms() {
  const { storeId } = useActiveStore()
  return <PageSection title="Bulk SMS">{storeId ? <SmsComposer key={storeId} storeId={storeId} /> : <p>Select a store to continue.</p>}</PageSection>
}
