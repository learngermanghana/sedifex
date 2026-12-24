const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const stub = (module, exports) => {
  const id = require.resolve(module)
  require.cache[id] = { id, filename: id, loaded: true, exports }
}
let markerStore
let reads = 0
let pending = {}
const sideEffects = []
const failSideEffect = name => async () => { sideEffects.push(name); throw Error('Unexpected side effect: ' + name) }
const snap = (data, id = 'test-id') => ({ id, exists: !!data, data: () => data, get: key => data?.[key] })
stub('../lib/firestore', { defaultDb: {
  collection(name) {
    if (name === 'stores') return { doc: store => ({
      async get() { return failSideEffect('store automation')() },
      collection(collection) {
        assert.equal(store, 'store-a')
        assert.equal(collection, 'integrationBookings')
        return { doc: id => ({ get: async () => snap(pending, id) }) }
      },
    }) }
    assert.equal(name, 'chatgpt_owner_booking_records')
    return { doc(id) { assert.equal(id, 'test-id'); return { get: async () => {
      reads++
      return snap(markerStore == null ? null : { storeId: markerStore })
    } } } }
  },
} })
stub('firebase-functions/v1', {
  firestore: { document: () => ({ onCreate: fn => fn, onWrite: fn => fn }) },
  pubsub: { schedule: () => ({ timeZone: () => ({ onRun: fn => fn }) }) },
  logger: { info() {}, warn() {}, error() {} },
})
stub('../lib/notifications', { queueBrandedNotification: failSideEffect('notification queued') })
stub('../lib/bookingPaymentLinks', { getOrCreateBookingPaymentLink: failSideEffect('payment link created') })
stub('../lib/bookingReminderPortal', { bookingReminderPortal: failSideEffect('reminder portal created') })
stub('../lib/automationSettings', { loadAutomationSettings: failSideEffect('automation settings accessed') })
stub('../lib/bookingCapacity', { releaseCancelledBookingCapacity: failSideEffect('capacity released') })
stub('../lib/customerUpsert', { upsertStoreCustomerIdentity: failSideEffect('profile linked') })
stub('../lib/emailDelivery', { deliverTransactionalEmail: failSideEffect('email delivered') })
stub('../lib/eventContractSigningCore', {})
const { isSilentOwnerBooking } = require('../lib/chatgptOwnerBookingPolicy')

async function run() {
  assert.equal(await isSilentOwnerBooking('store-a', 'test-id', { sourceChannel: 'client_website' }), false)
  assert.equal(reads, 0, 'ordinary bookings incur no provenance read')
  const claimed = { sourceChannel: 'chatgpt_owner_booking' }
  assert.equal(await isSilentOwnerBooking('store-a', 'test-id', claimed), false, 'client-supplied hint alone is powerless')
  markerStore = 'store-b'
  assert.equal(await isSilentOwnerBooking('store-a', 'test-id', claimed), false, 'another store marker is powerless')
  markerStore = 'store-a'
  assert.equal(await isSilentOwnerBooking('store-a', 'test-id', claimed), true)
  const ctx = { params: { storeId: 'store-a', bookingId: 'test-id' } }
  pending = { ...claimed, storeId: 'store-a', paymentStatus: 'pending', bookingStatus: 'pending_approval',
    customer: { name: 'Test Guest', email: 'guest@example.test' } }
  const before = snap(null)
  const { notifyUnpaidBookingCreated } = require('../lib/bookingEmailNotifications')
  await notifyUnpaidBookingCreated(snap(pending), ctx)
  // Confirmed/linked/sync-pending inputs would otherwise pass each worker's
  // preliminary filters. No customer automation should run for this source.
  const confirmed = snap({ ...pending, bookingStatus: 'confirmed' })
  const linked = snap({ ...pending, customerId: 'synthetic-customer' })
  await require('../lib/bookingEmailAutomation').automateBookingEmailOnWrite({ before, after: confirmed }, ctx)
  await require('../lib/customerPortalBookingAutomation').automateCustomerPortalOnBookingWrite({ before, after: linked }, ctx)
  await require('../lib/customerIdentitySync').syncStoreBookingCustomerIdentity({ before, after: snap(pending) }, ctx)
  await require('../lib/integrationBookingSync').syncIntegrationBookingToAppsScript({
    before, after: snap({ ...pending, syncStatus: 'pending' }),
  }, ctx)
  assert.deepEqual(sideEffects, [], 'existing workers should leave the booking silent')
  for (const file of ['bookingEmailNotifications', 'bookingEmailAutomation', 'customerPortalBookingAutomation', 'customerIdentitySync', 'integrationBookingSync']) {
    const source = fs.readFileSync(path.join(__dirname, '..', 'src', file + '.ts'), 'utf8')
    assert.match(source, /await isSilentOwnerBooking\(/, file + ' must check server provenance')
  }
  assert.match(fs.readFileSync(path.join(__dirname, '..', '..', 'firestore.rules'), 'utf8'), /!topCollection\.matches\('chatgpt_\.\*'\)/)
}
run().then(() => console.log('owner booking automation policy passed')).catch(e => { console.error(e); process.exitCode = 1 })
