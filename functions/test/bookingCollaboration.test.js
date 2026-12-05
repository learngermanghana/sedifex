const assert = require('node:assert/strict')
const { MockFirestore } = require('./helpers/mockFirestore')
const path = 'stores/store-a/integrationBookings/booking-a'
const db = new MockFirestore({
  'stores/store-a': { name: 'Store A' },
  'stores/store-b': { name: 'Store B' },
  [path]: { storeId: 'store-a' },
  'integrationBookings/booking-a': { storeId: 'store-a' },
  'teamMembers/owner-a': { uid: 'owner-a', role: 'owner', storeId: 'store-a' },
  'teamMembers/staff-a': { uid: 'staff-a', role: 'staff', storeId: 'store-a', name: 'Staff A' },
  'teamMembers/staff-other': { uid: 'staff-other', role: 'staff', storeId: 'store-a' },
  'teamMembers/staff-b': { uid: 'staff-b', role: 'staff', storeId: 'store-b' },
})
function snapshot(ref) {
  const value = db.getRaw(ref.path)
  return { exists: Boolean(value), data: () => value, get: key => value?.[key] }
}
db.getAll = async (...refs) => refs.map(snapshot)
const originalTransaction = db.runTransaction.bind(db)
db.runTransaction = handler => originalTransaction(tx => {
  tx.getAll = db.getAll
  tx.create = tx.set.bind(tx)
  return handler(tx)
})
function stub(path, exports) {
  const id = require.resolve(path)
  require.cache[id] = { id, filename: id, loaded: true, exports }
}
stub('../lib/firestore', { defaultDb: db, admin: { firestore: { FieldValue: { serverTimestamp: () => null } } } })
stub('../lib/paystack', { verifyBookingPaymentOnDemand: async () => ({ verified: true }) })
const { manageBookingCollaboration } = require('../lib/bookingCollaboration')
const call = (uid, fields) => manageBookingCollaboration.run({ storeId: 'store-a', bookingId: 'booking-a', ...fields }, { auth: { uid } })

async function run() {
  await assert.rejects(call('staff-b', { action: 'note', note: 'Cross-store note' }), { code: 'permission-denied' })
  await assert.rejects(call('staff-a', { action: 'assign', staffUid: 'staff-a' }), { code: 'permission-denied' })
  await assert.rejects(call('owner-a', { action: 'assign', staffUid: 'staff-b' }), { code: 'invalid-argument' })
  await call('owner-a', { action: 'assign', staffUid: 'staff-a' })
  assert.equal(db.getRaw(path).assignedStaffUid, 'staff-a')
  assert.equal(db.getRaw('integrationBookings/booking-a').assignedStaffUid, 'staff-a')
  await assert.rejects(call('staff-other', { action: 'note', note: 'Wrong staff' }), { code: 'permission-denied' })
  await call('staff-a', { action: 'note', note: 'Customer prefers a morning appointment.' })
  assert.equal(db.listCollection(`${path}/collaborationActivity`).length, 2)
  assert.equal(db.getRaw('integrationBookings/booking-a').note, undefined)
  assert.deepEqual(await call('staff-a', { action: 'verify' }), { verified: true })
}
run().then(() => console.log('booking assignment and store isolation passed')).catch(error => {
  console.error(error)
  process.exitCode = 1
})
