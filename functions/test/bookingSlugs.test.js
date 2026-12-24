const assert = require('node:assert/strict')
const { MockFirestore } = require('./helpers/mockFirestore')
const db = new MockFirestore({
  'stores/store-a': { name: 'À Sample Shop' },
  'stores/store-b': { name: 'Other Shop' },
  'stores/store-c': { name: 'Private Shop' },
  'teamMembers/owner-a': { uid: 'owner-a', role: 'owner', storeId: 'store-a' },
  'teamMembers/owner-b': { uid: 'owner-b', role: 'owner', storeId: 'store-b' },
  'teamMembers/staff-a': { uid: 'staff-a', role: 'staff', storeId: 'store-a' },
  'teamMembers/owner-c': { uid: 'owner-c', role: 'owner', storeId: 'store-c' },
  'storeSettings/store-a': { publicBooking: { enabled: true } },
  'storeSettings/store-b': { publicBooking: { enabled: true }, websiteBuilder: { slug: 'existing-site', status: 'published' } },
  'storeSettings/store-c': { publicBooking: { enabled: false } },
})
const realCollection = db.collection.bind(db)
function snap(id, data) {
  return { id, exists: data !== undefined, data: () => data, get: field => field.split('.').reduce((value, key) => value?.[key], data) }
}
function readRef(ref) { return snap(ref.id, db.getRaw(ref.path)) }
db.getAll = async (...refs) => refs.map(readRef)
let mutex = Promise.resolve()
db.runTransaction = fn => {
  const next = mutex.then(async () => {
    const writes = []
    const result = await fn({
      get: async ref => ref.path ? readRef(ref) : ref.get(),
      create: (ref, row) => writes.push([ref, row]),
    })
    for (const [ref, row] of writes) {
      assert.equal(db.getRaw(ref.path), undefined)
      db.setRaw(ref.path, row)
    }
    return result
  })
  mutex = next.catch(() => {})
  return next
}
// Adapt the generic repo fake for nested document fields and query counts.
const settings = realCollection('storeSettings')
const wrap = (query) => ({
  where: (...args) => wrap(query.where(...args)),
  limit: (...args) => wrap(query.limit(...args)),
  get: async () => {
    const result = await query.get()
    return { docs: result.docs.map(doc => snap(doc.id, doc.data())), size: result.docs.length }
  },
})
db.collection = path => path === 'storeSettings' ? { ...wrap(settings), doc: settings.doc.bind(settings) } : realCollection(path)
function stub(module, exports) {
  const id = require.resolve(module)
  require.cache[id] = { id, filename: id, loaded: true, exports }
}
stub('firebase-functions/v1', {
  https: {
    onCall: fn => fn,
    HttpsError: class extends Error { constructor(code, message) { super(message); this.code = code } },
  },
})
stub('../lib/firestore', { defaultDb: db, admin: {} })
stub('../lib/bookingEmailAutomation', {})
stub('../lib/paystack', {})
const { manageBookingCollaboration: manage } = require('../lib/bookingCollaboration')
const { validBookingSlug, bookingSlugFromName, claimedBookingStore } = require('../lib/bookingSlugs')
const claim = (uid, storeId, slug) => manage({ storeId, action: 'claimBookingLink', slug }, { auth: { uid } })

async function run() {
  assert.equal(bookingSlugFromName('À Sample Shop'), 'a-sample-shop')
  for (const candidate of ['api', 'a', 'x/y', '~store-a', 'Hello', 'two--words', 'x'.repeat(64)]) assert.equal(validBookingSlug(candidate), false)
  assert.equal(claimedBookingStore({ storeId: 'private/extra', slug: 'sample' }, 'sample'), '')
  assert.equal(claimedBookingStore({ storeId: 'store-a', slug: 'old' }, 'sample'), '')
  assert.equal(claimedBookingStore({ storeId: 'store-a', slug: 'sample' }, 'sample'), 'store-a')
  await assert.rejects(() => manage({ action: 'claimBookingLink', storeId: 'store-a', slug: 'sample' }, {}), { code: 'unauthenticated' })
  await assert.rejects(() => claim('staff-a', 'store-a', 'sample'), { code: 'permission-denied' })
  await assert.rejects(() => claim('owner-b', 'store-a', 'sample'), { code: 'permission-denied' })
  await assert.rejects(() => claim('owner-a', 'store-a', 'existing-site'), { code: 'already-exists' })
  await assert.rejects(() => claim('owner-c', 'store-c', 'private-shop'), { code: 'failed-precondition' })
  assert.deepEqual(await manage({action:'bookingLink',storeId:'store-a'}, {auth:{uid:'owner-a'}}), {
    slug: null, suggestedSlug: 'a-sample-shop',
  })
  const results = await Promise.allSettled([claim('owner-a','store-a','sample'), claim('owner-b','store-b','sample')])
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
  assert.equal(results[1].reason?.code, 'already-exists')
  assert.equal(db.getRaw('bookingCheckoutClaims/publicBookingLinks/aliases/slug:sample').storeId, 'store-a')
  assert.equal(db.getRaw('bookingCheckoutClaims/publicBookingLinks/aliases/store:store-a').slug, 'sample')
  assert.deepEqual(await claim('owner-a','store-a','sample'), { slug: 'sample' })
  await assert.rejects(() => claim('owner-a','store-a','new-name'), { code:'failed-precondition' })
  assert.equal(db.getRaw('bookingCheckoutClaims/publicBookingLinks/aliases/slug:new-name'), undefined)
  assert.equal((await claim('owner-b','store-b','existing-site')).slug, 'existing-site')

  const rules = require('node:fs').readFileSync(require('node:path').join(__dirname, '..','..','firestore.rules'), 'utf8')
  assert.match(rules, /topCollection != 'bookingCheckoutClaims'/)
  console.log('Booking short links: validation, authorization, collision safety and permanent ownership passed.')
}
run().catch(error => { console.error(error); process.exitCode = 1 })
