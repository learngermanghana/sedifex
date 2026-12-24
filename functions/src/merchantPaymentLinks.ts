import * as functions from 'firebase-functions/v1'
import { createHash, randomBytes } from 'crypto'
import { defaultDb, admin } from './firestore'
import { requireQuickPayMember } from './staffQuickPay'
import { createMerchantCheckout, getCatalogPriceMajor, itemIsCheckoutAvailable } from './integrationQuickPayCheckoutCreate'

const error = (code: functions.https.FunctionsErrorCode, message: string) => new functions.https.HttpsError(code, message)
const clean = (value: unknown, max = 160) => typeof value === 'string' ? value.trim().slice(0, max) : ''
const validId = (value: unknown) => typeof value === 'string' && /^[A-Za-z0-9_=-]{1,180}$/.test(value)
const hash = (values: unknown[]) => createHash('sha256').update(JSON.stringify(values)).digest('hex')
const maximumCustomMinor = 10_000_000

export function normalizePaymentService(id: string, data: FirebaseFirestore.DocumentData) {
  if (!validId(id) || !itemIsCheckoutAvailable(data)) return null
  const kind = clean(data.itemType ?? data.item_type ?? data.type).toLowerCase()
  const name = clean(data.name ?? data.serviceName ?? data.title ?? data.productName)
  const currency = (clean(data.currency, 8) || 'GHS').toUpperCase()
  const amount = getCatalogPriceMajor(data)
  return kind === 'service' && name && amount && amount > 0 && (currency === 'GHS' || currency === 'USD')
    ? { id, name, currency, amountMinor: Math.round(amount * 100) } : null
}

export function sanitizePaystackLink(value: unknown) {
  if (typeof value !== 'string') return ''
  try {
    const url = new URL(value)
    return url.origin === 'https://checkout.paystack.com' && !url.username && !url.password ? url.href : ''
  } catch { return '' }
}

export const listMerchantPaymentServices = functions.https.onCall(async (data, context) => {
  const { storeId, role } = await requireQuickPayMember(data?.storeId, context)
  const products = await defaultDb.collection('products').where('storeId', '==', storeId).limit(501).get()
  const services = products.docs.slice(0, 500).map(snap => normalizePaymentService(snap.id, snap.data()))
    .filter((item): item is NonNullable<typeof item> => item !== null)
    .sort((a, b) => a.name.localeCompare(b.name))
  return { services, canEnterAmount: role === 'owner', limited: products.size > 500 }
})

export const createMerchantPaymentLink = functions.https.onCall(async (data, context) => {
  const { storeId, role, uid } = await requireQuickPayMember(data?.storeId, context)
  if (process.env.SEDIFEX_MERCHANT_PAYMENT_LINKS_ENABLED !== 'true') {
    throw error('failed-precondition', 'Direct payment links are not enabled yet.')
  }
  const requestId = clean(data?.requestId, 64)
  if (!/^[a-f0-9-]{36}$/i.test(requestId)) throw error('invalid-argument', 'Refresh and try again.')
  const donation = data?.mode === 'donation'
  const custom = data?.mode === 'manual' || donation
  const serviceId = data?.serviceId
  if (!custom && (data?.mode !== 'service' || !validId(serviceId))) throw error('invalid-argument', 'Choose a service.')
  if (custom && role !== 'owner') throw error('permission-denied', 'Only the owner can enter a custom amount.')
  const amountMinor = data?.amountMinor
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 1 || (custom && amountMinor > maximumCustomMinor)) {
    throw error('invalid-argument', 'Enter a valid amount.')
  }
  const currency = custom ? 'GHS' : data?.currency
  if (currency !== 'GHS' && currency !== 'USD') throw error('invalid-argument', 'Choose a supported currency.')
  const description = custom ? clean(data?.description) : ''
  if (custom && !description) throw error('invalid-argument', 'Enter what the payment is for.')
  const identity = hash([donation ? 'donation' : custom ? 'manual' : 'service', custom ? description : serviceId, amountMinor, currency])
  const requestRef = defaultDb.collection('merchantPaymentLinkRequests').doc(hash([storeId, uid, requestId]))
  const ref = 'SPL-' + randomBytes(17).toString('hex')
  let name = description
  if (!custom) {
    const product = await defaultDb.collection('products').doc(serviceId).get()
    const row = product.data()
    const item = row?.storeId === storeId ? normalizePaymentService(serviceId, row) : null
    if (!item || item.amountMinor !== amountMinor || item.currency !== currency) throw error('failed-precondition', 'That service or price has changed. Refresh and choose it again.')
    name = item.name
  }

  const claim = await defaultDb.runTransaction(async tx => {
    const snap = await tx.get(requestRef)
    if (!snap.exists) {
      tx.create(requestRef, { identity, reference: ref, state: 'initializing', createdAt: admin.firestore.FieldValue.serverTimestamp() })
      return { acquired: true, reference: ref }
    }
    const prior = snap.data()!
    if (prior.identity !== identity) throw error('invalid-argument', 'The payment details changed. Try again.')
    return { acquired: false, reference: String(prior.reference) }
  })
  const reference = claim.reference
  if (!claim.acquired) {
    const [intentDoc, orderDoc] = await Promise.all([
      defaultDb.collection('checkoutIntents').doc(reference).get(),
      defaultDb.collection('stores').doc(storeId).collection('integrationOrders').doc(reference).get(),
    ])
    const intent = intentDoc.data()
    const url = !orderDoc.exists && intent?.storeId === storeId && intent?.payment_status === 'pending' ? sanitizePaystackLink(intent.checkoutUrl) : ''
    if (!url) throw error('failed-precondition', 'A checkout for this request is already in progress or no longer available.')
    return { url, reference, amountMinor: Number(intent?.amountMinor), currency: 'GHS' }
  }

  let result
  try {
    result = await createMerchantCheckout({
      storeId, reference, clientOrderId: reference, amount: amountMinor / 100, currency,
      customerEmail: `quickpay-${reference.toLowerCase()}@sedifex.com`,
      // Do not create a booking or collect customer details merely to share a link.
      sourceChannel: 'quick_pay', sourceLabel: 'Sedifex Payment Link',
      accountingType: donation ? 'donation' : 'service', itemName: name, serviceName: name,
      ...(!custom ? { items: [{ itemId: serviceId, itemType: 'service', quantity: 1, name }] } : {}),
      returnUrl: `https://pay.sedifex.com/quick-pay/receipt/${encodeURIComponent(storeId)}/${reference}`,
    }, false, false, donation ? 'donation' : custom ? 'custom' : { amount: amountMinor / 100, currency })
  } catch {
    // Keep the single claim after an ambiguous provider response. A retry must not create a second checkout.
    throw error('unavailable', 'Could not verify that the payment link was created. Please check before trying a new link.')
  }
  const url = sanitizePaystackLink(result.body.checkoutUrl)
  if (result.status !== 200 || !url) {
    if (result.status >= 400 && result.status < 500) await requestRef.delete()
    throw error('failed-precondition', ['merchant-payment-routing-unavailable', 'foundation-routing-unavailable'].includes(String(result.body.error))
      ? 'Set up a payout account before generating a payment link.'
      : result.body.error === 'service-price-changed' ? 'The service price changed. Refresh and try again.' : 'A payment link could not be created.')
  }
  const pricing = result.body.pricingSnapshot as { customerTotalMinor?: number } | undefined
  return { url, reference, amountMinor: pricing?.customerTotalMinor ?? null, currency: 'GHS' }
})
