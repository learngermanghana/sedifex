const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const target = require.resolve('../lib/firestore')
let markerStore
let reads = 0
require.cache[target] = { id: target, filename: target, loaded: true, exports: { defaultDb: {
  collection(name) {
    assert.equal(name, 'chatgpt_owner_booking_records')
    return { doc(id) { assert.equal(id, 'test-id'); return { get: async () => {
      reads++
      return { exists: markerStore != null, get: () => markerStore }
    } } } }
  },
} } }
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
  for (const file of ['bookingEmailNotifications', 'bookingEmailAutomation', 'customerPortalBookingAutomation', 'customerIdentitySync', 'integrationBookingSync']) {
    const source = fs.readFileSync(path.join(__dirname, '..', 'src', file + '.ts'), 'utf8')
    assert.match(source, /await isSilentOwnerBooking\(/, file + ' must check server provenance')
  }
  assert.match(fs.readFileSync(path.join(__dirname, '..', '..', 'firestore.rules'), 'utf8'), /!topCollection\.matches\('chatgpt_\.\*'\)/)
}
run().then(() => console.log('owner booking automation policy passed')).catch(e => { console.error(e); process.exitCode = 1 })
