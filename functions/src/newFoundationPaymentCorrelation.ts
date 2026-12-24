type Data = Record<string, unknown>
const object = (value: unknown): Data =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Data : {}

export const newFoundationReference = /^SDFD-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

/**
 * Correlation only, not a webhook entry point. Call only after signature
 * verification of the raw body and inside the transaction that records the
 * resulting payment. The intent must come from a server-only store.
 */
export function correlateNewFoundationPayment(
  event: unknown,
  providerData: unknown,
  protectedIntent: unknown,
  // Normalized from a separate authenticated provider transaction lookup;
  // never from the webhook metadata or from an initialization response.
  providerVerifiedTransaction: unknown,
) {
  const data = object(providerData)
  const intent = object(protectedIntent)
  const metadata = object(data.metadata)
  const verified = object(providerVerifiedTransaction)
  const expected = object(intent.approvedPayout)
  const customer = object(intent.customer)
  const base = intent.baseAmountMinor
  const total = intent.amountMinor
  const day = typeof data.paid_at === 'string' ? Date.parse(data.paid_at) : NaN
  if (event !== 'charge.success' || data.status !== 'success' || data.domain !== 'live'
    || typeof data.reference !== 'string' || !newFoundationReference.test(data.reference)
    || intent.kind !== 'sedifex-foundation-donation-v2'
    || intent.reference !== data.reference || data.currency !== 'GHS' || intent.currency !== 'GHS'
    || typeof intent.storeId !== 'string' || !/^[A-Za-z0-9_-]{1,180}$/.test(intent.storeId)
    || typeof expected.subaccountCode !== 'string' || !/^ACCT_[A-Za-z0-9_]+$/.test(expected.subaccountCode)
    || typeof expected.commissionPercent !== 'number' || !Number.isFinite(expected.commissionPercent)
    || expected.commissionPercent < 0 || expected.commissionPercent > 100
    || verified.reference !== data.reference || verified.domain !== 'live' || verified.status !== 'success'
    || verified.currency !== 'GHS' || verified.amountMinor !== data.amount
    || verified.subaccountCode !== expected.subaccountCode
    || verified.commissionPercent !== expected.commissionPercent
    || metadata.storeId !== intent.storeId || metadata.kind !== intent.kind
    || typeof base !== 'number' || !Number.isSafeInteger(base) || base <= 0
    || typeof total !== 'number' || !Number.isSafeInteger(total) || total < base || data.amount !== total
    || typeof customer.name !== 'string' || !customer.name.trim()
    || typeof customer.email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customer.email)
    || !Number.isFinite(day)) return { outcome: 'reject' as const }

  if (intent.paymentStatus === 'paid') return { outcome: 'already-recorded' as const }
  if (intent.paymentStatus !== 'pending') return { outcome: 'reject' as const }
  return {
    outcome: 'capture' as const, reference: data.reference, storeId: intent.storeId,
    baseAmountMinor: base, chargedAmountMinor: total, currency: 'GHS' as const,
    donor: { name: customer.name, email: customer.email }, paidAt: new Date(day).toISOString(),
  }
}
