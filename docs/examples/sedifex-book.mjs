// Public Sedifex Book bridge for explicitly opted-in websites. No API key or customer data.
const ENDPOINT = 'https://us-central1-sedifex-web.cloudfunctions.net/v1IntegrationBookings'
const BOOK_HOST = 'https://book.sedifex.com'
const STORE_ID = /^[A-Za-z0-9_-]{1,180}$/
const SERVICE_ID = STORE_ID
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/
const ACCRA = 'Africa/Accra'

export class SedifexBookingError extends Error {
  constructor(code, message) { super(message); this.name = 'SedifexBookingError'; this.code = code }
}

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(value + 'T00:00:00Z')
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value
}

function validListing(row) {
  return row && SERVICE_ID.test(row.id ?? '') && typeof row.id === 'string' && typeof row.name === 'string'
    && Boolean(row.name.trim()) && typeof row.price === 'number' && Number.isFinite(row.price)
    && row.price >= 0 && ['GHS', 'USD'].includes(row.currency)
}

export function createSedifexBook({ storeId, fetch: request = globalThis.fetch } = {}) {
  if (typeof storeId !== 'string' || !STORE_ID.test(storeId)) throw new TypeError('Use the exact Sedifex store ID')
  const slug = '~' + storeId
  const bookUrl = BOOK_HOST + '/book/' + encodeURIComponent(slug)
  async function read(params, signal) {
    const url = new URL(ENDPOINT)
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value)
    let res
    try { res = await request(url, { method: 'GET', signal, credentials: 'omit', cache: 'no-store', redirect: 'error' }) }
    catch (error) {
      if (signal?.aborted || error?.name === 'AbortError') throw error
      throw new SedifexBookingError('unavailable', 'Sedifex availability could not be checked.')
    }
    if (res.status === 404) throw new SedifexBookingError('not-published', 'No online booking listing is available for this selection.')
    if (!res.ok) throw new SedifexBookingError('unavailable', 'Sedifex availability could not be checked.')
    const data = await res.json().catch(() => null)
    if (!data || data.storeId !== storeId) throw new SedifexBookingError('invalid-response', 'Sedifex returned an invalid booking response.')
    return data
  }
  return {
    bookUrl,
    async getCatalog({ signal } = {}) {
      const data = await read({ publicCatalog: '1', slug }, signal)
      if (!Array.isArray(data.offers) || !Array.isArray(data.directServices)) {
        throw new SedifexBookingError('invalid-response', 'Sedifex returned an invalid booking response.')
      }
      const scheduled = data.offers.filter(row => validListing(row) && row.price > 0)
        .map(row => ({
          mode: 'scheduled', slotId: row.id, name: row.name, price: row.price, currency: row.currency,
          startAt: typeof row.startAt === 'number' && Number.isFinite(row.startAt) && Number.isFinite(new Date(row.startAt).valueOf()) ? row.startAt : null,
          // Sedifex's published slot timestamps are displayed using the Book
          // page's existing Ghana-time convention. Untimed labels are verbatim.
          timeZone: typeof row.startAt === 'number' && Number.isFinite(new Date(row.startAt).valueOf()) ? ACCRA : null,
          date: typeof row.date === 'string' ? row.date : '', time: typeof row.time === 'string' ? row.time : '',
        }))
      const services = data.directServices.filter(validListing)
        .map(row => ({
          mode: row.quoteRequired === true ? 'quote' : row.requiresAppointment === true ? 'live-appointment' : 'direct',
          serviceId: row.id, name: row.name, price: row.quoteRequired === true ? null : row.price, currency: row.currency,
          requiresNotes: row.requiresNotes === true,
        }))
      return { scheduled, services, state: scheduled.length || services.length ? 'available' : 'empty' }
    },
    async getAppointmentTimes(serviceId, date, { signal } = {}) {
      if (typeof serviceId !== 'string' || !SERVICE_ID.test(serviceId) || !validDate(date)) {
        throw new TypeError('Use the exact service ID and YYYY-MM-DD date for the chosen appointment')
      }
      const data = await read({ publicAppointments: '1', storeId, serviceId, date }, signal)
      if (data.serviceId !== serviceId || data.date !== date || data.timezone !== ACCRA || !Array.isArray(data.times)
        || data.times.some(time => typeof time !== 'string' || !TIME.test(time))) {
        throw new SedifexBookingError('invalid-response', 'Sedifex returned an invalid appointment response.')
      }
      return { serviceId, date, timeZone: data.timezone, times: [...new Set(data.times)], state: data.times.length ? 'available' : 'empty' }
    },
  }
}
