// Server-controlled lifecycle marker, set only on opted-in online service bookings.
type Booking = Record<string, unknown>
export const BOOKING_CHECKOUT_HOLD_MS = 30 * 60_000
export function awaitsOnlineBookingPayment(booking: Booking) {
  return booking.requireVerifiedOnlinePayment === true && !booking.verifiedOnlinePaymentAt
}
export function onlineBookingHoldExpired(booking: Booking, now = Date.now()) {
  return awaitsOnlineBookingPayment(booking)
    && typeof booking.onlineBookingHoldUntilMs === 'number'
    && booking.onlineBookingHoldUntilMs <= now
}
export function paidBookingReleasedTime(booking: Booking) {
  return booking.requireVerifiedOnlinePayment === true && booking.onlineBookingTimeReleased === true
    && booking.releasedBookingDate === booking.bookingDate && booking.releasedBookingTime === booking.bookingTime
    && booking.bookingStatus !== 'confirmed'
}

export function matchesFullOnlineBookingPayment(
  booking: Booking, checkout: Booking | null | undefined, storeId: string, bookingId: string,
  amountMinor: unknown, currency: unknown,
) {
  const savedTotal = Math.round(Number(booking.paymentAmount) * 100)
  return Boolean(checkout && checkout.storeId === storeId && (checkout.bookingId ?? checkout.booking_id) === bookingId
    && Number.isSafeInteger(savedTotal) && savedTotal > 0 && checkout.listedCurrency === booking.currency
    && Math.round(Number(checkout.listedAmount) * 100) === savedTotal
    && typeof amountMinor === 'number' && Number.isSafeInteger(amountMinor) && amountMinor > 0
    && Number(checkout.amountMinor) === amountMinor && checkout.currency === currency)
}
