import * as functions from 'firebase-functions/v1'
import { admin, defaultDb } from './firestore'
import { requireQuickPayMember } from './staffQuickPay'
import { projectSale } from './salesProjection'

const sources = ['sales','integrationOrders','integrationBookings','cashOrders','checkoutIntents'] as const
const size = 200

// All pages recheck the calling user and store. No caller-supplied identity or role.
export const salesReportPage = functions.https.onCall(async (request, context) => {
  const { uid, storeId, role } = await requireQuickPayMember(request?.storeId, context)
  const owner = role === 'owner'
  const store = defaultDb.collection('stores').doc(storeId)
  const source = request.source as typeof sources[number]
  const cursor = request.cursor
  if (!sources.includes(source) || (cursor != null &&
      (typeof cursor !== 'string' || !cursor || cursor.length > 1500 || cursor.includes('/') || /^\.{1,2}$/.test(cursor)))) {
    throw new functions.https.HttpsError('invalid-argument', 'Invalid sales page.')
  }
  const assignments = defaultDb.collection('staffQuickPay').doc(storeId).collection('staffSales')
  const mine = !owner && source !== 'sales'
  if (mine && source !== 'cashOrders') return { owner, rows: [], next: null }
  let query: FirebaseFirestore.Query
  if (mine) query = assignments.where('staffUid','==',uid)
  else if (source === 'cashOrders') query = store.collection('cashOrders')
  else {
    query = defaultDb.collection(source).where('storeId','==',storeId)
    if (!owner) query = query.where('committedBy','==',uid)
  }
  query = query.orderBy(admin.firestore.FieldPath.documentId()).limit(size)
  if (cursor) query = query.startAfter(cursor)
  const { docs } = await query.get()
  const next = docs.length === size ? docs[docs.length - 1].id : null
  const rows: NonNullable<ReturnType<typeof projectSale>>[] = []
  if (mine && docs.length) {
    // Only resolve references explicitly assigned to this user in this branch.
    const refs = docs.flatMap(d => [
      store.collection('cashOrders').doc(d.id), store.collection('integrationOrders').doc(d.id),
      defaultDb.collection('integrationOrders').doc(d.id), defaultDb.collection('checkoutIntents').doc(d.id),
    ])
    const snapshots = await defaultDb.getAll(...refs)
    docs.forEach((assignment, i) => {
      if (assignment.get('staffUid') !== uid) return
      const cash = assignment.get('source') === 'cash'
      for (const index of cash ? [0,1,2] : [1,2,3]) {
        const record = snapshots[i*4+index].data()
        if (!record || record.storeId !== storeId) continue
        const channel = record.sourceChannel ?? record.source_channel
        if (!['quick_pay_cash','quick_pay_qr','quick_pay'].includes(channel)) continue
        const row = projectSale(assignment.id,record,index===0?'cashOrders':index===3?'checkoutIntents':'integrationOrders',uid)
        if (row) { rows.push(row); break }
      }
    })
  } else if (!mine) {
    const records = docs.flatMap(doc => {
      const data = doc.data()
      if (data.storeId && data.storeId !== storeId) return []
      if (!owner && data.committedBy !== uid) return []
      const row = projectSale(doc.id,data,source)
      return row ? [row] : []
    })
    const quick = records.filter(r => r.source === 'Quick Pay' && !r.reference.includes('/'))
    if (quick.length) {
      const links = await defaultDb.getAll(...quick.map(r => assignments.doc(r.reference)))
      links.forEach((link,i) => { quick[i].staff = link.get('staffUid') || '' })
    }
    rows.push(...records)
  }
  if (source !== 'sales' || cursor) return {owner,rows,next}
  const branch = await store.get()
  const team = owner ? await defaultDb.collection('teamMembers').where('storeId','==',storeId).get() : null
  const people = team?.docs.flatMap(d => {
    const m = d.data()
    return m.uid === d.id && ['owner','staff'].includes(m.role) ? [{id:d.id,name:String(m.displayName || m.name || m.email || d.id)}] : []
  }) ?? [{id:uid,name:'Me'}]
  return {owner,rows,next,people,branch:String(branch.get('name') || branch.get('storeName') || branch.get('businessName') || storeId)}
})
