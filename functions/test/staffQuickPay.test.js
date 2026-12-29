const assert = require('node:assert/strict')
const { MockFirestore, MockTimestamp } = require('./helpers/mockFirestore')

const db = new MockFirestore({
  'stores/store-a': {},
  'stores/store-b': {},
  'teamMembers/owner-a': { uid: 'owner-a', storeId: 'store-a', role: 'owner' },
  'teamMembers/staff-a': { uid: 'staff-a', storeId: 'store-a', role: 'staff' },
  'teamMembers/staff-b': { uid: 'staff-b', storeId: 'store-b', role: 'staff' },
  'stores/store-a/cashOrders/pay-a': { storeId: 'store-a', sourceChannel: 'quick_pay_cash', amount: 80, cashCheckout: true },
  'stores/store-b/cashOrders/pay-b': { storeId: 'store-b', sourceChannel: 'quick_pay_cash', amount: 60 },
  'sales/pos-a': { storeId: 'store-a', committedBy: 'staff-a', total: 40 },
  'sales/pos-b': { storeId: 'store-a', committedBy: 'owner-a', total: 40 },
})
function snapshot(ref) {
  const value = db.getRaw(ref.path)
  return { id: ref.path.split('/').pop(), exists: value !== undefined, data: () => value, get: key => value?.[key] }
}
const collection = db.collection.bind(db)
function adapt(ref) {
  const nested = ref.collection.bind(ref)
  ref.collection = name => wrap(nested(name))
  ref.get = async () => snapshot(ref)
  ref.create = async value => {
    if (db.getRaw(ref.path)) throw Error('already exists')
    db.setRaw(ref.path, value)
  }
  return ref
}
function wrap(ref) {
  const doc = ref.doc.bind(ref)
  ref.doc = key => adapt(doc(key))
  return ref
}
db.collection = name => wrap(collection(name))
db.getAll = async (...refs) => refs.map(snapshot)
db.runTransaction = handler => handler({ getAll: db.getAll, create: (ref, value) => db.setRaw(ref.path, value) })

const moduleId = require.resolve('../lib/firestore')
require.cache[moduleId] = { id: moduleId, filename: moduleId, loaded: true, exports: {
  defaultDb: db,
  admin: { firestore: {
    Timestamp: { fromMillis: ms => new MockTimestamp(ms) },
    FieldValue: { serverTimestamp: () => null },
  } },
} }
const { startStaffQuickPay, resolveQuickPayStaff, assignStaffQuickPay, listMySales } = require('../lib/staffQuickPay')
const signedIn = uid => ({ auth: { uid } })

async function run() {
  const { url } = await startStaffQuickPay.run({ storeId: 'store-a' }, signedIn('staff-a'))
  const token = new URLSearchParams(new URL(url).hash.slice(1)).get('staff')
  assert.equal(await resolveQuickPayStaff(token, 'store-a'), 'staff-a')
  assert.equal(await resolveQuickPayStaff(undefined, 'store-a'), null)
  await assert.rejects(resolveQuickPayStaff(token, 'store-b'), { code: 'permission-denied' })
  await assert.rejects(startStaffQuickPay.run({ storeId: 'store-a' }, signedIn('staff-b')), { code: 'permission-denied' })
  const assignment = { storeId: 'store-a', staffUid: 'staff-a', reference: 'pay-a' }
  await assert.rejects(assignStaffQuickPay.run(assignment, signedIn('staff-a')), { code: 'permission-denied' })
  await assert.rejects(assignStaffQuickPay.run({ ...assignment, reference: 'pay-b' }, signedIn('owner-a')), { code: 'not-found' })
  await assignStaffQuickPay.run(assignment, signedIn('owner-a'))

  const find = reference => listMySales.run({ storeId: 'store-a', reference }, signedIn('staff-a'))
  assert.equal((await find('pay-a')).rows[0].status, 'Cash awaiting confirmation')
  db.setRaw('stores/store-a/cashOrders/pay-a', { ...db.getRaw('stores/store-a/cashOrders/pay-a'), cashConfirmed: true })
  assert.equal((await find('pay-a')).rows[0].status, 'Paid')
  assert.equal((await find('pos-a')).rows[0].status, 'Paid')
  assert.equal((await find('pos-b')).rows.length, 0)
  assert.equal((await find('pay-b')).rows.length, 0)

  for (const [amountPaid, status, collected, outstanding] of [
    [40, 'Partial', 40, 60], [0, 'Pending', 0, 100], [100, 'Paid', 100, 0], [120, 'Paid', 100, 0],
  ]) {
    db.setRaw('sales/pos-a', { storeId: 'store-a', committedBy: 'staff-a', total: 100, payment: { amountPaid } })
    const [sale] = (await find('pos-a')).rows
    assert.deepEqual([sale.status, sale.collected, sale.outstanding, sale.paid], [status, collected, outstanding, status === 'Paid'])
  }
  db.setRaw('sales/pos-a', { storeId: 'store-a', committedBy: 'staff-a', total: 100, payment: { amountPaid: 40 }, status: 'voided' })
  const [voided] = (await find('pos-a')).rows
  assert.deepEqual([voided.status, voided.collected, voided.outstanding], ['Voided', 0, 0])

  const online = { storeId: 'store-a', sourceChannel: 'quick_pay_qr', amount: 120, paymentStatus: 'pending' }
  db.setRaw('checkoutIntents/pay-online', online)
  db.setRaw('staffQuickPay/store-a/staffSales/pay-online', { staffUid: 'staff-a', source: 'online' })
  assert.equal((await find('pay-online')).rows[0].status, 'Awaiting payment')
  db.setRaw('stores/store-a/integrationOrders/pay-online', { ...online, paymentStatus: 'paid' })
  assert.equal((await find('pay-online')).rows[0].status, 'Paid')

  db.setRaw('teamMembers/staff-a', { uid: 'staff-a', role: 'staff', storeId: 'store-b' })
  await assert.rejects(resolveQuickPayStaff(token, 'store-a'), { code: 'permission-denied' })
}

run().then(() => console.log('staff Quick Pay and My Sales checks passed')).catch(error => {
  console.error(error)
  process.exitCode = 1
})
