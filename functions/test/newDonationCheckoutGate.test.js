const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { checkNewDonationCheckout } = require('../lib/newDonationCheckoutGate')

const storeId = 'foundation-fixture'
const origin = 'https://foundation.example'
const integrationKey = 'high-entropy-key-placeholder-used-only-in-fixtures'
const code = 'ACCT_fixture'
const binding = { enabled: true, siteOrigin: origin, returnUrl: origin + '/donations/return' }
const optIn = { enabled: true, approvedCommissionPercent: 0,
  integrationKeySha256: createHash('sha256').update(integrationKey).digest('hex') }
const local = { settings: {}, store: { paymentRouting: { provider: 'paystack', settlementMode: 'subaccount',
  status: 'active', paystackSubaccountCode: code } }, dedicated: { storeId, provider: 'paystack',
    status: 'active', active: true, currency: 'GHS', subaccountCode: code } }
const live = { subaccount_code: code, domain: 'live', currency: 'GHS', active: true, is_verified: true,
  percentage_charge: 0, metadata: { storeId, platform: 'sedifex' } }

function setup(options = {}) {
  const calls = []
  const check = (input = {}) => checkNewDonationCheckout(
    JSON.stringify({ [storeId]: options.binding || binding }),
    JSON.stringify({ [storeId]: options.rollout || optIn }),
    { storeId, origin, integrationKey, ...input },
    {
      async loadStore(id) { calls.push(['store', id]); return options.local ?? local },
      async lookupPayout(providerCode) {
        calls.push(['provider', providerCode])
        if (options.offline) throw new Error('provider offline')
        return { status: true, data: { ...live, ...options.live } }
      },
    },
  )
  return { check, calls }
}

test('rejects absent opt-in, cross-store, foreign origin or wrong key before any lookup', async () => {
  for (const [opts, input] of [
    [{ rollout: {} }, {}], [{}, { storeId: 'another-store' }], [{}, { origin: 'https://other.example' }],
    [{}, { integrationKey: integrationKey + '-no' }],
    [{binding: { ...binding, returnUrl: 'https://other.example/return' } }, {}],
  ]) {
    const { check, calls } = setup(opts)
    assert.deepEqual(await check(input), { allowed: false, reason: 'unauthorized' })
    assert.deepEqual(calls, [])
  }
})

test('rejects platform collection before any provider lookup', async () => {
  const { check, calls } = setup({ local: { ...local,
    store: { paymentRouting: { ...local.store.paymentRouting, settlementMode: 'platform_collection' } } } })
  assert.deepEqual(await check(), { allowed: false, reason: 'payout-not-linked' })
  assert.deepEqual(calls, [['store', storeId]])
})

test('rejects mismatched provider ownership, verification, test account, and commission', async () => {
  for (const override of [{ metadata: { storeId: 'another' } }, { is_verified: false },
    { domain: 'test' }, { percentage_charge: 1 }]) {
    const { check } = setup({ live: override })
    assert.deepEqual(await check(), { allowed: false, reason: 'payout-not-verified' })
  }
})

test('fails closed on provider outage', async () => {
  assert.deepEqual(await setup({ offline: true }).check(), { allowed: false, reason: 'readiness-unavailable' })
})

test('matching verified payout still cannot open checkout while tracking is not shipped', async () => {
  const { check, calls } = setup()
  assert.deepEqual(await check(), { allowed: false, reason: 'payment-tracking-not-ready' })
  assert.deepEqual(calls, [['store', storeId], ['provider', code]])
})

test('rejects suspended or conflicting settings before calling Paystack', async () => {
  for (const paymentRouting of [{status: ' SUSPENDED '}, {subaccountCode: 'ACCT_other'},
    { settlement_mode: 'platform_collection' }, { percentage_charge: 1 }]) {
    const { check, calls } = setup({ local: { ...local, settings: { paymentRouting } } })
    assert.deepEqual(await check(), { allowed: false, reason: 'payout-not-linked' })
    assert.deepEqual(calls, [['store', storeId]])
  }
})
