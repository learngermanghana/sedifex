const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { MockFirestore, MockTimestamp } = require('./helpers/mockFirestore')

const storeId = 'store-a'
const slotPath = 'stores/store-a/integrationAvailabilitySlots/slot-a'
const directService = { storeId, name: 'Direct consultation', itemType: 'service', isPublished: true, status: 'published', publicBookingEnabled: true, isWebsiteVisible: false, price: 90, currency: 'GHS' }
const db = new MockFirestore({
  'stores/store-a': { name: 'Sample Store' },
  'products/direct': { ...directService, requiresDateTime: false },
  'products/private-service': { ...directService, publicBookingEnabled: false },
  'products/scheduled-service': { ...directService, requiresDateTime: true },
  'products/linked-service': directService,
  'stores/store-a/integrationAvailabilitySlots/linked': { serviceId: 'linked-service', status: 'closed' },
  'storeSettings/store-a': { websiteBuilder: { status: 'published', slug: 'sample-store', businessName: 'Sample Store' }, publicBooking:{availability:{defaultServiceAppointments:false}} },
  [slotPath]: { isPublic: true, status: 'open', price: 90, currency: 'GHS', capacity: 2, seatsBooked: 0, serviceName: 'Consultation' },
  'stores/store-a/integrationAvailabilitySlots/private': { isPublic: false, status: 'open', price: 90, currency: 'GHS' },
})
const collection = db.collection.bind(db)
function snapshot(ref) {
  const value = db.getRaw(ref.path)
  return { id: ref.id, ref, exists: Boolean(value), data: () => value, get: key => value?.[key] }
}
db.getAll = async (...refs) => refs.map(snapshot)
db.batch = () => {
  const updates = []
  return { update: (ref, values) => updates.push([ref, values]), commit: async () => {
    for (const [ref, values] of updates) await ref.set(values, { merge: true })
  } }
}
let queue = Promise.resolve()
db.runTransaction = handler => {
  const result = queue.then(async () => {
    const writes = []
    const value = await handler({
      get: async ref => ref.path ? snapshot(ref) : ref.get(),
      set: (ref, data, options) => writes.push(() => ref.set(data, options)),
      update: (ref, data) => writes.push(() => ref.set(data, { merge: true })),
      create: (ref, data) => writes.push(() => {
        assert.equal(db.getRaw(ref.path), undefined)
        return ref.set(data)
      }),
    })
    for (const write of writes) await write()
    return value
  })
  queue = result.catch(() => {})
  return result
}
// The repository mock supports top-level collections and nested document references.
db.collection = collection
function stub(path, exports) {
  const id = require.resolve(path)
  require.cache[id] = { id, filename: id, loaded: true, exports }
}
stub('firebase-functions/v1', {
  https: { onRequest: handler => handler },
  logger: { warn() {}, error() {} },
})
stub('../lib/firestore', { defaultDb: db, admin: { firestore: {
  FieldValue: { serverTimestamp: () => MockTimestamp.now() }, Timestamp: MockTimestamp, FieldPath: { documentId: () => '__name__' },
} } })
const attempts = []
let fail = false
stub('../lib/integrationQuickPayCheckoutCreate', { createMerchantCheckout: async input => {
  const booking = db.getRaw(`stores/store-a/integrationBookings/${input.bookingId}`)
  assert.equal(booking.paymentStatus, 'pending')
  assert.equal(booking.paymentAmount, 90)
  attempts.push(input)
  if (fail) throw new Error('mock provider unavailable')
  return { status: 200, body: { ok: true, reference: input.reference, checkoutUrl: 'https://checkout.paystack.com/test' } }
} })
stub('../lib/bookingPaymentLinks', { getOrCreateBookingPaymentLink: async () => ({ url: 'https://pay.sedifex.com/booking-payment/test-token' }) })
const { v1IntegrationBookings } = require('../lib/integrationBookings')

async function post(body, direct = false, website = false) {
  const result = {}
  const req = { method: 'POST', query: website ? { storeId } : { storeId, [direct ? 'publicService' : 'publicSlot']: '1' }, body, get: name => website && name === 'x-api-key' ? 'sample-website-key' : '', ip: '203.0.113.1' }
  const res = { set() {}, status(code) { result.status = code; return this }, json(data) { result.data = data } }
  await v1IntegrationBookings(req, res)
  return result
}

async function checkAvailability() {
  const originalCollection = db.collection
  const now = Date.now()
  const entries = [
    ...Array.from({ length: 60 }, (_, i) => ({ id: `expired-${i}`, value: now - 1000 - i })),
    ...Array.from({ length: 41 }, (_, i) => ({ id: `full-${i}`, value: now + 10000 + i, full: true })),
    { id: 'future', value: now + 20000 },
  ]
  function slotQuery(future = false, offset = 0, count = 40) {
    return {
      where: (field, op) => slotQuery(field === 'startAt' ? op === '>' : future, offset, count),
      orderBy: () => slotQuery(future, offset, count),
      startAfter: cursor => slotQuery(future, cursor.offset + 1, count),
      limit: size => slotQuery(future, offset, size),
      get: async () => {
        const rows = future ? entries.filter(entry => entry.value > now).slice(offset, offset + count) : []
        return {
          size: rows.length,
          docs: rows.map((entry, index) => ({ id: entry.id, offset: offset + index,
            data: () => ({ price: 90, capacity: 1, seatsBooked: entry.full ? 1 : 0, startAt: MockTimestamp.fromMillis(entry.value) }),
          })),
        }
      },
    }
  }
  db.collection = name => {
    if (name === 'stores') return { doc: () => ({ collection: () => slotQuery() }) }
    if (name === 'products') return { where: () => ({ where: () => ({ get: async () => ({ docs: [] }) }) }) }
    if (name === 'storeSettings') return { where: () => ({ limit: () => ({
      get: async () => ({ docs: [{ id: storeId, get: field => field === 'websiteBuilder.status' ? 'published' : { businessName: 'Sample Store' } }] }),
    }) }) }
    return originalCollection(name)
  }
  try {
    const result = {}
    const req = { method: 'GET', query: { publicCatalog: '1', slug: 'sample-store' }, get: () => '' }
    const res = { set() {}, status(code) { result.status = code; return this }, json(data) { result.data = data } }
    await v1IntegrationBookings(req, res)
    assert.equal(result.status, 200)
    assert.deepEqual(result.data.offers.map(slot => slot.id), ['future'])
  } finally {
    db.collection = originalCollection
  }
}
async function checkDirectory() {
  const originalCollection = db.collection
  const originalGetAll = db.getAll
  const records = {
    'sample-store-id': { websiteBuilder: { status: 'published', slug: 'sample-store', businessName: 'Sample Store', integrationApiKey: 'not-public', businessLogoUrl: 'https://example.com/logo.png' } },
    'enabled-store': { publicBooking: { enabled: true } },
    'hidden-store': { publicBooking: { enabled: false }, websiteBuilder: { status: 'published', slug: 'hidden-store', businessName: 'Hidden Store' } },
    'draft-store': { websiteBuilder: { status: 'draft', slug: 'draft-store', businessName: 'Draft Store' } },
  }
  const stores = {
    'sample-store-id': { name: 'Sample Store' },
    'enabled-store': { name: 'External Store', businessCategory: 'Travel' },
    'hidden-store': { name: 'Hidden Store' },
    'slot-store': { name: 'Slot Store', businessCategory: 'Beauty' },
    'private-store': { name: 'Private Store' },
    'service-only-store': { name: 'Direct Service Store' },
  }
  function snap(id, row) {
    return { id, exists: !!row, data: () => row, get: field => field.split('.').reduce((value, key) => value?.[key], row) }
  }
  function queryRows(rows, filters = []) {
    return {
      where: (field, op, value) => queryRows(rows, [...filters, [field, value]]),
      orderBy: () => queryRows(rows, filters),
      limit: size => ({ get: async () => ({ docs: rows.filter(row => filters.every(([field, value]) => row.get(field) === value)).slice(0, size) }) }),
    }
  }
  db.collection = name => ({
    ...queryRows(name === 'storeSettings' ? Object.entries(records).map(([id, row]) => snap(id, row)) : name === 'products' ? [snap('direct-only', { ...directService, storeId: 'service-only-store' }), snap('hidden', { ...directService, storeId: 'private-store', publicBookingEnabled: false })] : []),
    doc: id => ({ id, path: name + '/' + id }),
  })
  db.getAll = async (...refs) => refs.map(ref => snap(ref.id, ref.path.startsWith('stores/') ? stores[ref.id] : records[ref.id]))
  db.collectionGroup = name => {
    assert.equal(name, 'integrationAvailabilitySlots')
    return queryRows(['slot-store', 'hidden-store', 'private-store'].map(id => {
      const row = { isPublic: id !== 'private-store', status: 'open', price: 90, currency: 'GHS' }
      return { ...snap(id, row), data: () => row, ref: { path: 'stores/' + id + '/integrationAvailabilitySlots/s', parent: { parent: { id, parent: { path: 'stores' } } } } }
    }))
  }
  try {
    const result = {}
    await v1IntegrationBookings({ method: 'GET', query: { publicDirectory: '1' }, get: () => '' }, {
      set() {}, status(code) { result.status = code; return this }, json(data) { result.data = data },
    })
    assert.equal(result.status, 200)
    assert.deepEqual(result.data.businesses, [
      { slug: '~service-only-store', name: 'Direct Service Store', logoUrl: null, category: '' },
      { slug: '~enabled-store', name: 'External Store', logoUrl: null, category: 'Travel' },
      { slug: 'sample-store', name: 'Sample Store', logoUrl: 'https://example.com/logo.png', category: '' },
      { slug: '~slot-store', name: 'Slot Store', logoUrl: null, category: 'Beauty' },
    ])
    assert.deepEqual(result.data.cursors, { websiteCursor: 'done', enabledCursor: 'done', slotCursor: 'done', serviceCursor: 'done' })
  } finally { db.collection = originalCollection; db.getAll = originalGetAll; delete db.collectionGroup }
}
async function run() {
  await checkDirectory()
  const first = {
    slotId: 'slot-a', idempotencyKey: randomUUID(), customer: { name: 'Example A', email: 'a@example.test' },
    paymentAmount: 0.01, paymentStatus: 'paid',
  }
  const [saved, duplicate] = await Promise.all([post(first), post(first)])
  assert.equal(saved.status, 200)
  assert.equal(saved.data.paymentInitializationStatus, 'initialized')
  assert.ok(duplicate.status === 429 || duplicate.data.recovered)
  assert.equal(attempts.length, 1)
  assert.equal(attempts[0].returnUrl, 'https://pay.sedifex.com/booking-payment/test-token?returning=1')
  assert.equal(db.getRaw(slotPath).seatsBooked, 1)
  const retry = await post(first)
  assert.equal(retry.data.reference, saved.data.reference)
  assert.equal(retry.data.recovered, true)
  assert.equal((await post({ ...first, customer: { name: 'Different', email: 'changed@example.test' } })).status, 409)
  fail = true
  const other = { ...first, idempotencyKey: randomUUID(), customer: { name: 'Example B', email: 'b@example.test' } }
  const failed = await post(other)
  assert.equal(failed.status, 200)
  assert.equal(failed.data.paymentInitializationStatus, 'failed')
  assert.equal(failed.data.recoveryUrl, 'https://pay.sedifex.com/booking-payment/test-token')
  assert.equal((await post(other)).data.reference, failed.data.reference)
  assert.equal(attempts.length, 2)
  assert.equal(db.getRaw(slotPath).seatsBooked, 2)
  assert.equal((await post({ ...other, idempotencyKey: randomUUID(), customer: { name: 'Example C', email: 'c@example.test' } })).data.error, 'slot-capacity-exceeded')
  assert.equal((await post({ ...other, slotId: 'private' })).status, 409)
  assert.equal(db.listCollection('integrationBookings').length, 2)
  await checkAvailability()
  fail = false
  const direct = { serviceId: 'direct', idempotencyKey: randomUUID(), customer: { name: 'Example D', email: 'd@example.test' }, paymentAmount: 0.01, paymentStatus: 'paid' }
  const serviceBooking = await post(direct, true)
  assert.equal(serviceBooking.status, 200)
  assert.equal(serviceBooking.data.paymentInitializationStatus, 'initialized')
  assert.equal(db.getRaw('stores/store-a/integrationBookings/' + serviceBooking.data.bookingId).slotId, null)
  assert.equal(db.getRaw('stores/store-a/integrationBookings/' + serviceBooking.data.bookingId).paymentAmount, 90)
  assert.equal((await post(direct, true)).data.reference, serviceBooking.data.reference)
  for (const serviceId of ['private-service', 'linked-service', 'missing']) {
    assert.equal((await post({ ...direct, serviceId, idempotencyKey: randomUUID() }, true)).status, 409)
  }
  const scheduled = { ...direct, serviceId: 'scheduled-service', idempotencyKey: randomUUID(), customer: { name: 'Scheduled customer', email: 'scheduled@example.test' } }
  assert.equal((await post(scheduled, true)).status, 400)
  const date = new Date(Date.now()+86400000*2).toISOString().slice(0,10)
  assert.equal((await post({ ...scheduled, bookingDate: date, bookingTime: '08:30' }, true)).status, 400)
  assert.equal((await post({ ...scheduled, bookingDate: date, bookingTime: '10:15' }, true)).status, 400)
  const appointment = await post({ ...scheduled, bookingDate: date, bookingTime: '10:30' }, true)
  assert.equal(appointment.status, 200)
  assert.equal(db.getRaw('stores/store-a/integrationBookings/' + appointment.data.bookingId).bookingTime, '10:30')
  assert.equal(db.getRaw(slotPath).seatsBooked, 2)
  // Opt-in restrictions must not affect existing default workflows.
  const duplicateTime = await post({...scheduled,idempotencyKey:randomUUID(),customer:{name:'Legacy second',email:'legacy-second@example.test'},bookingDate:date,bookingTime:'10:30'},true)
  assert.equal(duplicateTime.status,200)
  db.setRaw('storeSettings/store-a',{...db.getRaw('storeSettings/store-a'),publicBooking:{enabled:true,availability:{defaultServiceAppointments:false,preventDoubleBooking:true,enforceWebsiteAvailability:true,blockedTimes:[date+'T12:00']}}})
  const availability = {}
  await v1IntegrationBookings({method:'GET',query:{publicAppointments:'1',storeId,serviceId:'scheduled-service',date},ip:'203.0.113.2',get:()=>''},{
    set(){},status(code){availability.status=code;return this},json(data){availability.data=data}
  })
  assert.equal(availability.status,200)
  assert(!availability.data.times.includes('10:30'))
  assert(!availability.data.times.includes('12:00'))
  assert(availability.data.times.includes('11:30'))
  const request = (name) => post({...scheduled,idempotencyKey:randomUUID(),customer:{name,email:name+'@example.test'},bookingDate:date,bookingTime:'11:30'},true)
  const concurrent = await Promise.all([request('concurrent-a'),request('concurrent-b')])
  assert.deepEqual(concurrent.map(x=>x.status).sort(),[200,409])
  assert.equal(concurrent.find(x=>x.status===409).data.error,'appointment-unavailable')

  const prefixedId = 'draft-prefix-appointment'
  db.setRaw('products/' + prefixedId, { ...directService, requiresDateTime: true })
  db.setRaw('storeSettings/store-a', { ...db.getRaw('storeSettings/store-a'), publicBooking: {
    enabled: true, availability: {
      preventDoubleBooking: true,
      defaultServiceAppointments: false,
      serviceOverrides: {
        [prefixedId]: { start: '14:00', end: '16:00', duration: 30 },
        'prefix-appointment': { start: '08:00', end: '10:00', duration: 60 },
      },
    },
  } })
  db.setRaw('stores/store-a/integrationBookings/earlier-normalized', {
    bookingDate: date, bookingTime: '14:00', serviceId: 'prefix-appointment', appointmentDurationMinutes: 45,
  })
  async function getTimes(serviceId) {
    const result = {}
    await v1IntegrationBookings({ method: 'GET', query: { publicAppointments: '1', storeId, serviceId, date },
      ip: '203.0.113.2', get: () => '' }, {
      set() {}, status(code) { result.status = code; return this }, json(data) { result.data = data },
    })
    return result
  }
  const prefixedAvailability = await getTimes(prefixedId)
  assert.equal(prefixedAvailability.status, 200)
  assert.deepEqual(prefixedAvailability.data.times, ['15:00', '15:30'])
  assert.equal((await getTimes('prefix-appointment')).status, 404, 'never authorize a product by its stored alias')
  const bookPrefixed = (name, bookingTime) => ({
    ...scheduled, serviceId: prefixedId, idempotencyKey: randomUUID(),
    customer: { name, email: name + '@example.test' }, bookingDate: date, bookingTime,
  })
  const collision = await post(bookPrefixed('legacy-overlap', '14:30'), true)
  assert.equal(collision.status, 409)
  assert.equal(collision.data.error, 'appointment-unavailable')
  const prefixedRequest = bookPrefixed('prefix-customer', '15:00')
  const prefixedBooking = await post(prefixedRequest, true)
  assert.equal(prefixedBooking.status, 200)
  const prefixedRecord = db.getRaw('stores/store-a/integrationBookings/' + prefixedBooking.data.bookingId)
  assert.equal(prefixedRecord.serviceId, 'prefix-appointment')
  assert.equal(prefixedRecord.appointmentDurationMinutes, 30)
  assert.equal((await post(prefixedRequest, true)).data.reference, prefixedBooking.data.reference)
  const stale = await post(bookPrefixed('stale-availability', '15:00'), true)
  assert.equal(stale.status, 409)
  assert.equal(stale.data.error, 'appointment-unavailable')
  assert.deepEqual((await getTimes(prefixedId)).data.times, ['15:30'])
  assert.equal(db.getRaw(slotPath).seatsBooked, 2)

  const currentStore = db.getRaw('storeSettings/store-a')
  const product = db.getRaw('products/direct')
  db.setRaw('storeSettings/store-a',{...currentStore,publicBooking:{enabled:true,availability:{}}})
  delete process.env.SEDIFEX_BOOK_DEFAULT_APPOINTMENTS_ENABLED
  const priorForm = await post({...direct,idempotencyKey:randomUUID(),customer:{name:'Before rollout',email:'before-rollout@example.test'}},true)
  assert.equal(priorForm.status,200,'merging the backend alone leaves old public booking requests working')
  assert.equal(priorForm.data.paymentInitializationStatus,'initialized')
  process.env.SEDIFEX_BOOK_DEFAULT_APPOINTMENTS_ENABLED = 'true'
  const beforePayment = attempts.length
  async function getNativeTimes() {
    const out = {}
    await v1IntegrationBookings({method:'GET',query:{publicAppointments:'1',sedifexBook:'1',storeId,serviceId:'direct',date},
      ip:'203.0.113.7',get:()=>''},{set(){},status(code){out.status=code;return this},json(data){out.data=data}})
    return out
  }
  const times = await getNativeTimes()
  assert.equal(times.status,200)
  assert.equal(times.data.times[0],'09:00')
  assert.equal(times.data.times.at(-1),'19:30')
  assert.equal((await getTimes('direct')).data.times.at(-1),'16:30','legacy availability endpoint is unchanged')
  const late = {...direct,idempotencyKey:randomUUID(),customer:{name:'Late booking',email:'late@example.test'},bookingDate:date,bookingTime:'19:30',status:'confirmed',paymentStatus:'paid'}
  assert.equal((await post({...late,bookingTime:'20:00'},true)).status,400)
  assert.equal((await post({...late,bookingTime:''},true)).status,400)
  const booked = await post(late,true)
  assert.equal(booked.status,200)
  assert.equal(booked.data.paymentInitializationStatus,'initialized')
  assert.equal(attempts.length,beforePayment+1)
  const row = db.getRaw('stores/store-a/integrationBookings/'+booked.data.bookingId)
  assert.equal(row.bookingStatus,'pending_approval')
  assert.equal(row.paymentStatus,'pending')
  assert.equal(row.confirmedAt,null)
  assert.equal(row.bookingTime,'19:30')
  assert.equal((await post(late,true)).data.reference,booked.data.reference)
  assert.equal(attempts.length,beforePayment+1)
  assert(!(await getNativeTimes()).data.times.includes('19:30'))
  assert.equal((await post({...late,idempotencyKey:randomUUID(),customer:{name:'Competing',email:'competing@example.test'}},true)).status,409)
  assert.equal(attempts.length,beforePayment+1)
  db.setRaw('products/direct',{...product,appointmentRequirement:'none'})
  const noDate = await post({...direct,idempotencyKey:randomUUID(),customer:{name:'Opt out',email:'opt-out@example.test'}},true)
  assert.equal(noDate.status,200)
  assert.equal(noDate.data.paymentInitializationStatus,'initialized')
  assert.equal((await post({...late,idempotencyKey:randomUUID()},true)).status,400)

  // The setting is prospective and shared by the native page and API sites.
  assert.equal(row.requireVerifiedOnlinePayment, undefined)
  db.setRaw('storeSettings/store-a',{...currentStore, integrationApiKey:'sample-website-key',publicBooking:{enabled:true,paidOnlineBookingsOnly:true,availability:{}}})
  const nativeRequest = {...direct,idempotencyKey:randomUUID(),customer:{name:'Paid-only native',email:'paid-native@example.test'}}
  const gatedNative = await post(nativeRequest,true)
  assert.equal(gatedNative.status,200)
  assert.equal(gatedNative.data.requiresPaymentBeforeBooking,true)
  const websiteBody = {serviceId:'direct',serviceName:'Direct consultation',paymentAmount:90,bookingDate:date,bookingTime:'11:00',
    idempotencyKey:randomUUID(),customer:{name:'Paid-only website',email:'paid-website@example.test'},
    paymentMethod:'cash',paymentStatus:'paid',status:'confirmed',initializePayment:false,depositAmount:90}
  assert.equal((await post({...websiteBody,idempotencyKey:undefined},false,true)).status,400)
  assert.equal((await post({...websiteBody,depositAmount:30},false,true)).data.error,'full-online-payment-required')
  assert.equal((await post({...websiteBody,paymentOption:'deposit'},false,true)).data.error,'full-online-payment-required')
  assert.equal((await post({...websiteBody,attributes:{listedAmount:120}},false,true)).data.error,'full-online-payment-required')
  const gatedWebsite = await post(websiteBody,false,true)
  assert.equal(gatedWebsite.status,200)
  assert.equal(gatedWebsite.data.requiresPaymentBeforeBooking,true)
  const websitePath = 'stores/store-a/integrationBookings/'+gatedWebsite.data.bookingId
  const held = db.getRaw(websitePath)
  assert.equal(held.bookingStatus,'pending_approval')
  assert.equal(held.paymentStatus,'pending')
  assert.equal(held.paymentMethod,'paystack')
  assert.equal(held.depositAmount,0)
  assert.equal(db.getRaw('integrationBookings/'+gatedWebsite.data.bookingId).requireVerifiedOnlinePayment,true)
  const competing = {...websiteBody,idempotencyKey:randomUUID(),customer:{name:'Another buyer',email:'paid-website-2@example.test'}}
  assert.equal((await post(competing,false,true)).status,409)
  db.setRaw(websitePath,{...held,onlineBookingHoldUntilMs:Date.now()-1})
  assert.equal((await post(websiteBody,false,true)).status,409)
  const afterExpiry = {...competing,idempotencyKey:randomUUID(),customer:{name:'After expiry',email:'paid-website-3@example.test'}}
  assert.equal((await post(afterExpiry,false,true)).status,200)
  const free = await post({...websiteBody,paymentAmount:0,bookingTime:'12:00',idempotencyKey:randomUUID(),
    customer:{name:'Free service',email:'free-website@example.test'}},false,true)
  assert.equal(free.status,200)
  assert.equal(free.data.requiresPaymentBeforeBooking,undefined)

  const { awaitsOnlineBookingPayment, matchesFullOnlineBookingPayment, paidBookingReleasedTime } = require('../lib/paidBookingVisibility')
  assert.equal(awaitsOnlineBookingPayment({...held,paymentStatus:'paid',paymentConfirmedAt:MockTimestamp.now()}),true)
  assert.equal(awaitsOnlineBookingPayment({...held,verifiedOnlinePaymentAt:MockTimestamp.now()}),false)
  const checkout = {storeId,bookingId:gatedWebsite.data.bookingId,listedAmount:90,listedCurrency:'GHS',amountMinor:9100,currency:'GHS'}
  assert.equal(matchesFullOnlineBookingPayment(held,checkout,storeId,checkout.bookingId,9100,'GHS'),true)
  for (const mismatch of [{amountMinor:9000},{listedAmount:50},{storeId:'another'},{bookingId:'other'},{currency:'USD'}]) {
    assert.equal(matchesFullOnlineBookingPayment(held,{...checkout,...mismatch},storeId,checkout.bookingId,9100,'GHS'),false)
  }
  assert.equal(paidBookingReleasedTime({...held,onlineBookingTimeReleased:true,releasedBookingDate:date,releasedBookingTime:'11:00'}),true)
  assert.equal(paidBookingReleasedTime({...held,onlineBookingTimeReleased:true,releasedBookingDate:date,releasedBookingTime:'10:00'}),false)

}
run().then(() => console.log('public booking, duplicate prevention and recovery passed')).catch(error => {
  console.error(error)
  process.exitCode = 1
})
