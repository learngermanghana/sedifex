import { createHash, randomUUID } from 'node:crypto'
import { FieldPath, Timestamp, type Firestore } from 'firebase-admin/firestore'
import { ToolError, availableSlot, iso } from './chatgpt-tools.js'
import { ownsStore } from './chatgpt-store-access.js'

type Row = Record<string, unknown>
const fail = (message: string): never => { throw new ToolError(message) }
const str = (value: unknown) => typeof value === 'string' ? value.trim() : ''
const key = (value: unknown) => {
  const id = str(value)
  if (value !== id || !/^[A-Za-z0-9_-]{1,180}$/.test(id) || /^__.*__$/.test(id)) return fail('Use an exact Sedifex identifier')
  return id
}
const fingerprint = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const channel = 'chatgpt_owner_booking'
const text = { type: 'string' }
const selection = { storeId: text, serviceId: text }
const inputs = { ...selection, slotId: text, customerName: text, customerEmail: text, customerPhone: text }
const required = ['storeId', 'serviceId', 'slotId', 'customerName']
function tool(name: string, description: string, properties: Row, required: string[], write = false) {
  return { name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false },
    securitySchemes: [{ type: 'oauth2', scopes: [write ? 'owner-bookings:create' : 'merchant-bookings:read'] }],
    annotations: { readOnlyHint: !write, destructiveHint: write, openWorldHint: write } }
}
export const ownerBookingTools = [
  tool('list_owner_booking_slots', 'For an owned Sedifex store, list real, available Ghana-time slots for an existing service. Continue with nextCursor. Only configured appointment slots are supported; never invent a slot or offer direct website-only hours.', { ...selection, cursor: text }, ['storeId', 'serviceId']),
  tool('preview_owner_booking', 'Preview one pending appointment for a customer in a slot returned by list_owner_booking_slots. Supply the customer name and one contact (email or phone). Show the exact contact, service, price, date, and Ghana time and ask the owner for explicit approval. Does not reserve the slot, send a message, or create checkout.', inputs, required),
  tool('create_owner_booking', 'After the owner explicitly approves the full preview, reserve that specific Sedifex appointment for the customer as pending approval. Reuse the exact preview inputs, previewRevision and a stable requestId on retries. Does not confirm the appointment, charge, issue checkout, or send a notification.', { ...inputs, previewRevision: text, requestId: text, confirmed: { type: 'boolean', enum: [true] } }, [...required, 'previewRevision', 'requestId', 'confirmed'], true),
]

function contact(args: Row) {
  const name = str(args.customerName), email = str(args.customerEmail), phone = str(args.customerPhone)
  if (!name || name.length > 160 || /[\u0000-\u001f\u007f]/.test(name) || Boolean(email) === Boolean(phone)
    || (email && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)))
    || (phone && (phone.length > 24 || !/^\+?[0-9][0-9() -]+$/.test(phone) || !/^\d{7,15}$/.test(phone.replace(/\D/g, ''))))) return fail('Provide the customer name and exactly one valid email or phone number')
  return { name, email: email || null, phone: phone || null }
}

function serviceDetails(data: Row | undefined, storeId: string) {
  if (!data || data.storeId !== storeId || data.itemType !== 'service'
    || ['draft', 'inactive', 'archived', 'deleted', 'removed', 'hidden'].includes(str(data.status).toLowerCase())
    || data.salesMode === 'request_quote' || data.serviceKind === 'quote_request') return fail('Active fixed-price service not found in this store')
  const name = str(data.name), duration = data.durationMinutes
  if (!name || typeof duration !== 'number' || !Number.isInteger(duration) || duration <= 0 || duration > 1440) return fail('This service needs a valid appointment duration in Sedifex')
  return { name, duration, data }
}
function selectedSlot(slot: Row | undefined, service: ReturnType<typeof serviceDetails>, storeId: string, serviceId: string) {
  if (!slot || slot.serviceId !== serviceId || (slot.storeId != null && slot.storeId !== storeId)) return fail('Exact service slot not found in this store')
  const timing = availableSlot(slot, serviceId, 1, service.duration)
  if (!['Africa/Accra', 'UTC', 'Etc/UTC'].includes(timing.timezone) || timing.startAt.slice(17) !== '00.000Z' || timing.endAt.slice(17) !== '00.000Z') return fail('This tool only supports Ghana-time appointment slots at minute boundaries')
  const amount = slot.price ?? service.data.price, currency = str(slot.currency) || str(service.data.currency)
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0 || amount > 100000000
    || Math.abs(Math.round(amount * 100) - amount * 100) > 1e-6 || !['GHS','USD'].includes(currency)) return fail('The slot has no valid price or currency; review it in Sedifex')
  return { serviceName: service.name, durationMinutes: service.duration, date: timing.startAt.slice(0, 10),
    time: timing.startAt.slice(11, 16), startAt: timing.startAt, endAt: timing.endAt, timezone: 'Africa/Accra',
    amount, currency, seatsRemaining: timing.seatsRemaining }
}

export async function executeOwnerBookingTool(db: Firestore, name: string, args: Row, uid?: string) {
  if (!uid) return fail('Store owner required')
  if (process.env.SEDIFEX_MCP_OWNER_BOOKING_ENABLED !== 'true') return fail('Owner booking creation is not enabled. Use the Sedifex booking dashboard.')
  const storeId = key(args.storeId), serviceId = key(args.serviceId)
  const storeRef = db.collection('stores').doc(storeId), product = db.collection('products').doc(serviceId)
  const slots = storeRef.collection('integrationAvailabilitySlots')
  const existingStore = await storeRef.get()
  if (!existingStore.exists || !await ownsStore(db, existingStore.data() || {}, storeId, uid)) return fail('Store owner required')
  if (name === 'list_owner_booking_slots') {
    const service = serviceDetails((await product.get()).data(), storeId)
    let query = slots.where('serviceId', '==', serviceId).orderBy(FieldPath.documentId()).limit(50)
    if (args.cursor) query = query.startAfter(key(args.cursor))
    const page = await query.get()
    return { storeId, serviceId, serviceName: service.name, timezone: 'Africa/Accra',
      slots: page.docs.flatMap(d => {
        try { return [{ slotId: d.id, ...selectedSlot(d.data(), service, storeId, serviceId) }] }
        catch (error) { if (error instanceof ToolError) return []; throw error }
      }), nextCursor: page.size === 50 ? page.docs[page.size - 1].id : null,
      directWebsiteAppointmentsSupported: false }
  }
  const slotId = key(args.slotId), slot = slots.doc(slotId), customer = contact(args)
  const previews = db.collection('chatgpt_owner_booking_previews')
  const previewData = (terms: ReturnType<typeof selectedSlot>, revision: string) => {
    const { seatsRemaining: _seats, ...approvedTerms } = terms
    return fingerprint([revision, uid, storeId, serviceId, slotId, customer, approvedTerms])
  }
  if (name === 'preview_owner_booking') {
    const [service, selected] = await Promise.all([product.get(), slot.get()])
    const terms = selectedSlot(selected.data(), serviceDetails(service.data(), storeId), storeId, serviceId)
    const previewRevision = randomUUID(), expiresAt = new Date(Date.now() + 10 * 60_000)
    await previews.doc(previewRevision).create({ fingerprint: previewData(terms, previewRevision), expiresAt })
    return { storeId, serviceId, slotId, customer, ...terms, previewRevision, expiresAt: expiresAt.toISOString(),
      bookingStatus: 'pending_approval', saved: false, paymentCollected: false, notificationSent: false }
  }
  const previewRevision = str(args.previewRevision), requestId = str(args.requestId)
  if (name !== 'create_owner_booking' || args.confirmed !== true
    || !/^[\w-]{8,100}$/.test(requestId) || !/^[a-f0-9-]{36}$/.test(previewRevision)) return fail('Explicit approval, the exact preview, and a stable requestId are required')
  const previousRef = db.collection('chatgpt_tool_requests').doc(fingerprint([uid, storeId, name, requestId]))
  const reqFingerprint = fingerprint([previewRevision, storeId, serviceId, slotId, customer])
  const previewRef = previews.doc(previewRevision)
  const ref = storeRef.collection('integrationBookings').doc()
  return db.runTransaction(async tx => {
    const [owner, previous] = await Promise.all([tx.get(storeRef), tx.get(previousRef)])
    if (!owner.exists || !await ownsStore(db, owner.data() || {}, storeId, uid, tx)) return fail('Store owner required')
    if (previous.exists) {
      if (previous.data()?.fingerprint !== reqFingerprint) return fail('requestId already used with different details')
      return { ...previous.data()?.result, duplicate: true }
    }
    const [preview, productSnap, slotSnap] = await Promise.all([tx.get(previewRef), tx.get(product), tx.get(slot)])
    const expires = Date.parse(iso(preview.data()?.expiresAt) || '')
    if (!Number.isFinite(expires) || expires <= Date.now()) return fail('The preview is missing or expired. Get a fresh preview and approval.')
    const terms = selectedSlot(slotSnap.data(), serviceDetails(productSnap.data(), storeId), storeId, serviceId)
    if (preview.data()?.fingerprint !== previewData(terms, previewRevision)) return fail('The contact, price, service or appointment changed. Get a fresh preview and approval.')
    const now = Timestamp.now(), reference = 'IB-' + ref.id.slice(0, 12).toUpperCase()
    const record = { bookingId: ref.id, reference, storeId, serviceId, slotId, serviceName: terms.serviceName,
      bookingDate: terms.date, bookingTime: terms.time, timezone: terms.timezone, startAt: terms.startAt, endAt: terms.endAt,
      appointmentDurationMinutes: terms.durationMinutes, quantity: 1, customer, createdBy: uid,
      source: 'integration', sourceChannel: channel, source_channel: channel, channel: 'ChatGPT',
      recordType: 'service_booking', syncStatus: 'not_ready', status: 'pending', bookingStatus: 'pending_approval',
      paymentAmount: terms.amount, amountOutstanding: terms.amount, currency: terms.currency, paymentStatus: 'pending', payment_status: 'pending',
      payment: { status: 'pending', amount: terms.amount, amountOutstanding: terms.amount, currency: terms.currency, confirmed: false },
      createdAt: now, updatedAt: now }
    const result = { bookingId: ref.id, reference, storeId, serviceId, slotId, serviceName: terms.serviceName,
      date: terms.date, time: terms.time, timezone: terms.timezone, amount: terms.amount, currency: terms.currency,
      bookingStatus: 'pending_approval', paymentCollected: false, notificationSent: false, checkoutCreated: false }
    tx.update(slot, { seatsBooked: (slotSnap.data()?.seatsBooked ?? 0) + 1, updatedAt: now })
    // Server-only provenance is committed before any booking triggers can fire.
    tx.create(db.collection('chatgpt_owner_booking_records').doc(ref.id), { storeId, createdBy: uid, createdAt: now })
    tx.create(ref, record)
    tx.create(db.collection('integrationBookings').doc(ref.id), record)
    tx.create(previousRef, { fingerprint: reqFingerprint, result, uid, storeId, createdAt: now })
    tx.delete(previewRef)
    return result
  })
}

