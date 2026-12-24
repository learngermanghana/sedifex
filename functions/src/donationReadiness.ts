type RecordData = Record<string, unknown>
const record = (value: unknown): RecordData =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as RecordData : {}

function parseRecord(value: unknown): RecordData {
  if (typeof value !== 'string') return record(value)
  try { return record(JSON.parse(value)) } catch { return {} }
}

function websiteUrl(value: unknown) {
  if (typeof value !== 'string' || value.length > 500) return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.username === '' && url.password === ''
      && url.search === '' && url.hash === '' && url.port === '' ? url : null
  } catch { return null }
}

// Only the operator's server configuration, never the caller, supplies destinations.
export function findDonationSiteBinding(config: string, storeId: string) {
  const registrations = parseRecord(config)
  if (!Object.prototype.hasOwnProperty.call(registrations, storeId)) return null
  const binding = record(registrations[storeId])
  const site = websiteUrl(binding.siteOrigin)
  const callback = websiteUrl(binding.returnUrl)
  if (binding.enabled !== true || !site || !callback || site.pathname !== '/'
    || site.origin !== callback.origin || callback.pathname === '/') return null
  return { origin: site.origin, returnUrl: callback.href }
}

function isBlocked(value: RecordData) {
  return value.active === false || ['restricted', 'suspended', 'disabled', 'inactive', 'blocked', 'sync_failed']
    .includes(String(value.status ?? '').toLowerCase())
}

export function donationPayoutCode(storeId: string, store: RecordData, dedicated: RecordData) {
  const routing = record(store.paymentRouting)
  const code = routing.paystackSubaccountCode
  return store.suspended !== true && !isBlocked(store) && !isBlocked(routing) && !isBlocked(dedicated)
    && routing.provider === 'paystack' && routing.settlementMode === 'subaccount' && routing.status === 'active'
    && dedicated.provider === 'paystack' && dedicated.storeId === storeId && dedicated.status === 'active'
    && dedicated.active === true && dedicated.currency === 'GHS' && dedicated.subaccountCode === code
    && typeof code === 'string' && /^ACCT_[A-Za-z0-9_]{1,120}$/.test(code)
    && (!store.paystackSubaccountCode || store.paystackSubaccountCode === code)
    ? code : null
}

export function verifyDonationPayout(storeId: string, code: string, providerData: unknown) {
  const live = record(providerData)
  const metadata = parseRecord(live.metadata)
  const percent = live.percentage_charge
  return live.subaccount_code === code && live.domain === 'live' && live.currency === 'GHS'
    && live.active === true && live.is_verified === true && metadata.storeId === storeId
    && metadata.platform === 'sedifex' && typeof percent === 'number'
    && Number.isFinite(percent) && percent >= 0 && percent <= 100
    ? { commissionPercent: percent } : null
}
