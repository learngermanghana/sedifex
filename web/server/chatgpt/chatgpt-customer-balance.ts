import { Timestamp, type Firestore } from 'firebase-admin/firestore'
import { ownsStore } from './chatgpt-store-access.js'
import { ToolError } from './chatgpt-tools.js'

export const customerBalanceTools = [{
  name: 'get_customer_recorded_balance',
  description: 'Owner-only read of the recorded outstanding GHS balance on one exact Sedifex Customers record. Use the verified customer ID, never substitute a person with a similar name. A missing amount is not zero. This is not a total of invoices or bookings and is not verified by a payment provider. Never changes a balance or initiates a payment.',
  inputSchema: { type: 'object', properties: { storeId: { type: 'string' }, customerId: { type: 'string' } },
    required: ['storeId', 'customerId'], additionalProperties: false },
  securitySchemes: [{ type: 'oauth2', scopes: ['customer-balances:read'] }],
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
}]

const exactId = (value: unknown) => {
  if (typeof value !== 'string' || !/^[\w-]{1,220}$/.test(value)) throw new ToolError('Use an exact store and customer ID')
  return value
}
function dueDay(value: unknown) {
  if (value == null || value === '') return null
  if (value instanceof Timestamp || value instanceof Date) {
    const d = value instanceof Timestamp ? value.toDate() : value
    return Number.isFinite(+d) ? d.toISOString().slice(0, 10) : null
  }
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const t = new Date(value + 'T00:00:00.000Z')
  return Number.isFinite(+t) && t.toISOString().startsWith(value) ? value : null
}

export async function executeCustomerBalanceTool(db: Firestore, args: Record<string, unknown>, uid?: string) {
  const storeId = exactId(args.storeId), customerId = exactId(args.customerId)
  return db.runTransaction(async tx => {
    const store = await tx.get(db.collection('stores').doc(storeId))
    if (!uid || !store.exists || !await ownsStore(db, store.data() || {}, storeId, uid, tx)) throw new ToolError('Store owner required')
    const snapshot = await tx.get(db.collection('customers').doc(customerId)), customer = snapshot.data() || {}
    if (!snapshot.exists || customer.storeId !== storeId || customer.archivedAt || customer.deletedAt ||
      customer.archived === true || customer.deleted === true || customer.isArchived === true || customer.isDeleted === true ||
      ['archived', 'deleted'].includes(String(customer.status || '').toLowerCase())) throw new ToolError('Customer not found in this store')
    const debt = customer.debt
    const base = { storeId, customerId, currency: 'GHS', coverage: 'recorded_customer_balance_only',
      includesInvoicesOrBookings: false, paymentProviderVerified: false }
    if (debt == null) return { ...base, status: 'not_recorded', amountMinor: null, dueDate: null }
    if (typeof debt !== 'object' || Array.isArray(debt) || !Number.isSafeInteger(debt.outstandingCents) ||
      debt.outstandingCents < 0 || (debt.currency != null && debt.currency !== 'GHS')) {
      return { ...base, status: 'needs_review', amountMinor: null, dueDate: null }
    }
    const dueDate = dueDay(debt.dueDate)
    return { ...base, status: debt.outstandingCents > 0 ? 'recorded_open' : 'recorded_zero',
      amountMinor: debt.outstandingCents, amount: debt.outstandingCents / 100, dueDate,
      ...(debt.dueDate && !dueDate ? { dueDateNeedsReview: true } : {}) }
  }, { readOnly: true })
}

