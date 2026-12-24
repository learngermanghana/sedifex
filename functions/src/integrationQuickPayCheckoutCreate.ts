import { onlineBookingHoldExpired } from './paidBookingVisibility'
import { addStaffQuickPayAssignment, resolveQuickPayStaff } from './staffQuickPay'
import * as functions from 'firebase-functions/v1'
import { createHash } from 'crypto'
import { defineString } from 'firebase-functions/params'
import { admin, defaultDb } from './firestore'
import { getUsdGhsRates } from './currencyRates'
import { PaymentDiagnosticError, paymentErrorFields, providerDiagnostic, transportDiagnostic } from './paymentDiagnostics'

const PAYSTACK_SECRET_KEY = defineString('PAYSTACK_SECRET_KEY')
const APP_BASE_URL = defineString('APP_BASE_URL', { default: '' })
const INTEGRATION_CONTRACT_VERSION = defineString('INTEGRATION_CONTRACT_VERSION', {
  default: '2026-04-13',
})

type CheckoutBody = Record<string, unknown>

type NormalizedItemType = 'product' | 'service' | 'course'

const DEFAULT_PAYSTACK_PROCESSING_FEE_PERCENT = 1.95
const DEFAULT_SEDIFEX_COMMISSION_PERCENT = 3
const ONCO_NURSE_TEMPORARY_COLLECTION = {
  storeId: 'YvRddOFEYlhYoNrwqSyHwShPioR2',
  expiresAt: Date.parse('2026-12-19T00:00:00Z'),
}

type ResolvedPaymentRouting = {
  paystackSubaccountCode: string
  percentageCharge: number
  settlementMode: string
  status: string
  source: string
  splitEnabled: boolean
  splitDisabledReason: string | null
  raw: Record<string, unknown>
}

function clean(value: unknown, max = 500) {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function roundMoney(value: number) {
  return Math.round((value + Number.EPSILON) * 100) / 100
}

function getRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function getFirstArrayRecord(value: unknown): Record<string, unknown> {
  const items = Array.isArray(value) ? value : []
  const first = items[0]
  return getRecord(first)
}



function isTruthyFlag(value: unknown) {
  if (value === true) return true
  const normalized = clean(value, 40).toLowerCase()
  return ['1', 'true', 'yes', 'y', 'on', 'sandbox', 'test', 'test_mode'].includes(normalized)
}

function isSandboxCheckout(req: functions.https.Request, body: CheckoutBody) {
  const metadata = getRecord(body.metadata)
  return isTruthyFlag(req.get('x-sedifex-sandbox'))
    || isTruthyFlag(body.sandbox)
    || isTruthyFlag(body.sandboxMode)
    || isTruthyFlag(body.sandbox_mode)
    || isTruthyFlag(body.testMode)
    || isTruthyFlag(body.test_mode)
    || clean(body.mode, 40).toLowerCase() === 'sandbox'
    || isTruthyFlag(metadata.sandbox)
    || isTruthyFlag(metadata.sandboxMode)
    || isTruthyFlag(metadata.sandbox_mode)
    || isTruthyFlag(metadata.testMode)
    || isTruthyFlag(metadata.test_mode)
}

function getSandboxCheckoutUrl(reference: string, callbackUrl?: string) {
  if (!callbackUrl) return `https://sandbox.sedifex.test/checkout/${encodeURIComponent(reference)}`
  try {
    const url = new URL(callbackUrl)
    url.searchParams.set('sedifex_sandbox', 'true')
    url.searchParams.set('reference', reference)
    url.searchParams.set('status', 'sandbox_created')
    return url.toString()
  } catch (_error) {
    return `https://sandbox.sedifex.test/checkout/${encodeURIComponent(reference)}`
  }
}

function getBookingId(body: CheckoutBody) {
  const metadata = getRecord(body.metadata)
  return firstText([body.booking_id, body.bookingId, metadata.booking_id, metadata.bookingId], 220)
}

async function findExistingIntegrationOrderRefs(storeId: string, identifiers: string[]) {
  const unique = Array.from(new Set(identifiers.map(value => clean(value, 260)).filter(Boolean)))
  const refs = new Map<string, FirebaseFirestore.DocumentReference>()
  for (const identifier of unique) {
    const rootDirect = defaultDb.collection('integrationOrders').doc(identifier)
    const storeDirect = defaultDb.collection('stores').doc(storeId).collection('integrationOrders').doc(identifier)
    const [rootSnap, storeSnap] = await Promise.all([rootDirect.get(), storeDirect.get()])
    if (rootSnap.exists && rootSnap.get('storeId') === storeId) refs.set(rootDirect.path, rootDirect)
    if (storeSnap.exists) refs.set(storeDirect.path, storeDirect)
  }
  const fields = ['booking_id', 'bookingId', 'payment_reference', 'paymentReference', 'reference', 'clientOrderId', 'client_order_id']
  for (const field of fields) {
    for (let index = 0; index < unique.length; index += 10) {
      const chunk = unique.slice(index, index + 10)
      const [rootSnap, storeSnap] = await Promise.all([
        defaultDb.collection('integrationOrders').where(field, 'in', chunk).get(),
        defaultDb.collection('stores').doc(storeId).collection('integrationOrders').where(field, 'in', chunk).get(),
      ])
      rootSnap.docs.forEach(docSnap => refs.set(docSnap.ref.path, docSnap.ref))
      storeSnap.docs.forEach(docSnap => refs.set(docSnap.ref.path, docSnap.ref))
    }
  }
  return Array.from(refs.values())
}

function numberValue(value: unknown) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function firstText(values: unknown[], max = 220) {
  for (const value of values) {
    const text = clean(value, max)
    if (text) return text
  }
  return ''
}

function setCors(res: functions.Response, methods = 'POST, OPTIONS') {
  res.set('Access-Control-Allow-Origin', '*')
  res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-api-key, X-Sedifex-Contract-Version, X-Sedifex-Sandbox')
  res.set('Access-Control-Allow-Methods', methods)
}

function assertContract(req: functions.https.Request, res: functions.Response) {
  const expected = INTEGRATION_CONTRACT_VERSION.value() || '2026-04-13'
  const received = clean(req.get('x-sedifex-contract-version'), 80)
  res.set('x-sedifex-contract-version', expected)
  res.set('x-sedifex-request-id', `${Date.now()}-${Math.random().toString(36).slice(2)}`)
  if (received && received !== expected) {
    res.status(400).json({
      error: 'contract-version-mismatch',
      expectedVersion: expected,
      receivedVersion: received,
    })
    return false
  }
  return true
}

function getStoreId(body: CheckoutBody) {
  return clean(
    body.store_id
      ?? body.merchant_id
      ?? body.storeId
      ?? body.merchantId
      ?? body.selectedBranchStoreId
      ?? body.selected_branch_store_id
      ?? body.branchLocationId
      ?? body.branch_location_id,
    180,
  )
}

function getCustomer(body: CheckoutBody) {
  const nested = getRecord(body.customer)
  const email = clean(nested.email ?? body.customerEmail ?? body.customer_email ?? body.email, 220).toLowerCase()
  const name = clean(nested.name ?? body.customerName ?? body.customer_name ?? body.name, 220)
  const phone = clean(nested.phone ?? body.customerPhone ?? body.customer_phone ?? body.phone, 80)
  return { email, name, phone }
}

function getAmountMajor(body: CheckoutBody) {
  const direct = numberValue(body.amount)
  if (direct !== null && direct > 0) return direct

  const fallbackAmount = numberValue(body.servicePrice ?? body.service_price ?? body.totalAmount ?? body.total_amount)
  if (fallbackAmount !== null && fallbackAmount > 0) return fallbackAmount

  const snapshot = getRecord(body.pricing_snapshot ?? body.pricingSnapshot)
  const finalTotalMinor = numberValue(snapshot.final_total ?? snapshot.finalTotal ?? snapshot.final_total_minor ?? snapshot.finalTotalMinor)
  return finalTotalMinor !== null && finalTotalMinor > 0 ? finalTotalMinor / 100 : null
}

function getSubaccount(body: CheckoutBody) {
  const split = getRecord(body.splitPayment)
  const routing = getRecord(body.paymentRouting)
  return clean(
    body.subaccount
      ?? body.paystackSubaccountCode
      ?? body.paystack_subaccount_code
      ?? split.subaccount
      ?? routing.paystackSubaccountCode
      ?? routing.subaccountCode,
    140,
  )
}

function getTransactionChargeMinor(body: CheckoutBody) {
  const split = getRecord(body.splitPayment)
  const value = numberValue(split.transactionChargeMinor ?? split.transaction_charge ?? split.transactionCharge ?? body.transactionChargeMinor ?? body.transaction_charge)
  return value !== null && value > 0 ? Math.round(value) : null
}

function getPercentageCharge(value: unknown, fallback = DEFAULT_SEDIFEX_COMMISSION_PERCENT) {
  const parsed = numberValue(value)
  return parsed !== null && parsed > 0 ? parsed : fallback
}

function isQuickPayCheckout(body: CheckoutBody, metadata: Record<string, unknown>, sourceChannel: string) {
  return metadata.quickPay === true
    || metadata.quick_pay === true
    || clean(body.quickPay, 20).toLowerCase() === 'true'
    || clean(body.quick_pay, 20).toLowerCase() === 'true'
    || sourceChannel.toLowerCase().startsWith('quick_pay')
}

function isWebsiteCommerceCheckout(quickPayCheckout: boolean, details: ReturnType<typeof deriveCheckoutDetails>) {
  if (quickPayCheckout) return false
  return ['service_booking', 'service_purchase', 'product_order'].includes(details.recordType)
}

function calculateCustomerProcessingFeeMinor(
  baseTotalMinor: number,
  feePercent = DEFAULT_PAYSTACK_PROCESSING_FEE_PERCENT,
) {
  if (!Number.isFinite(baseTotalMinor) || baseTotalMinor <= 0) return 0
  if (!Number.isFinite(feePercent) || feePercent <= 0) return 0

  const rate = feePercent / 100

  if (rate >= 1) {
    throw new Error('Processing fee percent must be less than 100.')
  }

  return Math.max(0, Math.ceil(baseTotalMinor / (1 - rate)) - baseTotalMinor)
}

function calculateSedifexCommissionMinor(
  baseTotalMinor: number,
  commissionPercent = DEFAULT_SEDIFEX_COMMISSION_PERCENT,
) {
  if (!Number.isFinite(baseTotalMinor) || baseTotalMinor <= 0) return 0
  if (!Number.isFinite(commissionPercent) || commissionPercent <= 0) return 0

  return Math.round(baseTotalMinor * (commissionPercent / 100))
}

function normalizeRoutingSnapshot(input: {
  subaccount: string
  percentageCharge?: unknown
  settlementMode?: unknown
  status?: unknown
  source: string
  raw?: Record<string, unknown>
}): ResolvedPaymentRouting {
  const code = clean(input.subaccount, 140)
  const subaccount = /^ACCT_[A-Za-z0-9_]+$/.test(code) ? code : ''
  const settlementMode = clean(input.settlementMode, 80) || (subaccount ? 'subaccount' : '')
  const status = clean(input.status, 80) || (subaccount ? 'active' : '')
  const inactive = ['inactive', 'disabled', 'blocked', 'suspended'].includes(status.toLowerCase())
  const wrongMode = Boolean(settlementMode) && settlementMode.toLowerCase() !== 'subaccount'
  const splitEnabled = Boolean(subaccount) && !inactive && !wrongMode
  return {
    paystackSubaccountCode: subaccount,
    percentageCharge: getPercentageCharge(input.percentageCharge),
    settlementMode: settlementMode || 'subaccount',
    status: status || (splitEnabled ? 'active' : 'missing'),
    source: input.source,
    splitEnabled,
    splitDisabledReason: splitEnabled ? null : (!subaccount ? 'missing_paystack_subaccount' : inactive ? `routing_${status.toLowerCase()}` : 'settlement_mode_not_subaccount'),
    raw: input.raw ?? {},
  }
}

function routingFromBody(body: CheckoutBody): ResolvedPaymentRouting | null {
  const split = getRecord(body.splitPayment)
  const routing = getRecord(body.paymentRouting)
  const subaccount = getSubaccount(body)
  if (!subaccount) return null
  return normalizeRoutingSnapshot({
    subaccount,
    percentageCharge: routing.percentageCharge ?? routing.percentage_charge ?? split.percentageCharge ?? split.percentage_charge,
    settlementMode: routing.settlementMode ?? routing.settlement_mode ?? split.settlementMode ?? split.settlement_mode,
    status: routing.status ?? split.status,
    source: 'request_body',
    raw: { ...routing, ...split },
  })
}

// A legacy subaccount record is not enough to authorize a settlement destination.
// Confirm ownership using the metadata written by Sedifex during Paystack setup.
async function resolveDedicatedSubaccount(storeId: string, record: Record<string, unknown>): Promise<ResolvedPaymentRouting | null> {
  const code = clean(record.subaccountCode, 140)
  if (record.storeId !== storeId || record.provider !== 'paystack'
    || record.active !== true || clean(record.status, 80).toLowerCase() !== 'active'
    || !/^ACCT_[A-Za-z0-9_]+$/.test(code)) return null
  const key = PAYSTACK_SECRET_KEY.value()?.trim() || process.env.PAYSTACK_SECRET_KEY?.trim() || ''
  if (!key) {
    functions.logger.warn('Merchant subaccount fallback verification unavailable', { storeId, paymentStage: 'paystack-subaccount', errorCode: 'provider-key-not-configured', keyConfigured: false })
    return null
  }
  try {
    const response = await fetch(`https://api.paystack.co/subaccount/${encodeURIComponent(code)}`, {
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(10000),
    })
    const payload = getRecord(await response.json().catch(() => null))
    if (response.status === 404 && payload.status === false) return null
    if (!response.ok || payload.status !== true) {
      throw new PaymentDiagnosticError('paystack-subaccount', {
        ...providerDiagnostic(response.status, payload.message, payload.code), keyConfigured: true,
      })
    }
    const account = getRecord(payload.data)
    if (account.subaccount_code === code && account.active === false) {
      throw new PaymentDiagnosticError('paystack-subaccount', { errorCode: 'provider-subaccount-rejection' })
    }
    let metadata = getRecord(account.metadata)
    if (typeof account.metadata === 'string') {
      try { metadata = getRecord(JSON.parse(account.metadata)) } catch {
        functions.logger.warn('Merchant subaccount fallback verification unavailable', { storeId, paymentStage: 'paystack-subaccount', errorCode: 'provider-subaccount-metadata-invalid' })
        return null
      }
    }
    if (account.subaccount_code !== code || account.active !== true || account.currency !== 'GHS'
      || metadata.storeId !== storeId || metadata.platform !== 'sedifex') {
      functions.logger.warn('Merchant subaccount fallback verification unavailable', { storeId, paymentStage: 'paystack-subaccount', errorCode: 'provider-subaccount-identity-or-status-mismatch' })
      return null
    }
    return normalizeRoutingSnapshot({
      subaccount: code,
      percentageCharge: account.percentage_charge,
      settlementMode: 'subaccount',
      status: 'active',
      source: 'paystackSubaccounts.verified',
    })
  } catch (error) {
    if (error instanceof PaymentDiagnosticError) throw error
    throw transportDiagnostic('paystack-subaccount', error)
  }
}

function routingExplicitlyBlocked(routing: Record<string, unknown>) {
  const status = clean(routing.status, 80).toLowerCase()
  return routing.active === false || ['inactive', 'disabled', 'blocked', 'suspended', 'restricted'].includes(status)
}

function routingCanSplit(routing: Record<string, unknown>) {
  const status = clean(routing.status, 80).toLowerCase()
  const mode = clean(routing.settlementMode ?? routing.settlement_mode, 80).toLowerCase()
  return status !== 'sync_failed' && (!mode || mode === 'subaccount')
}

async function loadPaymentRoutingFromFirestore(storeId: string): Promise<ResolvedPaymentRouting> {
  const empty = normalizeRoutingSnapshot({
    subaccount: '',
    source: 'firestore',
    raw: {},
  })
  const storeSnap = await defaultDb.collection('stores').doc(storeId).get()
  const storeData = getRecord(storeSnap.data())
  if (!storeSnap.exists || storeData.suspended === true
    || ['suspended', 'disabled', 'blocked', 'restricted'].includes(clean(storeData.status, 80).toLowerCase())) return empty

  const settingsData = getRecord((await defaultDb.collection('storeSettings').doc(storeId).get()).data())
  const storeRouting = getRecord(storeData.paymentRouting)
  const settingsRouting = getRecord(settingsData.paymentRouting)
  if (routingExplicitlyBlocked(storeRouting) || routingExplicitlyBlocked(settingsRouting)) return empty

  const sources = [
    { data: storeData, routing: storeRouting, name: 'stores' },
    { data: settingsData, routing: settingsRouting, name: 'storeSettings' },
  ]
  let hasUnresolvedRoute = sources.some(({ routing }) => clean(routing.status, 80).toLowerCase() === 'sync_failed')
  for (const { data, routing, name } of sources) {
    const candidates = [
      { code: routing.paystackSubaccountCode ?? routing.subaccountCode, source: name + '.paymentRouting' },
      { code: data.paystackSubaccountCode ?? data.paystack_subaccount_code, source: name + '.paystackSubaccountCode' },
    ]
    for (const candidate of candidates) {
      const code = clean(candidate.code, 140)
      if (!code) continue
      hasUnresolvedRoute = true
      if (!routingCanSplit(routing)) continue
      const route = normalizeRoutingSnapshot({
        subaccount: code,
        percentageCharge: routing.percentageCharge ?? routing.percentage_charge,
        settlementMode: routing.settlementMode ?? routing.settlement_mode,
        status: routing.status,
        source: candidate.source,
        raw: routing,
      })
      if (route.splitEnabled) return route
    }
  }

  const dedicatedSnapshot = await defaultDb.collection('paystackSubaccounts').doc(storeId).get()
  const dedicatedRecord = getRecord(dedicatedSnapshot.data())
  if (routingExplicitlyBlocked(dedicatedRecord)) return empty
  if (dedicatedSnapshot.exists && sources.every(({ routing }) => routingCanSplit(routing))) {
    const dedicated = await resolveDedicatedSubaccount(storeId, dedicatedRecord)
    if (dedicated) return dedicated
  }
  hasUnresolvedRoute ||= dedicatedSnapshot.exists

  // Businesses without a settlement account use platform collection by default.
  // An unresolved existing settlement route requires explicit authorization.
  const authorizedStores = (process.env.SEDIFEX_PLATFORM_COLLECTION_STORES || '')
    .split(',').map(value => value.trim())
  const temporaryAuthorization = storeId === ONCO_NURSE_TEMPORARY_COLLECTION.storeId
    && Date.now() < ONCO_NURSE_TEMPORARY_COLLECTION.expiresAt
  if (!hasUnresolvedRoute || authorizedStores.includes(storeId) || temporaryAuthorization) {
    return {
      ...empty,
      settlementMode: 'platform_collection',
      status: 'active',
      source: hasUnresolvedRoute ? 'platform_collection_allowlist' : 'platform_collection_default',
      splitDisabledReason: hasUnresolvedRoute ? 'platform_collection_authorized' : 'missing_paystack_subaccount',
    }
  }
  return empty
}

function normalizeItemType(value: unknown): NormalizedItemType | '' {
  const normalized = clean(value, 80).toLowerCase().replace(/[\s_-]+/g, '_')
  if (normalized === 'course' || normalized === 'class' || normalized === 'training') return 'course'
  if (normalized === 'service' || normalized === 'booking' || normalized === 'service_booking' || normalized === 'service_purchase' || normalized === 'tour_package' || normalized === 'tour' || normalized === 'trip') return 'service'
  if (normalized === 'product' || normalized === 'product_order' || normalized === 'physical_product') return 'product'
  return ''
}

function normalizeAccountingType(value: unknown) {
  const normalized = clean(value, 80).toLowerCase().replace(/[\s-]+/g, '_')
  if (!normalized) return ''
  if (['booking', 'service_booking', 'appointment'].includes(normalized)) return 'booking'
  if (['service', 'service_purchase', 'service_payment'].includes(normalized)) return 'service'
  if (['course', 'class', 'training', 'course_payment'].includes(normalized)) return 'course'
  if (['student_registration', 'registration', 'student'].includes(normalized)) return 'student_registration'
  if (['donation', 'donor'].includes(normalized)) return 'donation'
  if (['product', 'product_order', 'physical_product'].includes(normalized)) return 'product'
  return normalized
}

function getSnapshotItems(body: CheckoutBody) {
  const snapshot = getRecord(body.pricing_snapshot ?? body.pricingSnapshot)
  return Array.isArray(snapshot.items) ? snapshot.items.map(getRecord) : []
}

function deriveCheckoutDetails(body: CheckoutBody) {
  const rawItems = Array.isArray(body.items) ? body.items.map(getRecord) : []
  const firstItem = rawItems[0] ?? {}
  const snapshotItems = getSnapshotItems(body)
  const firstSnapshotItem = snapshotItems[0] ?? {}
  const metadata = getRecord(body.metadata)

  const itemName = firstText([
    body.itemName,
    body.productName,
    body.serviceName,
    firstItem.itemName,
    firstItem.name,
    firstItem.title,
    firstSnapshotItem.itemName,
    firstSnapshotItem.name,
    firstSnapshotItem.title,
    metadata.itemName,
  ])
  const productName = firstText([body.productName, firstItem.productName, firstSnapshotItem.productName, metadata.productName])
  const serviceName = firstText([body.serviceName, firstItem.serviceName, firstItem.name, firstSnapshotItem.serviceName, metadata.serviceName])

  const quickPayType = firstText([
    body.quickPayType,
    firstItem.quickPayType,
    firstItem.originalQuickPayType,
    firstSnapshotItem.quickPayType,
    firstSnapshotItem.originalQuickPayType,
    metadata.quickPayType,
    metadata.originalQuickPayType,
  ], 80).toUpperCase()

  const accountingType = normalizeAccountingType(firstText([
    body.accountingType,
    body.orderType,
    body.order_type,
    firstItem.accountingType,
    firstItem.orderType,
    firstItem.quickPayType,
    firstSnapshotItem.accountingType,
    firstSnapshotItem.quickPayType,
    metadata.accountingType,
    metadata.orderType,
    metadata.quickPayType,
  ], 80))

  const itemType = normalizeItemType(
    body.itemType
      ?? body.item_type
      ?? firstItem.itemType
      ?? firstItem.item_type
      ?? firstItem.type
      ?? firstSnapshotItem.itemType
      ?? firstSnapshotItem.item_type
      ?? firstSnapshotItem.type
      ?? metadata.itemType
      ?? metadata.item_type,
  ) || (accountingType === 'product' ? 'product' : accountingType === 'course' ? 'course' : accountingType ? 'service' : productName ? 'product' : 'service')

  const recordType = accountingType === 'booking' || quickPayType === 'BOOKING'
    ? 'service_booking'
    : accountingType === 'service' || quickPayType === 'SERVICE'
      ? 'service_purchase'
      : accountingType === 'course' || quickPayType === 'COURSE'
        ? 'course_payment'
        : accountingType === 'student_registration' || quickPayType === 'STUDENT_REGISTRATION'
          ? 'student_registration'
          : accountingType === 'donation' || quickPayType === 'DONATION'
            ? 'donation'
            : itemType === 'product'
              ? 'product_order'
              : itemType === 'course'
                ? 'course_payment'
                : 'service_purchase'

  const enrichedItems = rawItems.map((item) => {
    const itemId = clean(item.item_id ?? item.itemId, 220)
    const snapshotMatch = snapshotItems.find(snapshot => clean(snapshot.item_id ?? snapshot.itemId, 220) === itemId) ?? {}
    const resolvedName = firstText([item.name, item.itemName, item.serviceName, item.productName, snapshotMatch.name, snapshotMatch.itemName])
    const resolvedType = normalizeItemType(item.itemType ?? item.item_type ?? item.type ?? snapshotMatch.itemType ?? snapshotMatch.item_type ?? snapshotMatch.type) || itemType
    return {
      ...item,
      ...(resolvedName ? { name: resolvedName, itemName: resolvedName } : {}),
      itemType: resolvedType,
      item_type: resolvedType,
      accountingType: recordType,
      orderType: recordType,
      order_type: recordType,
    }
  })

  return {
    metadata,
    quickPayType,
    accountingType: accountingType || recordType,
    itemType,
    recordType,
    itemName,
    productName,
    serviceName,
    enrichedItems,
  }
}

type AuthoritativePricingLine = {
  itemId: string
  name: string | null
  itemType: string
  quantity: number
  listedUnitAmount: number
  listedCurrency: 'GHS' | 'USD'
  listedLineAmount: number
  paymentLineAmountGhs: number
}

export function itemIsCheckoutAvailable(record: Record<string, unknown>) {
  if (record.isWebsiteVisible === false) return false
  if (record.isPublished === false) return false
  const status = clean(record.status, 40).toLowerCase()
  return !['draft', 'archived', 'deleted', 'removed', 'hidden', 'inactive'].includes(status)
}

export function getCatalogPriceMajor(record: Record<string, unknown>) {
  const direct = numberValue(record.price ?? record.sellingPrice ?? record.salePrice ?? record.amount ?? record.fee)
  if (direct !== null && direct >= 0) return direct
  const minor = numberValue(record.priceMinor ?? record.amountMinor)
  if (minor !== null && minor >= 0) return minor / 100
  return null
}

async function resolveAuthoritativeCatalogItem(storeId: string, itemId: string) {
  const directRefs = [
    defaultDb.collection('stores').doc(storeId).collection('products').doc(itemId),
    defaultDb.collection('stores').doc(storeId).collection('services').doc(itemId),
    defaultDb.collection('stores').doc(storeId).collection('courses').doc(itemId),
    defaultDb.collection('products').doc(itemId),
    defaultDb.collection('services').doc(itemId),
    defaultDb.collection('courses').doc(itemId),
    defaultDb.collection('publicListings').doc(itemId),
  ]

  for (const ref of directRefs) {
    const snap = await ref.get()
    if (!snap.exists) continue
    const record = (snap.data() ?? {}) as Record<string, unknown>
    const recordStoreId = clean(record.storeId, 180)
    if (recordStoreId && recordStoreId !== storeId) continue
    if (!itemIsCheckoutAvailable(record)) return { unavailable: true as const, item: record }
    return { unavailable: false as const, item: record }
  }

  const queryCollections = ['publicListings', 'v1IntegrationProducts']
  const queryFields = ['id', 'productId', 'sourceProductId']
  for (const collectionName of queryCollections) {
    for (const field of queryFields) {
      const snap = await defaultDb
        .collection(collectionName)
        .where(field, '==', itemId)
        .where('storeId', '==', storeId)
        .limit(1)
        .get()
      if (snap.empty) continue
      const record = (snap.docs[0].data() ?? {}) as Record<string, unknown>
      if (!itemIsCheckoutAvailable(record)) return { unavailable: true as const, item: record }
      return { unavailable: false as const, item: record }
    }
  }

  return null
}

function checkoutItemRequests(body: CheckoutBody) {
  const rawItems = Array.isArray(body.items) ? body.items.map(getRecord) : []
  if (rawItems.length) {
    return rawItems.map((item) => ({
      itemId: clean(item.item_id ?? item.itemId ?? item.productId ?? item.serviceId ?? item.id, 220),
      quantity: Math.max(1, Math.round(numberValue(item.qty ?? item.quantity) ?? 1)),
      hintedType: normalizeItemType(item.itemType ?? item.item_type ?? item.type) || '',
    }))
  }

  const itemId = clean(
    body.item_id ?? body.itemId ?? body.productId ?? body.product_id ?? body.serviceId ?? body.service_id,
    220,
  )
  if (!itemId) return []
  return [{
    itemId,
    quantity: Math.max(1, Math.round(numberValue(body.qty ?? body.quantity) ?? 1)),
    hintedType: normalizeItemType(body.itemType ?? body.item_type) || '',
  }]
}

async function resolveAuthoritativePricing(body: CheckoutBody, storeId: string, rootStoreProductsOnly = false) {
  const requestedItems = checkoutItemRequests(body).filter(item => item.itemId)
  if (!requestedItems.length) return null

  let rates: Awaited<ReturnType<typeof getUsdGhsRates>> | null = null
  const lines: AuthoritativePricingLine[] = []

  for (const requested of requestedItems) {
    const resolved = rootStoreProductsOnly
      ? await defaultDb.collection('products').doc(requested.itemId).get().then(snap => {
        const item = snap.data()
        return item?.storeId === storeId ? { item, unavailable: !itemIsCheckoutAvailable(item) } : null
      })
      : await resolveAuthoritativeCatalogItem(storeId, requested.itemId)
    if (!resolved) return null
    if (resolved.unavailable) {
      throw new Error(`Item ${requested.itemId} is not available for website checkout.`)
    }

    const price = getCatalogPriceMajor(resolved.item)
    if (price === null || price < 0) {
      throw new Error(`Item ${requested.itemId} does not have a valid Sedifex price.`)
    }

    const listedCurrencyRaw = (clean(resolved.item.currency, 20) || 'GHS').toUpperCase()
    if (listedCurrencyRaw !== 'GHS' && listedCurrencyRaw !== 'USD') {
      throw new Error(`Item ${requested.itemId} uses an unsupported currency.`)
    }
    const listedCurrency = listedCurrencyRaw as 'GHS' | 'USD'
    const listedLineAmount = roundMoney(price * requested.quantity)
    if (listedCurrency === 'USD' && !rates) {
      rates = await getUsdGhsRates({ refreshIfMissing: true })
    }
    const paymentLineAmountGhs = listedCurrency === 'USD'
      ? roundMoney(listedLineAmount * rates!.usdToGhs)
      : listedLineAmount

    lines.push({
      itemId: requested.itemId,
      name: firstText([resolved.item.name, resolved.item.title, resolved.item.productName, resolved.item.serviceName]) || null,
      itemType: normalizeItemType(resolved.item.itemType ?? resolved.item.item_type ?? resolved.item.type) || requested.hintedType || 'product',
      quantity: requested.quantity,
      listedUnitAmount: price,
      listedCurrency,
      listedLineAmount,
      paymentLineAmountGhs,
    })
  }

  const currencies = Array.from(new Set(lines.map(line => line.listedCurrency)))
  const homogeneousCurrency = currencies.length === 1 ? currencies[0] : null
  const listedAmount = homogeneousCurrency
    ? roundMoney(lines.reduce((sum, line) => sum + line.listedLineAmount, 0))
    : null
  const paymentAmountGhs = roundMoney(lines.reduce((sum, line) => sum + line.paymentLineAmountGhs, 0))

  return {
    lines,
    listedAmount,
    listedCurrency: homogeneousCurrency ?? 'MIXED',
    paymentAmountGhs,
    exchangeRateUpdatedAt: rates?.fetchedAt ?? null,
    exchangeRateUsdToGhs: rates?.usdToGhs ?? null,
    priceSource: 'sedifex_catalog' as const,
  }
}

async function initializePaystack(payload: Record<string, unknown>) {
  const key = PAYSTACK_SECRET_KEY.value()?.trim() || process.env.PAYSTACK_SECRET_KEY?.trim() || ''
  if (!key) throw new PaymentDiagnosticError('paystack-initialize', { errorCode: 'provider-key-not-configured', keyConfigured: false })

  const response = await fetch('https://api.paystack.co/transaction/initialize', {
    method: 'POST',
    signal: AbortSignal.timeout(15000),
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(payload),
  }).catch(error => { throw transportDiagnostic('paystack-initialize', error) })
  const json = await response.json().catch(() => null) as {
    status?: boolean
    message?: string
    code?: string
    data?: { authorization_url?: string; access_code?: string; reference?: string }
  } | null
  if (!response.ok || !json?.status) throw new PaymentDiagnosticError('paystack-initialize', { ...providerDiagnostic(response.status, json?.message, json?.code), keyConfigured: true })
  return json
}

export const integrationCheckoutCreate = functions.https.onRequest(async (req, res): Promise<void> => {
  setCors(res)
  if (req.method === 'OPTIONS') {
    res.status(204).send('')
    return
  }
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'method-not-allowed' })
    return
  }
  if (!assertContract(req, res)) return

  try {
    const body = (req.body ?? {}) as CheckoutBody
    const result = await createMerchantCheckout(body, isSandboxCheckout(req, body))
    res.status(result.status).json(result.body)
  } catch (error) {
    if (error instanceof functions.https.HttpsError && error.code === 'permission-denied') {
      res.status(403).json({ error: error.message })
      return
    }
    const diagnostic = paymentErrorFields(error)
    functions.logger.error('integrationCheckoutCreate failed', diagnostic)
    res.status(500).json({
      error: 'checkout-create-failed',
      diagnosticCode: diagnostic.errorCode,
      paymentStage: diagnostic.paymentStage,
    })
  }
})

export async function createMerchantCheckout(body: CheckoutBody, sandboxCheckout = false, foundationDonation = false, serviceLink?: { amount: number; currency: string } | 'custom' | 'donation') {
  const storeId = getStoreId(body)
  const customer = getCustomer(body)
  const clientAmountMajor = getAmountMajor(body)
  const bookingId = getBookingId(body)
  let reference = clean(body.payment_reference ?? body.reference, 220) || clean(body.client_order_id ?? body.clientOrderId, 220) || bookingId || `${storeId}_${Date.now()}`
  const clientListedCurrency = (clean(body.currency, 20) || 'GHS').toUpperCase()
  const callbackUrl = clean(body.returnUrl, 700) || APP_BASE_URL.value() || undefined
  const sourceChannel = clean(body.sourceChannel ?? body.source_channel, 80) || 'integration_checkout'
  const sourceLabel = clean(body.sourceLabel ?? body.source_label, 120) || 'Sedifex checkout'
  const listedTransactionChargeMinor = getTransactionChargeMinor(body)
  const details = deriveCheckoutDetails(body)
  const quickPayCheckout = isQuickPayCheckout(body, details.metadata, sourceChannel)
  const websiteCommerceCheckout = isWebsiteCommerceCheckout(quickPayCheckout, details)

  if (!storeId) {
    return { status: 400, body: { error: 'missing-store-id' } }
  }
  if (!customer.email) {
    return { status: 400, body: { error: 'customer-email-required' } }
  }

  if (body.staffQuickPayToken && !/^[A-Za-z0-9_-]{1,220}$/.test(reference)) {
    return { status: 400, body: { error: 'invalid-payment-reference' } }
  }
  const staffUid = await resolveQuickPayStaff(body.staffQuickPayToken, storeId)
  if (staffUid && (!quickPayCheckout || sandboxCheckout || sourceChannel !== 'quick_pay_qr' || bookingId)) {
    return { status: 400, body: { error: 'invalid-staff-quick-pay-checkout' } }
  }

  let currentBooking: FirebaseFirestore.DocumentData | undefined
  if (bookingId && !sandboxCheckout) {
    if (!/^[A-Za-z0-9._=-]{1,220}$/.test(bookingId) || !/^[A-Za-z0-9._=-]{1,220}$/.test(reference)) {
      return { status: 400, body: { ok: false, error: 'invalid-booking-reference' } }
    }
    const booking = (await defaultDb.collection('stores').doc(storeId).collection('integrationBookings').doc(bookingId).get()).data()
    currentBooking = booking
    if (booking && onlineBookingHoldExpired(booking)) {
      return { status: 409, body: { ok: false, error: 'booking-hold-expired' } }
    }
    const payment = getRecord(booking?.payment)
    const total = numberValue(booking?.paymentAmount ?? booking?.amount ?? payment.amount)
    const status = clean(booking?.paymentStatus ?? booking?.payment_status ?? payment.status, 80).toLowerCase()
    const appointment = clean(booking?.bookingStatus ?? booking?.status, 80).toLowerCase()
    const recordedDeposit = numberValue(booking?.amountReceived ?? booking?.amount_received ?? booking?.depositPaid ?? booking?.depositAmount ?? payment.depositAmount)
    const isPartial = ['partial', 'partially_paid', 'payment_partial', 'deposit_paid', 'part_paid'].includes(status)
    const balance = numberValue(booking?.amountOutstanding ?? booking?.amount_outstanding ?? payment.amountOutstanding)
      ?? (isPartial && total !== null && recordedDeposit !== null ? total - recordedDeposit : total)
    const expectedCurrency = (clean(booking?.currency ?? getRecord(booking?.attributes).currency ?? payment.currency, 20) || 'GHS').toUpperCase()
    if (!booking || booking.paymentConfirmedAt || payment.confirmed === true
      || ['paid', 'success', 'confirmed', 'awaiting_verification', 'refunded'].includes(status)
      || ['cancelled', 'canceled', 'completed', 'deleted'].includes(appointment)
      || balance === null || balance <= 0 || clientAmountMajor === null
      || Math.round(balance * 100) !== Math.round(clientAmountMajor * 100) || expectedCurrency !== clientListedCurrency) {
      return { status: 409, body: { ok: false, error: 'booking-balance-unavailable' } }
    }
  }
  const authoritativePricing = await resolveAuthoritativePricing(body, storeId, Boolean(serviceLink && typeof serviceLink === 'object'))
  if (bookingId && authoritativePricing && (authoritativePricing.listedCurrency !== clientListedCurrency
    || authoritativePricing.listedAmount !== clientAmountMajor)) {
    return { status: 409, body: { ok: false, error: 'booking-price-changed' } }
  }
  if (reference.startsWith('SPL-') && !serviceLink) {
    return { status: 400, body: { ok: false, error: 'reserved-reference' } }
  }
  if (serviceLink && typeof serviceLink === 'object' && (authoritativePricing?.lines.length !== 1
    || authoritativePricing.lines[0].itemType !== 'service'
    || authoritativePricing.listedAmount !== serviceLink.amount
    || authoritativePricing.listedCurrency !== serviceLink.currency)) {
    return { status: 409, body: { ok: false, error: 'service-price-changed' } }
  }
  const amountMajor = authoritativePricing?.listedAmount ?? clientAmountMajor
  const listedCurrency = authoritativePricing?.listedCurrency ?? clientListedCurrency
  const paymentAmountMajor = authoritativePricing?.paymentAmountGhs
    ?? (listedCurrency === 'USD'
      ? roundMoney((amountMajor ?? 0) * (await getUsdGhsRates({ refreshIfMissing: true })).usdToGhs)
      : roundMoney(amountMajor ?? 0))

  if (!paymentAmountMajor || paymentAmountMajor <= 0) {
    return { status: 400, body: { error: 'amount-required' } }
  }
  if (!authoritativePricing && listedCurrency !== 'GHS' && listedCurrency !== 'USD') {
    return { status: 400, body: {
      error: 'unsupported-currency',
      message: 'Sedifex checkout currently supports item prices in GHS or USD only.',
    } }
  }

  const currencyRates = listedCurrency === 'USD' && !authoritativePricing
    ? await getUsdGhsRates({ refreshIfMissing: true })
    : null
  const auditExchangeRateUsdToGhs = authoritativePricing?.exchangeRateUsdToGhs ?? currencyRates?.usdToGhs ?? null
  const auditExchangeRateUpdatedAt = authoritativePricing?.exchangeRateUpdatedAt ?? currencyRates?.fetchedAt ?? null
  const transactionChargeMinor = listedCurrency === 'USD' && listedTransactionChargeMinor && auditExchangeRateUsdToGhs
    ? Math.round((listedTransactionChargeMinor / 100) * auditExchangeRateUsdToGhs * 100)
    : listedTransactionChargeMinor
  const currency = 'GHS'
  const baseTotalMinor = Math.round(paymentAmountMajor * 100)
  if (!foundationDonation && reference.startsWith('KWF-')) {
    return { status: 400, body: { error: 'reserved-reference' } }
  }
  const merchantCheckout = foundationDonation || Boolean(bookingId) || quickPayCheckout || websiteCommerceCheckout
  const paymentRouting = merchantCheckout ? await loadPaymentRoutingFromFirestore(storeId)
    : routingFromBody(body) ?? normalizeRoutingSnapshot({ subaccount: '', source: 'none' })
  const subaccount = paymentRouting.splitEnabled ? paymentRouting.paystackSubaccountCode : ''
  const platformCollection = merchantCheckout && paymentRouting.settlementMode === 'platform_collection'
  // A gift must have an active merchant payout route before opening Paystack.
  if ((foundationDonation || serviceLink === 'donation') && !subaccount) {
    return { status: 409, body: { error: 'foundation-routing-unavailable' } }
  }
  if (merchantCheckout && !subaccount && !platformCollection && !sandboxCheckout) {
    return { status: 409, body: { ok: false, error: 'merchant-payment-routing-unavailable' } }
  }
  if (platformCollection && websiteCommerceCheckout && !bookingId && !authoritativePricing && !sandboxCheckout) {
    return { status: 409, body: { ok: false, error: 'checkout-catalog-price-required' } }
  }
  const commissionPercent = websiteCommerceCheckout
    ? DEFAULT_SEDIFEX_COMMISSION_PERCENT
    : paymentRouting.percentageCharge || DEFAULT_SEDIFEX_COMMISSION_PERCENT
  const customerPaysProcessingFee = foundationDonation || quickPayCheckout || websiteCommerceCheckout
  const processingFeeMinor = customerPaysProcessingFee
    ? calculateCustomerProcessingFeeMinor(baseTotalMinor)
    : 0
  const customerTotalMinor = baseTotalMinor + processingFeeMinor
  const automaticSedifexCommission = quickPayCheckout || websiteCommerceCheckout
  const sedifexCommissionMinor = subaccount
    ? (automaticSedifexCommission
      ? calculateSedifexCommissionMinor(baseTotalMinor, commissionPercent)
      : transactionChargeMinor ?? 0)
    : 0
  const pricingSnapshot = {
    baseTotalMinor,
    processingFeeMinor,
    customerTotalMinor,
    sedifexCommissionMinor,
    customerPaysProcessingFee,
    automaticSedifexCommission,
    merchantPaysCommission: sedifexCommissionMinor > 0,
    priceSource: authoritativePricing?.priceSource ?? 'client_amount',
    clientSubmittedAmount: clientAmountMajor,
    clientSubmittedCurrency: clientListedCurrency,
    listedAmount: amountMajor,
    listedCurrency,
    paymentAmountGhs: paymentAmountMajor,
    paymentCurrency: 'GHS',
    exchangeRateUsdToGhs: auditExchangeRateUsdToGhs,
    exchangeRateUpdatedAt: auditExchangeRateUpdatedAt,
  }
  const { exchangeRateUsdToGhs: _internalExchangeRate, ...publicPricingSnapshot } = pricingSnapshot
  void _internalExchangeRate

  const merchantSettlementStatus = platformCollection ? 'awaiting_merchant_settlement' : null
  const paymentRoutingSnapshot = {
    paystackSubaccountCode: paymentRouting.paystackSubaccountCode || null,
    percentageCharge: commissionPercent,
    settlementMode: paymentRouting.settlementMode,
    status: paymentRouting.status,
    source: paymentRouting.source,
    splitEnabled: Boolean(subaccount),
    splitDisabledReason: subaccount ? null : paymentRouting.splitDisabledReason,
    priceSource: authoritativePricing?.priceSource ?? 'client_amount',
  }
  const paystackSplitSnapshot = subaccount ? {
    enabled: true,
    provider: 'paystack',
    mode: 'subaccount',
    subaccount,
    transactionChargeMinor: sedifexCommissionMinor,
    transaction_charge: sedifexCommissionMinor,
    bearer: sedifexCommissionMinor > 0 ? 'subaccount' : null,
    percentageCharge: commissionPercent,
    customerPaysProcessingFee,
    automaticSedifexCommission,
    merchantPaysCommission: sedifexCommissionMinor > 0,
  } : {
    enabled: false,
    provider: 'paystack',
    mode: paymentRouting.settlementMode,
    subaccount: null,
    transactionChargeMinor: 0,
    transaction_charge: 0,
    bearer: null,
    percentageCharge: commissionPercent,
    customerPaysProcessingFee,
    automaticSedifexCommission,
    merchantPaysCommission: false,
    splitDisabledReason: paymentRouting.splitDisabledReason,
  }

  const authoritativeOrderItems = authoritativePricing
    ? authoritativePricing.lines.map(line => ({
        item_id: line.itemId,
        itemId: line.itemId,
        name: line.name,
        itemName: line.name,
        itemType: line.itemType,
        item_type: line.itemType,
        qty: line.quantity,
        quantity: line.quantity,
        price: line.listedUnitAmount,
        unitPrice: line.listedUnitAmount,
        currency: line.listedCurrency,
        lineTotal: line.listedLineAmount,
        paymentLineAmountGhs: line.paymentLineAmountGhs,
      }))
    : null

  const storedMetadata = {
    ...details.metadata,
    quickPay: details.metadata.quickPay ?? quickPayCheckout,
    storeId,
    merchantId: storeId,
    clientOrderId: clean(body.client_order_id ?? body.clientOrderId, 220) || reference,
    sedifexOrderId: reference,
    bookingId: bookingId || null,
    booking_id: bookingId || null,
    sourceChannel,
    sourceLabel,
    customerName: customer.name || null,
    customerEmail: customer.email,
    customerPhone: customer.phone || null,
    itemName: details.itemName || null,
    itemType: details.itemType,
    quickPayType: details.quickPayType || null,
    accountingType: details.accountingType,
    orderType: details.recordType,
    recordType: details.recordType,
    paystackSubaccountCode: subaccount || null,
    baseTotalMinor,
    processingFeeMinor,
    customerTotalMinor,
    sedifexCommissionMinor,
    priceSource: authoritativePricing?.priceSource ?? 'client_amount',
    clientSubmittedAmount: clientAmountMajor,
    clientSubmittedCurrency: clientListedCurrency,
    listedAmount: amountMajor,
    listedCurrency,
    paymentAmountGhs: paymentAmountMajor,
    paymentCurrency: 'GHS',
    exchangeRateUsdToGhs: auditExchangeRateUsdToGhs,
    exchangeRateUpdatedAt: auditExchangeRateUpdatedAt,
    customerPaysProcessingFee,
    automaticSedifexCommission,
    merchantPaysCommission: sedifexCommissionMinor > 0,
    settlementMode: paymentRouting.settlementMode,
    merchantSettlementStatus,
    splitEnabled: Boolean(subaccount),
    splitDisabledReason: subaccount ? null : paymentRouting.splitDisabledReason,
  }

  if (sandboxCheckout) {
    const sandboxCheckoutUrl = getSandboxCheckoutUrl(reference, callbackUrl)
    return { status: 200, body: {
      ok: true,
      sandbox: true,
      persisted: false,
      reference,
      payment_reference: reference,
      authorizationUrl: sandboxCheckoutUrl,
      checkoutUrl: sandboxCheckoutUrl,
      accessCode: `sandbox_${reference}`,
      orderId: reference,
      payment_status: 'sandbox_created',
      order_status: 'sandbox_created',
      status: 'sandbox_created',
      paymentProvider: 'sandbox',
      payment_provider: 'sandbox',
      recordType: details.recordType,
      orderType: details.recordType,
      pricingSnapshot: publicPricingSnapshot,
      paymentRouting: paymentRoutingSnapshot,
      paystackSplit: paystackSplitSnapshot,
      message: 'Sandbox checkout validated successfully. No Paystack transaction was initialized and no Sedifex order was saved.',
    } }
  }

  const paystackPayload: Record<string, unknown> = {
    email: customer.email,
    amount: customerTotalMinor,
    reference,
    currency,
    callback_url: callbackUrl,
    metadata: storedMetadata,
  }

  if (subaccount) {
    paystackPayload.subaccount = subaccount
    if (sedifexCommissionMinor > 0) {
      paystackPayload.transaction_charge = sedifexCommissionMinor
      paystackPayload.bearer = 'subaccount'
    }
  }

  let bookingClaim: FirebaseFirestore.DocumentReference | null = null
  if (bookingId) {
    const claimId = createHash('sha256').update(JSON.stringify([storeId, bookingId])).digest('hex')
    bookingClaim = defaultDb.collection('bookingCheckoutClaims').doc(claimId)
    const claimRef = bookingClaim
    const claim = await defaultDb.runTransaction(async tx => {
      const prior = await tx.get(claimRef)
      const previousReference = clean(prior.get('reference'), 220)
      const knownRefs = [...new Set([
        previousReference, reference, clean(currentBooking?.paymentReference, 220), clean(currentBooking?.reference, 220), `BOOKING-${bookingId}`,
      ])].filter(value => /^[A-Za-z0-9._=-]{1,220}$/.test(value))
      const candidates = await tx.getAll(...knownRefs.flatMap(value => [
        defaultDb.collection('stores').doc(storeId).collection('integrationOrders').doc(value),
        defaultDb.collection('checkoutIntents').doc(value),
      ]))
      const existing = candidates.map(snapshot => snapshot.data()).find(order =>
        order && order.storeId === storeId && (order.bookingId ?? order.booking_id) === bookingId)
      if (existing) {
        const url = clean(existing.checkoutUrl ?? existing.authorizationUrl, 2000)
        const existingReference = clean(existing.paymentReference ?? existing.reference, 220)
        const status = clean(existing.paymentStatus ?? existing.payment_status, 80)
        const previousRouting = getRecord(existing.paystackSplit)
        const sameRoute = subaccount
          ? previousRouting.enabled === true && previousRouting.subaccount === subaccount
          : platformCollection && previousRouting.enabled === false && previousRouting.mode === 'platform_collection'
        if (existingReference && Number(existing.amountMinor) === customerTotalMinor && existing.currency === currency
          && sameRoute
          && status === 'pending' && /^https:\/\/checkout\.paystack\.com\//.test(url)) {
          return { url, reference: existingReference }
        }
        if (existingReference && ['failed', 'payment_failed'].includes(status)
          && sameRoute
          && (!previousReference || previousReference === existingReference)
          && Number(prior.get('leaseUntilMs') ?? 0) <= Date.now()) {
          tx.set(claimRef, {
            storeId, bookingId, reference: existingReference, amountMinor: customerTotalMinor, currency, subaccount,
            leaseUntilMs: Date.now() + 60000,
          }, { merge: true })
          return { verifyFirst: true, failedReference: existingReference }
        }
        return { error: 'booking-checkout-requires-review' }
      }
      const now = Date.now()
      if (prior.exists) {
        if (!previousReference || prior.get('amountMinor') !== customerTotalMinor
          || prior.get('currency') !== currency || prior.get('subaccount') !== subaccount
          || Number(prior.get('leaseUntilMs')) > now) {
          return { error: 'booking-checkout-verification-required' }
        }
        tx.update(claimRef, { leaseUntilMs: now + 60000 })
        return { verifyFirst: true, retryReference: previousReference }
      }
      tx.create(claimRef, {
        storeId, bookingId, reference, amountMinor: customerTotalMinor, currency, subaccount,
        paymentRouting: paymentRoutingSnapshot, merchantSettlementStatus,
        leaseUntilMs: now + 60000, createdAt: admin.firestore.FieldValue.serverTimestamp(),
      })
      return {}
    })
    if (claim.error) return { status: 409, body: { ok: false, error: claim.error } }
    if (claim.url) return {
      status: 200,
      body: { ok: true, reference: claim.reference, payment_reference: claim.reference, checkoutUrl: claim.url, authorizationUrl: claim.url, orderId: claim.reference, payment_status: 'pending' },
    }
    if (claim.verifyFirst) {
      const key = PAYSTACK_SECRET_KEY.value()?.trim() || process.env.PAYSTACK_SECRET_KEY?.trim() || ''
      if (!key) {
        functions.logger.warn('Booking checkout verification unavailable', { paymentStage: 'paystack-verify', errorCode: 'provider-key-not-configured', keyConfigured: false })
        return { status: 409, body: { ok: false, error: 'booking-checkout-verification-required' } }
      }
      const verifiedReference = claim.failedReference ?? claim.retryReference ?? reference
      reference = verifiedReference
      paystackPayload.reference = reference
      storedMetadata.sedifexOrderId = reference
      storedMetadata.clientOrderId = reference
      const verification = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(verifiedReference)}`, {
        headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10000),
      }).catch(error => { throw transportDiagnostic('paystack-verify', error) })
      const result = await verification.json().catch(() => null)
      if (claim.failedReference && verification.ok && result?.status === true
        && result?.data?.status === 'failed' && result.data.reference === verifiedReference) {
        const replacement = `BR-${createHash('sha256').update(JSON.stringify([storeId, bookingId, verifiedReference])).digest('hex').slice(0, 48)}`
        await defaultDb.runTransaction(async tx => {
          const current = await tx.get(claimRef)
          if (current.get('reference') !== verifiedReference) throw new Error('booking-checkout-verification-required')
          tx.update(claimRef, { reference: replacement, leaseUntilMs: Date.now() + 60000 })
        })
        reference = replacement
        paystackPayload.reference = reference
        storedMetadata.sedifexOrderId = reference
        storedMetadata.clientOrderId = reference
      } else if (claim.failedReference || verification.status !== 404 || result?.status !== false) {
        functions.logger.warn('Booking checkout verification unavailable', { paymentStage: 'paystack-verify', ...(verification.ok ? { httpStatus: verification.status, errorCode: 'booking-checkout-verification-required' } : providerDiagnostic(verification.status, result?.message, result?.code)), keyConfigured: true })
        return { status: 409, body: { ok: false, error: 'booking-checkout-verification-required' } }
      }
    }
  }

  const paystack = await initializePaystack(paystackPayload)
  const authorizationUrl = paystack.data?.authorization_url ?? null
  const now = admin.firestore.FieldValue.serverTimestamp()
  const nowIso = new Date().toISOString()
  const clientOrderId = clean(body.client_order_id ?? body.clientOrderId, 220) || reference

  const record = {
    storeId,
    merchantId: storeId,
    reference,
    clientOrderId,
    client_order_id: clientOrderId,
    sourceChannel,
    source_channel: sourceChannel,
    sourceLabel,
    source_label: sourceLabel,
    bookingId: bookingId || null,
    booking_id: bookingId || null,
    ...(currentBooking?.requireVerifiedOnlinePayment === true ? { requireVerifiedOnlinePayment: true } : {}),
    customer: {
      name: customer.name || null,
      email: customer.email,
      phone: customer.phone || null,
    },
    customerName: customer.name || null,
    customer_name: customer.name || null,
    customerEmail: customer.email,
    customer_email: customer.email,
    customerPhone: customer.phone || null,
    customer_phone: customer.phone || null,
    amount: customerTotalMinor / 100,
    amountMinor: customerTotalMinor,
    amount_minor: customerTotalMinor,
    baseAmount: baseTotalMinor / 100,
    baseAmountMinor: baseTotalMinor,
    base_amount_minor: baseTotalMinor,
    processingFeeMinor,
    processing_fee_minor: processingFeeMinor,
    customerTotalMinor,
    customer_total_minor: customerTotalMinor,
    sedifexCommissionMinor,
    sedifex_commission_minor: sedifexCommissionMinor,
    currency,
    priceSource: authoritativePricing?.priceSource ?? 'client_amount',
    authoritativeItems: authoritativePricing?.lines ?? null,
    clientSubmittedAmount: clientAmountMajor,
    clientSubmittedCurrency: clientListedCurrency,
    listedAmount: amountMajor,
    listedCurrency,
    paymentAmountGhs: paymentAmountMajor,
    paymentCurrency: 'GHS',
    exchangeRateUsdToGhs: auditExchangeRateUsdToGhs,
    exchangeRateUpdatedAt: auditExchangeRateUpdatedAt,
    itemName: details.itemName || details.productName || details.serviceName || null,
    productName: details.productName || null,
    serviceName: details.serviceName || null,
    itemType: details.itemType,
    item_type: details.itemType,
    accountingType: details.accountingType,
    accounting_type: details.accountingType,
    recordType: details.recordType,
    orderType: details.recordType,
    order_type: details.recordType,
    data: {
      itemName: details.itemName || null,
      productName: details.productName || null,
      serviceName: details.serviceName || null,
      itemType: details.itemType,
      accountingType: details.accountingType,
      recordType: details.recordType,
    },
    items: authoritativeOrderItems ?? details.enrichedItems,
    pricingSnapshot,
    pricing_snapshot: pricingSnapshot,
    clientPricingSnapshot: body.pricing_snapshot ?? body.pricingSnapshot ?? null,
    client_pricing_snapshot: body.pricing_snapshot ?? body.pricingSnapshot ?? null,
    marketplaceFees: body.marketplace_fees ?? body.marketplaceFees ?? null,
    marketplace_fees: body.marketplace_fees ?? body.marketplaceFees ?? null,
    metadata: storedMetadata,
    paymentProvider: 'paystack',
    payment_provider: 'paystack',
    paymentMethod: 'ONLINE',
    payment_method: 'ONLINE',
    paymentReference: reference,
    payment_reference: reference,
    paystackReference: reference,
    paymentStatus: 'pending',
    payment_status: 'pending',
    orderStatus: 'pending_payment',
    order_status: 'pending_payment',
    status: 'pending_payment',
    paymentCollectionMode: 'online_checkout',
    payment_collection_mode: 'online_checkout',
    paymentRouting: paymentRoutingSnapshot,
    payment_routing: paymentRoutingSnapshot,
    merchantSettlementStatus,
    paystackSplit: paystackSplitSnapshot,
    authorizationUrl,
    checkoutUrl: authorizationUrl,
    orderDate: nowIso,
    order_date: nowIso,
    createdAt: now,
    createdAtIso: nowIso,
    created_at: now,
    updatedAt: now,
    updatedAtIso: nowIso,
  }

  const matchingOrderRefs = bookingClaim || foundationDonation || serviceLink ? [] : await findExistingIntegrationOrderRefs(storeId, [bookingId, reference, clean(body.client_order_id ?? body.clientOrderId, 220)])
  if (staffUid) {
    const batch = defaultDb.batch()
    batch.create(defaultDb.collection('checkoutIntents').doc(reference), {
      ...record, checkoutIntent: true, persistedAsOrder: false,
    })
    addStaffQuickPayAssignment(batch, storeId, reference, staffUid, 'online')
    await batch.commit()
  } else if (foundationDonation) {
    await defaultDb.collection('checkoutIntents').doc(reference).create({
      ...record, foundationDonation: true, checkoutIntent: true, persistedAsOrder: false,
    })
  } else if (serviceLink) {
    await defaultDb.collection('checkoutIntents').doc(reference).create({
      ...record, merchantPaymentLink: true, checkoutIntent: true, persistedAsOrder: false,
    })
  } else if (bookingClaim) {
    await defaultDb.collection('checkoutIntents').doc(reference).create({ ...record, checkoutIntent: true, persistedAsOrder: false })
  } else if (matchingOrderRefs.length) {
    await Promise.all(matchingOrderRefs.map(orderRef => orderRef.set({ ...record, updatedAt: now, updatedAtIso: nowIso, duplicateSuppressedAt: now }, { merge: true })))
  } else {
    await defaultDb.collection('checkoutIntents').doc(reference).set({
      ...record,
      checkoutIntent: true,
      persistedAsOrder: false,
    }, { merge: true })
  }

  return { status: 200, body: {
    ok: true,
    reference,
    payment_reference: reference,
    authorizationUrl,
    checkoutUrl: authorizationUrl,
    accessCode: paystack.data?.access_code ?? null,
    orderId: reference,
    payment_status: 'pending',
    order_status: 'pending_payment',
    recordType: details.recordType,
    orderType: details.recordType,
    pricingSnapshot: publicPricingSnapshot,
    priceSource: authoritativePricing?.priceSource ?? 'client_amount',
    listedAmount: amountMajor,
    listedCurrency,
    paymentAmountGhs: paymentAmountMajor,
    paymentCurrency: 'GHS',
    exchangeRateUpdatedAt: auditExchangeRateUpdatedAt,
    paystackSplit: paystackSplitSnapshot,
  } }
}
