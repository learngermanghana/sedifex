import * as functions from 'firebase-functions/v1'
import { awaitsOnlineBookingPayment, onlineBookingHoldExpired, BOOKING_CHECKOUT_HOLD_MS } from './paidBookingVisibility'
import { paymentErrorFields } from './paymentDiagnostics'
import { defineString } from 'firebase-functions/params'
import { createHash } from 'crypto'
import { admin, defaultDb } from './firestore'
import { createMerchantCheckout } from './integrationQuickPayCheckoutCreate'
import { getOrCreateBookingPaymentLink } from './bookingPaymentLinks'
import { appointmentServiceKey, appointmentPolicy, appointmentTimes, validDate, APPOINTMENT_DAY_LIMIT, allowAvailabilityRead, cachedTimes, rememberTimes, invalidateAppointmentDay, publicAppointmentMode, publicAppointmentPolicy, type PublicAppointmentMode } from './appointmentAvailability'

const INTEGRATION_CONTRACT_VERSION = defineString('INTEGRATION_CONTRACT_VERSION', {
  default: '2026-04-13',
})
const SEDIFEX_INTEGRATION_API_KEY = defineString('SEDIFEX_INTEGRATION_API_KEY', { default: '' })

type BookingRequestBody = {
  serviceId?: unknown
  service_id?: unknown
  slotId?: unknown
  customer?: unknown
  quantity?: unknown
  notes?: unknown
  bookingDate?: unknown
  bookingTime?: unknown
  branchLocationId?: unknown
  branchLocationName?: unknown
  preferredBranch?: unknown
  paymentMethod?: unknown
  paymentAmount?: unknown
  paymentStatus?: unknown
  payment_status?: unknown
  paymentCollectionMode?: unknown
  paymentOption?: unknown
  depositAmount?: unknown
  amountOutstanding?: unknown
  serviceName?: unknown
  attributes?: unknown
  status?: unknown
  source?: unknown
  sourceChannel?: unknown
  source_channel?: unknown
  initializePayment?: unknown
  idempotencyKey?: unknown
  returnUrl?: unknown
  return_url?: unknown
}

const BOOKING_ABUSE_WINDOW_MS = 10 * 60 * 1000
const BOOKING_DUPLICATE_WINDOW_MS = 2 * 60 * 1000
const BOOKING_MAX_REQUESTS_PER_WINDOW = 30

function normalizedIdentity(value: string) {
  return value.toLowerCase().replace(/\s+/g, ' ').trim()
}

function validEmail(value: string) {
  if (!value || value.length > 240) return false
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/i.test(value)
}

function requestIp(req: functions.https.Request) {
  const forwarded = clean(req.get('x-forwarded-for'), 500).split(',')[0]?.trim()
  return forwarded || clean(req.ip, 120) || 'unknown'
}

function abuseHash(value: string) {
  return createHash('sha256').update(value).digest('hex')
}

function bookingFingerprint(input: {
  storeId: string
  serviceId: string
  slotId: string
  customerEmail: string
  customerPhone: string
  bookingDate: string
  bookingTime: string
}) {
  return abuseHash([
    input.storeId,
    input.serviceId,
    input.slotId,
    normalizedIdentity(input.customerEmail),
    normalizedIdentity(input.customerPhone),
    input.bookingDate,
    input.bookingTime,
  ].join('|'))
}

async function assertBookingNotAbusive(input: {
  req: functions.https.Request
  storeId: string
  sourceChannel: string
  serviceId: string
  slotId: string
  customerName: string
  customerEmail: string
  customerPhone: string
  bookingDate: string
  bookingTime: string
}) {
  // Staff/internal integrations remain compatible. Website-originated traffic gets
  // conservative server-side protection even when the client website cannot be changed.
  const websiteSource = ['client_website', 'client-website', 'website', 'website_booking_form'].includes(input.sourceChannel.toLowerCase())
  if (!websiteSource) return { ok: true as const }

  if (!input.customerName || (!input.customerEmail && !input.customerPhone)) {
    return { ok: false as const, status: 400, error: 'invalid-customer-contact' }
  }
  if (input.customerEmail && !validEmail(input.customerEmail)) {
    return { ok: false as const, status: 400, error: 'invalid-customer-email' }
  }

  const nowMs = Date.now()
  const ipHash = abuseHash(`${input.storeId}|${requestIp(input.req)}`)
  const fingerprint = bookingFingerprint(input)
  const guardRef = defaultDb.collection('bookingAbuseGuards').doc(`${input.storeId}_${ipHash.slice(0, 32)}`)
  const duplicateRef = defaultDb.collection('bookingAbuseDuplicates').doc(`${input.storeId}_${fingerprint.slice(0, 32)}`)

  return defaultDb.runTransaction(async tx => {
    const [guardSnap, duplicateSnap] = await Promise.all([tx.get(guardRef), tx.get(duplicateRef)])
    const guard = (guardSnap.data() ?? {}) as Record<string, unknown>
    const duplicate = (duplicateSnap.data() ?? {}) as Record<string, unknown>
    const windowStartedAt = toNumber(guard.windowStartedAtMs, 0)
    const inWindow = windowStartedAt > 0 && nowMs - windowStartedAt < BOOKING_ABUSE_WINDOW_MS
    const requestCount = inWindow ? Math.max(0, Math.floor(toNumber(guard.requestCount, 0))) : 0

    if (requestCount >= BOOKING_MAX_REQUESTS_PER_WINDOW) {
      return { ok: false as const, status: 429, error: 'booking-rate-limited' }
    }

    const lastAcceptedAtMs = toNumber(duplicate.lastAcceptedAtMs, 0)
    if (lastAcceptedAtMs > 0 && nowMs - lastAcceptedAtMs < BOOKING_DUPLICATE_WINDOW_MS) {
      return { ok: false as const, status: 429, error: 'duplicate-booking-submission' }
    }

    tx.set(guardRef, {
      storeId: input.storeId,
      ipHash,
      windowStartedAtMs: inWindow ? windowStartedAt : nowMs,
      requestCount: requestCount + 1,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      expiresAt: admin.firestore.Timestamp.fromMillis(nowMs + BOOKING_ABUSE_WINDOW_MS * 2),
    }, { merge: true })

    tx.set(duplicateRef, {
      storeId: input.storeId,
      fingerprint,
      lastAcceptedAtMs: nowMs,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      expiresAt: admin.firestore.Timestamp.fromMillis(nowMs + BOOKING_DUPLICATE_WINDOW_MS * 2),
    }, { merge: true })

    return { ok: true as const }
  })
}

function clean(value: unknown, max = 500) {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}


function normalizeServiceId(rawValue: unknown) {
  return appointmentServiceKey(clean(rawValue, 220))
}

function setCors(res: functions.Response) {
  res.set('Access-Control-Allow-Origin', '*')
  res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-api-key, x-sedifex-api-key, api-key, X-Sedifex-Contract-Version')
  res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
}

function assertContract(req: functions.https.Request, res: functions.Response) {
  const expected = INTEGRATION_CONTRACT_VERSION.value() || '2026-04-13'
  const received = clean(req.get('x-sedifex-contract-version'), 80)
  res.set('x-sedifex-contract-version', expected)
  res.set('x-sedifex-request-id', `${Date.now()}-${Math.random().toString(36).slice(2)}`)
  if (received && received !== expected) {
    res.status(400).json({ error: 'contract-version-mismatch', expectedVersion: expected, receivedVersion: received })
    return false
  }
  return true
}

function toNumber(value: unknown, fallback = 0) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

function booleanFlag(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value
  const normalized = clean(value, 40).toLowerCase()
  if (['1', 'true', 'yes', 'y', 'on'].includes(normalized)) return true
  if (['0', 'false', 'no', 'n', 'off'].includes(normalized)) return false
  return null
}

function shouldInitializeBookingPayment(input: {
  initializePayment: unknown
  paymentAmount: number
  customerEmail: string
}) {
  const explicit = booleanFlag(input.initializePayment)
  return explicit === true && input.paymentAmount > 0 && Boolean(input.customerEmail)
}

export function validHttpsUrl(value: unknown) {
  const candidate = clean(value, 2000)
  if (!candidate) return null
  try {
    const parsed = new URL(candidate)
    return parsed.protocol === 'https:' ? parsed.toString() : null
  } catch (_error) {
    return null
  }
}

export async function initializeBookingCheckout(input: {
  req: functions.https.Request
  storeId: string
  bookingId: string
  bookingReference: string
  serviceId: string
  serviceName: string
  customer: { name: string; email: string; phone: string }
  amount: number
  currency: string
  returnUrl: string
  sourceChannel: string
  paymentReference?: string
  quantity?: number
}) {
  // Use the same checkout implementation in-process: no cross-function HTTP dependency.
  const checkoutBody = {
      storeId: input.storeId,
      bookingId: input.bookingId,
      reference: input.paymentReference || input.bookingReference,
      amount: input.amount,
      currency: input.currency || 'GHS',
      customer: input.customer,
      serviceName: input.serviceName || null,
      itemName: input.serviceName || null,
      accountingType: 'booking',
      itemType: 'service',
      items: input.serviceId ? [{ itemId: input.serviceId, itemType: 'service', quantity: input.quantity || 1 }] : [],
      sourceChannel: 'integration_checkout',
      sourceLabel: 'Website booking checkout',
      returnUrl: input.returnUrl || undefined,
      metadata: {
        bookingId: input.bookingId,
        booking_id: input.bookingId,
        bookingReference: input.bookingReference,
        serviceId: input.serviceId || null,
        serviceName: input.serviceName || null,
        sourceChannel: input.sourceChannel || 'integration',
      },
  }
  const result = await createMerchantCheckout(checkoutBody)
  const payload = result.body
  if (result.status !== 200 || payload.ok !== true) throw new Error(clean(payload.error, 200) || 'checkout-create-failed')

  const paymentUrl = validHttpsUrl(
    payload.checkoutUrl ?? payload.authorizationUrl,
  )
  if (!paymentUrl) throw new Error('checkout-url-missing')

  const paymentReference = clean(payload.payment_reference ?? payload.reference, 220)
  if (!paymentReference) throw new Error('checkout-reference-missing')

  return { paymentUrl, paymentReference }
}

async function queryHasMatch(collectionPath: FirebaseFirestore.CollectionReference, field: string, apiKey: string) {
  const snapshot = await collectionPath.where(field, '==', apiKey).limit(1).get()
  return !snapshot.empty
}


async function queryStoreSettingsByStoreId(storeId: string) {
  const snapshot = await defaultDb.collection('storeSettings').where('storeId', '==', storeId).limit(5).get()
  return snapshot.docs
}

function recordContainsKey(record: Record<string, unknown>, apiKey: string) {
  const candidates = [record.integrationApiKey, record.integrationKey, record.integrationToken, record.apiKey, record.token, record.key]
  return candidates.some(value => clean(value, 1000) === apiKey)
}

function resolveRequestApiKey(req: functions.https.Request) {
  const bearer = clean(req.get('authorization'), 1000).replace(/^Bearer\s+/i, '')
  return (
    clean(req.get('x-api-key'), 1000)
    || clean(req.get('x-sedifex-api-key'), 1000)
    || clean(req.get('api-key'), 1000)
    || clean(req.query.apiKey, 1000)
    || clean(req.query.api_key, 1000)
    || bearer
  )
}

async function isAuthorized(req: functions.https.Request, storeId: string) {
  const apiKey = resolveRequestApiKey(req)
  if (!apiKey) return false

  const master = SEDIFEX_INTEGRATION_API_KEY.value()?.trim() || process.env.SEDIFEX_INTEGRATION_API_KEY?.trim() || ''
  if (master && apiKey === master) return true

  try {
    const storeSnap = await defaultDb.collection('stores').doc(storeId).get()
    const storeData = (storeSnap.data() ?? {}) as Record<string, unknown>
    if (recordContainsKey(storeData, apiKey)) return true

    const settingsSnap = await defaultDb.collection('storeSettings').doc(storeId).get()
    const settingsData = (settingsSnap.data() ?? {}) as Record<string, unknown>
    if (recordContainsKey(settingsData, apiKey)) return true

    const matchingSettingsDocs = await queryStoreSettingsByStoreId(storeId)
    for (const settingsDoc of matchingSettingsDocs) {
      const data = (settingsDoc.data() ?? {}) as Record<string, unknown>
      if (recordContainsKey(data, apiKey)) return true
      const nestedCollection = defaultDb.collection('storeSettings').doc(settingsDoc.id).collection('integrationApiKeys')
      for (const field of ['token', 'key', 'apiKey', 'value']) {
        if (await queryHasMatch(nestedCollection, field, apiKey)) return true
      }
    }

    const storeKeyCollections = [
      defaultDb.collection('stores').doc(storeId).collection('integrationApiKeys'),
      defaultDb.collection('storeSettings').doc(storeId).collection('integrationApiKeys'),
    ]

    for (const keyCollection of storeKeyCollections) {
      for (const field of ['token', 'key', 'apiKey', 'value']) {
        if (await queryHasMatch(keyCollection, field, apiKey)) return true
      }
    }

    for (const field of ['token', 'key', 'apiKey', 'value']) {
      const snapshot = await defaultDb
        .collection('integrationApiKeys')
        .where('storeId', '==', storeId)
        .where(field, '==', apiKey)
        .limit(1)
        .get()
      if (!snapshot.empty) return true
    }
  } catch (error) {
    functions.logger.warn('integration bookings auth lookup failed', { storeId, error })
  }

  return false
}

function asObject(value: unknown) {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

async function findCustomerDoc(storeId: string, phone: string, email: string) {
  const customersRef = defaultDb.collection('stores').doc(storeId).collection('customers')
  if (phone) {
    const byPhone = await customersRef.where('phone', '==', phone).limit(1).get()
    if (!byPhone.empty) return byPhone.docs[0]
  }
  if (email) {
    const byEmail = await customersRef.where('email', '==', email).limit(1).get()
    if (!byEmail.empty) return byEmail.docs[0]
  }
  return null
}

// Published websites and explicitly public appointment slots are existing
// publication signals. A merchant can override both with publicBooking.enabled.
function weeklyAvailability(settings: FirebaseFirestore.DocumentSnapshot, serviceId = '') {
  return appointmentPolicy(asObject(settings.get('publicBooking')).availability, serviceId)
}
function validWeeklyTime(settings: FirebaseFirestore.DocumentSnapshot, date: string, time: string, serviceId = '') {
  return appointmentTimes(weeklyAvailability(settings, serviceId), date, Date.now()).includes(time)
}
function appointmentsForDay(storeId: string, date: string) {
  return defaultDb.collection('stores').doc(storeId).collection('integrationBookings')
    .where('bookingDate', '==', date).limit(APPOINTMENT_DAY_LIMIT + 1)
}
function directoryEnabled(settings: FirebaseFirestore.DocumentSnapshot) {
  return asObject(settings.get('publicBooking')).enabled !== false
}
function publishedSlug(settings: FirebaseFirestore.DocumentSnapshot) {
  const website = asObject(settings.get('websiteBuilder'))
  const slug = clean(website.slug, 100)
  return website.status === 'published' && /^[a-z0-9-]+$/.test(slug) ? slug : ''
}
function publicBookingBusiness(storeId: string, settings: FirebaseFirestore.DocumentSnapshot, store?: FirebaseFirestore.DocumentSnapshot) {
  const website = asObject(settings.get('websiteBuilder'))
  const profile = asObject(store?.get('publicProfile'))
  const published = Boolean(publishedSlug(settings))
  const name = clean((published ? website.businessName : null) || profile.businessName || profile.name
    || store?.get('displayName') || store?.get('storeName') || store?.get('name'), 180)
  if (!name) return null
  return {
    slug: publishedSlug(settings) || '~' + storeId,
    name,
    logoUrl: validHttpsUrl((published ? website.businessLogoUrl : null) || profile.logoUrl || store?.get('logoUrl')),
    category: clean(profile.category || store?.get('businessCategory') || store?.get('category'), 120),
  }
}
function isPublicPaidSlot(slot: Record<string, unknown>, now: number, checkCapacity = true) {
  const date = clean(slot.eventDate, 40)
  const start = slot.startAt as { toMillis?: () => number } | undefined
  const startMs = start?.toMillis?.()
  return slot.isPublic === true && slot.status === 'open' && slot.visibleOnWebsite !== false
    && (!slot.registrationMode || slot.registrationMode === 'paid')
    && toNumber(slot.price, 0) > 0 && ['GHS', 'USD'].includes((clean(slot.currency, 20) || 'GHS').toUpperCase())
    && (startMs == null || startMs > now) && (!date || date >= new Date(now).toISOString().slice(0, 10))
    && (!checkCapacity || !(Number(slot.capacity) > 0 && Number(slot.seatsBooked || 0) >= Number(slot.capacity)))
}

// Direct bookings use the canonical published service, not a synthetic slot.
export function publicBookService(id: string, record: Record<string, unknown>, storeId: string, availability: Record<string, unknown> = {}) {
  const status = clean(record.status, 40).toLowerCase()
  if (!/^[A-Za-z0-9_-]{1,180}$/.test(id) || record.storeId !== storeId
    || clean(record.itemType, 40).toLowerCase() !== 'service'
    || record.isPublished === false || ['draft', 'private', 'inactive', 'archived', 'deleted', 'removed', 'hidden'].includes(status)
    || (record.publicBookingEnabled !== true && (record.publicBookingEnabled === false || record.isWebsiteVisible !== true))
    || (record.isPublished !== true && status !== 'published')) return null
  const name = clean(record.name ?? record.serviceName, 220)
  const currency = (clean(record.currency, 20) || 'GHS').toUpperCase()
  const minor = record.priceMinor ?? record.amountMinor
  const quoteRequired = record.salesMode === 'request_quote' || record.serviceKind === 'quote_request'
  const price = quoteRequired ? 0 : Math.round((minor != null ? toNumber(minor, -100) / 100 : toNumber(record.price ?? record.sellingPrice ?? record.salePrice ?? record.amount ?? record.fee, -1)) * 100) / 100
  if (!name || price < 0 || !['GHS', 'USD'].includes(currency)) return null
  // Back end is deployed by the main-branch merge before the web release.
  // Keep old public booking pages compatible until rollout is explicitly enabled.
  const appointmentMode = process.env.SEDIFEX_BOOK_DEFAULT_APPOINTMENTS_ENABLED === 'true'
    ? publicAppointmentMode(record, availability)
    : record.requiresDateTime !== false || record.enrollmentMode === 'scheduled' ? 'legacy_slots' : 'legacy_optional'
  return { id, name, description: clean(record.description, 1200), price, currency,
    startAt: null, date: '', time: '', location: clean(record.location, 180), direct: true as const,
    quoteRequired,
    appointmentMode,
    requiresAppointment: !['none', 'legacy_optional'].includes(appointmentMode),
    requiresNotes: record.requiresNotes === true || record.requiresDestinationOrTopic === true }
}
function directAvailability(settings: FirebaseFirestore.DocumentSnapshot) {
  return asObject(asObject(settings.get('publicBooking')).availability)
}
function validPublicAppointment(mode: PublicAppointmentMode, settings: FirebaseFirestore.DocumentSnapshot, id: string, date: string, time: string) {
  if (mode === 'none') return !date && !time
  if (mode === 'live_slots') return appointmentTimes(publicAppointmentPolicy(directAvailability(settings), id, mode), date, Date.now()).includes(time)
  return (mode === 'legacy_optional' && !date && !time) || validWeeklyTime(settings, date, time, id)
}
function serviceSlots(storeId: string, serviceId: string) {
  return defaultDb.collection('stores').doc(storeId).collection('integrationAvailabilitySlots')
    .where('serviceId', '==', serviceId).limit(1)
}
export const v1IntegrationBookings = functions.https.onRequest(async (req, res): Promise<void> => {
  setCors(res)
  if (req.method === 'OPTIONS') {
    res.status(204).send('')
    return
  }
  if (!assertContract(req, res)) return
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.status(405).json({ error: 'method-not-allowed' })
    return
  }

  // Additive endpoint for booking forms; no changes to the scheduled-event API.
  if (req.method === 'GET' && req.query.publicAppointments === '1') {
    const storeId = clean(req.query.storeId, 180)
    const serviceId = clean(req.query.serviceId, 180)
    const date = clean(req.query.date, 40)
    const now = Date.now()
    if (![storeId, serviceId].every(v => /^[A-Za-z0-9_-]{1,180}$/.test(v)) || !validDate(date)
      || date < new Date(now).toISOString().slice(0,10) || date > new Date(now+90*86400000).toISOString().slice(0,10)) {
      res.status(400).json({error:'invalid-appointment-query'}); return
    }
    if (!allowAvailabilityRead(clean(req.ip,120) || 'unknown', now)) {
      res.set('Retry-After','60'); res.status(429).json({error:'availability-rate-limited'}); return
    }
    const credentials = Boolean(req.get('x-api-key') || req.get('authorization'))
    const authorized = credentials && await isAuthorized(req,storeId)
    if (credentials && !authorized) { res.status(401).json({error:'unauthorized'}); return }
    const nativeBook = !authorized && req.query.sedifexBook === '1'
    const key = [storeId,date,serviceId,nativeBook?'sedifex-book':authorized?'authenticated':'public'].join('|')
    const respond = (times: string[]) => {
      res.set('Cache-Control',authorized?'private, max-age=60':'public, max-age=60')
      res.set('Vary','Authorization, x-api-key')
      res.status(200).json({ok:true,storeId,serviceId,date,timezone:'Africa/Accra',times})
    }
    try {
      const hit = cachedTimes(key,now)
      if (hit) { respond(hit); return }
      const [settings, product, store] = await defaultDb.getAll(defaultDb.collection('storeSettings').doc(storeId),
        defaultDb.collection('products').doc(serviceId), defaultDb.collection('stores').doc(storeId))
      const service = publicBookService(serviceId,product.data() ?? {},storeId,directAvailability(settings))
      const p = product.data() ?? {}
      const websiteService = authorized && p.storeId === storeId && clean(p.itemType,40).toLowerCase() === 'service'
        && !['draft','inactive','archived','deleted','removed','hidden'].includes(clean(p.status,40).toLowerCase())
      if (!store.exists || (!authorized && !directoryEnabled(settings)) || (!service && !websiteService) || !(await serviceSlots(storeId,serviceId).get()).empty) {
        res.status(404).json({error:'public-service-unavailable'}); return
      }
      // The authenticated website API retains its existing availability policy.
      if (nativeBook && service?.appointmentMode === 'none') {
        res.set('Cache-Control','no-store')
        res.status(200).json({ok:true,storeId,serviceId,date,timezone:'Africa/Accra',times:[]})
        return
      }
      const paidOnly = asObject(settings.get('publicBooking')).paidOnlineBookingsOnly === true && (service ? service.price > 0 : toNumber(p.priceMinor ?? p.amountMinor ?? p.price ?? p.sellingPrice ?? p.salePrice ?? p.amount ?? p.fee) > 0)
      const policy = paidOnly ? appointmentPolicy(directAvailability(settings), serviceId, true) : nativeBook && service
        ? publicAppointmentPolicy(directAvailability(settings), serviceId, service.appointmentMode)
        : weeklyAvailability(settings,serviceId)
      const day = policy.strict ? await appointmentsForDay(storeId,date).get() : null
      const times = appointmentTimes(policy,date,now,day?.docs.map(d=>d.data()) ?? [],serviceId,(day?.docs.length ?? 0)>APPOINTMENT_DAY_LIMIT)
      rememberTimes(key,now,times); respond(times)
    } catch (error) {
      functions.logger.error('Appointment availability failed',{storeId,error})
      res.status(500).json({error:'availability-load-failed'})
    }
    return
  }

  if (req.method === 'GET' && req.query.publicDirectory === '1') {
    try {
      // Bounded discovery, independently paged for each publication source.
      // Only public projections leave the server. No new index collection or job.
      const size = 50
      const websiteCursor = clean(req.query.websiteCursor, 180)
      const enabledCursor = clean(req.query.enabledCursor, 180)
      const slotCursor = clean(req.query.slotCursor, 400)
      const serviceCursor = clean(req.query.serviceCursor, 180)
      if ([websiteCursor, enabledCursor, serviceCursor].some(v => v && v !== 'done' && !/^[A-Za-z0-9_-]+$/.test(v))
        || (slotCursor && slotCursor !== 'done' && !/^stores\/[A-Za-z0-9_-]+\/integrationAvailabilitySlots\/[A-Za-z0-9_-]+$/.test(slotCursor))) {
        res.status(400).json({ error: 'invalid-directory-cursor' })
        return
      }
      const pageSettings = async (field: string, value: string | boolean, cursor: string) => {
        if (cursor === 'done') return []
        const query = defaultDb.collection('storeSettings').where(field, '==', value).orderBy(admin.firestore.FieldPath.documentId())
        return (await (cursor ? query.startAfter(cursor) : query).limit(size).get()).docs
      }
      const pageSlots = async () => {
        if (slotCursor === 'done') return []
        const query = defaultDb.collectionGroup('integrationAvailabilitySlots').where('isPublic', '==', true)
          .where('status', '==', 'open').orderBy(admin.firestore.FieldPath.documentId())
        return (await (slotCursor ? query.startAfter(defaultDb.doc(slotCursor)) : query).limit(size).get()).docs
      }
      const pageServices = async () => {
        if (serviceCursor === 'done') return []
        const query = defaultDb.collection('products').where('itemType', '==', 'service').orderBy(admin.firestore.FieldPath.documentId())
        return (await (serviceCursor ? query.startAfter(serviceCursor) : query).limit(size).get()).docs
      }
      const [websites, enabled, slots, services] = await Promise.all([
        pageSettings('websiteBuilder.status', 'published', websiteCursor),
        pageSettings('publicBooking.enabled', true, enabledCursor),
        pageSlots(),
        pageServices(),
      ])
      const ids = new Set([...websites, ...enabled].map(doc => doc.id))
      for (const slot of slots) {
        const parent = slot.ref.parent.parent
        if (parent?.parent.path === 'stores' && isPublicPaidSlot(slot.data(), Date.now())) ids.add(parent.id)
      }
      for (const doc of services) {
        const record = doc.data()
        const id = clean(record.storeId, 180)
        if (publicBookService(doc.id, record, id)) ids.add(id)
      }
      const safeIds = [...ids].filter(id => /^[A-Za-z0-9_-]{1,180}$/.test(id))
      const settingsById = new Map([...websites, ...enabled].map(doc => [doc.id, doc as FirebaseFirestore.DocumentSnapshot]))
      const missing = safeIds.filter(id => !settingsById.has(id))
      if (missing.length) {
        const snapshots = await defaultDb.getAll(...missing.map(id => defaultDb.collection('storeSettings').doc(id)))
        snapshots.forEach((doc, index) => settingsById.set(missing[index], doc))
      }
      const storeSnapshots = safeIds.length ? await defaultDb.getAll(...safeIds.map(id => defaultDb.collection('stores').doc(id))) : []
      const businesses = safeIds.flatMap((id, index) => {
        const settings = settingsById.get(id)!
        const store = storeSnapshots[index]
        if (!directoryEnabled(settings) || !store.exists) return []
        const business = publicBookingBusiness(id, settings, store)
        return business ? [business] : []
      })
      const unique = businesses.filter((business, index, all) =>
        all.findIndex(other => other.slug === business.slug) === index)
      unique.sort((a, b) => a.name.localeCompare(b.name))
      res.set('Cache-Control', 'public, max-age=60')
      res.status(200).json({ businesses: unique, cursors: {
        websiteCursor: websites.length === size ? websites[size - 1].id : 'done',
        enabledCursor: enabled.length === size ? enabled[size - 1].id : 'done',
        slotCursor: slots.length === size ? slots[size - 1].ref.path : 'done',
        serviceCursor: services.length === size ? services[size - 1].id : 'done',
      } })
    } catch (error) {
      functions.logger.error('Public booking directory unavailable', { error })
      res.status(503).json({ error: 'booking-directory-unavailable' })
    }
    return
  }

  if (req.method === 'GET' && req.query.publicCatalog === '1') {
    const slug = clean(req.query.slug, 181)
    const directStoreId = /^~[A-Za-z0-9_-]{1,180}$/.test(slug) ? slug.slice(1) : ''
    if (!directStoreId && !/^[a-z0-9-]+$/.test(slug)) {
      res.status(400).json({ error: 'invalid-business-slug' })
      return
    }
    let website: FirebaseFirestore.DocumentSnapshot | undefined
    let store: FirebaseFirestore.DocumentSnapshot | undefined
    if (directStoreId) {
      [website, store] = await defaultDb.getAll(defaultDb.collection('storeSettings').doc(directStoreId), defaultDb.collection('stores').doc(directStoreId))
      if (!store.exists) { res.status(404).json({ error: 'booking-page-unavailable' }); return }
    } else {
      const websites = await defaultDb.collection('storeSettings').where('websiteBuilder.slug', '==', slug).limit(5).get()
      website = websites.docs.find(doc => doc.get('websiteBuilder.status') === 'published')
    }
    if (!website || !directoryEnabled(website)) {
      res.status(404).json({ error: 'booking-page-unavailable' })
      return
    }
    const id = directStoreId || website.id
    const settings = asObject(website.get('websiteBuilder'))
    const slots = defaultDb.collection('stores').doc(id).collection('integrationAvailabilitySlots')
      .where('isPublic', '==', true).where('status', '==', 'open')
    const now = Date.now()
    const queries = [
      slots.where('startAt', '>', admin.firestore.Timestamp.fromMillis(now)).orderBy('startAt'),
      slots.where('startAt', '==', null),
    ]
    const offers = []
    for (const source of queries) {
      let cursor: FirebaseFirestore.QueryDocumentSnapshot | undefined
      while (true) {
        const page = await (cursor ? source.startAfter(cursor) : source).limit(40).get()
        for (const doc of page.docs) {
          const slot = doc.data()
          const price = toNumber(slot.price, 0)
          const currency = (clean(slot.currency, 20) || 'GHS').toUpperCase()
          const date = clean(slot.eventDate, 40)
          if ((!slot.registrationMode || slot.registrationMode === 'paid') === false || slot.visibleOnWebsite === false || price <= 0 || !['GHS', 'USD'].includes(currency)
            || (date && date < new Date(now).toISOString().slice(0, 10))
            || (Number(slot.capacity) > 0 && Number(slot.seatsBooked || 0) >= Number(slot.capacity))) continue
          offers.push({
            id: doc.id, name: clean(slot.serviceName ?? slot.name, 220) || 'Appointment',
            description: clean(slot.description, 1200), price, currency, startAt: slot.startAt?.toMillis?.() ?? null,
            date: date || clean(slot.displayDateText, 80), time: clean(slot.displayTimeText, 80),
            location: clean(slot.location, 180),
          })
        }
        if (page.size < 40) break
        cursor = page.docs[page.size - 1]
      }
    }
    const serviceDocs = await defaultDb.collection('products').where('storeId', '==', id).where('itemType', '==', 'service').get()
    const directOffers = await Promise.all(serviceDocs.docs.map(async doc => {
      const service = publicBookService(doc.id, doc.data(), id, directAvailability(website!))
      if (!service) return null
      const linked = await serviceSlots(id, doc.id).get()
      return linked.empty ? {...service, appointmentWindowDays: publicAppointmentPolicy(directAvailability(website!), doc.id, service.appointmentMode).windowDays} : null
    }))
    const directServices = directOffers.filter((offer): offer is NonNullable<typeof offer> => offer !== null)
    if (directStoreId && !publishedSlug(website) && asObject(website.get('publicBooking')).enabled !== true && !offers.length && !directServices.length) {
      res.status(404).json({ error: 'booking-page-unavailable' }); return
    }
    const business = publicBookingBusiness(id, website, store)
    const profile = asObject(store?.get('publicProfile'))
    const published = settings.status === 'published'
    res.status(200).json({
      storeId: id, name: business?.name || (published ? clean(settings.businessName, 180) : '') || slug,
      logoUrl: business?.logoUrl || null,
      contactEmail: clean((published ? settings.email : null) || profile.email, 240),
      contactPhone: clean((published ? settings.phone : null) || profile.phone, 80),
      bookingPolicy: clean(published ? settings.bookingPolicy : '', 1200), availability: weeklyAvailability(website), offers, directServices,
    })
    return
  }

  const storeId = clean(req.query.storeId, 180)
  if (!/^[A-Za-z0-9_-]{1,180}$/.test(storeId)) {
    res.status(400).json({ error: 'missing-store-id' })
    return
  }

  const publicSlotRequest = req.method === 'POST' && req.query.publicSlot === '1'
  const publicServiceRequest = req.method === 'POST' && req.query.publicService === '1'
  const publicRequest = publicSlotRequest || publicServiceRequest
  if (publicSlotRequest && publicServiceRequest) { res.status(400).json({ error: 'invalid-public-booking-request' }); return }
  if (!publicRequest && !(await isAuthorized(req, storeId))) {
    res.status(401).json({
      error: 'unauthorized',
      message: 'Invalid API key for storeId or missing credentials.',

    })
    return
  }

  try {
    if (req.method === 'GET') {
      const status = clean(req.query.status, 80).toLowerCase()
      const serviceId = normalizeServiceId(req.query.serviceId)

      let query: FirebaseFirestore.Query = defaultDb
        .collection('stores')
        .doc(storeId)
        .collection('integrationBookings')
        .orderBy('createdAt', 'desc')

      if (status) query = query.where('status', '==', status)
      if (serviceId) query = query.where('serviceId', '==', serviceId)

      const snapshot = await query.limit(200).get()
      const bookings = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })).filter(booking => !awaitsOnlineBookingPayment(booking))
      res.status(200).json({ ok: true, storeId, status: status || null, serviceId: serviceId || null, bookings })
      return
    }

    const submitted = asObject(req.body) as BookingRequestBody
    let body = submitted
    let selectedPublicMode: PublicAppointmentMode | undefined
    let publicServiceSettings: FirebaseFirestore.DocumentSnapshot | undefined
    if (publicServiceRequest) {
      const id = clean(submitted.serviceId, 180)
      if (!/^[A-Za-z0-9_-]{1,180}$/.test(id) || !clean(submitted.idempotencyKey, 120)
        || !validEmail(clean(asObject(submitted.customer).email, 240))) {
        res.status(400).json({ error: 'invalid-public-booking-request' }); return
      }
      const [settings, product, store] = await defaultDb.getAll(
        defaultDb.collection('storeSettings').doc(storeId),
        defaultDb.collection('products').doc(id), defaultDb.collection('stores').doc(storeId))
      const service = publicBookService(id, product.data() ?? {}, storeId, directAvailability(settings))
      if (!directoryEnabled(settings) || !store.exists || !service || !(await serviceSlots(storeId, id).get()).empty) {
        res.status(409).json({ error: 'public-service-unavailable', message: 'This service cannot be booked directly.' }); return
      }
      selectedPublicMode = service.appointmentMode
      publicServiceSettings = settings
      body = { serviceId: id, serviceName: service.name, quantity: 1, customer: submitted.customer,
        idempotencyKey: submitted.idempotencyKey, sourceChannel: 'client_website',
        bookingDate: clean(submitted.bookingDate, 40), bookingTime: clean(submitted.bookingTime, 40), notes: clean(submitted.notes, 2000),
        paymentAmount: service.price, attributes: { currency: service.currency, publicBooking: true, appointmentRequested: Boolean(submitted.bookingDate), quoteRequired: service.quoteRequired }, initializePayment: service.price > 0 }
      const date = clean(submitted.bookingDate, 40), time = clean(submitted.bookingTime, 40)
      if (!validPublicAppointment(selectedPublicMode, settings, id, date, time)) {
        res.status(400).json({error:'invalid-appointment',message:'Choose an appointment within the business’s available hours.'}); return
      }
      if (service.requiresNotes && !clean(submitted.notes, 2000)) { res.status(400).json({error:'missing-service-details',message:'Please provide the requested service details.'}); return }
    }
    if (publicSlotRequest) {
      const slotId = clean(submitted.slotId, 180)
      if (!/^[A-Za-z0-9_-]{1,180}$/.test(slotId) || !clean(submitted.idempotencyKey, 120)) {
        res.status(400).json({ error: 'invalid-public-booking-request' })
        return
      }
      const [settings, slotSnap, storeSnap] = await defaultDb.getAll(
        defaultDb.collection('storeSettings').doc(storeId),
        defaultDb.collection('stores').doc(storeId).collection('integrationAvailabilitySlots').doc(slotId),
        defaultDb.collection('stores').doc(storeId),
      )
      const website = asObject(settings.get('websiteBuilder'))
      const slot = slotSnap.data()
      const price = toNumber(slot?.price, -1)
      const currency = (clean(slot?.currency, 20) || 'GHS').toUpperCase()
      if (!directoryEnabled(settings) || (website.status !== 'published' && !storeSnap.exists) || !slot || !isPublicPaidSlot(slot, Date.now(), false)
        || slot.visibleOnWebsite === false
        || price <= 0 || !['GHS', 'USD'].includes(currency) || !validEmail(clean(asObject(submitted.customer).email, 240))) {
        res.status(409).json({ error: 'public-booking-slot-unavailable', message: 'This appointment cannot be booked online. Contact the business for help.' })
        return
      }
      const quantity = Math.min(20, Math.max(1, Math.floor(toNumber(submitted.quantity, 1))))
      const start = slot.startAt?.toDate?.()
      if (start instanceof Date && start.getTime() <= Date.now()) {
        res.status(409).json({ error: 'public-booking-slot-expired' })
        return
      }
      body = {
        slotId, serviceId: slot.serviceId, serviceName: slot.serviceName, quantity, customer: submitted.customer,
        idempotencyKey: submitted.idempotencyKey, sourceChannel: 'client_website',
        paymentAmount: Math.round(price * quantity * 100) / 100, attributes: { currency, publicBooking: true },
        bookingDate: clean(slot.eventDate, 40) || (start instanceof Date ? start.toISOString().slice(0, 10) : ''),
        bookingTime: clean(slot.displayTimeText, 80) || (start instanceof Date
          ? start.toLocaleTimeString('en-GB', { timeZone: 'Africa/Accra', hour: '2-digit', minute: '2-digit' }) : ''),
        branchLocationName: slot.location, initializePayment: true,
      }
    }
    // Public service lookup uses the same validated product document ID as
    // publicAppointments GET. Keep legacy normalization for records and retries.
    const appointmentServiceId = clean(body.serviceId, 220)
    const serviceId = normalizeServiceId(body.serviceId)
    const slotId = clean(body.slotId, 220)
    const quantity = Math.max(1, Math.floor(toNumber(body.quantity, 1)))
    const notes = clean(body.notes, 2000)
    const bookingDate = clean(body.bookingDate, 80)
    const bookingTime = clean(body.bookingTime, 80)
    const branchLocationId = clean(body.branchLocationId, 220)
    const branchLocationName = clean(body.branchLocationName, 240)
    const attributes = asObject(body.attributes)
    const preferredBranch = clean(body.preferredBranch, 240) || branchLocationName || clean(attributes.preferred_branch, 240)
    const paymentMethod = clean(body.paymentMethod, 120)
    const submittedPaymentStatus = clean(body.paymentStatus ?? body.payment_status, 80).toLowerCase()
    const paymentStatus = ['paid', 'success', 'succeeded', 'confirmed', 'settled', 'captured', 'completed'].includes(submittedPaymentStatus)
      ? 'awaiting_verification' : submittedPaymentStatus || 'pending'
    const paymentCollectionMode = clean(body.paymentCollectionMode ?? body.paymentOption, 120)
    const paymentOption = clean(body.paymentOption, 80)
    const submittedDepositAmount = toNumber(body.depositAmount, 0)
    const amountOutstanding = toNumber(body.amountOutstanding, toNumber(body.paymentAmount, 0))
    const serviceName = clean(body.serviceName, 240)
    const requestedStatus = clean(body.status, 80).toLowerCase()
    const status = requestedStatus || 'pending'
    const paymentAmount = toNumber(body.paymentAmount, 0)
    const sourceChannel = clean(body.sourceChannel ?? body.source_channel ?? body.source, 120) || 'integration'
    const customer = asObject(body.customer)
    const customerName = clean(customer.name, 240)
    const customerPhone = clean(customer.phone, 80)
    const customerEmail = clean(customer.email, 240).toLowerCase()

    if (!serviceId && !slotId) {
      res.status(400).json({ error: 'missing-service-or-slot' })
      return
    }

    const storeRef = defaultDb.collection('stores').doc(storeId)
    const requestKey = clean(body.idempotencyKey, 120)
    if (requestKey && !/^[A-Za-z0-9_-]{20,120}$/.test(requestKey)) {
      res.status(400).json({ error: 'invalid-idempotency-key' })
      return
    }
    const bookingRef = requestKey
      ? storeRef.collection('integrationBookings').doc(abuseHash(JSON.stringify([storeId, requestKey])))
      : storeRef.collection('integrationBookings').doc()
    const mirrorRef = defaultDb.collection('integrationBookings').doc(bookingRef.id)
    const requestFingerprint = requestKey
      ? abuseHash(JSON.stringify([serviceId, slotId, quantity, customerName, customerEmail, customerPhone, bookingDate, bookingTime, branchLocationId, paymentAmount, attributes.currency ?? null]))
      : null
    const recover = async (booking: Record<string, unknown>) => {
      if (booking.requestFingerprint !== requestFingerprint) {
        res.status(409).json({ error: 'idempotency-key-conflict' })
        return
      }
      if (onlineBookingHoldExpired(booking)) {
        res.status(409).json({ error: 'appointment-unavailable', message: 'This checkout hold expired. Choose a time again.' })
        return
      }
      const payable = !['paid', 'cancelled', 'completed'].includes(clean(booking.paymentStatus, 40))
        && !['cancelled', 'completed'].includes(clean(booking.bookingStatus, 40))
      const recovery = payable && booking.paymentInitializationStatus === 'failed'
        ? await getOrCreateBookingPaymentLink(storeId, bookingRef.id).catch(() => null) : null
      res.status(200).json({
        ok: true, recovered: true, bookingId: bookingRef.id, reference: booking.reference,
        paymentUrl: payable ? booking.paymentUrl ?? null : null,
        checkoutUrl: payable ? booking.checkoutUrl ?? null : null,
        paymentReference: booking.paymentReference ?? null,
        paymentInitializationStatus: booking.paymentInitializationStatus,
        paymentStatus: booking.paymentStatus,
        ...(booking.requireVerifiedOnlinePayment === true ? { requiresPaymentBeforeBooking: true, holdUntilMs: booking.onlineBookingHoldUntilMs } : {}),
        bookingStatus: booking.bookingStatus,
        paymentRecoveryRequired: payable && booking.paymentInitializationStatus === 'failed',
        recoveryUrl: recovery?.url ?? null,
      })
    }
    if (requestKey) {
      const existing = (await bookingRef.get()).data()
      if (existing) {
        await recover(existing)
        return
      }
    }

    const abuseCheck = await assertBookingNotAbusive({
      req,
      storeId,
      sourceChannel,
      serviceId,
      slotId,
      customerName,
      customerEmail,
      customerPhone,
      bookingDate,
      bookingTime,
    })
    if (!abuseCheck.ok) {
      functions.logger.warn('Blocked abusive integration booking request', {
        storeId,
        sourceChannel,
        reason: abuseCheck.error,
      })
      res.status(abuseCheck.status).json({
        error: abuseCheck.error,
        ...(abuseCheck.error === 'duplicate-booking-submission' ? {
          message: 'A similar booking was recently submitted. Check for a confirmation or ask the business for a secure payment link before booking again.',
        } : {}),
      })
      return
    }

    // Public and authenticated website POSTs share this switch; local/manual
    // bookings and explicit capacity-based event slots do not use this path.
    const paymentVisibilitySettings = !slotId && paymentAmount > 0
      ? publicServiceSettings ?? await defaultDb.collection('storeSettings').doc(storeId).get() : null
    const gated = Boolean(paymentVisibilitySettings &&
      asObject(paymentVisibilitySettings.get('publicBooking')).paidOnlineBookingsOnly === true &&
      attributes.quoteRequired !== true)
    // Some established integrations repeat the full amount in depositAmount.
    // Normalize that historical shape without permitting an actual partial charge.
    const partialMode = [paymentOption, paymentCollectionMode].some(value => /(^|_)(deposit|partial|installment|part_payment)($|_)/i.test(value))
    const listedTotal = toNumber(attributes.listedAmount, paymentAmount)
    if (gated && (partialMode || Math.round(listedTotal * 100) !== Math.round(paymentAmount * 100)
      || (submittedDepositAmount > 0 && Math.round(submittedDepositAmount * 100) !== Math.round(paymentAmount * 100)))) {
      res.status(400).json({ error: 'full-online-payment-required', message: 'This store requires the full service price during online booking.' })
      return
    }
    if (gated && (!validEmail(customerEmail) || !requestKey || !['GHS', 'USD'].includes(clean(attributes.currency, 20).toUpperCase() || 'GHS'))) {
      res.status(400).json({ error: 'online-booking-checkout-required', message: 'Online booking requires a valid email, checkout currency and an idempotency key.' })
      return
    }
    const now = admin.firestore.FieldValue.serverTimestamp()
    const slotRef = slotId ? storeRef.collection('integrationAvailabilitySlots').doc(slotId) : null
    let resolvedServiceId = serviceId
    let resolvedServiceName = serviceName

    const customerDoc = await findCustomerDoc(storeId, customerPhone, customerEmail)
    const customerRef = customerDoc ? customerDoc.ref : storeRef.collection('customers').doc()
    await customerRef.set(
      {
        name: customerName || null,
        phone: customerPhone || null,
        email: customerEmail || null,
        updatedAt: now,
        createdAt: customerDoc ? customerDoc.get('createdAt') || now : now,
        source: 'integration',
      },
      { merge: true },
    )

    const reference = `IB-${bookingRef.id.slice(0, 16).toUpperCase()}`
    const initializePayment = shouldInitializeBookingPayment({
      initializePayment: gated || body.initializePayment,
      paymentAmount,
      customerEmail,
    })
    const returnUrl = clean(body.returnUrl ?? body.return_url, 1000)
    const checkoutCurrency = clean(attributes.currency, 20).toUpperCase() || 'GHS'
    let initializedPayment: { paymentUrl: string; paymentReference: string } | null = null
    let paymentInitializationError: string | null = null

    const effectivePaymentStatus = initializePayment ? 'pending' : paymentStatus
    const effectivePaymentMethod = gated ? 'paystack' : initializePayment ? (paymentMethod || 'paystack') : paymentMethod
    const effectivePaymentCollectionMode = initializePayment ? 'online_checkout' : paymentCollectionMode
    const effectiveAmountOutstanding = initializePayment ? paymentAmount : amountOutstanding
    const depositAmount = gated ? 0 : submittedDepositAmount

    const bookingRecord: Record<string, unknown> = {
      bookingId: bookingRef.id,
      reference,
      storeId,
      ...(requestFingerprint ? { requestFingerprint } : {}),
      ...(gated ? { requireVerifiedOnlinePayment: true, onlineBookingHoldUntilMs: Date.now() + BOOKING_CHECKOUT_HOLD_MS } : {}),
      customerId: customerRef.id,
      serviceId: resolvedServiceId,
      serviceName: resolvedServiceName || null,
      slotId: slotId || null,
      customer: { name: customerName || null, phone: customerPhone || null, email: customerEmail || null },
      quantity,
      notes: notes || null,
      bookingDate: bookingDate || null,
      bookingTime: bookingTime || null,
      branchLocationId: branchLocationId || null,
      branchLocationName: branchLocationName || null,
      preferredBranch: preferredBranch || null,
      branch: preferredBranch || null,
      paymentMethod: effectivePaymentMethod || null,
      paymentAmount,
      currency: checkoutCurrency,
      paymentStatus: effectivePaymentStatus,
      payment_status: effectivePaymentStatus,
      paymentCollectionMode: effectivePaymentCollectionMode || null,
      paymentOption: paymentOption || null,
      depositAmount,
      amountOutstanding: effectiveAmountOutstanding,
      paymentProvider: initializePayment ? 'paystack' : null,
      payment_provider: initializePayment ? 'paystack' : null,
      paymentReference: null,
      payment_reference: null,
      paystackReference: null,
      paymentUrl: null,
      payment_url: null,
      checkoutUrl: null,
      checkout_url: null,
      authorizationUrl: null,
      authorization_url: null,
      paymentInitializationRequested: initializePayment,
      paymentInitializationFailureCode: null,
      paymentInitializationStatus: initializePayment ? 'initializing' : 'not_requested',
      payment: {
        method: effectivePaymentMethod || null,
        status: effectivePaymentStatus,
        amount: paymentAmount,
        depositAmount,
        amountOutstanding: effectiveAmountOutstanding,
        confirmed: false,
        reference: null,
        paymentUrl: null,
      },
      attributes,
      bookingStatus: 'pending_approval',
      status: 'pending',
      syncStatus: 'not_ready',
      syncReason: null,
      syncRequestedAt: null,
      confirmedAt: null,
      confirmedBy: null,
      rescheduledAt: null,
      cancelledAt: null,
      completedAt: null,
      source: 'integration',
      sourceChannel,
      source_channel: sourceChannel,
      channel: 'BuySedifex',
      recordType: 'service_booking',
      createdAt: now,
      updatedAt: now,
    }

    const prior = await defaultDb.runTransaction(async tx => {
      if (requestKey) {
        const snapshot = await tx.get(bookingRef)
        if (snapshot.exists) return snapshot.data()!
      }
      const policySettings = paymentVisibilitySettings
        ? await tx.get(defaultDb.collection('storeSettings').doc(storeId)) : null
      if (policySettings && (asObject(policySettings.get('publicBooking')).paidOnlineBookingsOnly === true && attributes.quoteRequired !== true) !== gated) {
        throw new Error('service-changed')
      }
      let appointmentSettings: FirebaseFirestore.DocumentSnapshot | undefined
      if (publicServiceRequest) {
        const [settings, product, store, linked] = await Promise.all([
          policySettings ?? tx.get(defaultDb.collection('storeSettings').doc(storeId)),
          tx.get(defaultDb.collection('products').doc(appointmentServiceId)),
          tx.get(storeRef), tx.get(serviceSlots(storeId, appointmentServiceId)),
        ])
        appointmentSettings = settings
        const current = publicBookService(appointmentServiceId, product.data() ?? {}, storeId, directAvailability(settings))
        if (!directoryEnabled(settings) || !store.exists || !current || !linked.empty
          || current.price !== paymentAmount || current.currency !== checkoutCurrency || current.quoteRequired !== attributes.quoteRequired || current.appointmentMode !== selectedPublicMode
          || !validPublicAppointment(current.appointmentMode, settings, appointmentServiceId, bookingDate, bookingTime)) throw new Error('service-changed')
      }
      // Serialize new online appointments per store/day when opted in. Query the
      // canonical booking collection inside the same transaction, not cached data.
      // Explicit event slots retain their existing capacity transaction.
      let appointmentGuard: FirebaseFirestore.DocumentReference | null = null
      let appointmentDuration: number | null = null
      if (!slotRef && (bookingDate || bookingTime)) {
        const settings = appointmentSettings ?? policySettings ?? await tx.get(defaultDb.collection('storeSettings').doc(storeId))
        const policy = gated ? appointmentPolicy(directAvailability(settings), appointmentServiceId, true)
          : publicServiceRequest && selectedPublicMode
            ? publicAppointmentPolicy(directAvailability(settings), appointmentServiceId, selectedPublicMode)
            : weeklyAvailability(settings,appointmentServiceId)
        if (policy.enforce || publicServiceRequest) {
          if ((publicServiceRequest && !directoryEnabled(settings)) || (gated ? !appointmentTimes(policy, bookingDate, Date.now()).includes(bookingTime)
            : publicServiceRequest && selectedPublicMode
            ? !validPublicAppointment(selectedPublicMode, settings, appointmentServiceId, bookingDate, bookingTime)
            : !validWeeklyTime(settings,bookingDate,bookingTime,appointmentServiceId))) throw new Error('appointment-unavailable')
          appointmentDuration = policy.duration
          if (policy.strict) {
            appointmentGuard = storeRef.collection('appointmentDayGuards').doc(bookingDate)
            await tx.get(appointmentGuard)
            const day = await tx.get(appointmentsForDay(storeId,bookingDate))
            const times = appointmentTimes(policy,bookingDate,Date.now(),day.docs.map(d=>d.data()),appointmentServiceId,day.docs.length>APPOINTMENT_DAY_LIMIT)
            if (!times.includes(bookingTime)) throw new Error('appointment-unavailable')
          }
        }
      }
      if (slotRef) {
        const slot = (await tx.get(slotRef)).data()
        if (!slot) throw new Error('slot-not-found')
        if ((clean(slot.status, 40).toLowerCase() || 'open') !== 'open') throw new Error('slot-not-open')
        if (publicSlotRequest && (slot.isPublic !== true || slot.visibleOnWebsite === false
          || Number(slot.startAt?.toMillis?.()) <= Date.now()
          || (clean(slot.eventDate, 40) && clean(slot.eventDate, 40) < new Date().toISOString().slice(0, 10))
          || Math.round(toNumber(slot.price, -1) * quantity * 100) !== Math.round(paymentAmount * 100)
          || (clean(slot.currency, 20) || 'GHS').toUpperCase() !== checkoutCurrency)) throw new Error('slot-changed')
        const slotService = clean(slot.serviceId, 220)
        if (serviceId && slotService && serviceId !== slotService) throw new Error('slot-service-mismatch')
        const capacity = Math.max(0, Math.floor(toNumber(slot.capacity, 0)))
        const seatsBooked = Math.max(0, Math.floor(toNumber(slot.seatsBooked, 0)))
        if (capacity > 0 && capacity - seatsBooked < quantity) throw new Error('slot-capacity-exceeded')
        resolvedServiceId = serviceId || slotService
        resolvedServiceName = serviceName || clean(slot.serviceName, 240)
        tx.update(slotRef, { seatsBooked: seatsBooked + quantity, updatedAt: now })
      }
      if (appointmentGuard) tx.set(appointmentGuard, { updatedAt: now }, { merge: true })
      const booking = { ...bookingRecord, serviceId: resolvedServiceId, serviceName: resolvedServiceName || null, ...(appointmentDuration ? { appointmentDurationMinutes: appointmentDuration } : {}) }
      tx.create(bookingRef, booking)
      tx.create(mirrorRef, booking)
      return null
    })
    if (prior) {
      await recover(prior)
      return
    }
    Object.assign(bookingRecord, { serviceId: resolvedServiceId, serviceName: resolvedServiceName || null })
    if (bookingDate) invalidateAppointmentDay(storeId,bookingDate)

    const publicPaymentLink = publicRequest || gated
      ? await getOrCreateBookingPaymentLink(storeId, bookingRef.id).catch(() => null)
      : null
    if (initializePayment) {
      try {
        initializedPayment = await initializeBookingCheckout({
          req,
          storeId,
          bookingId: bookingRef.id,
          bookingReference: reference,
          serviceId: publicRequest ? '' : resolvedServiceId,
          quantity,
          serviceName: resolvedServiceName || serviceName,
          customer: { name: customerName, email: customerEmail, phone: customerPhone },
          amount: paymentAmount,
          currency: checkoutCurrency,
          returnUrl: publicPaymentLink?.url ? `${publicPaymentLink.url}?returning=1` : returnUrl,
          sourceChannel,
        })
      } catch (error) {
        paymentInitializationError = error instanceof Error ? error.message : 'checkout-create-failed'
        functions.logger.error('Automatic booking checkout initialization failed', {
          storeId,
          bookingId: bookingRef.id,
          reference,
          ...paymentErrorFields(error),
        })
      }
    }

    if (initializePayment) {
      const paymentUrl = initializedPayment?.paymentUrl ?? null
      const paymentReference = initializedPayment?.paymentReference ?? null
      const patch = {
        paymentInitializationStatus: initializedPayment ? 'initialized' : 'failed',
        paymentInitializationFailureCode: paymentInitializationError ? 'checkout-create-failed' : null,
        paymentUrl, payment_url: paymentUrl, checkoutUrl: paymentUrl, checkout_url: paymentUrl,
        authorizationUrl: paymentUrl, authorization_url: paymentUrl,
        ...(paymentReference ? { paymentReference, payment_reference: paymentReference, paystackReference: paymentReference } : {}),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      }
      const batch = defaultDb.batch()
      batch.update(bookingRef, patch)
      batch.update(mirrorRef, patch)
      await batch.commit()
      Object.assign(bookingRecord, patch)
    }
    const recovery = bookingRecord.paymentInitializationStatus === 'failed'
      ? publicPaymentLink ?? await getOrCreateBookingPaymentLink(storeId, bookingRef.id).catch(() => null) : null
    delete bookingRecord.requestFingerprint

    res.status(200).json({
      ok: true,
      bookingId: bookingRef.id,
      reference,
      ...(!publicRequest ? { booking: bookingRecord } : {}),
      paymentUrl: initializedPayment?.paymentUrl || null,
      checkoutUrl: initializedPayment?.paymentUrl || null,
      ...(gated ? { requiresPaymentBeforeBooking: true, holdUntilMs: bookingRecord.onlineBookingHoldUntilMs } : {}),
      paymentReference: initializedPayment?.paymentReference || null,
      paymentInitializationStatus: bookingRecord.paymentInitializationStatus,
      paymentRecoveryRequired: bookingRecord.paymentInitializationStatus === 'failed',
      recoveryUrl: recovery?.url ?? null,
      ...(bookingRecord.paymentInitializationStatus === 'failed' ? {
        message: recovery?.url ? 'Your booking was saved. Use the secure recovery link to continue payment.'
          : 'Your booking was saved. Ask the business for a payment link using this booking reference.',
      } : {}),
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'integration-booking-failed'
    if (message === 'appointment-unavailable') { res.status(409).json({error:message,message:'This appointment is no longer available. Choose another time.'}); return }
    const known = new Set(['slot-not-found', 'slot-not-open', 'slot-capacity-exceeded', 'slot-service-mismatch', 'slot-changed', 'service-changed'])
    if (!known.has(message)) functions.logger.error('Booking request failed', { storeId, error })
    res.status(known.has(message) ? 400 : 500).json({ error: known.has(message) ? message : 'integration-booking-failed' })
  }
})
