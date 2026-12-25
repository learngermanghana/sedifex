import * as functions from 'firebase-functions/v1'
import { admin, defaultDb } from './firestore'
import { buildAutomationSample } from './notifications'
import { deliverTransactionalEmail } from './emailDelivery'
import {
  automationSettingsRef,
  loadAutomationSettings,
  sanitizeAutomationSettings,
  type AutomationSettings,
} from './automationSettings'

type RecordMap = Record<string, unknown>

function text(value: unknown, max = 1000) {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

async function assertOwnerAccess(storeId: string, context: functions.https.CallableContext) {
  if (!context.auth) throw new functions.https.HttpsError('unauthenticated', 'Sign in required')
  const uid = context.auth.uid
  const [storeSnapshot, memberSnapshot] = await Promise.all([
    defaultDb.collection('stores').doc(storeId).get(),
    defaultDb.collection('teamMembers').doc(uid).get(),
  ])
  if (!storeSnapshot.exists) throw new functions.https.HttpsError('not-found', 'Store not found')

  const store = storeSnapshot.data() as RecordMap
  const member = memberSnapshot.exists ? memberSnapshot.data() as RecordMap : {}
  const memberRole = text(member.role, 40).toLowerCase()
  const memberStoreId = text(member.storeId, 180)
  const memberUid = text(member.uid, 220)
  const directOwner = memberUid === uid && memberRole === 'owner' && memberStoreId === storeId
  const linkedOwner = memberUid === uid
    && memberRole === 'owner'
    && Boolean(memberStoreId)
    && text(store.parentStoreId, 180) === memberStoreId
  const legacyOwner = storeId === uid
    || text(store.ownerUid, 220) === uid
    || text(store.ownerId, 220) === uid

  if (!directOwner && !linkedOwner && !legacyOwner) {
    throw new functions.https.HttpsError('permission-denied', 'Only the store owner can manage automations')
  }

  return store
}

function responseSettings(settings: AutomationSettings) {
  return {
    emailEnabled: settings.emailEnabled,
    businessBookingEmailsEnabled: settings.businessBookingEmailsEnabled !== false,
    paidBookingEmailOnly: settings.paidBookingEmailOnly,
    requireBookingConfirmation: settings.requireBookingConfirmation === true,
    channels: settings.channels,
  }
}

export const getAutomationCenterState = functions.https.onCall(async (data, context) => {
  const storeId = text(data?.storeId, 180)
  if (!storeId) throw new functions.https.HttpsError('invalid-argument', 'storeId is required')
  await assertOwnerAccess(storeId, context)
  const settings = await loadAutomationSettings(storeId)
  return { settings: responseSettings(settings) }
})

export const saveAutomationCenterSettings = functions.https.onCall(async (data, context) => {
  const storeId = text(data?.storeId, 180)
  if (!storeId) throw new functions.https.HttpsError('invalid-argument', 'storeId is required')
  await assertOwnerAccess(storeId, context)
  if (typeof data?.businessBookingEmailsEnabled === 'boolean') {
    if (data.settings !== undefined) throw new functions.https.HttpsError('invalid-argument', 'Send only the booking email switch')
    const businessBookingEmailsEnabled = data.businessBookingEmailsEnabled
    await automationSettingsRef(storeId).set({
      businessBookingEmailsEnabled,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedBy: context.auth?.uid || null,
    }, { merge: true })
    return { ok: true, businessBookingEmailsEnabled }
  }
  const rawSettings = data?.settings
  if (!rawSettings || typeof rawSettings !== 'object' || Array.isArray(rawSettings)) {
    throw new functions.https.HttpsError('invalid-argument', 'settings are required')
  }

  const settings = sanitizeAutomationSettings(rawSettings)
  const { businessBookingEmailsEnabled: _businessBookingEmailsEnabled, ...existingSettings } = responseSettings(settings)
  const now = admin.firestore.FieldValue.serverTimestamp()
  await automationSettingsRef(storeId).set({
    ...existingSettings,
    // Ignore retired SMS settings even for old clients; do not alter historical credit records.
    smsEnabled: false,
    updatedAt: now,
    updatedBy: context.auth?.uid || null,
  }, { merge: true })

  return { ok: true, settings: existingSettings }
})

export const getAutomationEmailHistory = functions.https.onCall(async (data, context) => {
  const storeId = text(data?.storeId, 180)
  if (!storeId) throw new functions.https.HttpsError('invalid-argument', 'storeId is required')
  await assertOwnerAccess(storeId, context)
  const snapshot = await defaultDb.collection('notification_outbox').where('storeId', '==', storeId)
    .orderBy('createdAt', 'desc').limit(30).get()
  return { rows: snapshot.docs.map(doc => {
    const row = doc.data()
    return { id: doc.id, event: text(row.eventType, 100), recipient: text(row.recipientType, 80),
      subject: text(row.subject, 500), status: text(row.status, 80), reason: text(row.deliveryReason, 160),
      createdAt: typeof row.createdAt?.toMillis === 'function' ? row.createdAt.toMillis() : null }
  }) }
})

export const previewAutomationEmail = functions.https.onCall(async (data, context) => {
  const storeId = text(data?.storeId, 180)
  if (!storeId) throw new functions.https.HttpsError('invalid-argument', 'storeId is required')
  await assertOwnerAccess(storeId, context)
  const sample = await buildAutomationSample(storeId)
  return { subject: sample.subject, html: sample.html, recipient: context.auth?.token.email_verified === true ? text(context.auth.token.email, 220) : '' }
})

export const sendAutomationTestEmail = functions.https.onCall(async (data, context) => {
  const storeId = text(data?.storeId, 180)
  if (!storeId) throw new functions.https.HttpsError('invalid-argument', 'storeId is required')
  await assertOwnerAccess(storeId, context)
  const recipient = context.auth?.token.email_verified === true ? text(context.auth.token.email, 220) : ''
  if (!recipient.includes('@')) throw new functions.https.HttpsError('failed-precondition', 'Verify your login email first.')
  const sample = await buildAutomationSample(storeId)
  const ref = automationSettingsRef(storeId).parent.doc('testEmailThrottle')
  const now = Date.now()
  await defaultDb.runTransaction(async tx => {
    const previous = await tx.get(ref)
    if (now - Number(previous.data()?.lastTestAt || 0) < 60000) {
      throw new functions.https.HttpsError('resource-exhausted', 'Wait one minute before sending another test.')
    }
    tx.set(ref, { lastTestAt: now }, { merge: true })
  })
  const result = await deliverTransactionalEmail({ storeId, eventType: 'automation.test', reference: `TEST-${now}`,
    recipientType: 'store', to: recipient, subject: sample.subject, html: sample.html, text: sample.text, brand: sample.brand })
  return { accepted: result.ok, status: result.deliveryStatus }
})
