import { onlineBookingHoldExpired, paidBookingReleasedTime } from './paidBookingVisibility'
import * as functions from 'firebase-functions/v1'
import { createHash, randomBytes } from 'crypto'
import { defaultDb } from './firestore'
import { paymentErrorFields } from './paymentDiagnostics'
import { initializeBookingCheckout, validHttpsUrl } from './integrationBookings'

type RecordData = Record<string, unknown>

const baseUrl = (process.env.SEDIFEX_CUSTOMER_PORTAL_BASE_URL || 'https://pay.sedifex.com').replace(/\/$/, '')
const linkLifetimeMs = 7 * 24 * 60 * 60 * 1000

function str(value: unknown) {
  return typeof value === 'string' ? value.trim() : ''
}

function hash(value: string) {
  return createHash('sha256').update(value).digest('hex')
}

function record(value: unknown): RecordData {
  return value && typeof value === 'object' ? value as RecordData : {}
}

function docId(value: unknown) {
  const id = str(value)
  if (!id || !/^[A-Za-z0-9_-]{1,220}$/.test(id)) {
    throw new functions.https.HttpsError('invalid-argument', 'Invalid booking or store.')
  }
  return id
}

function bookingDetails(booking: RecordData) {
  const payment = record(booking.payment)
  const status = str(booking.paymentStatus ?? booking.payment_status ?? payment.status).toLowerCase()
  const appointment = str(booking.bookingStatus ?? booking.status).toLowerCase()
  const amount = Number(booking.paymentAmount ?? booking.amount ?? booking.total ?? payment.amount ?? 0)
  const requestedCurrency = (str(booking.currency ?? record(booking.attributes).currency ?? payment.currency) || 'GHS').toUpperCase()
  const currency = /^[A-Z]{3}$/.test(requestedCurrency) ? requestedCurrency : 'GHS'
  const paid = booking.requireVerifiedOnlinePayment === true ? Boolean(booking.verifiedOnlinePaymentAt)
    : ['paid', 'success', 'successful', 'succeeded', 'settled', 'verified'].includes(status) || payment.confirmed === true
  const cancelled = [appointment, str(booking.status).toLowerCase()].some(value =>
    ['cancelled', 'canceled', 'completed', 'deleted', 'declined', 'rejected'].includes(value))
  const partial = ['partial', 'partially_paid', 'payment_partial', 'deposit_paid', 'part_paid'].includes(status)
  const savedBalance = booking.amountOutstanding ?? booking.amount_outstanding ?? payment.amountOutstanding
  const received = Number(booking.amountReceived ?? booking.amount_received ?? booking.amountPaid ?? payment.amountPaid
    ?? (partial ? booking.depositPaid ?? (savedBalance == null ? booking.depositAmount ?? payment.depositAmount : amount - Number(savedBalance)) : 0) ?? 0)
  const outstanding = Number(savedBalance ?? amount - received)
  const payable = !paid && !cancelled
    && ['', 'pending', 'unpaid', 'payment_pending', 'pending_payment', 'checkout_created', 'failed', 'payment_failed', 'partial', 'partially_paid', 'payment_partial', 'deposit_paid', 'part_paid'].includes(status)
    && Number.isFinite(amount) && Math.round(amount * 100) > 0 && currency === requestedCurrency
    && received >= 0 && Math.round(outstanding * 100) > 0 && Math.round((outstanding + received) * 100) === Math.round(amount * 100)
  return { amount, outstanding: paid ? 0 : outstanding, currency, paid, payable }
}

function checkoutUrl(value: unknown) {
  const url = validHttpsUrl(value)
  return url && new URL(url).hostname === 'checkout.paystack.com' ? url : null
}

function refs(storeId: string, bookingId: string) {
  const store = defaultDb.collection('stores').doc(storeId)
  return {
    store,
    booking: store.collection('integrationBookings').doc(bookingId),
    mirror: defaultDb.collection('integrationBookings').doc(bookingId),
    state: defaultDb.collection('bookingPaymentLinkState').doc(hash(JSON.stringify([storeId, bookingId]))),
  }
}

function readBooking(
  primary: FirebaseFirestore.DocumentSnapshot,
  mirror: FirebaseFirestore.DocumentSnapshot,
  storeId: string,
) {
  const primaryData = primary.data()
  const mirrorData = mirror.data()
  const matchingMirror = mirrorData?.storeId === storeId ? mirrorData : undefined
  const booking = primaryData ?? matchingMirror
  if (!booking) throw new functions.https.HttpsError('not-found', 'Booking not found.')
  // A successful payment recorded on either copy must prevent another checkout.
  return matchingMirror && bookingDetails(matchingMirror).paid ? matchingMirror : booking
}

function publicUrl(token: string) {
  return `${baseUrl}/booking-payment/${token}`
}

export const createBookingPaymentLink = functions.https.onCall(async (data, context) => {
  const uid = context.auth?.uid
  if (!uid) throw new functions.https.HttpsError('unauthenticated', 'Sign in to manage booking payments.')
  const storeId = docId(data?.storeId)
  const bookingId = docId(data?.bookingId)
  const { store } = refs(storeId, bookingId)
  const [storeSnap, memberSnap] = await Promise.all([
    store.get(),
    defaultDb.collection('teamMembers').doc(uid).get(),
  ])
  const member = memberSnap.data()
  const directAccess = member?.uid === uid && member.storeId === storeId
  const parentAccess = member?.uid === uid && member.role === 'owner'
    && Boolean(member.storeId) && member.storeId === storeSnap.get('parentStoreId')
  if (!storeSnap.exists || (!directAccess && !parentAccess)) {
    throw new functions.https.HttpsError('permission-denied', 'You do not have access to this booking.')
  }

  const link = await getOrCreateBookingPaymentLink(storeId, bookingId, data?.lookupOnly === true)
  if (!link) throw new functions.https.HttpsError('failed-precondition', 'This booking has no eligible balance to collect.')
  return link
})

export async function getOrCreateBookingPaymentLink(storeId: string, bookingId: string, lookupOnly = false) {
  const { booking, mirror, state } = refs(storeId, bookingId)
  return defaultDb.runTransaction(async tx => {
    const [bookingSnap, mirrorSnap, stateSnap] = await tx.getAll(booking, mirror, state)
    if (!bookingSnap.exists && mirrorSnap.data()?.storeId !== storeId) return null
    const current = readBooking(bookingSnap, mirrorSnap, storeId)
    const details = bookingDetails(current)
    if (!details.payable) return null

    const recent = stateSnap.data()
    if (recent && recent.expiresAtMs > Date.now() && recent.amount === details.outstanding && recent.currency === details.currency) {
      return { url: publicUrl(recent.token), expiresAtMs: recent.expiresAtMs }
    }

    if (lookupOnly) return { url: null, expiresAtMs: null }

    const token = randomBytes(32).toString('hex')
    const expiresAtMs = Date.now() + linkLifetimeMs
    tx.set(defaultDb.collection('bookingPaymentLinks').doc(hash(token)), { storeId, bookingId, expiresAtMs })
    tx.set(state, { token, expiresAtMs, amount: details.outstanding, currency: details.currency }, { merge: true })
    return { url: publicUrl(token), expiresAtMs }
  })
}

export const openBookingPaymentLink = functions.https.onCall(async (data, context) => {
  const token = str(data?.token)
  if (!/^[a-f0-9]{64}$/.test(token)) {
    throw new functions.https.HttpsError('not-found', 'This payment link is invalid.')
  }
  const link = (await defaultDb.collection('bookingPaymentLinks').doc(hash(token)).get()).data()
  if (!link || link.expiresAtMs <= Date.now()) {
    throw new functions.https.HttpsError('not-found', 'This payment link has expired or is invalid. Ask the business for a new link.')
  }

  const { storeId, bookingId } = link
  const { store, booking, mirror, state } = refs(storeId, bookingId)
  const result = await defaultDb.runTransaction(async tx => {
    const [storeSnap, bookingSnap, mirrorSnap, stateSnap] =
      await tx.getAll(store, booking, mirror, state)
    const current = readBooking(bookingSnap, mirrorSnap, storeId)
    const details = bookingDetails(current)
    const holdExpired = onlineBookingHoldExpired(current)
    if (!storeSnap.exists) throw new functions.https.HttpsError('not-found', 'This business is unavailable.')
    const summary = {
      ...details,
      payable: details.payable && !holdExpired,
      ...(current.requireVerifiedOnlinePayment === true ? {
        holdExpired, timeReleased: paidBookingReleasedTime(current),
        awaitingConfirmation: current.bookingStatus !== 'confirmed',
      } : {}),
      business: str(storeSnap.get('storeName') ?? storeSnap.get('name')) || 'Sedifex',
      service: str(current.serviceName ?? current.itemName) || 'Service booking',
      contactEmail: str(storeSnap.get('email') ?? storeSnap.get('ownerEmail')),
      contactPhone: str(storeSnap.get('phone')),
      date: str(current.bookingDate),
      time: str(current.bookingTime),
      reference: str(current.reference) || bookingId,
    }

    const previous = stateSnap.data()
    if (previous?.token !== token || (details.payable && (previous.amount !== details.outstanding || previous.currency !== details.currency))) {
      throw new functions.https.HttpsError('failed-precondition', 'The booking details changed. Ask the business for the latest payment link.')
    }
    if (data?.start !== true || !summary.payable) return { summary }

    const originalBookingReference = str(current.reference)
    const reference = str(previous.checkoutReference)
      || (current.paymentInitializationRequested === true && /^[A-Za-z0-9._=-]{1,220}$/.test(originalBookingReference)
        ? originalBookingReference : `BP-${randomBytes(24).toString('hex')}`)
    const originalReference = str(current.paymentReference ?? current.paystackReference ?? record(current.payment).reference)
    const references = [...new Set([reference, originalReference, str(current.reference), `BOOKING-${bookingId}`])]
      .filter(value => /^[A-Za-z0-9._=-]{1,220}$/.test(value))
    const checkoutRecords = await tx.getAll(...references.flatMap(id => [
      defaultDb.collection('checkoutIntents').doc(id),
      store.collection('integrationOrders').doc(id),
    ]))
    const linkedCheckouts = checkoutRecords.map(snapshot => snapshot.data()).filter(candidate =>
      candidate && candidate.storeId === storeId && (candidate.bookingId ?? candidate.booking_id) === bookingId)
    if (linkedCheckouts.some(candidate => candidate?.paymentStatus === 'paid' || candidate?.payment_status === 'paid')) {
      return { summary: current.requireVerifiedOnlinePayment === true
        ? { ...summary, payable: false }
        : { ...summary, paid: true, payable: false, outstanding: 0 } }
    }
    for (const candidate of linkedCheckouts) {
      if (!candidate) continue
      const status = str(candidate.paymentStatus ?? candidate.payment_status).toLowerCase()
      if (!['pending', 'checkout_created', 'pending_payment'].includes(status)) continue
      const url = checkoutUrl(candidate.checkoutUrl ?? candidate.authorizationUrl)
      if (!url) continue
      const listed = Number(candidate.listedAmount ?? candidate.clientSubmittedAmount)
      const minor = Number(candidate.baseAmountMinor ?? candidate.amountMinor ?? Math.round(Number(candidate.amount) * 100))
      const matchingBalance = candidate.listedCurrency
        ? candidate.listedCurrency === details.currency && Number.isFinite(listed) && Math.round(listed * 100) === Math.round(details.outstanding * 100)
        : minor === Math.round(details.outstanding * 100) && candidate.currency === details.currency
      if (!matchingBalance) {
        throw new functions.https.HttpsError('failed-precondition', 'Ask the business to review the existing checkout amount.')
      }
      return { summary, url }
    }
    if (!linkedCheckouts.length && (current.paymentUrl || current.checkoutUrl || record(current.payment).paymentUrl)) {
      throw new functions.https.HttpsError('failed-precondition', 'Ask the business to review the original checkout.')
    }
    if (previous?.checkoutStartedAtMs > Date.now() - 60_000) {
      throw new functions.https.HttpsError('unavailable', 'Checkout is opening. Please try again in a moment.')
    }

    const customer = record(current.customer)
    const email = str(customer.email ?? current.customerEmail ?? current.email)
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new functions.https.HttpsError('failed-precondition', 'Ask the business to add your email address to the booking.')
    }
    const checkoutAttemptId = randomBytes(16).toString('hex')
    tx.set(state, {
      checkoutReference: reference,
      checkoutAttemptId,
      checkoutStartedAtMs: Date.now(),
      checkoutAmountMinor: Math.round(details.outstanding * 100),
      checkoutCurrency: details.currency,
    }, { merge: true })
    return {
      summary,
      checkoutAttemptId,
      checkout: {
        req: context.rawRequest,
        storeId,
        bookingId,
        bookingReference: summary.reference,
        // This is a previously saved, server-validated balance, not a new catalog purchase.
        // Repricing a legacy GHS booking against a USD service, or a changed catalog price,
        // prevents recovery. The checkout core independently checks the stored booking balance.
        serviceId: '',
        quantity: Number(current.quantity) || 1,
        serviceName: summary.service,
        customer: { name: str(customer.name), email, phone: str(customer.phone) },
        amount: details.outstanding,
        currency: details.currency,
        returnUrl: `${publicUrl(token)}?returning=1`,
        sourceChannel: 'booking_payment_link',
        paymentReference: reference,
      },
    }
  })

  if (!result.checkout) return { ...result.summary, checkoutUrl: result.url ?? null }
  try {
    const initialized = await initializeBookingCheckout(result.checkout)
    const url = checkoutUrl(initialized.paymentUrl)
    if (!url) throw new Error('invalid-provider-checkout-url')
    return { ...result.summary, checkoutUrl: url }
  } catch (error) {
    functions.logger.error('Booking payment link checkout failed', { storeId, bookingId, ...paymentErrorFields(error) })
    const reason = error instanceof Error ? error.message : ''
    // These outcomes are returned before a new provider transaction is initialized.
    // Keep the core booking claim and any uncertain provider attempt untouched.
    if (['merchant-payment-routing-unavailable', 'booking-balance-unavailable', 'booking-price-changed'].includes(reason)) {
      try {
        await defaultDb.runTransaction(async tx => {
          const current = await tx.get(state)
          if (current.get('token') === token && current.get('checkoutAttemptId') === result.checkoutAttemptId) {
            tx.set(state, { checkoutStartedAtMs: 0 }, { merge: true })
          }
        })
      } catch {
        functions.logger.warn('Unable to release failed booking link attempt', { storeId, bookingId })
      }
    }
    if (reason === 'merchant-payment-routing-unavailable') {
      throw new functions.https.HttpsError('failed-precondition', 'Online payment is not available for this business. Contact the business with your booking reference.', { code: reason })
    }
    if (['booking-balance-unavailable', 'booking-price-changed', 'booking-checkout-requires-review', 'booking-checkout-verification-required'].includes(reason)) {
      throw new functions.https.HttpsError('failed-precondition', 'Your booking is saved. The existing payment or balance must be checked before another checkout can open. Contact the business with your booking reference.', { code: reason })
    }
    throw new functions.https.HttpsError('unavailable', 'Your booking is saved, but checkout could not be opened. Use this same payment link to retry, or contact the business with your booking reference.')
  }
})
