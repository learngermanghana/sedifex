import { onlineBookingHoldExpired, matchesFullOnlineBookingPayment } from './paidBookingVisibility'
import { recordMerchantPaymentLink } from './merchantPaymentLinkSettlement'
import { recordFoundationPayment } from './foundationPayment'
import { verifyPaystackWebhookSignature } from './paystackWebhookSignature'
// functions/src/paystack.ts

import * as functions from 'firebase-functions/v1'
import * as crypto from 'crypto'
import { defineString } from 'firebase-functions/params'
import { admin, defaultDb } from './firestore'
import { paidFulfillmentUpdateFields, paymentFailedFulfillmentUpdateFields } from './orderFulfillment'

/**
 * Types
 */
type PlanId = string

type PaystackInitResponse = {
  status: boolean
  message?: string
  data?: {
    authorization_url: string
    access_code?: string
    reference: string
  }
}

type PaystackCustomer = {
  id?: number
  email?: string
  first_name?: string | null
  last_name?: string | null
}

type PaystackEventData = {
  reference?: string
  amount?: number
  currency?: string
  status?: string
  paid_at?: string
  channel?: string
  fees?: number
  customer?: PaystackCustomer
  metadata?: Record<string, any>
  plan?: string | null
  subscription?: string | null
}

type PaystackEvent = {
  event: string
  data: PaystackEventData
}

/**
 * Config
 */
const PAYSTACK_SECRET = defineString('PAYSTACK_SECRET_KEY')
const PAYSTACK_PUBLIC = defineString('PAYSTACK_PUBLIC_KEY')
const APP_BASE_URL = defineString('APP_BASE_URL')

const YEARLY_CONTRACT_MONTHS = 12
const YEARLY_PLAN_AMOUNTS_GHS: Record<string, number> = {
  growth_website: 1200,
}

let paystackConfigLogged = false
function getPaystackConfig() {
  const secret = PAYSTACK_SECRET.value()
  const publicKey = PAYSTACK_PUBLIC.value()
  const appBaseUrl = APP_BASE_URL.value()

  if (!paystackConfigLogged && !secret) {
    functions.logger.warn(
      'Paystack secret not set. Configure PAYSTACK_SECRET_KEY via params (e.g. firebase functions:config:set PAYSTACK_SECRET_KEY="sk_live_xxx")',
    )
    paystackConfigLogged = true
  }

  return { secret, publicKey, appBaseUrl }
}

/**
 * Util: kobo conversion (Paystack expects amounts in kobo)
 */
const toKobo = (amount: number) => Math.round(Math.abs(amount) * 100)

/**
 * Helper: ensure user is authenticated for callables
 */
function assertAuthenticated(context: functions.https.CallableContext) {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'Sign in required')
  }
}

const toTrimmedString = (value: unknown) => (typeof value === 'string' ? value.trim() : '')


async function findStoreIntegrationOrderRefs(storeId: string, identifiers: string[]) {
  const unique = Array.from(new Set(identifiers.map(value => toTrimmedString(value)).filter(Boolean)))
  const refs = new Map<string, FirebaseFirestore.DocumentReference>()
  for (const identifier of unique) {
    const direct = defaultDb.collection('stores').doc(storeId).collection('integrationOrders').doc(identifier)
    const snap = await direct.get()
    if (snap.exists) refs.set(direct.path, direct)
  }
  const fields = ['booking_id', 'bookingId', 'payment_reference', 'paymentReference', 'reference', 'clientOrderId', 'client_order_id', 'sedifexOrderId', 'sedifex_order_id', 'paystackReference']
  for (const field of fields) {
    for (let index = 0; index < unique.length; index += 10) {
      const chunk = unique.slice(index, index + 10)
      const snap = await defaultDb.collection('stores').doc(storeId).collection('integrationOrders').where(field, 'in', chunk).get()
      snap.docs.forEach(docSnap => refs.set(docSnap.ref.path, docSnap.ref))
    }
  }
  return Array.from(refs.values())
}


async function loadCheckoutIntent(reference: string, storeId: string) {
  if (!reference) return null
  const snap = await defaultDb.collection('checkoutIntents').doc(reference).get()
  if (!snap.exists) return null
  const data = (snap.data() ?? {}) as Record<string, unknown>
  const intentStoreId = toTrimmedString(data.storeId) || toTrimmedString(data.merchantId)
  if (intentStoreId && intentStoreId !== storeId) return null
  return data
}

function getFulfillmentTypeFromMetadata(metadata: Record<string, any>) {
  const value = toTrimmedString(metadata.fulfillmentType || metadata.fulfillment_type || metadata.deliveryMethod || metadata.delivery_method).toLowerCase()
  return ['pickup', 'self_pickup', 'collection'].includes(value) ? 'pickup' : 'delivery'
}

function isIntegrationCheckoutEvent(data: PaystackEventData) {
  const metadata = data.metadata ?? {}
  const channel = toTrimmedString(metadata.channel)
  return Boolean(
    channel === 'client-website' ||
      toTrimmedString(metadata.sedifexOrderId) ||
      toTrimmedString(metadata.clientOrderId) ||
      toTrimmedString(metadata.orderType),
  )
}

function isDonationEvent(data: PaystackEventData) {
  const metadata = data.metadata ?? {}
  return Boolean(
    toTrimmedString(metadata.pageType) === 'donation' ||
      toTrimmedString(metadata.fundTransactionId) ||
      toTrimmedString(data.reference).startsWith('DON-'),
  )
}

function getContractMonths(metadata: Record<string, any> | null | undefined): number {
  const raw = Number(metadata?.contractMonths)
  if (Number.isFinite(raw) && raw > 0) return Math.max(1, Math.min(36, Math.floor(raw)))
  return YEARLY_CONTRACT_MONTHS
}

function buildContractPeriod(paidAt: string | null | undefined, months: number) {
  const start = paidAt ? new Date(paidAt) : new Date()
  const end = new Date(start)
  end.setMonth(end.getMonth() + months)
  return {
    startTimestamp: admin.firestore.Timestamp.fromDate(start),
    endTimestamp: admin.firestore.Timestamp.fromDate(end),
  }
}

function expectedYearlyAmount(plan: string | null): number | null {
  if (!plan) return null
  return YEARLY_PLAN_AMOUNTS_GHS[plan] ?? null
}

async function updateDonationTransactionFromPaystackEvent(evtType: string, data: PaystackEventData) {
  if (!isDonationEvent(data)) return false

  const metadata = data.metadata ?? {}
  const reference = toTrimmedString(data.reference)
  const storeId = toTrimmedString(metadata.storeId)
  const fundTransactionId = toTrimmedString(metadata.fundTransactionId)
  const isSuccess = evtType === 'charge.success'
  const isFailure = evtType === 'charge.failed'
  if (!reference || (!isSuccess && !isFailure)) return false

  const now = admin.firestore.FieldValue.serverTimestamp()
  const amount = typeof data.amount === 'number' ? data.amount / 100 : null
  const fees = typeof data.fees === 'number' ? data.fees / 100 : null
  const status = isSuccess ? 'captured' : 'failed'

  const updatePayload: Record<string, unknown> = {
    status,
    provider: 'paystack',
    providerReference: reference,
    paymentReference: reference,
    paystackReference: reference,
    providerTransactionId: data.reference ?? null,
    confirmedAmount: amount,
    confirmedAt: isSuccess ? now : null,
    failedAt: isFailure ? now : null,
    updatedAt: now,
    payment: {
      provider: 'paystack',
      status,
      reference,
      amountPaid: isSuccess ? amount : null,
      amount,
      currency: data.currency || 'GHS',
      fees,
      channel: data.channel || null,
      paidAt: data.paid_at || null,
      gatewayRaw: data,
    },
  }

  const matchedRefs = new Map<string, FirebaseFirestore.DocumentReference>()

  if (fundTransactionId) {
    const directRef = defaultDb.collection('fund_transactions').doc(fundTransactionId)
    const directSnap = await directRef.get()
    if (directSnap.exists) matchedRefs.set(directRef.path, directRef)
  }

  const fields = ['reference', 'paymentReference', 'payment.reference']
  for (const field of fields) {
    let snap: FirebaseFirestore.QuerySnapshot
    if (storeId) {
      snap = await defaultDb
        .collection('fund_transactions')
        .where('storeId', '==', storeId)
        .where(field, '==', reference)
        .limit(10)
        .get()
    } else {
      snap = await defaultDb
        .collection('fund_transactions')
        .where(field, '==', reference)
        .limit(10)
        .get()
    }
    snap.docs.forEach(docSnap => matchedRefs.set(docSnap.ref.path, docSnap.ref))
  }

  if (matchedRefs.size === 0) {
    functions.logger.warn('Donation Paystack event had no matching fund transaction', {
      event: evtType,
      storeId,
      reference,
      fundTransactionId,
      metadata,
    })
    return true
  }

  const batch = defaultDb.batch()
  Array.from(matchedRefs.values()).forEach(ref => batch.set(ref, updatePayload, { merge: true }))
  await batch.commit()

  if (isSuccess) {
    for (const ref of matchedRefs.values()) {
      const snap = await ref.get()
      const txData = snap.data() ?? {}
      const donorId = toTrimmedString(txData.donorId)
      if (donorId) {
        await defaultDb.collection('donor_profiles').doc(donorId).set({
          lastDonationAmount: amount,
          lastDonationCurrency: data.currency || 'GHS',
          lastDonationReference: reference,
          lastDonationStatus: 'captured',
          lastDonationAt: now,
          updatedAt: now,
        }, { merge: true })
      }
    }
  }

  functions.logger.info('Donation Paystack status updated', {
    event: evtType,
    storeId,
    reference,
    matchedCount: matchedRefs.size,
    status,
  })

  return true
}

async function updateIntegrationOrderFromPaystackEvent(evtType: string, data: PaystackEventData) {
  if (!isIntegrationCheckoutEvent(data)) return false

  const metadata = data.metadata ?? {}
  const storeId = toTrimmedString(metadata.storeId)
  const reference = toTrimmedString(data.reference)
  if (!storeId || !reference) {
    functions.logger.warn('Integration Paystack event missing storeId/reference', {
      event: evtType,
      storeId,
      reference,
      metadata,
    })
    return false
  }

  const isSuccess = evtType === 'charge.success'
  const isFailure = evtType === 'charge.failed'
  if (!isSuccess && !isFailure) return false

  const isBookingPaymentLink = /^BP-[a-f0-9]{48}$/.test(reference)
  const linkedBookingId = toTrimmedString(metadata.bookingId)
  let verifiedPaidBookingId: string | null = null
  if (linkedBookingId) {
    const bookingRef = defaultDb.collection('stores').doc(storeId).collection('integrationBookings').doc(linkedBookingId)
    const [booking, intent] = await Promise.all([bookingRef.get(), loadCheckoutIntent(reference, storeId)])
    const current = booking.data()
    if (current?.paymentConfirmedAt && current.paymentReference === reference) return true
    const claimId = crypto.createHash('sha256').update(JSON.stringify([storeId, linkedBookingId])).digest('hex')
    const claim = (await defaultDb.collection('bookingCheckoutClaims').doc(claimId).get()).data()
    if (current && (isBookingPaymentLink || intent || claim || current.requireVerifiedOnlinePayment === true)) {
      const expected = intent ?? (claim?.reference === reference ? claim : null)
      if (!expected || toTrimmedString(expected.bookingId ?? expected.booking_id) !== linkedBookingId
        || data.amount !== Number(expected.amountMinor) || data.currency !== expected.currency) {
        functions.logger.error('Booking payment did not match its checkout', { storeId, reference })
        return true
      }
      if (isSuccess && current.requireVerifiedOnlinePayment === true) {
        // The checkout intent binds the full listed balance and also the exact
        // amount/currency charged (which can include conversion and processing).
        if (!matchesFullOnlineBookingPayment(current, intent, storeId, linkedBookingId, data.amount, data.currency)) {
          functions.logger.error('Paid-only booking did not match the full saved price', { storeId, reference })
          return true
        }
        verifiedPaidBookingId = linkedBookingId
      }
      if (!isSuccess) {
        const intentRef = defaultDb.collection('checkoutIntents').doc(reference)
        const mirrorRef = defaultDb.collection('integrationBookings').doc(linkedBookingId)
        await defaultDb.runTransaction(async tx => {
          const [booking, mirror, checkout] = await tx.getAll(bookingRef, mirrorRef, intentRef)
          if (!booking.exists || booking.get('paymentConfirmedAt')) return
          if (claim && claim.reference !== reference) return
          const patch = { paymentStatus: 'failed', payment_status: 'failed', paymentFailedAt: admin.firestore.FieldValue.serverTimestamp() }
          tx.update(bookingRef, patch)
          if (mirror.get('storeId') === storeId) tx.update(mirrorRef, patch)
          if (checkout.get('storeId') === storeId) tx.update(intentRef, patch)
        })
        return true
      }
    }
  }

  const amount = typeof data.amount === 'number' ? data.amount / 100 : null
  const fees = typeof data.fees === 'number' ? data.fees / 100 : null
  const now = admin.firestore.FieldValue.serverTimestamp()
  const fulfillmentType = getFulfillmentTypeFromMetadata(metadata)
  const orderRef = defaultDb
    .collection('stores')
    .doc(storeId)
    .collection('integrationOrders')
    .doc(reference)

  const orderUpdate: Record<string, unknown> = {
    provider: 'paystack',
    paymentProvider: 'paystack',
    paymentReference: reference,
    paystackReference: reference,
    paystackStatus: data.status ?? null,
    paystackChannel: data.channel ?? null,
    paystackFees: fees,
    customerEmail: data.customer?.email ?? null,
    lastPaymentEvent: evtType,
    lastPaymentMetadata: metadata,
    paymentUpdatedAt: now,
    updatedAt: now,
  }

  if (amount !== null) {
    orderUpdate.amountPaid = amount
  }

  if (isSuccess) {
    if (verifiedPaidBookingId) orderUpdate.verifiedOnlinePaymentAt = now
    Object.assign(orderUpdate, paidFulfillmentUpdateFields(reference, storeId, fulfillmentType))
    orderUpdate.paymentStatus = 'paid'
    orderUpdate.payment_status = 'paid'
    orderUpdate.paidAt = data.paid_at ?? null
    orderUpdate.paymentConfirmedAt = now
    orderUpdate.syncStatus = 'pending'
    orderUpdate.syncRequestedAt = now
  } else {
    Object.assign(orderUpdate, paymentFailedFulfillmentUpdateFields(reference, storeId, fulfillmentType))
    orderUpdate.paymentStatus = 'failed'
    orderUpdate.payment_status = 'failed'
    orderUpdate.paymentFailedAt = now
  }

  const initialIdentifiers = [
    reference,
    toTrimmedString(data.reference),
    toTrimmedString(metadata.reference),
    toTrimmedString(metadata.paymentReference),
    toTrimmedString(metadata.payment_reference),
    toTrimmedString(metadata.clientOrderId),
    toTrimmedString(metadata.client_order_id),
    toTrimmedString(metadata.sedifexOrderId),
    toTrimmedString(metadata.sedifex_order_id),
    toTrimmedString(metadata.paystackReference),
    toTrimmedString(metadata.bookingId),
    toTrimmedString(metadata.booking_id),
  ]
  const checkoutIntent = await loadCheckoutIntent(reference, storeId)
  const storeOrderRefs = await findStoreIntegrationOrderRefs(storeId, initialIdentifiers)
  if (storeOrderRefs.length) {
    for (let index = 0; index < storeOrderRefs.length; index += 450) {
      const batch = defaultDb.batch()
      storeOrderRefs.slice(index, index + 450).forEach(ref => batch.set(ref, orderUpdate, { merge: true }))
      await batch.commit()
    }
  } else if (isSuccess) {
    await orderRef.set({ ...(checkoutIntent ?? {}), ...orderUpdate, checkoutIntent: false, persistedAsOrder: true }, { merge: true })
  } else {
    await defaultDb.collection('checkoutIntents').doc(reference).set({ ...orderUpdate, persistedAsOrder: false }, { merge: true })
  }

  const orderSnap = await orderRef.get()
  const orderData = (orderSnap.data() ?? {}) as Record<string, unknown>

  const candidateIdentifiers = [
    reference,
    toTrimmedString(data.reference),
    toTrimmedString(metadata.reference),
    toTrimmedString(metadata.paymentReference),
    toTrimmedString(metadata.payment_reference),
    toTrimmedString(metadata.clientOrderId),
    toTrimmedString(metadata.client_order_id),
    toTrimmedString(metadata.sedifexOrderId),
    toTrimmedString(metadata.sedifex_order_id),
    toTrimmedString(metadata.paystackReference),
    toTrimmedString(orderData.reference),
    toTrimmedString(orderData.clientOrderId),
    toTrimmedString(orderData.client_order_id),
    toTrimmedString(orderData.sedifexOrderId),
    toTrimmedString(orderData.sedifex_order_id),
    toTrimmedString(orderData.paymentReference),
    toTrimmedString(orderData.payment_reference),
    toTrimmedString(orderData.paystackReference),
    toTrimmedString(metadata.bookingId),
    toTrimmedString(metadata.booking_id),
    toTrimmedString(orderData.bookingId),
    toTrimmedString(orderData.booking_id),
  ].filter(Boolean)
  const identifiers = Array.from(new Set(candidateIdentifiers))
  const fieldsToMatch = [
    'reference',
    'paymentReference',
    'payment_reference',
    'clientOrderId',
    'client_order_id',
    'sedifexOrderId',
    'sedifex_order_id',
    'paystackReference',
    'bookingId',
    'booking_id',
  ]

  const topLevelMatched = new Map<string, FirebaseFirestore.DocumentReference>()
  for (const field of fieldsToMatch) {
    for (let i = 0; i < identifiers.length; i += 10) {
      const chunk = identifiers.slice(i, i + 10)
      if (!chunk.length) continue
      const snap = await defaultDb
        .collection('integrationOrders')
        .where(field, 'in', chunk)
        .get()
      snap.docs.forEach((doc) => {
        const docData = doc.data() as Record<string, unknown>
        const docStoreId = toTrimmedString(docData.storeId)
        const docMerchantId = toTrimmedString(docData.merchantId)
        if (
          !docStoreId ||
          !docMerchantId ||
          docStoreId === storeId ||
          docMerchantId === storeId
        ) {
          topLevelMatched.set(doc.ref.path, doc.ref)
        }
      })
    }
  }

  if (topLevelMatched.size > 0 || isSuccess) {
    const topLevelUpdate: Record<string, unknown> = {
      provider: 'paystack',
      paymentProvider: 'paystack',
      paymentReference: reference,
      payment_reference: reference,
      paystackReference: reference,
      paystackStatus: data.status ?? (isSuccess ? 'success' : 'failed'),
      lastPaymentEvent: evtType,
      lastPaymentMetadata: metadata,
      paymentUpdatedAt: now,
      updatedAt: now,
    }

    if (isSuccess) {
      if (verifiedPaidBookingId) topLevelUpdate.verifiedOnlinePaymentAt = now
      Object.assign(topLevelUpdate, paidFulfillmentUpdateFields(reference, storeId, fulfillmentType))
      topLevelUpdate.paymentStatus = 'paid'
      topLevelUpdate.payment_status = 'paid'
      topLevelUpdate.paystackChannel = data.channel ?? null
      topLevelUpdate.paystackFees = fees
      topLevelUpdate.amountPaid = amount
      topLevelUpdate.customerEmail = data.customer?.email ?? null
      topLevelUpdate.paymentConfirmedAt = now
      topLevelUpdate.syncStatus = 'pending'
      topLevelUpdate.syncRequestedAt = now
    } else {
      Object.assign(topLevelUpdate, paymentFailedFulfillmentUpdateFields(reference, storeId, fulfillmentType))
      topLevelUpdate.paymentStatus = 'failed'
      topLevelUpdate.payment_status = 'failed'
      topLevelUpdate.paymentFailedAt = now
    }

    if (topLevelMatched.size === 0 && isSuccess) {
      topLevelMatched.set(defaultDb.collection('integrationOrders').doc(reference).path, defaultDb.collection('integrationOrders').doc(reference))
    }

    const matchedRefs = Array.from(topLevelMatched.values())
    for (let i = 0; i < matchedRefs.length; i += 450) {
      const batch = defaultDb.batch()
      matchedRefs.slice(i, i + 450).forEach((docRef) => {
        batch.set(docRef, { ...(checkoutIntent ?? {}), ...topLevelUpdate, checkoutIntent: false, persistedAsOrder: true }, { merge: true })
      })
      await batch.commit()
    }
  }

  functions.logger.info('Mirrored Paystack integration payment status to top-level integrationOrders', {
    storeId,
    reference,
    matchedCount: topLevelMatched.size,
    paymentStatus: isSuccess ? 'paid' : 'failed',
  })

  const bookingId = toTrimmedString(orderData.bookingId) || toTrimmedString(metadata.bookingId)

  if (bookingId) {
    const bookingUpdate: Record<string, unknown> = {
      paymentReference: reference,
      payment_reference: reference,
      sedifexOrderId: toTrimmedString(metadata.sedifexOrderId) || orderData.sedifexOrderId || null,
      clientOrderId: toTrimmedString(metadata.clientOrderId) || orderData.clientOrderId || null,
      paymentUpdatedAt: now,
      updatedAt: now,
    }

    if (isSuccess) {
      bookingUpdate.paymentStatus = 'paid'
      bookingUpdate.payment_status = 'paid'
      bookingUpdate.paymentConfirmedAt = now
    } else {
      bookingUpdate.paymentStatus = 'failed'
      bookingUpdate.payment_status = 'failed'
      bookingUpdate.paymentFailedAt = now
    }

    const bookingRef = defaultDb.collection('stores').doc(storeId).collection('integrationBookings').doc(bookingId)
    const mirrorRef = defaultDb.collection('integrationBookings').doc(bookingId)
    await defaultDb.runTransaction(async tx => {
      const [booking, mirror] = await tx.getAll(bookingRef, mirrorRef)
      if (!booking.exists || booking.get('paymentConfirmedAt')) return
      if (booking.get('requireVerifiedOnlinePayment') === true && isSuccess) {
        if (verifiedPaidBookingId !== bookingId) return
        bookingUpdate.verifiedOnlinePaymentAt = now
        const current = booking.data()!
        if (current.bookingDate && current.bookingTime && onlineBookingHoldExpired(current)) {
          bookingUpdate.onlineBookingTimeReleased = true
          bookingUpdate.releasedBookingDate = current.bookingDate
          bookingUpdate.releasedBookingTime = current.bookingTime
        }
      }
      if (isSuccess) {
        bookingUpdate.amountOutstanding = 0
        bookingUpdate.amountReceived = Number(booking.get('paymentAmount') ?? amount)
      }
      tx.set(bookingRef, bookingUpdate, { merge: true })
      if (mirror.data()?.storeId === storeId) tx.set(mirrorRef, bookingUpdate, { merge: true })
    })
  }

  await defaultDb
    .collection('stores')
    .doc(storeId)
    .collection('integrationPaymentEvents')
    .doc(`${reference}_${evtType}`)
    .set({
      event: evtType,
      reference,
      data,
      receivedAt: now,
    })

  functions.logger.info('Integration order Paystack status updated', {
    event: evtType,
    storeId,
    reference,
    paymentStatus: isSuccess ? 'paid' : 'failed',
    bookingId: bookingId || null,
  })

  return true
}

export async function verifyBookingPaymentOnDemand(storeId: string, bookingId: string, booking: FirebaseFirestore.DocumentData) {
  if (booking.paymentConfirmedAt) return { verified: true }
  const reference = toTrimmedString(booking.paymentReference ?? booking.paystackReference)
  const stateId = crypto.createHash('sha256').update(JSON.stringify([storeId, bookingId])).digest('hex')
  const [state, claim] = await Promise.all([
    defaultDb.collection('bookingPaymentLinkState').doc(stateId).get(),
    defaultDb.collection('bookingCheckoutClaims').doc(stateId).get(),
  ])
  const references = [...new Set([reference, toTrimmedString(claim.get('reference')), toTrimmedString(state.get('checkoutReference')), toTrimmedString(booking.reference), `BOOKING-${bookingId}`])]
    .filter(value => /^[A-Za-z0-9._=-]{1,220}$/.test(value))
  const candidates = await Promise.all(references.map(async value => (await loadCheckoutIntent(value, storeId))
    ?? (claim.get('reference') === value ? claim.data() ?? null : null)))
  const index = candidates.findIndex(value => value && toTrimmedString(value.bookingId ?? value.booking_id) === bookingId)
  if (index < 0) throw new functions.https.HttpsError('failed-precondition', 'There is no matching Paystack checkout to verify.')
  const intent = candidates[index]!
  const candidate = references[index]
  const { secret } = getPaystackConfig()
  let response: Response
  try {
    response = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(candidate)}`, {
      headers: { Authorization: `Bearer ${secret}` }, signal: AbortSignal.timeout(10000),
    })
  } catch {
    throw new functions.https.HttpsError('unavailable', 'Paystack verification is temporarily unavailable.')
  }
  const result = await response.json().catch(() => null) as { status?: boolean; data?: PaystackEventData } | null
  if (!response.ok || !result?.status || !result.data) {
    throw new functions.https.HttpsError('unavailable', 'Paystack could not verify this payment.')
  }
  const payment = result.data
  if (payment.status !== 'success') return { verified: false }
  if (payment.reference !== candidate || payment.amount !== Number(intent.amountMinor) || payment.currency !== intent.currency) {
    throw new functions.https.HttpsError('failed-precondition', 'Paystack returned a payment that does not match the booking checkout.')
  }
  const handled = await updateIntegrationOrderFromPaystackEvent('charge.success', payment)
  return { verified: handled && Boolean((await defaultDb.collection('stores').doc(storeId).collection('integrationBookings').doc(bookingId).get()).get('paymentConfirmedAt')) }
}

async function recordPaystackEvent(
  storeId: string,
  evtType: string,
  data: PaystackEventData,
) {
  try {
    await defaultDb
      .collection('subscriptions')
      .doc(storeId)
      .collection('events')
      .doc(String(Date.now()))
      .set({
        event: evtType,
        data,
        receivedAt: admin.firestore.FieldValue.serverTimestamp(),
      })
  } catch (e) {
    functions.logger.warn('Failed to store Paystack audit event', {
      e,
      evtType,
      storeId,
    })
  }
}

/**
 * Callable: initialize a Paystack checkout session
 *
 * Expected data:
 * {
 *   email: string,
 *   storeId: string,
 *   amount: number,
 *   plan?: string,
 *   planId?: string,
 *   redirectUrl?: string,
 *   metadata?: Record<string, any>
 * }
 */
export const createCheckout = functions.https.onCall(async (data, context) => {
  assertAuthenticated(context)

  const { secret: paystackSecret, publicKey: paystackPublicKey, appBaseUrl } =
    getPaystackConfig()

  if (!paystackSecret) {
    throw new functions.https.HttpsError(
      'failed-precondition',
      'Paystack secret is not configured',
    )
  }

  const email =
    typeof data?.email === 'string' ? data.email.trim().toLowerCase() : ''
  const storeId =
    typeof data?.storeId === 'string' ? data.storeId.trim() : ''

  const rawPlan =
    (typeof data?.plan === 'string' ? data.plan.trim() : '') ||
    (typeof data?.planId === 'string' ? data.planId.trim() : '')
  const plan: PlanId | null = rawPlan || null

  const redirectUrlRaw =
    typeof data?.redirectUrl === 'string' ? data.redirectUrl.trim() : ''
  const redirectUrl =
    redirectUrlRaw || (appBaseUrl ? `${appBaseUrl}/billing/verify` : undefined)

  const metadataIn =
    data?.metadata && typeof data.metadata === 'object'
      ? (data.metadata as Record<string, any>)
      : {}

  const requestedAmount = Number(data?.amount)
  const configuredAmount = expectedYearlyAmount(plan)
  const amount = configuredAmount ?? requestedAmount
  const contractMonths = YEARLY_CONTRACT_MONTHS

  if (!email) {
    throw new functions.https.HttpsError('invalid-argument', 'A valid email is required')
  }
  if (!storeId) {
    throw new functions.https.HttpsError('invalid-argument', 'storeId is required')
  }
  if (!plan || !configuredAmount) {
    throw new functions.https.HttpsError(
      'invalid-argument',
      'Choose the Sedifex Business annual subscription.',
    )
  }
  if (!Number.isFinite(requestedAmount) || requestedAmount <= 0) {
    throw new functions.https.HttpsError(
      'invalid-argument',
      'Amount must be greater than zero',
    )
  }
  if (requestedAmount !== configuredAmount) {
    throw new functions.https.HttpsError(
      'invalid-argument',
      `Invalid amount for ${plan}. Expected GHS ${configuredAmount}.`,
    )
  }

  const reference = `${storeId}_${Date.now()}`

  const payload = {
    email,
    amount: toKobo(amount),
    currency: 'GHS',
    reference,
    callback_url: redirectUrl,
    metadata: {
      ...metadataIn,
      storeId,
      plan: plan,
      billingCadence: 'yearly',
      contractMonths,
      yearlyAmountGhs: amount,
      createdBy: context.auth!.uid,
    },
  }

  const resp = await fetch('https://api.paystack.co/transaction/initialize', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${paystackSecret}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  })

  const json = (await resp.json()) as PaystackInitResponse

  if (!json?.status) {
    throw new functions.https.HttpsError(
      'internal',
      json?.message || 'Paystack init failed',
    )
  }

  const { authorization_url: authUrl } = json.data ?? {}

  try {
    await defaultDb
      .collection('subscriptions')
      .doc(storeId)
      .set(
        {
          provider: 'paystack',
          status: 'pending',
          plan,
          reference,
          amount,
          yearlyAmountGhs: amount,
          billingCadence: 'yearly',
          contractMonths,
          email,
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
          createdBy: context.auth!.uid,
        },
        { merge: true },
      )
  } catch (e) {
    functions.logger.warn('Failed to write pending subscription doc', { e, storeId })
  }

  return {
    ok: true,
    authorizationUrl: authUrl,
    reference,
    publicKey: paystackPublicKey || null,
  }
})

/**
 * Callable: check if signup/workspace is unlocked after Paystack payment
 *
 * Reads subscriptions/<storeId> and returns whether status === 'active'
 */
export const checkSignupUnlock = functions.https.onCall(async (data, context) => {
  assertAuthenticated(context)

  const storeId =
    typeof data?.storeId === 'string' ? data.storeId.trim() : ''
  if (!storeId) {
    throw new functions.https.HttpsError('invalid-argument', 'storeId is required')
  }

  const subRef = defaultDb.collection('subscriptions').doc(storeId)
  const snap = await subRef.get()

  if (!snap.exists) {
    return {
      ok: true,
      unlocked: false,
      status: 'pending' as const,
    }
  }

  const sub = snap.data() as any
  const status = typeof sub.status === 'string'
    ? sub.status.toLowerCase()
    : 'pending'
  const unlocked = status === 'active'

  return {
    ok: true,
    unlocked,
    status,
    plan: sub.plan ?? null,
    provider: sub.provider ?? 'paystack',
    reference: sub.reference ?? null,
    lastEvent: sub.lastEvent ?? null,
  }
})

/**
 * HTTP Webhook: Paystack event receiver (authoritative status)
 *
 * Verifies the Paystack signature against the raw request body.
 */
export const paystackWebhook = functions.https.onRequest(
  async (req, res): Promise<void> => {
    try {
      if (req.method !== 'POST') {
        res.status(405).send('Method Not Allowed')
        return
      }

      if (!verifyPaystackWebhookSignature(req, PAYSTACK_SECRET.value()?.trim() || '')) {
        res.status(401).send('Invalid signature')
        return
      }

      const event = req.body as PaystackEvent
      const evtType = event?.event || 'unknown'
      const data = event?.data || {}

      if (typeof data.reference === 'string' && data.reference.startsWith('SPL-')) {
        if (evtType === 'charge.success' || evtType === 'charge.failed') {
          await recordMerchantPaymentLink(evtType, data)
        }
        res.status(200).send('ok')
        return
      }

      if (typeof data.reference === 'string' && data.reference.startsWith('KWF-')) {
        if (evtType === 'charge.success' || evtType === 'charge.failed') {
          await recordFoundationPayment(evtType, data)
        }
        res.status(200).send('ok')
        return
      }

      functions.logger.info('Paystack webhook received', {
        event: evtType,
        reference: data.reference,
        email: data.customer?.email,
        amount: data.amount,
        metadata: data.metadata,
      })

      switch (evtType) {
        case 'charge.success': {
          const donationHandled = await updateDonationTransactionFromPaystackEvent(evtType, data)
          if (donationHandled) break

          const integrationOrderHandled = await updateIntegrationOrderFromPaystackEvent(evtType, data)
          if (integrationOrderHandled) break

          const storeId: string | undefined = data.metadata?.storeId
          if (!storeId) break

          const rawPlan: string | undefined =
            data.metadata?.plan || data.plan || undefined
          const plan: PlanId | null = rawPlan || null
          const email = data.customer?.email || null
          const amount =
            typeof data.amount === 'number' ? data.amount / 100 : null
          const paidAt = data.paid_at || null
          const reference = data.reference || null
          const fees = typeof data.fees === 'number' ? data.fees / 100 : null
          const metadata = data.metadata || null
          const contractMonths = getContractMonths(metadata)
          const period = buildContractPeriod(paidAt, contractMonths)
          const posChannel =
            data.channel ||
            (typeof data.metadata?.channel === 'string'
              ? data.metadata.channel
              : null)

          await defaultDb
            .collection('subscriptions')
            .doc(storeId)
            .set(
              {
                provider: 'paystack',
                status: 'active',
                plan,
                customerEmail: email,
                reference,
                amount,
                yearlyAmountGhs: amount,
                billingCadence: 'yearly',
                contractMonths,
                currentPeriodStart: period.startTimestamp,
                currentPeriodEnd: period.endTimestamp,
                lastPaymentAt: paidAt ? admin.firestore.Timestamp.fromDate(new Date(paidAt)) : period.startTimestamp,
                currency: data.currency || 'GHS',
                channel: data.channel || null,
                posChannel,
                fees,
                metadata,
                paidAt,
                updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                lastEvent: evtType,
              },
              { merge: true },
            )

          await defaultDb
            .collection('stores')
            .doc(storeId)
            .set(
              {
                contractStatus: 'active',
                paymentStatus: 'active',
                contractEnd: period.endTimestamp,
                billingPlan: plan,
                paymentProvider: 'paystack',
                billing: {
                  status: 'active',
                  planKey: plan,
                  provider: 'paystack',
                  cadence: 'yearly',
                  contractMonths,
                  currentPeriodStart: period.startTimestamp,
                  currentPeriodEnd: period.endTimestamp,
                  updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                },
                updatedAt: admin.firestore.FieldValue.serverTimestamp(),
              },
              { merge: true },
            )

          await recordPaystackEvent(storeId, evtType, data)
          break
        }

        case 'charge.failed': {
          const donationHandled = await updateDonationTransactionFromPaystackEvent(evtType, data)
          if (donationHandled) break

          const integrationOrderHandled = await updateIntegrationOrderFromPaystackEvent(evtType, data)
          if (integrationOrderHandled) break

          const storeId: string | undefined = data.metadata?.storeId
          const reference = data.reference || null
          const fees = typeof data.fees === 'number' ? data.fees / 100 : null

          if (storeId) {
            await defaultDb
              .collection('subscriptions')
              .doc(storeId)
              .set(
                {
                  provider: 'paystack',
                  status: 'failed',
                  plan: (data.metadata?.plan as PlanId | undefined) ?? null,
                  reference,
                  fees,
                  channel: data.channel || null,
                  updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                  lastEvent: evtType,
                },
                { merge: true },
              )

            await recordPaystackEvent(storeId, evtType, data)
          }
          break
        }

        default: {
          const storeId: string | undefined = data.metadata?.storeId
          if (storeId) {
            await recordPaystackEvent(storeId, evtType, data)
          }
          break
        }
      }

      res.status(200).send('ok')
    } catch (err) {
      functions.logger.error('paystackWebhook error', { err })
      res.status(500).send('error')
    }
  },
)

export const handlePaystackWebhook = paystackWebhook
export const createPaystackCheckout = createCheckout