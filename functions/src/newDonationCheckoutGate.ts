import { createHash, timingSafeEqual } from 'node:crypto'
import { donationPayoutCode, findDonationSiteBinding, verifyDonationPayout } from './donationReadiness'

type Data = Record<string, unknown>
type Dependencies = {
  loadStore: (storeId: string) => Promise<{ store: Data; settings: Data; dedicated: Data } | null>
  lookupPayout: (code: string) => Promise<{ status?: boolean; data?: unknown }>
}

function getRollout(config: string, storeId: string): Data | null {
  try {
    const parsed: unknown = JSON.parse(config)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
      || !Object.prototype.hasOwnProperty.call(parsed, storeId)) return null
    const entry = (parsed as Data)[storeId]
    return entry && typeof entry === 'object' && !Array.isArray(entry) ? entry as Data : null
  } catch { return null }
}

function routingMatchesApproval(data: Data, code: string, approvedSplit: number) {
  const raw = data.paymentRouting
  const routing = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Data : {}
  const blocked = (item: Data) => item.active === false || item.suspended === true
    || ['inactive', 'disabled', 'blocked', 'suspended', 'restricted', 'sync_failed']
      .includes(String(item.status ?? '').trim().toLowerCase())
  const matches = (value: unknown, expected: string | number) =>
    value == null || value === '' || value === expected
  return !blocked(data) && !blocked(routing)
    && [data.paystackSubaccountCode, data.paystack_subaccount_code,
      routing.paystackSubaccountCode, routing.subaccountCode].every(value => matches(value, code))
    && [routing.settlementMode, routing.settlement_mode].every(value => matches(value, 'subaccount'))
    && [routing.percentageCharge, routing.percentage_charge].every(value => matches(value, approvedSplit))
}

/**
 * Preflight for a future server-to-server donation checkout only.
 * No payment initialization, writes, or donor data. Even a matching payout
 * is blocked until the generalized signed-webhook recorder is shipped.
 */
export async function checkNewDonationCheckout(
  bindings: string,
  rolloutConfig: string,
  input: { storeId?: unknown; origin?: unknown; integrationKey?: unknown },
  deps: Dependencies,
) {
  const { storeId, origin, integrationKey } = input
  if (typeof storeId !== 'string' || !/^[A-Za-z0-9_-]{1,180}$/.test(storeId)
    || typeof integrationKey !== 'string' || integrationKey.length < 32 || integrationKey.length > 256) {
    return { allowed: false as const, reason: 'unauthorized' as const }
  }
  const site = findDonationSiteBinding(bindings, storeId)
  const rollout = getRollout(rolloutConfig, storeId)
  const digest = rollout?.integrationKeySha256
  const split = rollout?.approvedCommissionPercent
  if (rollout?.enabled !== true || !site || origin !== site.origin
    || typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)
    || !timingSafeEqual(Buffer.from(digest, 'hex'), createHash('sha256').update(integrationKey).digest())
    || typeof split !== 'number' || !Number.isFinite(split) || split < 0 || split > 100) {
    return { allowed: false as const, reason: 'unauthorized' as const }
  }

  try {
    const local = await deps.loadStore(storeId)
    const code = local ? donationPayoutCode(storeId, local.store, local.dedicated) : null
    if (!local || !code || !routingMatchesApproval(local.store, code, split)
      || !routingMatchesApproval(local.settings, code, split)) return { allowed: false as const, reason: 'payout-not-linked' as const }

    const lookup = await deps.lookupPayout(code)
    const live = lookup?.status === true ? verifyDonationPayout(storeId, code, lookup.data) : null
    if (!live || live.commissionPercent !== split) {
      return { allowed: false as const, reason: 'payout-not-verified' as const }
    }

    return { allowed: false as const, reason: 'payment-tracking-not-ready' as const }
  } catch {
    return { allowed: false as const, reason: 'readiness-unavailable' as const }
  }
}
