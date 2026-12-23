// Run after npm run build. Uses local fixtures only.
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const { MockFirestore } = require('./helpers/mockFirestore')
const db = new MockFirestore({
  'stores/tAipWCKjLBgMJR5ofEIXEe6F8iw2': { integrationApiKey: 'fixture', paymentRouting: {
    subaccountCode: 'ACCT_test', status: 'active', settlementMode: 'subaccount',
  } },

})
const docPrototype = Object.getPrototypeOf(db.collection('test').doc('doc'))
docPrototype.create = async function(value) {
  assert.equal(db.getRaw(this.path), undefined)
  await this.set(value)
}
function stub(path, exports) {
  const id = require.resolve(path)
  require.cache[id] = { id, filename: id, loaded: true, exports }
}
stub('../lib/firestore', { defaultDb: db, admin: { firestore: { FieldValue: { serverTimestamp: () => 'now' } } } })
stub('../lib/currencyRates', { getUsdGhsRates: async () => { throw Error('unexpected conversion') } })
process.env.PAYSTACK_SECRET_KEY = 'test-key'
delete process.env.PAYSTACK_WEBHOOK_SIGNING_SECRET
delete process.env.SEDIFEX_INTEGRATION_API_KEY
const sent = []
global.fetch = async (url, options) => {
  assert.equal(url, 'https://api.paystack.co/transaction/initialize')
  const body = JSON.parse(options.body)
  sent.push(body)
  return Response.json({ status: true, data: { authorization_url: 'https://checkout.paystack.com/test', reference: body.reference } })
}
const { v1FoundationDonation } = require('../lib/foundationCheckout')
const { paystackWebhook } = require('../lib/paystack')
async function invoke(handler, body, key = 'fixture', signingKey = 'test-key') {
  const rawBody = Buffer.from(JSON.stringify(body))
  const signature = crypto.createHmac('sha512', signingKey).update(rawBody).digest('hex')
  const req = { method: 'POST', body, rawBody, query: {}, headers: {}, get(header) {
    return ({ 'x-api-key': key, 'x-paystack-signature': signature })[header] || ''
  }}
  const res = {
    status(code) { this.code = code; return this },
    json(data) { this.body = data }, send(data) { this.body = data },
  }
  await handler(req, res)
  return res
}
async function run() {
  const input = {
    storeId: 'tAipWCKjLBgMJR5ofEIXEe6F8iw2', amount: 50, currency: 'GHS',
    customer: { name: 'Test', email: 'test@example.invalid' },
    subaccount: 'ACCT_wrong', returnUrl: 'https://example.invalid',
  }
  assert.equal((await invoke(v1FoundationDonation, input, '')).code, 403)
  assert.equal((await invoke(v1FoundationDonation, { ...input, storeId: 'other' })).code, 403)
  const storePath = 'stores/' + input.storeId
  const store = db.getRaw(storePath)
  db.setRaw(storePath, { integrationApiKey: 'fixture' })
  assert.equal((await invoke(v1FoundationDonation, input)).code, 409)
  db.setRaw(storePath, store)
  assert.equal((await invoke(v1FoundationDonation, { ...input, amount: 0 })).code, 400)
  assert.equal(sent.length, 0)
  const checkout = await invoke(v1FoundationDonation, input)
  assert.equal(checkout.code, 200)
  assert.equal(checkout.body.checkoutUrl, 'https://checkout.paystack.com/test')
  const charge = sent[0]
  const ref = charge.reference
  assert.equal(ref, checkout.body.reference)
  assert.equal(charge.callback_url, 'https://www.kwakulotteryy.com/foundation/return')
  assert.equal(charge.subaccount, 'ACCT_test')
  assert.equal(charge.currency, 'GHS')
  assert.equal(charge.amount, 5100)
  assert.equal(charge.metadata.recordType, 'donation')
  const gift = () => db.getRaw('fund_transactions/' + ref)
  const notify = (charge, event = 'charge.success', key) => invoke(paystackWebhook,
    { event, data: { ...charge, status: event === 'charge.success' ? 'success' : 'failed' } }, 'fixture', key)
  assert.equal((await notify(charge, 'charge.success', 'wrong')).code, 401)
  for (const wrong of [{ amount: 1 }, { currency: 'USD' }, { metadata: { ...charge.metadata, storeId: 'other' } }]) {
    assert.equal((await notify({ ...charge, ...wrong })).code, 500)
  }
  assert.equal((await notify(charge, 'charge.failed')).code, 200)
  assert.equal(gift(), undefined)
  assert.equal((await notify(charge)).code, 200)
  assert.equal(gift().amount, 50)
  assert.equal(gift().status, 'captured')
  assert.equal(gift().storeId, input.storeId)
  assert.equal(db.getRaw('funds/' + gift().fundId).storeId, input.storeId)
  const donor = () => db.getRaw('donor_profiles/' + gift().donorId)
  assert.equal(donor().email, input.customer.email)
  await notify(charge)
  await notify(charge, 'charge.failed')
  assert.equal(db.getRaw('checkoutIntents/' + ref).paymentStatus, 'paid')
  assert.equal(donor().lifetimeGiving, 50)
  await invoke(v1FoundationDonation, { ...input, amount: 25.35 })
  assert.equal((await notify(sent[1])).code, 200)
  assert.equal(donor().lifetimeGiving, 75.35)
  assert.equal(donor().lastGiftAmount, 25.35)
  console.log('Foundation checkout, merchant routing, payment validation and donor totals passed')
}
run().catch(error => { console.error(error); process.exitCode = 1 })
