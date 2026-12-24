// Import this module only from a Node website backend. Never expose its configuration to browser code.
import process from 'node:process'

const ENDPOINT = 'https://us-central1-sedifex-web.cloudfunctions.net/v1IntegrationBookings'
const ID = /^[A-Za-z0-9_-]{1,180}$/
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/
const ATTEMPT = /^[A-Za-z0-9_-]{20,120}$/
const TZ = 'Africa/Accra'

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(value + 'T00:00:00Z')
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value
}
const validId = value => typeof value === 'string' && ID.test(value)
const isRecord = value => Boolean(value && typeof value === 'object' && !Array.isArray(value))

export function createWebsiteAppointments({
  storeId = process.env.SEDIFEX_BOOKING_TARGET_STORE_ID,
  websiteApiKey = process.env.SEDIFEX_BOOKING_API_KEY,
  contractVersion = process.env.SEDIFEX_CONTRACT_VERSION || '2026-04-13',
  fetch: request = globalThis.fetch,
} = {}) {
  if (typeof window !== 'undefined') throw new Error('Sedifex Website API credentials are server-only')
  if (!validId(storeId) || typeof websiteApiKey !== 'string' || !websiteApiKey.trim()
    || /[\r\n]/.test(websiteApiKey) || !validDate(contractVersion)) {
    throw new TypeError('Set the exact Sedifex workspace ID, Website API key and contract version on the server')
  }
  const headers = { 'x-api-key': websiteApiKey.trim(), 'X-Sedifex-Contract-Version': contractVersion, Accept: 'application/json' }
  const readFailure = response => response.status === 404 ? { state: 'not-available', times: [] } : { state: 'unavailable', times: [] }

  async function getAppointmentTimes(serviceId, date, { signal } = {}) {
    if (!validId(serviceId) || !validDate(date)) throw new TypeError('Pass the exact service ID and selected YYYY-MM-DD date')
    const url = new URL(ENDPOINT)
    url.search = new URLSearchParams({ publicAppointments: '1', storeId, serviceId, date }).toString()
    try {
      const response = await request(url, { method: 'GET', headers, credentials: 'omit', cache: 'no-store', redirect: 'error', signal })
      if (!response.ok) return readFailure(response)
      const data = await response.json()
      if (data?.ok !== true || data.storeId !== storeId || data.serviceId !== serviceId || data.date !== date
        || data.timezone !== TZ || !Array.isArray(data.times) || data.times.some(time => typeof time !== 'string' || !TIME.test(time))) {
        return { state: 'unavailable', times: [] }
      }
      return { state: data.times.length ? 'available' : 'empty', serviceId, date, timezone: TZ, times: [...new Set(data.times)] }
    } catch (error) {
      if (signal?.aborted || error?.name === 'AbortError') throw error
      return { state: 'unavailable', times: [] }
    }
  }

  async function submitAppointment(selection, trustedBookingPayload, { signal } = {}) {
    const { serviceId, bookingDate, bookingTime, idempotencyKey } = selection ?? {}
    if (!validId(serviceId) || !validDate(bookingDate) || typeof bookingTime !== 'string' || !TIME.test(bookingTime)
      || typeof idempotencyKey !== 'string' || !ATTEMPT.test(idempotencyKey)) {
      throw new TypeError('Use the exact service, date, and time, with one stable key per appointment attempt')
    }
    // Supply only server-computed pricing, checkout settings, and validated customer details here.
    // Events still use their existing slotId/capacity path, never this appointment adapter.
    if (!isRecord(trustedBookingPayload) || Object.hasOwn(trustedBookingPayload, 'slotId') || Object.hasOwn(trustedBookingPayload, 'slot_id')) {
      throw new TypeError('Expected a trusted non-event booking payload')
    }
    const url = new URL(ENDPOINT)
    url.search = new URLSearchParams({ storeId }).toString()
    const payload = {
      ...trustedBookingPayload, serviceId, bookingDate, bookingTime, idempotencyKey,
    }
    const response = await request(url, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
      credentials: 'omit', cache: 'no-store', redirect: 'error', body: JSON.stringify(payload), signal })
    const data = await response.json().catch(() => null)
    if (response.status === 409 && data?.error === 'appointment-unavailable') {
      // Clear the prior selection. Refresh once; never substitute or resubmit
      // another time automatically. Sedifex may cache its read for up to 60s.
      const refreshed = await getAppointmentTimes(serviceId, bookingDate, { signal })
      refreshed.times = refreshed.times.filter(time => time !== bookingTime)
      if (refreshed.state === 'available' && !refreshed.times.length) refreshed.state = 'empty'
      return { state: 'reselect', status: 409, serviceId, date: bookingDate, timezone: TZ, refreshed }
    }
    // Return upstream information to the existing backend handler, not to the
    // browser verbatim. Its existing policy owns sanitized errors, redirects and payment.
    return { state: response.ok && data?.ok === true ? 'submitted' : 'failed', status: response.status, data }
  }

  return { getAppointmentTimes, submitAppointment }
}
