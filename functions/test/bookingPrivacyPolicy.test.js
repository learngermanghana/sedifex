const assert = require('node:assert/strict')
const { assessBookingRetention, isServiceBooking } = require('../lib/bookingPrivacyPolicy')
const now = Date.parse('2026-12-11T12:00:00Z')
const daysAgo = days => new Date(now - days * 86400000).toISOString()
const base = { bookingStatus: 'completed', paymentStatus: 'paid', amountOutstanding: 0, completedAt: daysAgo(400) }
assert.equal(assessBookingRetention(base, now), 'contact_due')
assert.equal(assessBookingRetention({ ...base, completedAt: daysAgo(365) }, now), 'contact_due')
assert.equal(assessBookingRetention({ ...base, completedAt: daysAgo(90) }, now), 'notes_due')
assert.equal(assessBookingRetention({ ...base, completedAt: daysAgo(89) }, now), 'not_due')
for (const change of [
  { status: 'confirmed' }, { paymentStatus: 'pending' }, { amountOutstanding: 1 },
  { amountOutstanding: undefined }, { amountOutstanding: false }, { paymentStatus: undefined },
  { legalHold: true }, { disputeStatus: 'open' }, { customerPortalRequest: {} },
  { payment: { status: 'partial' } }, { completedAt: undefined }, { completedAt: 'bad' },
  { completedAt: daysAgo(-1) }, { bookingStatus: 'cancelled' },
]) assert.equal(assessBookingRetention({ ...base, ...change }, now), 'protected', JSON.stringify(change))
assert.equal(assessBookingRetention({ ...base, updatedAt: daysAgo(2) }, now), 'not_due')
assert.equal(assessBookingRetention({ ...base, bookingStatus: 'cancelled', cancelledAt: daysAgo(100) }, now), 'notes_due')
assert.equal(isServiceBooking({ recordType: 'service_booking' }), true)
assert.equal(isServiceBooking({ itemType: 'product' }), false)
console.log('booking privacy retention policy passed')
