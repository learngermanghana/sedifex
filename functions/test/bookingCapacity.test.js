const assert = require('node:assert/strict')
const { MockFirestore } = require('./helpers/mockFirestore')
const booking = 'stores/shop/integrationBookings/booking'
const slot = 'stores/shop/integrationAvailabilitySlots/slot'
const mirror = 'integrationBookings/booking'
const db = new MockFirestore({
  [booking]: { status: 'cancelled', slotId: 'slot', quantity: 2 },
  [slot]: { seatsBooked: 5 },
  [mirror]: { storeId: 'shop', slotId: 'slot' },
})
let pending = Promise.resolve()
db.runTransaction = callback => {
  const result = pending.then(() => callback({
    get: async ref => ({ ref, exists: Boolean(db.getRaw(ref.path)), data: () => db.getRaw(ref.path), get: field => db.getRaw(ref.path)?.[field] }),
    getAll: (...refs) => Promise.all(refs.map(async ref => ({ data: () => db.getRaw(ref.path), get: field => db.getRaw(ref.path)?.[field] }))),
    update: (ref, patch) => db.setRaw(ref.path, { ...db.getRaw(ref.path), ...patch }),
  }))
  pending = result.catch(() => {})
  return result
}
const path = require.resolve('../lib/firestore')
require.cache[path] = { id: path, filename: path, loaded: true, exports: {
  defaultDb: db, admin: { firestore: { FieldValue: { serverTimestamp: () => Date.now() } } },
} }
const { releaseCancelledBookingCapacity } = require('../lib/bookingCapacity')
async function run() {
  assert.deepEqual(await Promise.all([
    releaseCancelledBookingCapacity('shop', 'booking'),
    releaseCancelledBookingCapacity('shop', 'booking'),
  ]), [true, false])
  assert.equal(db.getRaw(slot).seatsBooked, 3)
  assert.equal(db.getRaw(mirror).slotId, null)
  assert.equal(await releaseCancelledBookingCapacity('other', 'booking'), false)
}
run().then(() => console.log('booking capacity release is idempotent')).catch(error => {
  console.error(error)
  process.exitCode = 1
})
