const { test } = require('node:test')
const assert = require('node:assert/strict')
const { correlateNewFoundationPayment } = require('../lib/newFoundationPaymentCorrelation')

const reference = 'SDFD-1a012345-1234-4123-8123-123456789abc'
const kind = 'sedifex-foundation-donation-v2'
const intent = { reference, storeId: 'fixture', kind, currency: 'GHS', amountMinor: 10100, baseAmountMinor: 10000,
  approvedPayout: { subaccountCode: 'ACCT_fixture', commissionPercent: 0 }, paymentStatus: 'pending', customer: { name: 'Fixture Donor', email: 'donor@example.org' } }
const provider = { reference, status: 'success', domain: 'live', amount: 10100, currency: 'GHS',
  paid_at: '2026-01-01T08:15:00Z', metadata: { storeId: 'fixture', kind }, customer: { email: 'other@example.org' } }

const verification = { reference, domain: 'live', status: 'success', currency: 'GHS', amountMinor: 10100,
  subaccountCode: 'ACCT_fixture', commissionPercent: 0 }
const check = (event, payload, saved, verified = verification) =>
  correlateNewFoundationPayment(event, payload, saved, verified)

test('correlates only matching live success using the protected intent donor and totals', () => {
  assert.deepEqual(check('charge.success', provider, intent), {
    outcome: 'capture', reference, storeId: 'fixture', baseAmountMinor: 10000, chargedAmountMinor: 10100,
    currency: 'GHS', donor: intent.customer, paidAt: '2026-01-01T08:15:00.000Z',
  })
})

test('rejects mismatched namespace, tenant, discriminator, amount, currency, test mode, and date', () => {
  for (const change of [{ reference: 'KWF-' + reference.slice(5) }, { metadata: { storeId: 'other', kind } },
    { metadata: { storeId: 'fixture', kind: 'booking' } }, { amount: 10000 }, { currency: 'USD' },
    { domain: 'test' }, { paid_at: null }]) {
    assert.deepEqual(check('charge.success', { ...provider, ...change }, intent), { outcome: 'reject' })
  }
  assert.deepEqual(check('charge.success', provider, { ...intent, kind: 'booking' }), { outcome: 'reject' })
})

test('does not capture failure, unknown intent, nonpending status, or replay', () => {
  assert.deepEqual(check('charge.failed', provider, intent), { outcome: 'reject' })
  assert.deepEqual(check('charge.success', provider, null), { outcome: 'reject' })
  assert.deepEqual(check('charge.success', provider, { ...intent, paymentStatus: 'failed' }), { outcome: 'reject' })
  assert.deepEqual(check('charge.success', provider, { ...intent, paymentStatus: 'paid' }), { outcome: 'already-recorded' })
})

test('requires independent transaction verification for the exact approved destination and split', () => {
  for (const evidence of [null, { ...verification, subaccountCode: 'ACCT_other' },
    { ...verification, commissionPercent: 3 }, { ...verification, amountMinor: 10000 }]) {
    assert.deepEqual(check('charge.success', provider, intent, evidence), { outcome: 'reject' })
  }
})
