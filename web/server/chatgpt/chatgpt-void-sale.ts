import { createHash } from 'node:crypto'
import { Timestamp, type Firestore, type Transaction } from 'firebase-admin/firestore'
import { ToolError, iso } from './chatgpt-tools.js'

const text = (value: unknown) => typeof value === 'string' ? value.trim() : ''
const fail = (message: string): never => { throw new ToolError(message) }
const safeId = /^[\w-]{1,220}$/
const offlineMethods = ['cash', 'mobile_money', 'bank_transfer', 'transfer', 'card']

export function voidReason(raw: unknown) {
  const reason = text(raw)
  if (reason.length < 5 || reason.length > 500) fail('Enter a correction reason between 5 and 500 characters')
  return reason
}

export async function inspectSaleVoid(db: Firestore, tx: Transaction, uid: string, storeId: string,
  saleId: string, reason: string, at: number, defaultCurrency: unknown) {
  const ref = db.collection('sales').doc(saleId)
  const snap = await tx.get(ref)
  const sale = snap.data() || {}
  if (!snap.exists || sale.storeId !== storeId || (sale.branchId != null && sale.branchId !== storeId)) return fail('Sale not found in this store')
  const status = text(sale.status).toLowerCase()
  if (status === 'voided' || sale.voidedAt || sale.isVoided === true) return fail('This sale has already been voided')
  const payment = sale.payment || {}
  const providerField = ([key, value]: [string, unknown]) => Boolean(value) &&
    /provider|paystack|checkout|refund|settlement|^authorization$|^transaction_?id$/i.test(key)
  if (sale.source !== 'pos' || !['', 'completed'].includes(status) ||
      !offlineMethods.includes(payment.method) ||
      (sale.paymentEvidence != null && sale.paymentEvidence !== 'merchant_reported') ||
      [sale, payment, ...(Array.isArray(payment.tenders) ? payment.tenders.filter(Boolean) : [])]
        .some(row => Object.entries(row).some(providerField))) {
    return fail('Only completed offline POS sales can be voided here. Review this sale in Sedifex.')
  }
  const total = sale.total ?? sale.totals?.total
  const currency = text(sale.currency) || text(defaultCurrency)
  const createdAt = iso(sale.createdAt)
  if (typeof total !== 'number' || !Number.isFinite(total) || total < 0 ||
      !/^[A-Z]{3}$/.test(currency) || !createdAt ||
      !Array.isArray(sale.items) || !sale.items.length || sale.items.length > 100) {
    return fail('Sale details are incomplete; review this sale in Sedifex')
  }

  if (typeof payment.amountPaid !== 'number' || !Number.isFinite(payment.amountPaid) ||
      payment.amountPaid + 0.001 < total) {
    return fail('Unpaid or partially paid sales must be reviewed in Sedifex')
  }
  const restore = new Map<string, number>()
  const items = sale.items.map(item => {
    const productId = text(item?.productId)
    const name = text(item?.name)
    const quantity = item?.qty ?? item?.quantity
    const service = item?.isService === true || text(item?.type).toLowerCase() === 'service'
    if (!name || !Number.isFinite(quantity) || quantity <= 0 || (!service && !safeId.test(productId))) {
      return fail('A sale item is incomplete; review this sale in Sedifex')
    }
    if (!service) restore.set(productId, (restore.get(productId) || 0) + quantity)
    return { productId: productId || null, name, quantity, stockTracked: !service }
  })
  const stock = await Promise.all([...restore].map(async ([productId, quantity]) => {
    const productRef = db.collection('products').doc(productId)
    const product = (await tx.get(productRef)).data()
    if (!product || product.storeId !== storeId || typeof product.stockCount !== 'number' ||
        !Number.isFinite(product.stockCount) || !Number.isFinite(product.stockCount + quantity)) {
      return fail('A stock item is unavailable in this store. No sale or stock was changed.')
    }
    return { productId, quantity, stockCount: product.stockCount, ref: productRef }
  }))
  const summary = { storeId, saleId, reference: text(sale.reference) || saleId, createdAt, total, currency,
    reason, items, stockToRestore: stock.map(({ productId, quantity }) => ({ productId, quantity })), refundIssued: false }
  const previewRevision = createHash('sha256').update(JSON.stringify([
    'pos-sale-void-v1', uid, at, snap.updateTime?.seconds, snap.updateTime?.nanoseconds, status, summary,
  ])).digest('hex')
  return { ref, summary, previewRevision, stock }
}

export function applySaleVoid(db: Firestore, tx: Transaction, uid: string,
  sale: Awaited<ReturnType<typeof inspectSaleVoid>>) {
  const now = Timestamp.now()
  const { storeId, saleId, reason } = sale.summary
  for (const item of sale.stock) {
    tx.update(item.ref, { stockCount: item.stockCount + item.quantity, updatedAt: now })
    tx.create(db.collection('ledger').doc(), {
      productId: item.productId, qtyChange: item.quantity, type: 'sale_void', refId: saleId, storeId,
      reason, createdAt: now, createdBy: uid,
    })
  }
  tx.update(sale.ref, { status: 'voided', voidReason: reason, voidedAt: now, voidedBy: uid, updatedAt: now })
  tx.create(db.collection('activity').doc(), {
    storeId, type: 'sale.voided', summary: 'POS sale voided', detail: `Sale ${saleId} was voided: ${reason}`,
    actor: uid, refId: saleId, createdAt: now,
  })
  return { saleId, storeId, status: 'voided', stockRestored: sale.summary.stockToRestore, refundIssued: false }
}
