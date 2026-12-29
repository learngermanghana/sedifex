import { projectSale } from './salesProjection'
import * as functions from 'firebase-functions/v1'
import { createHash, randomBytes } from 'crypto'
import { admin, defaultDb } from './firestore'

type Data = FirebaseFirestore.DocumentData
type CheckoutSource = 'cash' | 'online'

const sessionLifetime = 20 * 60 * 1000
const pageSize = 25

function id(value: unknown) {
  return typeof value === 'string' && /^[A-Za-z0-9_.=-]{1,220}$/.test(value) && !['.', '..'].includes(value) ? value : ''
}

function hash(value: string) {
  return createHash('sha256').update(value).digest('hex')
}

function sessionRef(token: string) {
  return defaultDb.collection('staffQuickPaySessions').doc(hash(token))
}

function assignments(storeId: string) {
  return defaultDb.collection('staffQuickPay').doc(storeId).collection('staffSales')
}

async function membership(storeId: string, uid: string) {
  const [store, member] = await Promise.all([
    defaultDb.collection('stores').doc(storeId).get(),
    defaultDb.collection('teamMembers').doc(uid).get(),
  ])
  const data = member.data()
  if (!store.exists || !data || data.uid !== uid) return null
  if (data.storeId === storeId && ['owner', 'staff'].includes(data.role)) return data.role as 'owner' | 'staff'
  return data.role === 'owner' && data.storeId && store.get('parentStoreId') === data.storeId ? 'owner' : null
}

export async function requireQuickPayMember(value: unknown, context: functions.https.CallableContext) {
  const uid = context.auth?.uid
  if (!uid) throw new functions.https.HttpsError('unauthenticated', 'Sign in to use staff sales.')
  const storeId = id(value)
  const role = storeId && await membership(storeId, uid)
  if (!role) throw new functions.https.HttpsError('permission-denied', 'You do not have access to this store.')
  return { uid, storeId, role }
}

export const startStaffQuickPay = functions.https.onCall(async (data, context) => {
  const { storeId, uid } = await requireQuickPayMember(data?.storeId, context)
  const token = randomBytes(32).toString('hex')
  const expiresAt = Date.now() + sessionLifetime
  await sessionRef(token).create({ storeId, uid, expiresAt: admin.firestore.Timestamp.fromMillis(expiresAt) })
  return { url: `https://pay.sedifex.com/s/${encodeURIComponent(storeId)}?mode=store#staff=${token}` }
})

export async function resolveQuickPayStaff(token: unknown, storeId: string) {
  if (token === undefined || token === null || token === '') return null
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) {
    throw new functions.https.HttpsError('permission-denied', 'Staff Quick Pay link is invalid.')
  }
  const session = (await sessionRef(token).get()).data()
  if (!session || session.storeId !== storeId || session.expiresAt?.toMillis() <= Date.now()
    || !session.expiresAt || !id(session.uid) || !await membership(storeId, session.uid)) {
    throw new functions.https.HttpsError('permission-denied', 'Staff Quick Pay link expired or is unavailable. Open Quick Pay again from Sell.')
  }
  return session.uid as string
}

export function addStaffQuickPayAssignment(
  batch: FirebaseFirestore.WriteBatch,
  storeId: string,
  reference: string,
  staffUid: string,
  source: CheckoutSource,
) {
  batch.create(assignments(storeId).doc(reference), {
    staffUid, source, recordedAt: admin.firestore.FieldValue.serverTimestamp(),
  })
}

function orderRefs(storeId: string, reference: string) {
  const store = defaultDb.collection('stores').doc(storeId)
  return [
    store.collection('cashOrders').doc(reference),
    store.collection('integrationOrders').doc(reference),
    defaultDb.collection('integrationOrders').doc(reference),
    defaultDb.collection('checkoutIntents').doc(reference),
  ]
}

function sourceRecord(snapshots: FirebaseFirestore.DocumentSnapshot[], storeId: string) {
  return snapshots.map(snapshot => snapshot.data()).find(record => record?.storeId === storeId
    && ['quick_pay_cash', 'quick_pay_qr', 'quick_pay'].includes(record.sourceChannel ?? record.source_channel))
}

export const assignStaffQuickPay = functions.https.onCall(async (data, context) => {
  const { storeId, uid, role } = await requireQuickPayMember(data?.storeId, context)
  if (role !== 'owner') throw new functions.https.HttpsError('permission-denied', 'Only the store owner can assign Quick Pay records.')
  const reference = id(data?.reference)
  const staffUid = id(data?.staffUid)
  if (!reference || !staffUid || !await membership(storeId, staffUid)) {
    throw new functions.https.HttpsError('invalid-argument', 'Enter a payment reference and a current store team member.')
  }
  const assignment = assignments(storeId).doc(reference)
  await defaultDb.runTransaction(async tx => {
    const [existing, ...orders] = await tx.getAll(assignment, ...orderRefs(storeId, reference))
    const order = sourceRecord(orders, storeId)
    if (!order) throw new functions.https.HttpsError('not-found', 'Quick Pay record not found in this store.')
    if (existing.exists) {
      if (existing.get('staffUid') === staffUid) return
      throw new functions.https.HttpsError('already-exists', 'This record is already assigned to another team member.')
    }
    tx.create(assignment, {
      staffUid, assignedBy: uid, source: order.cashCheckout === true || (order.sourceChannel ?? order.source_channel) === 'quick_pay_cash' ? 'cash' : 'online',
      recordedAt: order.createdAt ?? admin.firestore.FieldValue.serverTimestamp(),
    })
  })
  return { ok: true }
})

function timestamp(value: unknown) {
  if (value && typeof value === 'object' && 'toMillis' in value && typeof value.toMillis === 'function') return value.toMillis() as number
  if (typeof value === 'string') return Date.parse(value) || 0
  return 0
}

function text(value: unknown) {
  return typeof value === 'string' ? value : ''
}

function row(reference: string, source: 'pos' | 'quick_pay', data: Data, cash = false) {
  if (source === 'pos') {
    const sale = projectSale(reference, data, 'sales')
    if (!sale) return null
    return {
      reference, source, item: sale.item, date: sale.date, currency: sale.currency,
      amount: sale.amount / 100, paid: sale.status === 'Paid', status: sale.status,
      collected: sale.paid / 100, outstanding: sale.due / 100,
    }
  }
  const status = text(data.paymentStatus ?? data.payment_status ?? data.status).toLowerCase()
  const orderStatus = text(data.orderStatus ?? data.order_status).toLowerCase()
  const voided = data.voided === true || Boolean(data.voidedAt)
    || [status, orderStatus].some(value => ['voided', 'cancelled', 'canceled', 'refunded'].includes(value))
  const paid = !voided && (data.cashConfirmed === true || data.cash_confirmed === true
    || ['paid', 'payment_paid', 'success', 'successful', 'succeeded', 'paid_cash', 'paid_online', 'captured', 'settled', 'confirmed'].includes(status))
  const amount = Number(data.total ?? data.totals?.total ?? data.amount ?? 0)
  return {
    collected: paid && Number.isFinite(amount) ? amount : 0,
    reference, source, paid, amount: Number.isFinite(amount) ? amount : 0,
    date: timestamp(data.createdAt ?? data.created_at),
    item: text(data.itemName ?? data.serviceName ?? data.productName ?? data.items?.[0]?.name) || 'Quick Pay',
    currency: /^[A-Z]{3}$/.test(text(data.currency)) ? data.currency as string : 'GHS',
    status: voided ? 'Voided, cancelled or refunded' : paid ? 'Paid'
      : status === 'failed' ? 'Payment failed' : cash ? 'Cash awaiting confirmation' : 'Awaiting payment',
  }
}

export const listMySales = functions.https.onCall(async (data, context) => {
  const { storeId, uid, role } = await requireQuickPayMember(data?.storeId, context)
  const search = id(data?.reference)
  if (data?.reference && !search) throw new functions.https.HttpsError('invalid-argument', 'Enter a valid payment reference.')
  const pos = defaultDb.collection('sales')
  const attribution = assignments(storeId)
  let posDocs: FirebaseFirestore.DocumentSnapshot[]
  let quickDocs: FirebaseFirestore.DocumentSnapshot[]
  if (search) {
    const [sale, quick] = await defaultDb.getAll(pos.doc(search), attribution.doc(search))
    posDocs = sale.get('storeId') === storeId && sale.get('committedBy') === uid ? [sale] : []
    quickDocs = quick.get('staffUid') === uid ? [quick] : []
  } else {
    const [sales, quick] = await Promise.all([
      pos.where('storeId', '==', storeId).where('committedBy', '==', uid).orderBy('createdAt', 'desc').limit(pageSize).get(),
      attribution.where('staffUid', '==', uid).orderBy('recordedAt', 'desc').limit(pageSize).get(),
    ])
    posDocs = sales.docs
    quickDocs = quick.docs
  }
  const quickLookups = quickDocs.map(doc => {
    const [cash, online, root, intent] = orderRefs(storeId, doc.id)
    const refs = doc.get('source') === 'cash' ? (doc.get('assignedBy') ? [cash, online, root] : [cash])
      : doc.get('assignedBy') ? [online, root, intent] : [online, intent]
    return { doc, refs }
  })
  const quickRows = quickLookups.length ? await defaultDb.getAll(...quickLookups.flatMap(lookup => lookup.refs)) : []
  const rows = posDocs.map(doc => row(doc.id, 'pos', doc.data()!))
  let offset = 0
  for (const { doc, refs } of quickLookups) {
    const order = sourceRecord(quickRows.slice(offset, offset + refs.length), storeId)
    offset += refs.length
    if (order) rows.push(row(doc.id, 'quick_pay', order, doc.get('source') === 'cash'))
  }
  const teamSnapshot = role === 'owner'
    ? await defaultDb.collection('teamMembers').where('storeId', '==', storeId).limit(100).get() : null
  const team = teamSnapshot?.docs.flatMap(doc => {
    const member = doc.data()
    return member.uid === doc.id && ['owner', 'staff'].includes(member.role)
      ? [{ uid: doc.id, name: text(member.displayName ?? member.name ?? member.email) || doc.id }]
      : []
  }) ?? []
  return { rows: rows.filter((r): r is NonNullable<typeof r> => r !== null).sort((a, b) => b.date - a.date).slice(0, pageSize), team }
})
