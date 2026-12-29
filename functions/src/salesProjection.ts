type RecordData = Record<string, any>
const text = (value: unknown) => typeof value === 'string' ? value.trim() : ''
const key = (v: unknown) => text(v).toLowerCase().replace(/[ -]+/g,'_')
const cents = (v: unknown) => Number.isFinite(Number(v)) ? Math.max(0, Math.round(Number(v)*100)) : 0
function time(v: any): number {
  if (typeof v?.toMillis === 'function') return v.toMillis()
  return typeof v === 'number' ? v : Date.parse(text(v)) || 0
}
function method(value: unknown) {
  const k = key(value)
  if (k.includes('cash') && !k.includes('cashless')) return 'Cash'
  if (/momo|mobile_?money/.test(k)) return 'MoMo'
  if (k.includes('card')) return 'Card'
  if (/bank|transfer/.test(k)) return 'Bank transfer'
  if (/online|paystack/.test(k)) return 'Online'
  return text(value) || 'Other'
}

// Return only display fields. Keep provider payloads, credentials and internal metadata private.
export function projectSale(id:string, d:RecordData, collection:string, assigned = '') {
  const pos = collection === 'sales'
  const cash = collection === 'cashOrders'
  const intent = collection === 'checkoutIntents'
  const quick = cash || key(d.sourceChannel ?? d.source_channel).startsWith('quick_pay')
  if (d.sandbox === true || d.sandboxCheckout === true) return null
  if (intent && (!quick || d.persistedAsOrder === true)) return null
  if (d.requireVerifiedOnlinePayment === true && !d.verifiedOnlinePaymentAt) return null
  const p = d.payment || {}
  const customer = d.customer || {}
  const booking = text(d.bookingId || d.booking_id || d.metadata?.bookingId || d.metadata?.booking_id) || (collection === 'integrationBookings' ? id : '')
  const source = pos ? 'Sell/POS' : quick ? 'Quick Pay' : booking ? 'Bookings' : 'Website'
  const reference = text(d.paymentReference || d.payment_reference || p.reference || d.reference || d.receiptNo || d.receiptNumber || d.saleId) || id
  const raw = key(d.paymentStatus || d.payment_status || p.paymentStatus || p.status || (pos || quick ? d.status : ''))
  const flags = [raw,key(d.orderStatus || d.order_status),key(d.status), key(d.bookingStatus)]
  const has = (...values:string[]) => flags.some(x => values.includes(x))
  const excluded = d.voided || d.voidedAt || has('voided','void') ? 'Voided'
    : d.refunded || has('refunded','reversed') ? 'Refunded'
    : has('cancelled','canceled','booking_cancelled') ? 'Cancelled'
    : has('failed','payment_failed','abandoned','rejected','expired') ? 'Failed' : ''
  const amount = Number.isFinite(Number(d.amountMinor ?? d.amount_minor)) && Number(d.amountMinor ?? d.amount_minor) > 0 ? Math.round(Number(d.amountMinor ?? d.amount_minor))
    : cents(d.totalAmount ?? d.grandTotal ?? d.total ?? d.totals?.total ?? d.paymentAmount ?? d.amount ?? p.customerTotal ?? p.amount ?? d.pricingSnapshot?.final_total ?? d.pricing_snapshot?.final_total ?? d.amountPaid ?? d.confirmedAmount)
  const full = !intent && ((pos && !raw) || d.cashConfirmed === true || d.cash_confirmed === true || p.confirmed === true ||
    ['paid','payment_paid','success','successful','succeeded','paid_cash','paid_online','captured','settled','confirmed','complete','completed'].includes(raw))
  const part = ['partial','partially_paid','deposit_paid','payment_partial','part_paid'].includes(raw)
  // Sell stores the absolute difference as changeDue even for underpayments.
  // Only actual overpayment reduces the cash tender.
  const tendered = pos && p.amountPaid != null ? cents(p.amountPaid) : null
  const paid = excluded || intent ? 0 : tendered !== null ? Math.min(amount,tendered) : full ? amount : part ? Math.min(amount, cents(d.amountPaid ?? d.amount_paid ?? p.amountPaid) ||
    cents(d.depositPaid ?? d.deposit_paid ?? d.depositAmount ?? d.deposit_amount ?? p.depositAmount)) : 0
  const status = excluded || (tendered !== null
    ? paid === amount ? 'Paid' : paid > 0 ? 'Partial' : 'Pending'
    : full ? 'Paid' : part && !intent ? 'Partial' : 'Pending')
  const primary = method(cash ? 'cash' : d.paystackChannel || d.paystack_channel || p.method || d.paymentChannel || d.paymentMethod || d.payment_method || d.paymentCollectionMode || p.mode || d.paymentProvider)
  const tenders = Array.isArray(p.tenders) ? p.tenders : []
  const methods = [...new Set<string>(tenders.length ? tenders.map((t:RecordData)=>method(t?.method)) : [primary])]
  const cashPaid = tenders.length && methods.length===1 && methods[0]==='Cash' ? paid : tenders.length ? Math.min(paid, Math.max(0,tenders.reduce((a:number,t:RecordData) =>
    a + (method(t?.method)==='Cash' ? cents(t.amount) : 0),0) - (tendered===null ? cents(p.changeDue) : Math.max(0,tendered-amount)))) : primary === 'Cash' ? paid : 0
  const online = !pos && !cash && (key(d.paymentProvider)==='paystack' || primary==='Online' || key(d.paymentCollectionMode)==='online_checkout')
  const items = (Array.isArray(d.items) ? d.items : []).filter(Boolean)
  const item: string = items.map((i:RecordData) => {
    const name = text(i.name || i.productName || i.itemName || i.serviceName)
    return name && Number(i.qty ?? i.quantity)>1 ? name+' × '+Number(i.qty ?? i.quantity) : name
  }).filter(Boolean).join(', ') || text(d.itemName || d.serviceName || d.productName || d.data?.itemName) || source
  const types = [d.itemType,d.item_type,d.data?.itemType,d.metadata?.itemType,d.accountingType,d.recordType,...items.map((i:RecordData)=>i.isService ? 'service' : i.itemType || i.type)].map(key).join(' ')
  const kind = booking ? 'Booking' : types.includes('donation') ? 'Donation' : types.includes('course') ? 'Course' : types.includes('service') || d.serviceName || d.serviceId ? 'Service' :
    types.includes('product') || d.productName || pos ? 'Product' : 'Other'
  return {id, source, reference, booking, collection, status, amount, paid, due:excluded ? 0 : amount-paid,
    cash:cashPaid, online:online ? paid-cashPaid : 0, methods, item, kind, discount:cents(d.discount ?? d.totals?.discount),
    currency:/^[A-Z]{3}$/.test(d.currency || p.currency) ? String(d.currency || p.currency) : 'GHS',
    staff:pos ? text(d.committedBy || d.cashierId) : assigned,
    customer:text(customer.name || d.customerName || d.customer_name || d.name) || 'Walk-in',
    contact:text(customer.phone || d.customerPhone || d.phone || customer.email || d.customerEmail),
    date:time(d.createdAtServer || d.createdAt || d.created_at || d.saleDate || d.updatedAt),
    updated:time(d.updatedAt || d.updated_at || d.paymentUpdatedAt), paidAt:time(d.paidAt || d.paymentConfirmedAt || d.verifiedOnlinePaymentAt || d.cashConfirmedAt),
    voided:time(d.voidedAt), reason:text(d.voidReason)}
}
