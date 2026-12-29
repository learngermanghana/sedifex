import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import type { Firestore } from 'firebase-admin/firestore'
import { ToolError } from './chatgpt-tools.js'

const fail = (message: string): never => { throw new ToolError(message) }
const digest = (s: string) => createHash('sha256').update(s).digest('hex')
const clean = (s: unknown) => typeof s === 'string' ? s.trim() : ''
const validId = (s: string) => /^[\w-]{1,180}$/.test(s)
const timeToLive = 5 * 60_000

type RecipientOutcome =
  | { status: 'accepted'; providerMessageId: string }
  | { status: 'rejected' | 'unverified' }

function withRecipients(result: Record<string, unknown>, phones: string[], batchReference: string) {
  // The approved input is sorted and bound to this request. Store the outcome
  // in that order so the audit record need not duplicate the phone numbers.
  const { outcomes, ...summary } = result
  const recipientOutcomes = Array.isArray(outcomes) && outcomes.length === phones.length
    ? phones.map((recipient, i) => ({ ...outcomes[i], recipient }))
    : undefined
  return { ...summary, batchReference, ...(recipientOutcomes ? { recipientOutcomes } : {}) }
}

export function smsInput(raw: Record<string, unknown>) {
  const storeId = clean(raw.storeId)
  const message = clean(raw.message)
  if (!validId(storeId) || !message || message.length > 480 || /[\x00-\x08\x0b-\x1f\x7f]/.test(message)) fail('Enter a store and a message of 1–480 characters.')
  if (!Array.isArray(raw.recipients) || !raw.recipients.length || raw.recipients.length > 25) return fail('Enter 1–25 authorized recipients.')
  const phones = raw.recipients.map((item: unknown) => {
    if (typeof item !== 'string' || !/^\+[0-9 ()-]+$/.test(item.trim())) return fail('Use international phone numbers, for example +233…')
    const phone = item.trim().replace(/[ ()-]/g, '')
    if (!/^\+[1-9]\d{7,14}$/.test(phone)) fail('Invalid phone number.')
    return phone
  })
  if (new Set(phones).size !== phones.length) fail('Remove duplicate phone numbers.')
  return { storeId, message, recipients: phones.sort() }
}

export function segments(message: string) {
  const basic = /^[@£$¥èéùìòÇ\nØøÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&'()*+,\-./0-9:;<=>?¡A-ZÄÖÑÜ§¿a-zäöñüà^{}\\\[~\]|€]*$/u.test(message)
  const size = basic ? message.length + (message.match(/[\^{}\\\[~\]|€]/g)?.length ?? 0) : message.length
  const [single, multiple] = basic ? [160, 153] : [70, 67]
  return size <= single ? 1 : Math.ceil(size / multiple)
}

function quote(store: Record<string, unknown> | undefined, uid: string, input: ReturnType<typeof smsInput>, config: Record<string, any> | undefined) {
  if (!store || store.ownerUid !== uid) return fail('Store owner required.')
  if (config?.enabled !== true) return fail('Manual SMS is not enabled for this store.')
  const sender = clean(config.senderId)
  if (!/^[a-zA-Z0-9]{3,11}$/.test(sender)) return fail('An approved Hubtel sender is required for this store.')
  const balance = typeof config.balance === 'number' && Number.isSafeInteger(config.balance) ? config.balance : 0
  const count = segments(input.message)
  const rates = config.rates
  const costs = input.recipients.map(phone => {
    const prefix = Object.keys(rates?.dialCodeToGroup ?? {}).filter(k => /^\d{1,6}$/.test(k) && phone.slice(1).startsWith(k)).sort((a,b) => b.length-a.length)[0]
    const group = prefix ? rates?.dialCodeToGroup?.[prefix] : phone.startsWith('+233') ? 'GH' : rates?.defaultGroup
    const rate = rates?.sms?.[group]?.perSegment
    if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) return fail('A verified SMS credit rate is not configured for a recipient.')
    return Math.ceil(rate * count)
  })
  const credits = costs.reduce((a,b)=>a+b,0)
  if (!Number.isSafeInteger(credits) || credits < 1 || credits > balance) return fail('Not enough SMS credits.')
  return { sender, credits, segments: count, balance }
}

export async function manualSms(db: Firestore, uid: string | undefined, raw: Record<string, unknown>, send: boolean) {
  if (!uid || !validId(uid)) return fail('Sign in as the store owner.')
  const input = smsInput(raw)
  const key = process.env.SEDIFEX_MANUAL_SMS_PREVIEW_SECRET?.trim()
  const clientId = process.env.HUBTEL_CLIENT_ID?.trim()
  const clientSecret = process.env.HUBTEL_CLIENT_SECRET?.trim()
  if (!key || key.length < 32 || !clientId || !clientSecret) return fail('Manual SMS is not configured.')
  const storeRef = db.collection('stores').doc(input.storeId)
  const ratesRef = db.collection('chatgpt_manual_sms_config').doc(input.storeId)
  const staffRef = db.collection('teamMembers').doc(uid)
  const sign = (at: number, q: {sender:string,credits:number}) =>
    createHmac('sha256', key).update(JSON.stringify([uid, input, q.sender, q.credits, at])).digest('hex')
  if (!send) {
    const [store, rates, member] = await db.getAll(storeRef, ratesRef, staffRef)
    if (member.data()?.role === 'staff') return fail('Store owner required.')
    const q = quote(store.data(), uid, input, rates.data())
    const previewAtMs = Date.now()
    return { ...input, ...q, previewAtMs, previewSignature: sign(previewAtMs, q), providerStatus: 'not_sent' }
  }
  const signature = clean(raw.previewSignature)
  const at = raw.previewAtMs
  if (raw.confirmed !== true || raw.authorizedRecipients !== true || typeof at !== 'number' || !Number.isSafeInteger(at) || at > Date.now() || Date.now() - at > timeToLive || !/^[a-f0-9]{64}$/.test(signature)) return fail('Confirm a fresh preview and that the recipients may receive this text.')
  const job = db.collection('chatgpt_manual_sms_requests').doc(digest(JSON.stringify([uid, input.storeId, signature])))
  const reserved = await db.runTransaction(async tx => {
    const [store, rates, member, existing] = await tx.getAll(storeRef, ratesRef, staffRef, job)
    const s = store.data()
    if (!s || s.ownerUid !== uid || member.data()?.role === 'staff') return fail('Store owner required.')
    if (existing.exists) {
      const prior = existing.data()
      if (typeof prior?.sender === 'string' &&
          !timingSafeEqual(Buffer.from(signature, 'hex'), Buffer.from(sign(at, { sender: prior.sender, credits: prior.credits }), 'hex'))) {
        return fail('The preview no longer matches.')
      }
      return { existing: prior?.result ?? { providerStatus:'already_submitted', message:'Do not retry this preview; the provider outcome may be pending.' } } as const
    }
    const q = quote(s, uid, input, rates.data())
    if (!timingSafeEqual(Buffer.from(signature, 'hex'), Buffer.from(sign(at,q), 'hex'))) return fail('The preview no longer matches. Preview again before sending.')
    tx.update(ratesRef, { balance: q.balance - q.credits })
    tx.create(job, { uid, storeId: input.storeId, credits: q.credits, sender: q.sender, recipientCount: input.recipients.length, state:'submitted', createdAt: new Date() })
    return { q } as const
  })
  if ('existing' in reserved) return withRecipients(reserved.existing, input.recipients, job.id)
  // Unknown outcomes are not retried or automatically refunded: the provider
  // might already have accepted a message despite a timeout or malformed reply.
  const outcomes = await Promise.all(input.recipients.map(async (to): Promise<RecipientOutcome> => {
    try {
      const url = new URL('https://smsc.hubtel.com/v1/messages/send')
      url.search = new URLSearchParams({ clientid:clientId, clientsecret:clientSecret, from:reserved.q.sender, to, content:input.message }).toString()
      const res = await fetch(url, { signal: AbortSignal.timeout(7_000), redirect:'error' })
      if (!res.ok) return { status: 'unverified' }
      const data = await res.json()
      const id = data?.messageId ?? data?.MessageId ?? data?.data?.messageId
      const status = data?.status ?? data?.Status ?? data?.data?.status
      const code = data?.responseCode ?? data?.ResponseCode
      const accepted = ['0','success'].includes(String(status).toLowerCase()) || ['0000','0','success'].includes(String(code).toLowerCase())
      if (accepted && typeof id === 'string' && id.trim().length > 0 && id.length <= 256) {
        return { status: 'accepted', providerMessageId: id }
      }
      if (!accepted && id == null && String(status).toLowerCase() === 'rejected') return { status: 'rejected' }
      return { status: 'unverified' }
    } catch { return { status: 'unverified' } }
  }))
  const accepted = outcomes.filter(outcome => outcome.status === 'accepted').length
  const rejected = outcomes.filter(outcome => outcome.status === 'rejected').length
  const result = { providerStatus: accepted === outcomes.length ? 'accepted' : 'review_required', accepted, rejected, unverified: outcomes.length - accepted - rejected, credits: reserved.q.credits, message: 'Provider acceptance is not delivery. Do not resend unverified texts without checking with support.' }
  await job.update({ state: 'reviewed', result: { ...result, outcomes }, finishedAt: new Date() })
  return withRecipients({ ...result, outcomes }, input.recipients, job.id)
}
