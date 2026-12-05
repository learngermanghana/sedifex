const assert = require('node:assert/strict')
const { bookingSchedule, hasAttendanceConfirmation, canConfirmAttendance } = require('../lib/bookingReminderCore')

assert.deepEqual(bookingSchedule({ booking_date: ' 2026-12-10 ', booking_time: ' 09:30 ' }), { date: '2026-12-10', time: '09:30' })
assert.deepEqual(bookingSchedule({ booking: { preferredDate: '2026-12-11', preferred_time: '10:00' } }), { date: '2026-12-11', time: '10:00' })
assert.equal(canConfirmAttendance({ bookingStatus: 'rescheduled', date: '2026-12-09' }), true)
assert.equal(canConfirmAttendance({ bookingStatus: 'cancelled', date: '2026-12-09' }), false)
assert.equal(canConfirmAttendance({ bookingStatus: 'confirmed', date: '2026-12-09', customerPortalRequest: { status: 'pending' } }), false)
assert.equal(hasAttendanceConfirmation({
  bookingDate: '2026-12-09', bookingTime: '09:00',
  customerAttendanceConfirmation: { confirmedAt: 1, date: '2026-12-09', time: '10:00' },
}), false)
console.log('booking schedule normalization and attendance checks passed')
