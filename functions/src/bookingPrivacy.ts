import * as functions from 'firebase-functions/v1'
import { admin, defaultDb as db } from './firestore'
import { assessBookingRetention, isServiceBooking, NOTE_RETENTION_DAYS, CONTACT_RETENTION_DAYS } from './bookingPrivacyPolicy'

const sources = ['storeBookings', 'rootBookings', 'storeOrders', 'rootOrders'] as const
const PAGE = 100
type Source = typeof sources[number]
function identifier(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= 180 && !v.includes('/') && v !== '.' && v !== '..'
}
async function requireOwner(storeId: string, context: functions.https.CallableContext) {
  if (!context.auth) throw new functions.https.HttpsError('unauthenticated', 'Sign in required.')
  const store = await db.collection('stores').doc(storeId).get()
  const data = store.data() || {}
  // Match the existing ChatGPT merchant ownership check; never trust caller-supplied roles.
  if (!store.exists || (data.ownerUid || data.ownerId || data.userId || data.createdBy || storeId) !== context.auth.uid) {
    throw new functions.https.HttpsError('permission-denied', 'Store owner required.')
  }
  return context.auth.uid
}
export const previewBookingPrivacy = functions.https.onCall(async (raw: unknown, context) => {
  const args = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  if (!identifier(args.storeId)) throw new functions.https.HttpsError('invalid-argument', 'Store required.')
  const storeId = args.storeId
  const uid = await requireOwner(storeId, context)
  const audit = db.collection('stores').doc(storeId).collection('privacyPreviewAudit')
  if (args.action === 'history') {
    const history = await audit.orderBy('createdAt', 'desc').limit(10).get()
    return { history: history.docs.map(doc => {
      const d = doc.data()
      return { source: d.source, scanned: d.scanned, protected: d.protected, notesDue: d.notesDue, contactDue: d.contactDue, createdAt: d.createdAt.toDate().toISOString() }
    }) }
  }
  if (args.action !== 'preview' || !sources.includes(args.source as Source) || (args.cursor != null && !identifier(args.cursor))) {
    throw new functions.https.HttpsError('invalid-argument', 'Invalid preview request.')
  }
  const source = args.source as Source
  const name = source.endsWith('Orders') ? 'integrationOrders' : 'integrationBookings'
  const collection = source.startsWith('store') ? db.collection('stores').doc(storeId).collection(name) : db.collection(name)
  let query = collection.where('storeId', '==', storeId).orderBy(admin.firestore.FieldPath.documentId()).limit(PAGE + 1)
  if (typeof args.cursor === 'string') query = query.startAfter(args.cursor)
  const snapshot = await query.get()
  const docs = snapshot.docs.slice(0, PAGE)
  const counts = { scanned: 0, protected: 0, notDue: 0, notesDue: 0, contactDue: 0 }
  const now = Date.now()
  for (const doc of docs) {
    const row = doc.data()
    if (row.storeId !== storeId || (source.endsWith('Orders') && !isServiceBooking(row))) continue
    counts.scanned++
    const decision = assessBookingRetention(row, now)
    if (decision === 'protected') counts.protected++
    else if (decision === 'not_due') counts.notDue++
    else if (decision === 'notes_due') counts.notesDue++
    else counts.contactDue++
  }
  // Recheck current ownership before writing or returning counts. No booking record is modified.
  await requireOwner(storeId, context)
  await audit.add({ source, ...counts, requestedBy: uid, mode: 'preview', createdAt: admin.firestore.FieldValue.serverTimestamp() })
  return { ...counts, source, nextCursor: snapshot.size > PAGE ? docs[docs.length - 1].id : null, noteDays: NOTE_RETENTION_DAYS, contactDays: CONTACT_RETENTION_DAYS, mode: 'preview' }
})
