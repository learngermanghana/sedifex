const assert = require('node:assert/strict')
const { test } = require('node:test')
const Module = require('node:module')

function setup(saleFile = '../lib/pos/commitSale.js') {
  const docs = new Map([
    ['products/a', { storeId: 'test-store', stockCount: 5 }],
    ['products/b', { storeId: 'test-store', stockCount: 3 }],
  ])
  const ref = path => ({ path })
  let nextId = 0
  const db = {
    collection: name => ({ doc: id => ref(name + '/' + (id || ++nextId)) }),
    async runTransaction(fn) {
      const writes = new Map()
      await fn({
        async get({ path }) {
          assert.equal(writes.size, 0, 'Firestore requires all reads before all writes')
          const doc = docs.get(path)
          return { exists: !!doc, get: key => doc[key] }
        },
        update({ path }, value) { writes.set(path, { ...docs.get(path), ...value }) },
        set({ path }, value) { writes.set(path, value) },
      })
      for (const [path, value] of writes) docs.set(path, value)
    },
  }
  class HttpsError extends Error {
    constructor(code, message) { super(message); this.code = code }
  }
  const load = Module._load
  Module._load = function (name, ...args) {
    if (name === 'firebase-functions/v1') return { https: { onCall: fn => fn, HttpsError } }
    if (name === '../firestore' && args[0]?.filename === require.resolve(saleFile)) {
      return { defaultDb: db, admin: { firestore: { FieldValue: { serverTimestamp: () => null } } } }
    }
    return load.call(this, name, ...args)
  }
  try {
    delete require.cache[require.resolve(saleFile)]
    return { docs, commitSale: require(saleFile).commitSale }
  } finally {
    Module._load = load
  }
}

const context = { auth: { uid: 'cashier', token: { role: 'staff' } } }
const line = (productId, qty) => ({ productId, qty, price: 1 })
const payload = items => ({ branchId: 'test-store', saleId: 'sale-1', items })

test('a cart with two stocked products records both stock changes and the sale', async () => {
  const { docs, commitSale } = setup()
  assert.deepEqual(await commitSale(payload([line('a', 2), line('b', 1)]), context), { ok: true, saleId: 'sale-1' })
  assert.equal(docs.get('products/a').stockCount, 3)
  assert.equal(docs.get('products/b').stockCount, 2)
  assert.equal(docs.get('sales/sale-1').items.length, 2)
  assert.equal([...docs.keys()].filter(x => x.startsWith('ledger/')).length, 2)
})

test('repeated product lines are checked against combined stock before any writes', async () => {
  const { docs, commitSale } = setup()
  await assert.rejects(commitSale(payload([line('a', 3), line('a', 3)]), context), { code: 'failed-precondition' })
  assert.equal(docs.get('products/a').stockCount, 5)
  assert.equal(docs.size, 2)
  await commitSale(payload([line('a', 2), line('a', 1)]), context)
  assert.equal(docs.get('products/a').stockCount, 2)
})

test('an exact replay by the original cashier makes no additional writes', async () => {
  const { docs, commitSale } = setup()
  const sale = payload([line('a', 2), line('b', 1)])
  await commitSale(sale, context)
  const before = [...docs.entries()]
  assert.deepEqual(await commitSale(structuredClone(sale), context), { ok: true, saleId: 'sale-1' })
  assert.deepEqual([...docs.entries()], before)
})

test('a changed sale, different workspace, or different cashier is not acknowledged', async () => {
  const { docs, commitSale } = setup()
  const sale = payload([line('a', 2)])
  await commitSale(sale, context)
  const before = [...docs.entries()]
  await assert.rejects(commitSale(payload([line('a', 1)]), context), { code: 'already-exists' })
  await assert.rejects(commitSale({ ...sale, branchId: 'different-store' }, context), { code: 'already-exists' })
  await assert.rejects(commitSale(sale, { auth: { ...context.auth, uid: 'other-cashier' } }), { code: 'already-exists' })
  assert.deepEqual([...docs.entries()], before)
})
