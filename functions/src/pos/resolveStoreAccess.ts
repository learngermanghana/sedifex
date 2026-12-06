// functions/src/pos/resolveStoreAccess.ts

import * as functions from 'firebase-functions/v1'
import { defaultDb } from '../firestore'

function normalizeCandidate(candidate: unknown): string | null {
  if (typeof candidate !== 'string') {
    return null
  }

  const trimmed = candidate.trim()
  return trimmed || null
}

/**
 * resolveStoreAccess
 *
 * Very simple version:
 * - Requires authenticated user
 * - Requires a storeId in data
 * - Verifies that the store exists in the DEFAULT Firestore DB
 * - (Later we can add role / membership checks here)
 */
export const resolveStoreAccess = functions.https.onCall(async (data, context) => {
  const uid = context.auth?.uid
  if (!uid) {
    throw new functions.https.HttpsError('unauthenticated', 'You must be signed in.')
  }

  const memberSnap = await defaultDb.collection('teamMembers').doc(uid).get()
  const memberData = memberSnap.data() || {}

  const candidateStoreIds = [
    data?.storeId,
    memberData.storeId,
    memberData.storeID,
    memberData.workspaceSlug,
    memberData.workspaceId,
    memberData.workspaceUid,
  ]

  const resolvedStoreId =
    candidateStoreIds.map(normalizeCandidate).find(id => id !== null) ?? uid

  const storeRef = defaultDb.collection('stores').doc(resolvedStoreId)
  const storeSnap = await storeRef.get()

  if (!storeSnap.exists) {
    throw new functions.https.HttpsError('not-found', 'Store not found.')
  }

  const storeData = storeSnap.data() || {}
  const membershipMatches = memberData.uid === uid && memberData.storeId === resolvedStoreId
  const isLinkedOwner = memberData.uid === uid && memberData.role === 'owner' && storeData.parentStoreId === memberData.storeId && typeof memberData.storeId === 'string'
  if (!membershipMatches && !isLinkedOwner && storeData.ownerUid !== uid) throw new functions.https.HttpsError('permission-denied', 'Workspace membership required.')

  const workspaceSlug =
    typeof storeData.workspaceSlug === 'string' && storeData.workspaceSlug.trim()
      ? storeData.workspaceSlug.trim()
      : storeRef.id

  const role =
    storeData.ownerUid === uid || ((membershipMatches || isLinkedOwner) && memberData.role === 'owner')
      ? 'owner'
      : 'staff'

  const finalStoreId = normalizeCandidate(storeData.storeId) ?? resolvedStoreId

  const billing = storeData.billing ?? {}
  const trialEnd = typeof billing.trialEndsAt?.toMillis === 'function' ? billing.trialEndsAt.toMillis() : null
  const expiredTrial = billing.status === 'trial' && trialEnd !== null && trialEnd <= Date.now()
  const contractEnd = billing.currentPeriodEnd ?? storeData.contractEnd
  const expiredPaid = billing.status === 'active' && typeof contractEnd?.toMillis === 'function' && contractEnd.toMillis() <= Date.now()
  const status = expiredTrial || expiredPaid || billing.status === 'past_due' ? 'past_due' : billing.status === 'trial' ? 'trial' : 'active'
  const billingSummary = { status, paymentStatus: status, trialEndsAt: trialEnd, trialDaysRemaining: trialEnd === null ? null : Math.max(0, Math.ceil((trialEnd - Date.now()) / 86400000)) }
  // For now, we just confirm access and return store info.
  // We can later add role checks or membership rules here.
  return {
    ok: true,
    storeId: finalStoreId,
    workspaceSlug,
    role,
    claims: null,
    billing: billingSummary,
    store: {
      ...storeData,
      id: storeRef.id,
    },
  }
})
