type Row = Record<string, unknown>

export function onlineBookingPolicy(settings: Row) {
  const publicBooking = settings.publicBooking as Row | undefined
  const paidOnlineBookingsOnly = publicBooking?.paidOnlineBookingsOnly === true
  return {
    paidOnlineBookingsOnly,
    scope: 'new_paid_direct_service_bookings_on_sedifex_book_and_connected_websites',
    paymentMustBeVerifiedBy: 'Paystack',
    paymentConfirmsAppointment: false,
    appliesToManualFreeQuoteOrFixedEventBookings: false,
    existingBookingsChanged: false,
    settingsPath: 'Bookings → Settings',
  } as const
}
