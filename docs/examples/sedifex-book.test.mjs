import test from 'node:test'
import assert from 'node:assert/strict'
import { createSedifexBook, SedifexBookingError } from './sedifex-book.mjs'

const storeId = 'fixture_store'
const serviceId = 'fixture-service'
const slotId = 'fixture-slot'
const date = '2027-01-04'
const price = 37.50
const slot = { id: slotId, name: 'Consultation slot', currency: 'USD', price, startAt: Date.UTC(2027, 0, 4, 14) }
const direct = { id: serviceId, name: 'Consultation', currency: 'GHS', price: 200, requiresAppointment: true }
const quote = { id: 'ask-first', name: 'Custom service', currency: 'GHS', price: 0, requiresAppointment: true, quoteRequired: true }
const catalog = { storeId, offers: [slot], directServices: [direct, quote, { ...direct, id: 'no-time', requiresAppointment: false }] }

const fixture = (data, status = 200) => {
  const calls = []
  const bridge = createSedifexBook({ storeId, fetch: async (url, options) => {
    calls.push({ url, options })
    return new Response(JSON.stringify(data), { status })
  } })
  return { calls, bridge }
}
test('uses the canonical public catalog and exact hosted workspace without sending credentials', async () => {
  const { bridge, calls } = fixture(catalog)
  assert.equal(bridge.bookUrl, 'https://book.sedifex.com/book/~fixture_store')
  const result = await bridge.getCatalog()
  assert.deepEqual(result.scheduled, [{ mode: 'scheduled', slotId, name: 'Consultation slot', price, currency: 'USD',
    startAt: slot.startAt, timeZone: 'Africa/Accra', date: '', time: '' }])
  assert.deepEqual(result.services.map(s => [s.mode, s.serviceId, s.price, s.currency]), [
    ['live-appointment', serviceId, 200, 'GHS'], ['quote', 'ask-first', null, 'GHS'], ['direct', 'no-time', 200, 'GHS'],
  ])
  assert.equal(calls[0].url.origin, 'https://us-central1-sedifex-web.cloudfunctions.net')
  assert.equal(calls[0].url.pathname, '/v1IntegrationBookings')
  assert.deepEqual([...calls[0].url.searchParams], [['publicCatalog', '1'], ['slug', '~fixture_store']])
  assert.deepEqual(calls[0].options, { method: 'GET', signal: undefined, credentials: 'omit', cache: 'no-store', redirect: 'error' })
})
test('uses exact service and date and keeps timezone attached to returned times', async () => {
  const { bridge, calls } = fixture({ storeId, serviceId, date, timezone: 'Africa/Accra', times: ['14:00', '15:30'] })
  assert.deepEqual(await bridge.getAppointmentTimes(serviceId, date),
    { serviceId, date, timeZone: 'Africa/Accra', times: ['14:00', '15:30'], state: 'available' })
  assert.deepEqual(Object.fromEntries(calls[0].url.searchParams), { publicAppointments: '1', storeId, serviceId, date })
})
test('does not invent available times when no dates or listings are returned', async () => {
  const available = fixture({ storeId, serviceId, date, timezone: 'Africa/Accra', times: [] })
  const invalid = fixture({ storeId, offers: [{ ...slot, currency: 'EUR' }], directServices: [{ ...direct, id: 'wrong/id' }] })
  assert.deepEqual(await available.bridge.getAppointmentTimes(serviceId, date),
    { serviceId, date, timeZone: 'Africa/Accra', times: [], state: 'empty' })
  assert.deepEqual(await invalid.bridge.getCatalog(), { scheduled: [], services: [], state: 'empty' })
})
test('distinguishes no public listing from transient failures without a static fallback', async () => {
  for (const [status, code] of [[404, 'not-published'], [500, 'unavailable']]) {
    await assert.rejects(fixture({}, status).bridge.getCatalog(), error => error instanceof SedifexBookingError && error.code === code)
  }
})
test('rejects wrong tenant, mismatched service/timezone, malformed time and invalid date', async () => {
  await assert.rejects(fixture({ ...catalog, storeId: 'other-store' }).bridge.getCatalog(), { code: 'invalid-response' })
  for (const wrong of [{ serviceId: 'different' }, { date: '2027-01-05' }, { timezone: 'UTC' }, { times: ['24:05'] }]) {
    const { bridge } = fixture({ storeId, serviceId, date, timezone: 'Africa/Accra', times: [], ...wrong })
    await assert.rejects(bridge.getAppointmentTimes(serviceId, date), { code: 'invalid-response' })
  }
  const { bridge, calls } = fixture({})
  await assert.rejects(bridge.getAppointmentTimes(serviceId, '2027-02-30'), TypeError)
  assert.equal(calls.length, 0)
  assert.throws(() => createSedifexBook({ storeId: 'bad/path' }), TypeError)
})
