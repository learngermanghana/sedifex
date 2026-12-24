import test from 'node:test'
import assert from 'node:assert/strict'
import { createWebsiteAppointments } from './sedifex-website-appointments.server.mjs'

const storeId = 'fixture-store'
const serviceId = 'fixture-service'
const date = '2027-01-04'
const timezone = 'Africa/Accra'
const key = 'fixture-key-never-used-externally'
const selection = { serviceId, bookingDate: date, bookingTime: '15:30', idempotencyKey: 'fixture-booking-request' }
const payload = { paymentAmount: 125, customer: { name: 'Fixture' } }

function fixture(...responses) {
  const calls = []
  const adapter = createWebsiteAppointments({ storeId, websiteApiKey: key, fetch: async (url, opt) => {
    calls.push({ url, ...opt })
    const [status, data] = responses.shift()
    return new Response(JSON.stringify(data), { status })
  } })
  return { calls, adapter }
}
const times = (values, extra = {}) => [200, { ok: true, storeId, serviceId, date, timezone, times: values, ...extra }]

test('queries the existing exact workspace/service/date endpoint with server-only key', async () => {
  const { calls, adapter } = fixture(times(['10:00', '15:30']))
  assert.deepEqual(await adapter.getAppointmentTimes(serviceId, date), { state: 'available', serviceId, date, timezone, times: ['10:00', '15:30'] })
  const [call] = calls
  assert.equal(call.url.origin, 'https://us-central1-sedifex-web.cloudfunctions.net')
  assert.equal(call.url.pathname, '/v1IntegrationBookings')
  assert.deepEqual(Object.fromEntries(call.url.searchParams), { publicAppointments: '1', storeId, serviceId, date })
  assert.equal(call.headers['x-api-key'], key)
  assert.equal(call.cache, 'no-store')
  assert.equal(call.redirect, 'error')
  assert.equal(call.url.href.includes(key), false)
})

test('submits the exact selection with existing POST and stable idempotency, not event-slot checkout', async () => {
  const { calls, adapter } = fixture([200, { ok: true }], [200, { ok: true }])
  await assert.rejects(adapter.submitAppointment(selection, { slotId: 'fixture-slot' }), /non-event/)
  assert.equal(calls.length, 0)
  for (let i = 0; i < 2; i++) assert.equal((await adapter.submitAppointment(selection, payload)).state, 'submitted')
  for (const call of calls) {
    assert.equal(call.method, 'POST')
    assert.deepEqual(Object.fromEntries(call.url.searchParams), { storeId })
    assert.deepEqual(JSON.parse(call.body), { ...payload, ...selection })
  }
})

test('on 409 refreshes once, removes the rejected time, and never re-submits', async () => {
  const { calls, adapter } = fixture([409, { error: 'appointment-unavailable' }], times(['15:30', '16:00']))
  const result = await adapter.submitAppointment(selection, payload)
  assert.equal(result.state, 'reselect')
  assert.deepEqual(result.refreshed.times, ['16:00'])
  assert.deepEqual(calls.map(call => call.method), ['POST', 'GET'])
  assert.equal(calls[1].cache, 'no-store')
})

test('rejects cross-tenant/date mismatches, handles empty, and never falls back to static times', async () => {
  const { adapter } = fixture(times(['15:30'], { storeId: 'another' }), times(['15:30'], { serviceId: 'other' }),
    times(['15:30'], { date: '2027-01-05' }), times([]), [404, { error: 'public-service-unavailable' }])
  for (let i = 0; i < 3; i++) assert.deepEqual(await adapter.getAppointmentTimes(serviceId, date), { state: 'unavailable', times: [] })
  assert.deepEqual(await adapter.getAppointmentTimes(serviceId, date), { state: 'empty', serviceId, date, timezone, times: [] })
  assert.deepEqual(await adapter.getAppointmentTimes(serviceId, date), { state: 'not-available', times: [] })
})
