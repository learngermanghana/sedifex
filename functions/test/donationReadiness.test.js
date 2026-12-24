const {test} = require('node:test')
const assert = require('node:assert/strict')
const {findDonationSiteBinding, donationPayoutCode, verifyDonationPayout} = require('../lib/donationReadiness')
const storeId = 'demo-store'
const code = 'ACCT_demo'
const store = {paystackSubaccountCode: code, paymentRouting:{provider:'paystack', settlementMode:'subaccount', status:'active', paystackSubaccountCode:code}}
const local = {storeId, status:'active', active:true, currency:'GHS', provider:'paystack', subaccountCode:code}
const live = {subaccount_code:code, domain:'live', currency:'GHS', active:true, is_verified:true, percentage_charge:0, metadata:{storeId, platform:'sedifex'}}
const binding = {enabled:true,siteOrigin:'https://example.com',returnUrl:'https://example.com/foundation/return'}
test('site registration is exact, explicitly enabled, HTTPS and same-origin', () => {
  const find = (value,id=storeId) => findDonationSiteBinding(JSON.stringify({[storeId]:value}),id)
  assert.deepEqual(find(binding), {origin:binding.siteOrigin,returnUrl:binding.returnUrl})
  assert.equal(find(binding,'another-store'),null)
  for (const item of [{enabled:false},{siteOrigin:'http://example.com'},{siteOrigin:'https://user@example.com'},{returnUrl:'https://other.com/return'},{returnUrl:'https://example.com/return?next=external'},{returnUrl:'https://example.com/'}]) {
    assert.equal(find({...binding,...item}),null)
  }
  assert.equal(findDonationSiteBinding('bad-json',storeId),null)
})
test('linked payout requires matching active records from the same store', () => {
  assert.equal(donationPayoutCode(storeId,store,local),code)
  for (const item of [{storeId:'foreign'},{active:false},{currency:'USD'},{subaccountCode:'ACCT_foreign'}]) {
    assert.equal(donationPayoutCode(storeId,store,{...local,...item}),null)
  }
  assert.equal(donationPayoutCode(storeId,{...store,suspended:true},local),null)
  assert.equal(donationPayoutCode(storeId,{...store,paymentRouting:{...store.paymentRouting,status:'sync_failed'}},local),null)
  assert.equal(donationPayoutCode(storeId,{...store,paystackSubaccountCode:'ACCT_foreign'},local),null)
})
test('provider proof must be live, active, verified and tied to this store', () => {
  assert.deepEqual(verifyDonationPayout(storeId,code,live),{commissionPercent:0})
  assert.deepEqual(verifyDonationPayout(storeId,code,{...live,metadata:JSON.stringify(live.metadata)}),{commissionPercent:0})
  for (const item of [{domain:'test'},{currency:'USD'},{is_verified:false},{active:false},{metadata:null},{metadata:{storeId:'foreign',platform:'sedifex'}},{subaccount_code:'ACCT_foreign'},{percentage_charge:NaN}]) {
    assert.equal(verifyDonationPayout(storeId,code,{...live,...item}),null)
  }
})
