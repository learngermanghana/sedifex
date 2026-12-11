export const NOTE_RETENTION_DAYS = 90
export const CONTACT_RETENTION_DAYS = 365
const DAY = 86400000
type Row = Record<string, unknown>
const obj = (v: unknown): Row => v && typeof v === 'object' && !Array.isArray(v) ? v as Row : {}
const status = (v: unknown) => typeof v === 'string' ? v.trim().toLowerCase().replace(/-/g, '_') : ''
function milliseconds(v: unknown): number {
  if (v instanceof Date) return v.getTime()
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v)) return Date.parse(v)
  if (v && typeof v === 'object' && typeof (v as { toMillis?: unknown }).toMillis === 'function') {
    return (v as { toMillis: () => number }).toMillis()
  }
  return NaN
}
export type RetentionDecision = 'protected' | 'not_due' | 'notes_due' | 'contact_due'
export function assessBookingRetention(row: Row, now: number): RetentionDecision {
  const booking = obj(row.booking), payment = obj(row.payment)
  const states = [row.bookingStatus, row.booking_status, row.status, booking.status].map(status).filter(Boolean)
  if (!states.length || states.some(s => !['completed', 'cancelled', 'canceled'].includes(s))) return 'protected'
  if (states.includes('completed') && states.some(s => s !== 'completed')) return 'protected'
  // Require affirmative evidence of a settled balance; ambiguous/missing financial data is protected.
  const payments = [row.paymentStatus, row.payment_status, payment.status].map(status).filter(Boolean)
  if (!payments.length || payments.some(s => !['paid', 'settled', 'refunded', 'not_required', 'waived'].includes(s))) return 'protected'
  const balances = [row.amountOutstanding, row.amount_outstanding, payment.amountOutstanding].filter(v => v != null)
  if (!balances.length || balances.some(v => !((typeof v === 'number' || typeof v === 'string' && v.trim() !== '') && Number.isFinite(Number(v)) && Number(v) === 0))) return 'protected'
  // A flag or request requires manual review, including unfamiliar legacy shapes.
  if ([row.legalHold, row.retentionHold, row.privacyHold, row.dispute, row.disputeStatus,
    row.refundPending, row.chargeback, row.chargebackStatus, row.customerPortalRequest,
    booking.legalHold, payment.dispute, payment.disputeStatus, payment.chargeback,
    payment.refundPending].some(v => v !== undefined && v !== null && v !== false && v !== '')) return 'protected'
  const closed = states.includes('completed') ? [row.completedAt, booking.completedAt] : [row.cancelledAt, row.canceledAt, booking.cancelledAt, booking.canceledAt]
  const timestamps = closed.filter(v => v != null).map(milliseconds)
  if (!timestamps.length || timestamps.some(t => !Number.isFinite(t) || t > now)) return 'protected'
  // Most recent known closure/update is deliberately conservative for reopened or edited bookings.
  const updated = [row.updatedAt, booking.updatedAt].filter(v => v != null).map(milliseconds)
  if (updated.some(t => !Number.isFinite(t) || t > now)) return 'protected'
  const age = now - Math.max(...timestamps, ...updated)
  if (age >= CONTACT_RETENTION_DAYS * DAY) return 'contact_due'
  if (age >= NOTE_RETENTION_DAYS * DAY) return 'notes_due'
  return 'not_due'
}
export function isServiceBooking(row: Row): boolean {
  return ['service_booking','booking'].includes(status(row.recordType)) || status(row.itemType) === 'service' || Boolean(row.bookingDate || obj(row.booking).preferredDate)
}
