import * as functions from 'firebase-functions/v1'
import { admin, defaultDb } from '../firestore'
import { normalizePhoneE164 } from '../phone'
import { getBillingConfig } from '../plans'

function normalizeString(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed || null
}

type InitializeStoreContact = {
  phone?: unknown
  firstSignupEmail?: unknown
  ownerName?: unknown
  businessName?: unknown
  country?: unknown
  town?: unknown
  signupRole?: unknown
}

function normalizeSignupRole(value: unknown): 'owner' | 'team-member' {
  if (typeof value === 'string' && value.trim().toLowerCase() === 'team-member') {
    return 'team-member'
  }
  return 'owner'
}

export const initializeStore = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'You must be signed in.')
  }

  const storeIdInput = normalizeString(data?.storeId)
  const storeId = storeIdInput || context.auth.uid
  if (storeId !== context.auth.uid) throw new functions.https.HttpsError('permission-denied', 'New owner workspaces must use their own account ID.')
  const now = admin.firestore.FieldValue.serverTimestamp()

  const contact = (data?.contact || {}) as InitializeStoreContact
  const signupRole = normalizeSignupRole(contact.signupRole)
  if (signupRole !== 'owner') throw new functions.https.HttpsError('permission-denied', 'Team members must be invited by their workspace owner.')

  const signupContact = {
    phone: typeof contact.phone === 'string' ? normalizePhoneE164(contact.phone) : null,
    firstSignupEmail: normalizeString(contact.firstSignupEmail),
    ownerName: normalizeString(contact.ownerName),
    businessName: normalizeString(contact.businessName),
    country: normalizeString(contact.country),
    town: normalizeString(contact.town),
    signupRole,
  }

  await defaultDb.runTransaction(async tx => {
    const storeRef = defaultDb.collection('stores').doc(storeId)
    const teamRef = defaultDb.collection('teamMembers').doc(context.auth!.uid)
    const verifiedEmail = normalizeString(context.auth!.token.email)?.toLowerCase()
    const teamAliasRef = verifiedEmail && !verifiedEmail.includes('/')
      ? defaultDb.collection('teamMembers').doc(verifiedEmail)
      : null

    const existingStore = await tx.get(storeRef)
    const existingMember = await tx.get(teamRef)
    if (existingMember.exists && existingMember.get('storeId') !== storeId) throw new functions.https.HttpsError('permission-denied', 'Account already belongs to a workspace.')
    if (existingStore.exists && existingStore.get('ownerUid') && existingStore.get('ownerUid') !== context.auth!.uid) throw new functions.https.HttpsError('permission-denied', 'Workspace owner mismatch.')
    const trialEndsAt = admin.firestore.Timestamp.fromMillis(Date.now() + getBillingConfig().trialDays * 86400000)
    const newOwnerTrial = !existingStore.exists && signupRole === 'owner' && storeId === context.auth!.uid
    tx.set(
      storeRef,
      {
        storeId,
        ...(!existingStore.exists ? { ownerUid: context.auth!.uid } : {}),
        workspaceSlug: storeId,
        updatedAt: now,
        signupContact,
        ...(newOwnerTrial ? { contractStatus: 'trial', paymentStatus: 'trial', billingPlan: 'trial', billing: { status: 'trial', planKey: 'trial', trialEndsAt } } : {}),
      },
      { merge: true },
    )

    const baseTeamData = {
      uid: context.auth!.uid,
      storeId,
      role: 'owner',
      email: verifiedEmail ?? null,
      phone: typeof contact.phone === 'string' ? normalizePhoneE164(contact.phone) : null,
      updatedAt: now,
    }

    tx.set(teamRef, {
      ...baseTeamData,
      // Only a newly created primary workspace enters sidebar onboarding.
      ...(newOwnerTrial && !existingMember.exists ? { onboardingFlow: 'sidebar-pages', onboardingStatus: 'pending' } : {}),
    }, { merge: true })

    if (teamAliasRef) {
      tx.set(teamAliasRef, baseTeamData, { merge: true })
    }
  })

  return {
    ok: true,
    storeId,
    claims: null,
    role: signupRole,
  }
})
