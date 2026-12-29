import { projectSale } from '../salesProjection'
import { isDeepStrictEqual } from 'node:util'
import * as functions from 'firebase-functions/v1'
import { admin, defaultDb } from '../firestore'

const VALID_ROLES = new Set(['owner', 'staff'])

type SaleLineInput = {
  productId?: unknown
  name?: unknown
  qty?: unknown
  price?: unknown
  taxRate?: unknown
  type?: unknown
  isService?: unknown
}

function getRoleFromToken(token: Record<string, unknown> | undefined) {
  const role = typeof token?.role === 'string' ? (token.role as string) : null
  return role && VALID_ROLES.has(role) ? (role as 'owner' | 'staff') : null
}

function assertStaffAccess(context: functions.https.CallableContext) {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'Login required')
  }

  const role = getRoleFromToken(context.auth.token as Record<string, unknown>)
  if (!role) {
    throw new functions.https.HttpsError('permission-denied', 'Staff access required')
  }
}

function asFiniteNumber(value: unknown, fallback = 0) {
  const num = Number(value)
  return Number.isFinite(num) ? num : fallback
}

function asTrimmedString(value: unknown) {
  return typeof value === 'string' ? value.trim() : ''
}

export const commitSale = functions.https.onCall(async (data, context) => {
  assertStaffAccess(context)

  const branchId = asTrimmedString(data?.branchId)
  const saleId = asTrimmedString(data?.saleId)
  if (!branchId) {
    throw new functions.https.HttpsError('invalid-argument', 'Workspace/branch is required')
  }
  if (!saleId) {
    throw new functions.https.HttpsError('invalid-argument', 'Sale ID is required')
  }

  const itemsRaw = Array.isArray(data?.items) ? (data.items as SaleLineInput[]) : []
  if (!itemsRaw.length) {
    throw new functions.https.HttpsError('invalid-argument', 'At least one item is required')
  }

  const normalizedItems = itemsRaw.map((item, index) => {
    const qty = asFiniteNumber(item.qty)
    const price = asFiniteNumber(item.price)
    if (!Number.isFinite(qty) || qty <= 0) {
      throw new functions.https.HttpsError('invalid-argument', `Item ${index + 1}: quantity must be greater than zero`)
    }
    if (!Number.isFinite(price) || price < 0) {
      throw new functions.https.HttpsError('invalid-argument', `Item ${index + 1}: price must be zero or greater`)
    }

    const type = asTrimmedString(item.type) || 'product'
    const isService = Boolean(item.isService) || type === 'service'
    const productId = asTrimmedString(item.productId)
    if (!isService && !productId) {
      throw new functions.https.HttpsError('invalid-argument', `Item ${index + 1}: product ID is required for non-service items`)
    }

    return {
      productId: productId || null,
      name: asTrimmedString(item.name) || 'Item',
      qty,
      price,
      taxRate: asFiniteNumber(item.taxRate),
      type,
      isService,
      lineTotal: Math.round((qty * price + Number.EPSILON) * 100) / 100,
    }
  })

  const totalsRaw = (data?.totals ?? {}) as Record<string, unknown>
  const paymentRaw = (data?.payment ?? {}) as Record<string, unknown>
  const customerRaw = (data?.customer ?? null) as Record<string, unknown> | null

  const totals = {
    subTotal: asFiniteNumber(totalsRaw.subTotal),
    taxTotal: asFiniteNumber(totalsRaw.taxTotal),
    discount: asFiniteNumber(totalsRaw.discount),
    total: asFiniteNumber(totalsRaw.total),
  }

  if (totals.total < 0) {
    throw new functions.https.HttpsError('invalid-argument', 'Sale total cannot be negative')
  }

  const now = admin.firestore.FieldValue.serverTimestamp()
  const saleRef = defaultDb.collection('sales').doc(saleId)

  const sale = {
    id: saleId,
    saleId,
    storeId: branchId,
    branchId,
    items: normalizedItems,
    totals,
    subTotal: totals.subTotal,
    taxTotal: totals.taxTotal,
    discount: totals.discount,
    total: totals.total,
    cashierId: asTrimmedString(data?.cashierId) || (context.auth?.uid ?? null),
    payment: {
      method: asTrimmedString(paymentRaw.method) || null,
      amountPaid: asFiniteNumber(paymentRaw.amountPaid),
      changeDue: asFiniteNumber(paymentRaw.changeDue),
      tenders: Array.isArray(paymentRaw.tenders) ? paymentRaw.tenders : [],
    },
    customer: customerRaw
      ? {
          id: asTrimmedString(customerRaw.id) || null,
          name: asTrimmedString(customerRaw.name) || null,
          phone: asTrimmedString(customerRaw.phone) || null,
        }
      : null,
    source: 'pos',
    committedBy: context.auth?.uid ?? null,
  }

  await defaultDb.runTransaction(async tx => {
    const existingSale = await tx.get(saleRef)
    if (existingSale.exists) {
      // A lost response must not cause a saved sale to be written twice.
      // Only acknowledge an exact replay for the original store and cashier account.
      const sameSale = Object.entries(sale).every(([key, value]) =>
        isDeepStrictEqual(existingSale.get(key), value),
      )
      if (sameSale) return
      throw new functions.https.HttpsError('already-exists', 'Sale already exists')
    }

    // Only add receivables for an explicitly recorded payment and a linked customer.
    // This runs after replay detection and before any writes in this transaction.
    const customerId = sale.customer?.id
    const unpaid = customerId && paymentRaw.amountPaid != null
      ? projectSale(saleId, sale, 'sales')?.due ?? 0 : 0
    let debtUpdate: (() => void) | undefined
    if (customerId && unpaid > 0) {
      if ([customerId, branchId].some(id => id.includes('/') || id === '.' || id === '..') ||
          !Number.isSafeInteger(unpaid) || !Number.isFinite(Number(paymentRaw.amountPaid)) || Number(paymentRaw.amountPaid) < 0) {
        throw new functions.https.HttpsError('invalid-argument', 'Check the customer and payment amount.')
      }
      const uid = context.auth!.uid
      const member = await tx.get(defaultDb.collection('teamMembers').doc(uid))
      const store = await tx.get(defaultDb.collection('stores').doc(branchId))
      const parent = store.get('parentStoreId')
      const ownBranch = member.get('storeId') === branchId && VALID_ROLES.has(member.get('role'))
      const parentOwner = parent && member.get('storeId') === parent && member.get('role') === 'owner'
      if (!store.exists || !(store.get('ownerUid') === uid || (member.get('uid') === uid && (ownBranch || parentOwner)))) {
        throw new functions.https.HttpsError('permission-denied', 'Workspace membership required for credit sales.')
      }
      const ref = defaultDb.collection('customers').doc(customerId)
      const customer = await tx.get(ref)
      if (!customer.exists || customer.get('storeId') !== branchId) {
        throw new functions.https.HttpsError('failed-precondition', 'Select a customer in this workspace.')
      }
      const debt = customer.get('debt') ?? {}
      const previous = Number(debt.outstandingCents ?? 0)
      if (!Number.isSafeInteger(previous) || previous < 0 || !Number.isSafeInteger(previous + unpaid)) {
        throw new functions.https.HttpsError('failed-precondition', 'Check the existing customer balance.')
      }
      debtUpdate = () => tx.update(ref, {
        debt: { ...debt, outstandingCents: previous + unpaid }, updatedAt: now,
      })
    }

    const inventoryLines = normalizedItems.filter(line => !line.isService && line.productId)
    const inventory = new Map<string, {
      ref: typeof saleRef
      stock: number
      sold: number
    }>()

    // Firestore transactions require every read to happen before the first write.
    for (const line of inventoryLines) {
      const productId = String(line.productId)
      let entry = inventory.get(productId)
      if (!entry) {
        const ref = defaultDb.collection('products').doc(productId)
        const snapshot = await tx.get(ref)
        if (!snapshot.exists) {
          throw new functions.https.HttpsError('failed-precondition', `Product not found for ${line.name}`)
        }
        const productStoreId = asTrimmedString(snapshot.get('storeId'))
        if (productStoreId && productStoreId !== branchId) {
          throw new functions.https.HttpsError('permission-denied', `Item ${line.name} does not belong to this workspace`)
        }
        entry = { ref, stock: asFiniteNumber(snapshot.get('stockCount'), 0), sold: 0 }
        inventory.set(productId, entry)
      }
      entry.sold += line.qty
      if (entry.stock - entry.sold < 0) {
        throw new functions.https.HttpsError('failed-precondition', `Insufficient stock for ${line.name}`)
      }
    }

    for (const { ref, stock, sold } of inventory.values()) {
      tx.update(ref, { stockCount: stock - sold, updatedAt: now, lastSoldAt: now, lastSoldQty: sold })
    }
    for (const line of inventoryLines) {
      const ledgerRef = defaultDb.collection('ledger').doc()
      tx.set(ledgerRef, {
        productId: line.productId,
        qtyChange: -line.qty,
        type: 'sale',
        refId: saleId,
        storeId: branchId,
        createdAt: now,
      })
    }

    debtUpdate?.()
    tx.set(saleRef, {
      ...sale, createdAt: now, updatedAt: now,
      ...(debtUpdate ? { customerDebtAddedCents: unpaid } : {}),
    })
  })

  return { ok: true, saleId }
})
