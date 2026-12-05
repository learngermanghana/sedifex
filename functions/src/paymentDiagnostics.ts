// Log only explicitly selected diagnostic fields. Never log provider payloads,
// request bodies, raw exception objects, keys, customer details or checkout URLs.
export type PaymentStage = 'paystack-initialize' | 'paystack-verify' | 'paystack-subaccount' | 'checkout-processing'

const knownInternal = new Set([
  'merchant-payment-routing-unavailable', 'booking-balance-unavailable', 'booking-price-changed',
  'booking-checkout-requires-review', 'booking-checkout-verification-required',
  'checkout-create-failed', 'checkout-url-missing', 'checkout-reference-missing',
  'invalid-provider-checkout-url',
])
const knownCodes = new Set([
  'invalid_key', 'invalid_api_key', 'unauthorized', 'forbidden', 'validation_error',
  'invalid_subaccount', 'subaccount_not_found', 'duplicate_reference', 'invalid_reference',
  'transaction_not_found', 'invalid_amount', 'rate_limit_exceeded', 'server_error',
  'ip_not_whitelisted', 'request_hashing_required', 'integration_disabled',
])
export function providerDiagnostic(status: number, message: unknown, code?: unknown) {
  const value = typeof message === 'string' ? message.toLowerCase() : ''
  const providerCode = typeof code === 'string' && knownCodes.has(code.toLowerCase()) ? code.toLowerCase() : null
  const text = value + ' ' + (providerCode || '')
  const category =
    /whitelist|allowlist|ip address|ip_not_whitelisted/.test(text) ? 'provider-ip-restriction' :
    /request hash|request_hashing|signature|checksum/.test(text) ? 'provider-request-hashing' :
    /invalid.{0,20}(api |secret |public )?key|invalid_(api_)?key|expired.{0,15}key|invalid authorization/.test(text) ? 'provider-invalid-key' :
    /restrict|disable|suspend|not active|not activated|compliance|not allowed|not enabled|blacklist/.test(text) ? 'provider-account-or-channel-restriction' :
    /subaccount|sub.account|split|settlement/.test(text) ? 'provider-subaccount-rejection' :
    /duplicate|reference.{0,30}(exist|used)|duplicate_reference/.test(text) ? 'provider-duplicate-reference' :
    /amount|currency|transaction charge/.test(text) ? 'provider-amount-or-currency-rejection' :
    status === 401 ? 'provider-unauthorized' :
    status === 403 ? 'provider-forbidden' :
    status === 429 ? 'provider-rate-limited' :
    status >= 500 ? 'provider-server-error' :
    status === 404 ? 'provider-not-found' :
    'provider-request-rejected'
  return { httpStatus: status, providerCode, errorCode: category }
}

export class PaymentDiagnosticError extends Error {
  constructor(readonly stage: PaymentStage, readonly diagnostic: {
    errorCode: string; httpStatus?: number; providerCode?: string | null; keyConfigured?: boolean
  }) {
    super(diagnostic.errorCode)
    this.name = 'PaymentDiagnosticError'
  }
}

export function transportDiagnostic(stage: PaymentStage, error: unknown) {
  const name = error instanceof Error ? error.name : ''
  return new PaymentDiagnosticError(stage, {
    errorCode: ['TimeoutError', 'AbortError'].includes(name) ? 'provider-request-timeout' : 'provider-network-failure',
    keyConfigured: true,
  })
}

export function paymentErrorFields(error: unknown) {
  if (error instanceof PaymentDiagnosticError) return { paymentStage: error.stage, ...error.diagnostic }
  const message = error instanceof Error ? error.message : ''
  const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined
  const firestoreCodes = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]
  return {
    paymentStage: 'checkout-processing',
    errorCode: knownInternal.has(message) ? message : 'unexpected-checkout-error',
    ...(typeof code === 'number' && firestoreCodes.includes(code) ? { firestoreCode: code } : {}),
  }
}
