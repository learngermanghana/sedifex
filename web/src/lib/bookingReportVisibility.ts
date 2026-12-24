// An online checkout attempt is not yet a reportable booking. Booking and
// order writers set the verification marker only after Paystack verifies it.
export function isReportableBookingFinancialRecord(data: Record<string, unknown>) {
  return data.requireVerifiedOnlinePayment !== true || Boolean(data.verifiedOnlinePaymentAt)
}
