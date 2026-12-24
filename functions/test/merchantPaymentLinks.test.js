const assert = require('node:assert/strict');
const docs = new Map();
let lastCheckout;
let checkoutCount = 0;
let role = 'owner';
const doc = (path) => ({ path, collection: name => col(path + '/' + name), get: async () => snap(path), delete: async () => docs.delete(path) });
const col = (path) => ({ doc: id => doc(path + '/' + id) });
const snap = (path) => ({ exists: docs.has(path), data: () => docs.get(path) });
const db = {
  collection: col,
  runTransaction: async (fn) => fn({
    get: (ref) => ref.get(),
    create: (ref, data) => { assert(!docs.has(ref.path), 'record created twice'); docs.set(ref.path, data); },
    set: (ref, data) => docs.set(ref.path, data),
    update: (ref, data) => docs.set(ref.path, { ...docs.get(ref.path), ...data }),
  }),
};
function stub(path, exports) { require.cache[require.resolve(path)] = { exports }; }
stub('../lib/firestore', { defaultDb: db, admin: { firestore: { FieldValue: { serverTimestamp: () => null } } } });
stub('../lib/staffQuickPay', { requireQuickPayMember: async (storeId, context) => {
  assert.equal(storeId, 'store-1');
  assert.equal(context.auth.uid, 'demo-owner');
  return { storeId, role, uid: context.auth.uid };
} });
stub('../lib/integrationQuickPayCheckoutCreate', {
  itemIsCheckoutAvailable: (item) => item.isPublished !== false,
  getCatalogPriceMajor: (item) => item.price,
  createMerchantCheckout: async (body, sandbox, donation, type) => {
    assert.equal(sandbox, false);
    assert.equal(donation, false);
    assert.equal(body.bookingId, undefined);
    checkoutCount++;
    lastCheckout = { body, type };
    const url = 'https://checkout.paystack.com/test-only';
    docs.set('checkoutIntents/' + body.reference, { merchantPaymentLink: true, storeId: body.storeId, reference: body.reference,
      sourceChannel: 'quick_pay', payment_status: 'pending', amountMinor: Math.round(body.amount * 100), baseAmountMinor: Math.round(body.amount * 100),
      checkoutUrl: url, currency: 'GHS', recordType: type === 'donation' ? 'donation' : 'service_purchase', itemName: body.itemName });
    return { status: 200, body: { checkoutUrl: url, pricingSnapshot: { customerTotalMinor: Math.round(body.amount * 100) } } };
  },
});
const { createMerchantPaymentLink, normalizePaymentService, sanitizePaystackLink } = require('../lib/merchantPaymentLinks');
const { recordMerchantPaymentLink } = require('../lib/merchantPaymentLinkSettlement');
(async () => {
  const request = { storeId: 'store-1', requestId: 'd8559480-34ad-47a5-94fd-04665125ec59', mode: 'donation', description: 'Community fund', amountMinor: 17500 };
  const context = { auth: { uid: 'demo-owner' } };
  const create = (data = request) => createMerchantPaymentLink.run(data, context);
  assert.equal(normalizePaymentService('service', { itemType: 'service', name: 'Consultation', price: 250 }).amountMinor, 25000);
  assert.equal(normalizePaymentService('product', { itemType: 'product', name: 'Thing', price: 250 }), null);
  assert.equal(sanitizePaystackLink('https://checkout.paystack.com.evil.test/123'), '');
  process.env.SEDIFEX_MERCHANT_PAYMENT_LINKS_ENABLED = 'false';
  await assert.rejects(create(), /not enabled/);
  process.env.SEDIFEX_MERCHANT_PAYMENT_LINKS_ENABLED = 'true';
  role = 'staff';
  await assert.rejects(create(), /Only the owner/);
  role = 'owner';
  const first = await create();
  assert.equal(lastCheckout.type, 'donation');
  assert.equal(checkoutCount, 1);
  const reused = await create();
  assert.equal(reused.url, first.url);
  assert.equal(reused.reference, first.reference);
  assert.equal(checkoutCount, 1);
  const event = { reference: first.reference, metadata: { storeId: 'store-1' }, currency: 'GHS', status: 'success', amount: 17500 };
  await assert.rejects(recordMerchantPaymentLink('charge.success', { ...event, amount: 17499 }), /does not match/);
  assert.equal(docs.has('fund_transactions/' + first.reference), false);
  await recordMerchantPaymentLink('charge.success', event);
  await recordMerchantPaymentLink('charge.success', event);
  assert.equal(docs.get('fund_transactions/' + first.reference).amount, 175);
  assert.equal(docs.get('integrationOrders/' + first.reference).paymentStatus, 'paid');
  await assert.rejects(create(), /already in progress or no longer available/);
  docs.set('products/demo', { storeId: 'store-1', itemType: 'service', name: 'Consultation', price: 250 });
  const service = { ...request, mode: 'service', serviceId: 'demo', currency: 'GHS', requestId: 'd8559480-34ad-47a5-94fd-04665125ec60' };
  await assert.rejects(create(service), /service or price has changed/);
  await create({ ...service, amountMinor: 25000 });
  assert.deepEqual(lastCheckout.type, { amount: 250, currency: 'GHS' });
  console.log('Merchant payment link tests passed: rollout, permissions, retry, authoritative price, donation verification and replay');
})().catch(err => { console.error(err); process.exitCode = 1; });
