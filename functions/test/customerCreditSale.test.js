const assert = require('assert')
const Module = require('module')
const { MockFirestore, MockTimestamp } = require('./helpers/mockFirestore')

let currentDb
const originalLoad = Module._load
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === 'firebase-admin') {
    const apps = []
    const firestore = () => currentDb
    firestore.FieldValue = {
      serverTimestamp: () => ({ __mockServerTimestamp: true }),
    }
    firestore.Timestamp = MockTimestamp

    return {
      initializeApp: () => {
        const app = { name: 'mock-app' }
        apps[0] = app
        return app
      },
      app: () => apps[0] || null,
      apps,
      firestore,
      auth: () => ({
        getUser: async () => null,
        setCustomUserClaims: async () => {},
        getUserByEmail: async () => {
          const err = new Error('not found')
          err.code = 'auth/user-not-found'
          throw err
        },
        updateUser: async () => {},
        createUser: async () => ({ uid: 'new-user' }),
      }),
    }
  }
  if (request === 'firebase-admin/firestore') {
    return {
      getFirestore: () => currentDb,
    }
  }
  if (request === './googleSheets' || request.endsWith('/googleSheets')) {
    return {
      fetchClientRowByEmail: async () => null,
      getDefaultSpreadsheetId: () => 'test-sheet',
    }
  }
  return originalLoad(request, parent, isMain)
}

async function run() {
  currentDb = new MockFirestore({
    'stores/branch-1': { name: 'Test branch' },
    'teamMembers/cashier-1': {uid:'cashier-1',storeId:'branch-1',role:'staff'},
    'teamMembers/owner': {uid:'owner',storeId:'branch-1',role:'owner'},
    'customers/other': {storeId:'other'},
    'products/prod-1': { stockCount: 5 },
    'customers/customer-1': {
      storeId: 'branch-1',
      displayName: 'Alice',
      debt: { outstandingCents: 500, dueDate: '2027-01-10' },
    },
  })

  delete require.cache[require.resolve('../lib/index.js')]
  const { commitSale, voidSale } = require('../lib/index.js')

  const context = {
    auth: {
      uid: 'cashier-1',
      token: { role: 'staff' },
    },
  }

  const payload = {
    branchId: 'branch-1',
    cashierId: 'cashier-1',
    saleId: 'sale-123',
    totals: { total: 100, taxTotal: 10 },
    payment: { method: 'cash', amountPaid: 70 },
    customer: { id: 'customer-1', name: 'Alice' },
    items: [{ productId: 'prod-1', name: 'Widget', qty: 1, price: 100, taxRate: 0.1 }],
  }

  const result = await commitSale.run(payload, context)
  assert.strictEqual(result.ok, true)
  assert.strictEqual(result.saleId, 'sale-123')

  const saleDoc = currentDb.getDoc('sales/sale-123')
  assert.ok(saleDoc)
  assert.strictEqual(saleDoc.branchId, 'branch-1')

  assert.deepEqual(saleDoc.items.map(i => i.productId), ['prod-1'])
  assert.strictEqual(saleDoc.customerDebtAddedCents, 3000)

  const productDoc = currentDb.getDoc('products/prod-1')
  assert.strictEqual(productDoc.stockCount, 4)
  const updatedCustomer = currentDb.getDoc('customers/customer-1')
  assert.strictEqual(updatedCustomer.debt.outstandingCents, 3500)

  assert.strictEqual(updatedCustomer.debt.dueDate, '2027-01-10')
  assert.deepEqual(await commitSale.run(payload, context), result)
  assert.strictEqual(currentDb.getDoc('customers/customer-1').debt.outstandingCents, 3500)
  await assert.rejects(commitSale.run({ ...payload, payment: { amountPaid: 60 } }, context), {code:'already-exists'})
  await assert.rejects(commitSale.run({...payload,saleId:'wrong',customer:{id:'other'}},context),{code:'failed-precondition'})
  assert.ok(!currentDb.getDoc('sales/wrong'))
  await assert.rejects(commitSale.run({...payload,saleId:'unauthorized'}, {auth:{uid:'unrelated',token:{role:'staff'}}}), {code:'permission-denied'})
  assert.equal(currentDb.getDoc('products/prod-1').stockCount,4)
  const ledgerEntries = currentDb.listCollection('ledger')
  assert.strictEqual(ledgerEntries.length, 1)
  assert.strictEqual(ledgerEntries[0].data.refId, 'sale-123')

  // Fully paid services should not change the balance or inventory.
  await commitSale.run({...payload, saleId:'service', payment:{amountPaid:100},
    items:[{type:'service',name:'Service',qty:1,price:100}]}, context)
  assert.equal(currentDb.getDoc('products/prod-1').stockCount,4)
  assert.equal(currentDb.listCollection('ledger').length,1)

  // Walk-in sales with partial payments should not mutate customer debt records.
  const walkInPayload = {
    ...payload,
    saleId: 'sale-789',
    customer: null,
    payment: { method: 'cash', amountPaid: 80 },
  }
  await commitSale.run(walkInPayload, context)
  const customerAfterWalkIn = currentDb.getDoc('customers/customer-1')
  assert.strictEqual(customerAfterWalkIn.debt.outstandingCents, 3500)

  const owner = {auth:{uid:'owner',token:{role:'owner'}}}
  const correction = {storeId:'branch-1',saleId:'sale-123',reason:'Wrong item'}
  await voidSale.run(correction,owner)
  assert.equal(currentDb.getDoc('customers/customer-1').debt.outstandingCents,500)
  await assert.rejects(voidSale.run(correction,owner),{code:'already-exists'})
  assert.equal(currentDb.getDoc('customers/customer-1').debt.outstandingCents,500)
  await commitSale.run({...payload,saleId:'unpaid',payment:{amountPaid:0}},context)
  assert.equal(currentDb.getDoc('customers/customer-1').debt.outstandingCents,10500)
  await commitSale.run({...payload,saleId:'paid',payment:{amountPaid:120}},context)
  assert.equal(currentDb.getDoc('customers/customer-1').debt.outstandingCents,10500)
  console.log('commitSale tests passed')
}

run()
  .catch(err => {
    console.error(err)
    process.exitCode = 1
  })
  .finally(() => {
    Module._load = originalLoad
  })
