const assert = require('node:assert/strict')
const { MockFirestore } = require('./helpers/mockFirestore')

const db = new MockFirestore({
  'stores/store-a': { name: 'Onco-nurse' },
  'teamMembers/member-a': { uid: 'member-a', storeId: 'store-a' },
  'teamMembers/member-b': { uid: 'member-b', storeId: 'store-b' },
  'stores/store-a/integrationBookings/booking-a': {
    storeId: 'store-a',
    reference: 'IB-TEST',
    serviceName: 'Consultation',
    serviceId: 'legacy-usd-catalog-service',
    currency: 'GHS',
    paymentStatus: 'checkout_created',
    paymentAmount: 800,
    amountOutstanding: 800,
    customer: { email: 'customer@example.test' },
  },
})
const runTransaction = db.runTransaction.bind(db)
db.runTransaction = callback => runTransaction(tx => {
  tx.getAll = (...refs) => Promise.all(refs.map(ref => tx.get(ref)))
  const set = tx.set.bind(tx)
  tx.set = (ref, data, options) => set(ref, options?.merge ? { ...db.getRaw(ref.path), ...data } : data)
  return callback(tx)
})

const stub = (file, exports) => {
  const id = require.resolve(file)
  require.cache[id] = { id, filename: id, loaded: true, exports }
}
stub('../lib/firestore', { defaultDb: db })
let initialized
let checkoutError
stub('../lib/integrationBookings', {
  validHttpsUrl: value => typeof value === 'string' && value.startsWith('https://') ? value : null,
  initializeBookingCheckout: async input => {
    initialized = input
    if (checkoutError) throw new Error(checkoutError)
    return { paymentUrl: 'https://checkout.paystack.com/new-test', paymentReference: input.paymentReference }
  },
})

const { createBookingPaymentLink, openBookingPaymentLink } = require('../lib/bookingPaymentLinks')
const params = { storeId: 'store-a', bookingId: 'booking-a' }
const merchant = { auth: { uid: 'member-a' } }
const bookingPath = 'stores/store-a/integrationBookings/booking-a'

async function run() {
  await assert.rejects(createBookingPaymentLink.run(params, { auth: { uid: 'member-b' } }), { code: 'permission-denied' })
  const initialBooking = db.getRaw(bookingPath)
  db.setRaw(bookingPath, {...initialBooking, appointmentPaymentAfterApproval:true, bookingStatus:'pending_approval'})
  await assert.rejects(createBookingPaymentLink.run(params, merchant), { code:'failed-precondition' })
  assert.equal(db.listCollection('bookingPaymentLinkState').length,0)
  db.setRaw(bookingPath, {...initialBooking, appointmentPaymentAfterApproval:true, bookingStatus:'confirmed'})
  const link = await createBookingPaymentLink.run(params, merchant)
  assert.equal((await createBookingPaymentLink.run(params, merchant)).url, link.url)
  const token = new URL(link.url).pathname.split('/').pop()
  const view = await openBookingPaymentLink.run({ token }, {})
  assert.equal(view.amount, 800)
  assert.equal(view.currency, 'GHS')
  assert.equal(view.payable, true)
  assert.equal(view.customer, undefined)
  assert.equal(view.checkoutUrl, null)

  const originalPath = 'checkoutIntents/BOOKING-booking-a'
  const original = {
    storeId: 'store-a', bookingId: 'booking-a', currency: 'GHS', amountMinor: 80000, paymentStatus: 'pending',
    checkoutUrl: 'https://checkout.paystack.com/original-test',
  }
  db.setRaw(originalPath, { ...original, amountMinor: 79000 })
  await assert.rejects(openBookingPaymentLink.run({ token, start: true }, {}), { code: 'failed-precondition' })
  db.setRaw(originalPath, original)
  assert.equal((await openBookingPaymentLink.run({ token, start: true }, {})).checkoutUrl, original.checkoutUrl)
  assert.equal(initialized, undefined)

  db.setRaw(originalPath, {})
  checkoutError = 'merchant-payment-routing-unavailable'
  await assert.rejects(openBookingPaymentLink.run({ token, start: true }, {}), { code: 'failed-precondition' })
  const stateId = db.listCollection('bookingPaymentLinkState')[0].id
  assert.equal(db.getRaw('bookingPaymentLinkState/' + stateId).checkoutStartedAtMs, 0)
  const originalAttemptReference = initialized.paymentReference
  checkoutError = undefined
  const fresh = await openBookingPaymentLink.run({ token, start: true }, {})
  assert.equal(fresh.checkoutUrl, 'https://checkout.paystack.com/new-test')
  assert.equal(initialized.paymentReference, originalAttemptReference, 'safe retry retains the same reference')
  assert.equal(initialized.amount, 800)
  assert.equal(initialized.currency, 'GHS')
  assert.equal(initialized.serviceId, '', 'emailed recovery link must use the saved balance, not the current catalog price')
  assert.equal(initialized.bookingId, 'booking-a')
  assert.equal(initialized.returnUrl, link.url + '?returning=1')
  assert.match(initialized.paymentReference, /^BP-[a-f0-9]{48}$/)

  db.setRaw(bookingPath, { ...db.getRaw(bookingPath), paymentStatus: 'partial', depositAmount: 300, amountOutstanding: 500 })
  const partialLink = await createBookingPaymentLink.run(params, merchant)
  const partialToken = new URL(partialLink.url).pathname.split('/').pop()
  const partial = await openBookingPaymentLink.run({ token: partialToken }, {})
  assert.equal(partial.outstanding, 500)
  assert.equal(partial.payable, true)

  db.setRaw(bookingPath, { ...db.getRaw(bookingPath), paymentStatus: 'paid' })
  const paid = await openBookingPaymentLink.run({ token: partialToken, start: true }, {})
  assert.equal(paid.paid, true)
  assert.equal(paid.checkoutUrl, null)

  const [{ id, data }] = db.listCollection('bookingPaymentLinks')
  db.setRaw(`bookingPaymentLinks/${id}`, { ...data, expiresAtMs: Date.now() - 1 })
  await assert.rejects(openBookingPaymentLink.run({ token }, {}), { code: 'not-found' })
}

run().then(() => console.log('booking payment link checks passed')).catch(error => {
  console.error(error)
  process.exitCode = 1
})
