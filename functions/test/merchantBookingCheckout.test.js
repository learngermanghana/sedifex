const assert = require('node:assert/strict')
const { MockFirestore } = require('./helpers/mockFirestore')
const db = new MockFirestore({
  'stores/store-a': { paymentRouting: { paystackSubaccountCode: 'ACCT_store_a', percentageCharge: 3, status: 'ACTIVE', settlementMode: 'subaccount' } },
  'stores/store-a/integrationBookings/booking-a': { paymentAmount: 10, currency: 'USD', paymentStatus: 'pending' },
  'stores/store-a/integrationBookings/booking-b': { paymentAmount: 100, currency: 'GHS', paymentStatus: 'pending' },
  'stores/store-a/integrationBookings/cancelled': { paymentAmount: 100, currency: 'GHS', bookingStatus: 'cancelled' },
  'stores/no-routing/integrationBookings/booking-a': { paymentAmount: 10, currency: 'USD', paymentStatus: 'pending' },
  'stores/store-a/services/service-a': { name: 'Consultation', price: 10, currency: 'USD', isPublic: true },
})

function snapshot(ref) {
  const value = db.getRaw(ref.path)
  return { exists: Boolean(value), data: () => value, get: key => value?.[key] }
}
const collection = db.collection.bind(db)
function wrap(ref) {
  const doc = ref.doc.bind(ref)
  ref.doc = id => {
    const result = doc(id)
    const child = result.collection.bind(result)
    result.collection = name => wrap(child(name))
    result.create = async value => {
      assert.equal(db.getRaw(result.path), undefined)
      db.setRaw(result.path, value)
    }
    return result
  }
  return ref
}
db.collection = name => wrap(collection(name))
db.getAll = async (...refs) => refs.map(snapshot)
let tail = Promise.resolve()
db.runTransaction = handler => {
  const result = tail.then(() => handler({
    get: async ref => snapshot(ref),
    getAll: db.getAll,
    create: (ref, value) => db.setRaw(ref.path, value),
    update: (ref, value) => db.setRaw(ref.path, { ...db.getRaw(ref.path), ...value }),
    set: (ref, value, options) => db.setRaw(ref.path, options?.merge ? { ...db.getRaw(ref.path), ...value } : value),
  }))
  tail = result.catch(() => {})
  return result
}
function stub(path, exports) {
  const id = require.resolve(path)
  require.cache[id] = { id, filename: id, loaded: true, exports }
}
stub('../lib/firestore', { defaultDb: db, admin: { firestore: { FieldValue: { serverTimestamp: () => null } } } })
stub('../lib/currencyRates', { getUsdGhsRates: async () => ({ usdToGhs: 12, fetchedAt: '2026-12-05' }) })
process.env.PAYSTACK_SECRET_KEY = 'test-key'
const sends = []
let fail = false
let verification = 'failed'
let providerAccount = {}
let subaccountChecks = 0
global.fetch = async (url, options) => {
  if (url.startsWith('https://api.paystack.co/subaccount/')) {
    subaccountChecks++
    return Response.json({ status: true, data: providerAccount })
  }
  if (url.endsWith('/verify/IB-BOOKING-B')) return Response.json({
    status: true, data: { reference: 'IB-BOOKING-B', status: verification },
  })
  assert.equal(url, 'https://api.paystack.co/transaction/initialize')
  const input = JSON.parse(options.body)
  sends.push(input)
  if (fail) return Response.json({ status: false, message: 'Test provider failure' }, { status: 503 })
  return Response.json({ status: true, data: { authorization_url: `https://checkout.paystack.com/${input.reference}` } })
}
const { createMerchantCheckout } = require('../lib/integrationQuickPayCheckoutCreate')
const base = {
  storeId: 'store-a', bookingId: 'booking-a', reference: 'IB-BOOKING-A', amount: 10, currency: 'USD',
  customer: { email: 'buyer@example.test' }, accountingType: 'booking', itemType: 'service',
  items: [{ itemId: 'service-a', itemType: 'service', quantity: 1 }],
  subaccount: 'ACCT_untrusted_body',
}
async function run() {
  const [first, second] = await Promise.all([
    createMerchantCheckout(base),
    createMerchantCheckout({ ...base, reference: 'BP-different-attempt' }),
  ])
  assert.equal(first.status, 200)
  assert.ok([200, 409].includes(second.status))
  assert.equal(sends.length, 1)
  assert.equal(sends[0].subaccount, 'ACCT_store_a')
  assert.equal(sends[0].bearer, 'subaccount')
  assert.equal(sends[0].transaction_charge, 360)
  assert.equal(sends[0].currency, 'GHS')
  assert.equal(sends[0].amount, Math.ceil(12000 / (1 - 0.0195)))
  assert.equal(first.body.pricingSnapshot.priceSource, 'sedifex_catalog')
  const resumed = await createMerchantCheckout({ ...base, reference: 'BP-other' })
  assert.equal(resumed.body.checkoutUrl, first.body.checkoutUrl)
  assert.equal(sends.length, 1)
  assert.equal((await createMerchantCheckout({ ...base, storeId: 'no-routing', items: [] })).body.error, 'merchant-payment-routing-unavailable')
  assert.equal((await createMerchantCheckout({ ...base, amount: 1 })).body.error, 'booking-balance-unavailable')
  assert.equal((await createMerchantCheckout({ ...base, bookingId: 'cancelled', amount: 100, currency: 'GHS' })).body.error, 'booking-balance-unavailable')
  fail = true
  const failing = { ...base, bookingId: 'booking-b', reference: 'IB-BOOKING-B', amount: 100, currency: 'GHS', items: [] }
  await assert.rejects(createMerchantCheckout(failing), error => {
    const fields = require('../lib/paymentDiagnostics').paymentErrorFields(error)
    assert.equal(fields.paymentStage, 'paystack-initialize')
    assert.equal(fields.httpStatus, 503)
    assert.equal(fields.errorCode, 'provider-server-error')
    assert.equal(fields.keyConfigured, true)
    assert.ok(!JSON.stringify(fields).includes('Test provider failure'))
    return true
  })
  const { providerDiagnostic, paymentErrorFields } = require('../lib/paymentDiagnostics')
  assert.equal(providerDiagnostic(401, 'Invalid key: sk_live_example').errorCode, 'provider-invalid-key')
  assert.equal(providerDiagnostic(403, 'IP address not whitelisted').errorCode, 'provider-ip-restriction')
  assert.equal(providerDiagnostic(400, 'Invalid subaccount ACCT_private').errorCode, 'provider-subaccount-rejection')
  assert.ok(!JSON.stringify(providerDiagnostic(400, 'Invalid subaccount ACCT_private', 'customer@example.test')).includes('private'))
  assert.equal(paymentErrorFields(new Error('merchant-payment-routing-unavailable')).errorCode, 'merchant-payment-routing-unavailable')
  assert.equal((await createMerchantCheckout({ ...failing, reference: 'replacement' })).body.error, 'booking-checkout-verification-required')
  assert.equal(sends.length, 2)
  const claimRecord = db.listCollection('bookingCheckoutClaims').find(row => row.data.bookingId === 'booking-b')
  const path = `bookingCheckoutClaims/${claimRecord.id}`
  db.setRaw(path, { ...claimRecord.data, leaseUntilMs: 0 })
  db.setRaw('checkoutIntents/IB-BOOKING-B', {
    storeId: 'store-a', bookingId: 'booking-b', reference: 'IB-BOOKING-B', paymentStatus: 'failed',
    paystackSplit: { enabled: true, subaccount: 'ACCT_store_a' }, amountMinor: 10200, currency: 'GHS',
  })
  verification = 'success'
  assert.equal((await createMerchantCheckout(failing)).status, 409)
  db.setRaw(path, { ...db.getRaw(path), leaseUntilMs: 0 })
  verification = 'failed'
  fail = false
  const replacement = await createMerchantCheckout(failing)
  assert.equal(replacement.status, 200)
  assert.match(replacement.body.reference, /^BR-/)
  const repeated = await createMerchantCheckout(failing)
  assert.equal(repeated.body.reference, replacement.body.reference)
  assert.equal(sends.length, 3)

  // Missing legacy mirror, but an existing Paystack account is linked to this store.
  const storeId = 'legacy-store'
  const dedicatedPath = 'paystackSubaccounts/' + storeId
  const record = { storeId, provider: 'paystack', subaccountCode: 'ACCT_legacy', status: 'active', active: true }
  db.setRaw('stores/' + storeId, { name: 'Legacy merchant' })
  db.setRaw(dedicatedPath, record)
  db.setRaw('stores/' + storeId + '/integrationBookings/legacy-booking', { paymentAmount: 1000, currency: 'GHS', paymentStatus: 'pending' })
  const legacy = { ...base, storeId, bookingId: 'legacy-booking', reference: 'BP-legacy', amount: 1000, currency: 'GHS', items: [] }
  const account = { subaccount_code: 'ACCT_legacy', active: true, currency: 'GHS', percentage_charge: 3,
    metadata: JSON.stringify({ storeId, platform: 'sedifex' }) }
  providerAccount = { ...account, metadata: { storeId: 'other-store', platform: 'sedifex' } }
  assert.equal((await createMerchantCheckout(legacy)).body.error, 'merchant-payment-routing-unavailable')
  providerAccount = { ...account, active: false }
  await assert.rejects(createMerchantCheckout(legacy), error =>
    paymentErrorFields(error).errorCode === 'provider-subaccount-rejection')
  providerAccount = account
  db.setRaw(dedicatedPath, { ...record, active: false })
  assert.equal((await createMerchantCheckout(legacy)).body.error, 'merchant-payment-routing-unavailable')
  db.setRaw(dedicatedPath, { ...record, storeId: 'other-store' })
  assert.equal((await createMerchantCheckout(legacy)).body.error, 'merchant-payment-routing-unavailable')
  db.setRaw(dedicatedPath, record)
  db.setRaw('stores/' + storeId, { paymentRouting: { status: 'disabled' } })
  assert.equal((await createMerchantCheckout(legacy)).body.error, 'merchant-payment-routing-unavailable')
  db.setRaw('stores/' + storeId, { paymentRouting: { status: 'sync_failed' } })
  assert.equal((await createMerchantCheckout(legacy)).body.error, 'merchant-payment-routing-unavailable')
  assert.equal(sends.length, 3, 'No provider checkout for unsafe routes')
  assert.equal(subaccountChecks, 2)
  db.setRaw('stores/' + storeId, { name: 'Legacy merchant' })
  const recovered = await createMerchantCheckout(legacy)
  assert.equal(recovered.status, 200)
  assert.equal(sends[3].subaccount, 'ACCT_legacy')
  assert.equal(sends[3].transaction_charge, 3000)
  assert.equal(sends[3].currency, 'GHS')
  assert.equal(sends.length, 4)
  const again = await createMerchantCheckout({ ...legacy, reference: 'BP-other-legacy' })
  assert.equal(again.body.checkoutUrl, recovered.body.checkoutUrl)
  assert.equal(sends.length, 4, 'Same booking recovers existing checkout')

  process.env.SEDIFEX_PLATFORM_COLLECTION_STORES = ' legacy-store '
  const platformBooking = { ...base, storeId: 'no-routing', reference: 'PLATFORM-BOOKING-A', items: [] }
  assert.equal((await createMerchantCheckout(platformBooking)).body.error, 'merchant-payment-routing-unavailable')
  db.setRaw('stores/no-routing', { paymentRouting: { status: 'suspended' } })
  assert.equal((await createMerchantCheckout(platformBooking)).body.error, 'merchant-payment-routing-unavailable')
  db.setRaw('stores/no-routing', { name: 'Platform merchant' })
  db.setRaw('storeSettings/no-routing', { paymentRouting: { status: 'blocked' } })
  assert.equal((await createMerchantCheckout(platformBooking)).body.error, 'merchant-payment-routing-unavailable')
  db.setRaw('storeSettings/no-routing', {})
  assert.equal((await createMerchantCheckout(platformBooking)).status, 200)
  assert.equal(sends[4].subaccount, undefined)
  assert.equal(sends[4].transaction_charge, undefined)
  const platformIntent = db.getRaw('checkoutIntents/PLATFORM-BOOKING-A')
  assert.equal(platformIntent.paymentStatus, 'pending')
  assert.equal(platformIntent.merchantSettlementStatus, 'awaiting_merchant_settlement')
  assert.equal(platformIntent.paymentRouting.settlementMode, 'platform_collection')
  assert.equal(platformIntent.paymentRouting.source, 'platform_collection_default')
  assert.equal(platformIntent.storeId, 'no-routing')
  assert.equal(platformIntent.bookingId, 'booking-a')
  assert.equal(platformIntent.amountMinor, sends[4].amount)
  assert.equal((await createMerchantCheckout({ ...platformBooking, reference: 'PLATFORM-RETRY' })).body.reference, 'PLATFORM-BOOKING-A')
  assert.equal(sends.length, 5)

  db.setRaw('stores/legacy-store/integrationBookings/temporary-booking', { paymentAmount: 1000, currency: 'GHS', paymentStatus: 'pending' })
  const temporary = { ...legacy, bookingId: 'temporary-booking', reference: 'TEMPORARY-ROUTE' }
  providerAccount = { ...account, active: false }
  await assert.rejects(createMerchantCheckout(temporary), error =>
    paymentErrorFields(error).errorCode === 'provider-subaccount-rejection')
  assert.equal(sends.length, 5)
  db.setRaw('stores/legacy-store', { paymentRouting: { status: 'sync_failed' } })
  assert.equal((await createMerchantCheckout(temporary)).status, 200)
  assert.equal(sends[5].subaccount, undefined)
  assert.equal(db.getRaw('checkoutIntents/TEMPORARY-ROUTE').merchantSettlementStatus, 'awaiting_merchant_settlement')

  const website = { ...platformBooking, bookingId: undefined, reference: 'PLATFORM-WEBSITE' }
  assert.equal((await createMerchantCheckout(website)).body.error, 'checkout-catalog-price-required')
  db.setRaw('stores/no-routing/services/service-a', { name: 'Consultation', price: 20, currency: 'GHS', isPublic: true })
  assert.equal((await createMerchantCheckout({ ...website, items: base.items })).status, 200)
  assert.equal(sends[6].amount, Math.ceil(2000 / (1 - 0.0195)))
  assert.equal(sends[6].subaccount, undefined)

  const quickPay = { ...website, reference: 'PLATFORM-QUICK-PAY', sourceChannel: 'quick_pay', currency: 'GHS' }
  assert.equal((await createMerchantCheckout(quickPay)).status, 200)
  assert.equal(sends[7].subaccount, undefined)
  assert.equal(db.getRaw('checkoutIntents/PLATFORM-QUICK-PAY').merchantSettlementStatus, 'awaiting_merchant_settlement')


  const oncoStoreId = 'YvRddOFEYlhYoNrwqSyHwShPioR2'
  db.setRaw('stores/' + oncoStoreId, { paymentRouting: { status: 'sync_failed' } })
  const onco = { ...quickPay, storeId: oncoStoreId, reference: 'ONCO-TEMPORARY-AUTHORIZATION' }
  const originalNow = Date.now
  try {
    Date.now = () => Date.parse('2026-12-05T12:00:00Z')
    assert.equal((await createMerchantCheckout(onco)).status, 200)
    assert.equal(sends[8].subaccount, undefined)
    Date.now = () => Date.parse('2026-12-19T00:00:00Z')
    assert.equal((await createMerchantCheckout(onco)).body.error, 'merchant-payment-routing-unavailable')
    assert.equal(sends.length, 9)
  } finally {
    Date.now = originalNow
  }

}
run().then(() => console.log('merchant booking checkout behavior passed')).catch(error => {
  console.error(error)
  process.exitCode = 1
})
