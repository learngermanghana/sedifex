import { bookingPresentation, paymentPresentation, recordAmounts } from '../../src/lib/recordStatus.js'

type Row = Record<string, any>
export type BookingRecord = { id: string; data: Row }
const dayMs = 86_400_000
const str = (value: unknown) => typeof value === 'string' ? value.trim() : ''
const label = (value: unknown) => str(value).replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 100)
const dateOnly = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return ''
  const date = new Date(value + 'T00:00:00Z')
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === value ? value : ''
}
const asDate = (value: unknown) => {
  const v = value as { toDate?: () => Date } | null
  const d = typeof v?.toDate === 'function' ? v.toDate() : value instanceof Date ? value :
    typeof value === 'string' && /T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? new Date(value) : null
  return d && Number.isFinite(+d) ? d.toISOString().slice(0, 10) : ''
}

// Africa/Accra is UTC year-round. End is exclusive, Monday through Sunday.
export function accraWeek(now = new Date()) {
  const monday = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - ((now.getUTCDay() + 6) % 7))
  const isoDay = (offset: number) => new Date(monday + offset * dayMs).toISOString().slice(0, 10)
  return { start: isoDay(0), endExclusive: isoDay(7), timezone: 'Africa/Accra' }
}

const first = (...values: unknown[]) => values.map(str).find(Boolean) || ''
const paymentStates = (data: Row) => {
  const p = data.payment || {}
  const fields = [data.paymentStatus, data.payment_status, data.statusPayment, p.paymentStatus, p.payment_status, p.status]
  return [...new Set(fields.filter(str).map(paymentStatus => paymentPresentation({paymentStatus}).state))]
}

function balance(data: Row) {
  const amounts = recordAmounts(data)
  const raw = [data.amountOutstanding, data.amount_outstanding, data.payment?.amountOutstanding, data.payment?.amount_outstanding]
    .filter(value => value != null)
  const explicit = raw.map(value => typeof value === 'number' || typeof value === 'string' && /^\d+(?:\.\d{1,2})?$/.test(value.trim()) ? Number(value) : NaN)
  if (explicit.some(n => !Number.isFinite(n) || n < 0 || Math.abs(n * 100 - Math.round(n * 100)) > 1e-7)) return null
  const values = [...explicit, ...(amounts.outstanding == null ? [] : [amounts.outstanding])]
  const cents = values.map(n => Math.round(n * 100))
  const current = cents[0]
  return current > 0 && Number.isSafeInteger(current) && cents.every(n => n === current) ? current / 100 : null
}

function qualifies(data: Row) {
  const status = bookingPresentation(data).state
  const rescheduled = str(data.bookingStatus || data.booking_status || data.status).toLowerCase() === 'rescheduled'
  if (!['pending', 'confirmed', 'completed'].includes(status) && !rescheduled) return false
  const states = paymentStates(data)
  return states.length === 1 && ['pending', 'partial'].includes(states[0]) &&
    data.payment?.confirmed !== true && data.cashConfirmed !== true && data.cash_confirmed !== true &&
    !data.paymentConfirmedAt && !data.payment_confirmed_at
}

function dateOf(data: Row, basis: 'booked' | 'scheduled') {
  if (basis === 'booked') return asDate(data.createdAt) || asDate(data.createdAtServer) || asDate(data.created_at)
  return asDate(data.startAt) || asDate(data.booking?.startAt)
    || (!str(data.timezone) || ['Africa/Accra', 'UTC', 'Etc/UTC', 'GMT'].includes(str(data.timezone))
      ? dateOnly(first(data.bookingDate, data.booking?.preferredDate)) : '')
}

function groups(rows: BookingRecord[]) {
  const mapped = new Map<string, Set<BookingRecord>>()
  const keysFor = (row: BookingRecord) => {
    const d = row.data
    return [row.id, d.bookingId, d.orderId, d.integrationBookingId].map(str).filter(Boolean).map(s => 'id:' + s)
      .concat([d.reference, d.bookingReference].map(str).filter(Boolean).map(s => 'ref:' + s))
  }
  for (const row of rows) {
    const keys = keysFor(row)
    const matches = new Set(keys.flatMap(key => mapped.get(key) ? [...mapped.get(key)!] : []))
    matches.add(row)
    for (const member of matches) for (const key of keysFor(member)) mapped.set(key, matches)
  }
  return [...new Set(mapped.values())]
}

export function reviewUnpaidBookings(rows: BookingRecord[], basis: 'booked' | 'scheduled', draft: boolean, now = new Date()) {
  const week = accraWeek(now)
  const bookings: Row[] = [], drafts: Row[] = []
  let paymentNeedsReview = 0, recipientNeedsReview = 0, noReliableDate = 0
  const unique = <T>(values: T[]) => [...new Set(values)]
  for (const group of groups(rows)) {
    const records = [...group]
    const dates = unique(records.map(row => dateOf(row.data, basis)).filter(Boolean))
    if (!dates.length) {
      if (records.some(row => qualifies(row.data))) noReliableDate++
      continue
    }
    if (!dates.some(date => date >= week.start && date < week.endExclusive)) continue
    const states = unique(records.flatMap(row => paymentStates(row.data)))
    if (states.length === 1 && ['paid','refunded','cancelled'].includes(states[0])) continue
    const amounts = records.map(row => balance(row.data))
    const currencies = unique(records.flatMap(({ data }) => [
      data.currency, data.paymentCurrency, data.payment_currency, data.payment?.currency,
    ].map(value => str(value).toUpperCase()).filter(Boolean)))
    if (dates.length !== 1 || !records.every(row => qualifies(row.data)) || states.length !== 1 ||
        amounts.some(amount => amount === null || amount !== amounts[0]) ||
        currencies.length !== 1 || !/^[A-Z]{3}$/.test(currencies[0])) {
      paymentNeedsReview++
      continue
    }
    const row = records[0], d = row.data, currency = currencies[0], amount = amounts[0]!
    const booking = { bookingId: row.id, bookingReference: label(d.reference) || null, date: dates[0],
      customerName: label(d.customer?.name || d.customerName) || null,
      serviceName: label(d.serviceName || d.booking?.serviceName) || null,
      paymentStatus: states[0] === 'partial' ? 'partially_paid' : 'payment_pending',
      outstandingAmount: amount, currency }
    bookings.push(booking)
    if (!draft) continue
    const emails = unique(records.flatMap(({ data }) => [data.customer?.email, data.customerEmail]).map(value => str(value).toLowerCase()).filter(Boolean))
    if (emails.length !== 1 || emails[0].length > 254 || !/^[a-z0-9.!#$%&'*+/=?^_\x60{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(emails[0])) {
      recipientNeedsReview++
      continue
    }
    const name = booking.customerName
    drafts.push({ bookingId: row.id, to: emails[0], subject: 'Payment reminder for your booking',
      body: `${name ? 'Hi ' + name + ',' : 'Hello,'}\n\nOur booking records show an outstanding balance of ${currency} ${amount.toFixed(2)}${booking.serviceName ? ' for ' + booking.serviceName : ' on your booking'}${booking.bookingReference ? ' (' + booking.bookingReference + ')' : ''}. If you already paid, please let us know so we can check our records. Thank you.` })
  }
  bookings.sort((a, b) => a.date.localeCompare(b.date) || a.bookingId.localeCompare(b.bookingId))
  const cap = draft ? 25 : 100
  const shown = bookings.slice(0, cap)
  const shownBookingIds = new Set(shown.map(row => row.bookingId))
  return { week, dateBasis: basis, totalMatching: bookings.length, resultsLimited: bookings.length > cap,
    bookings: shown, paymentNeedsReview, noReliableDate, ...(draft ? {
      drafts: drafts.filter(row => shownBookingIds.has(row.bookingId)), recipientNeedsReview, status: 'preview_only', sent: false,
      nextStep: 'Before sending outside ChatGPT, recheck each current balance and recipient in Sedifex. These drafts do not send email.',
    } : {}), meaning: 'Recorded Sedifex payment status and balance, not live provider verification.' }
}
