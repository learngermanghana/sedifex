import { describe, expect, it } from 'vitest'
import { isReportableBookingFinancialRecord } from './bookingReportVisibility'

describe('paid-only booking report visibility', () => {
  it('keeps legacy unpaid and manual bookings in reports', () => {
    expect(isReportableBookingFinancialRecord({ paymentStatus: 'pending' })).toBe(true)
  })

  it('keeps pending, failed, and claimed paid checkout attempts out of reports', () => {
    for (const paymentStatus of ['pending', 'failed', 'paid']) {
      expect(isReportableBookingFinancialRecord({ requireVerifiedOnlinePayment: true, paymentStatus })).toBe(false)
    }
  })

  it('includes a verified paid booking or settlement order', () => {
    expect(isReportableBookingFinancialRecord({ requireVerifiedOnlinePayment: true, verifiedOnlinePaymentAt: new Date() })).toBe(true)
  })
})
