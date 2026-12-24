import { resendBookingCustomerEmail } from './bookingEmailAutomation'
import * as functions from 'firebase-functions/v1'
import { admin, defaultDb } from './firestore'
import { verifyBookingPaymentOnDemand } from './paystack'
import { bookingSlugClaim, bookingSlugForStore, bookingSlugFromName, claimedBookingStore, validBookingSlug } from './bookingSlugs'

function text(value: unknown, max: number) {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function identifier(value: unknown) {
  const result = text(value, 220)
  return /^[A-Za-z0-9_-]+$/.test(result) ? result : ''
}

export const manageBookingCollaboration = functions.https.onCall(async (data, context) => {
  const uid = context.auth?.uid
  if (!uid) throw new functions.https.HttpsError('unauthenticated', 'Sign in to manage bookings.')
  const storeId = identifier(data?.storeId)
  const bookingId = identifier(data?.bookingId)
  if (!storeId) throw new functions.https.HttpsError('invalid-argument', 'Choose a store.')
  const store = defaultDb.collection('stores').doc(storeId)
  const members = defaultDb.collection('teamMembers')
  const [storeSnap, memberSnap] = await defaultDb.getAll(store, members.doc(uid))
  const member = memberSnap.data()
  const owner = member?.uid === uid && member.role === 'owner'
    && (member.storeId === storeId || Boolean(member.storeId) && member.storeId === storeSnap.get('parentStoreId'))
  const staff = member?.uid === uid && member.role === 'staff' && member.storeId === storeId
  if (!storeSnap.exists || (!owner && !staff)) throw new functions.https.HttpsError('permission-denied', 'You cannot access this store.')
  const action = data?.action
  if (action === 'bookingLink' || action === 'claimBookingLink') {
    if (!owner || storeId.length > 180) throw new functions.https.HttpsError('permission-denied', 'Only store owners can manage their booking link.')
    const registry = bookingSlugForStore(defaultDb, storeId)
    const storeSettings = defaultDb.collection('storeSettings')
    const [registered, settings] = await defaultDb.getAll(registry, storeSettings.doc(storeId))
    const existing = registered.get('slug')
    const websiteSlug = settings.get('websiteBuilder.slug')
    const suggestedSlug = settings.get('websiteBuilder.status') === 'published' && validBookingSlug(websiteSlug)
      ? websiteSlug
      : bookingSlugFromName(storeSnap.get('displayName') || storeSnap.get('storeName') || storeSnap.get('name') || '')
    if (action === 'bookingLink') return { slug: validBookingSlug(existing) ? existing : null, suggestedSlug }
    const slug = data?.slug
    if (!validBookingSlug(slug)) throw new functions.https.HttpsError('invalid-argument', 'Use 3–63 lowercase letters, numbers or single hyphens. Some names are reserved.')
    return defaultDb.runTransaction(async tx => {
      // Recheck live store membership, publication settings and both uniqueness
      // records inside the same transaction as the reservation.
      const [freshStore, freshMember, currentSettings, currentLink, claim, websites] = await Promise.all([
        tx.get(store), tx.get(members.doc(uid)), tx.get(storeSettings.doc(storeId)),
        tx.get(registry), tx.get(bookingSlugClaim(defaultDb, slug)),
        tx.get(storeSettings.where('websiteBuilder.slug', '==', slug).limit(20)),
      ])
      const role = freshMember.data()
      if (!freshStore.exists || role?.uid !== uid || role.role !== 'owner'
        || (role.storeId !== storeId && (!role.storeId || role.storeId !== freshStore.get('parentStoreId')))) {
        throw new functions.https.HttpsError('permission-denied', 'Only store owners can manage their booking link.')
      }
      const current = currentLink.get('slug')
      if (currentLink.exists) {
        if (current === slug && claimedBookingStore(claim.data(), slug) === storeId) return { slug }
        throw new functions.https.HttpsError('failed-precondition', 'This store already has a permanent booking link.')
      }
      if (currentSettings.get('publicBooking.enabled') === false) {
        throw new functions.https.HttpsError('failed-precondition', 'Turn on the public booking page before reserving a link.')
      }
      if (claim.exists || websites.size >= 20 || websites.docs.some(site =>
        site.id !== storeId && site.get('websiteBuilder.status') === 'published')) {
        throw new functions.https.HttpsError('already-exists', 'That booking link is already in use. Choose a different name.')
      }
      tx.create(bookingSlugClaim(defaultDb, slug), { slug, storeId })
      tx.create(registry, { slug, storeId })
      return { slug }
    })
  }
  if (action === 'health') {
    if (!owner) throw new functions.https.HttpsError('permission-denied', 'Only store owners can view integration diagnostics.')
    const [recent, settings] = await Promise.all([
      store.collection('integrationBookings').orderBy('createdAt', 'desc').limit(20).get(),
      defaultDb.collection('storeSettings').doc(storeId).get(),
    ])
    const website = recent.docs.find(doc => String(doc.get('sourceChannel') ?? '').includes('website'))
    const checkoutFailures = recent.docs.filter(doc => doc.get('paymentInitializationStatus') === 'failed').length
    const syncFailures = recent.docs.filter(doc => doc.get('syncStatus') === 'failed').length
    const routing = storeSnap.get('paymentRouting') ?? settings.get('paymentRouting')
    const routingConfigured = Boolean(routing?.paystackSubaccountCode || routing?.subaccountCode
      || storeSnap.get('paystackSubaccountCode') || settings.get('paystackSubaccountCode'))
    const reference = website?.get('reference')
    const outbox = typeof reference === 'string' ? await defaultDb.collection('notification_outbox')
      .where('storeId', '==', storeId).where('reference', '==', reference).limit(12).get() : null
    return {
      checked: recent.size, lastWebsiteBookingAtMs: website?.get('createdAt')?.toMillis?.() ?? null,
      checkoutFailures, syncFailures, routingConfigured,
      paymentVerified: Boolean(website?.get('paymentConfirmedAt')),
      emailDeliveryStatuses: [...new Set(outbox?.docs.map(doc => text(doc.get('status'), 80)).filter(Boolean) ?? [])],
    }
  }

  if (action === 'emailIssues') {
    const recent = await defaultDb.collection('notification_outbox').where('storeId', '==', storeId)
      .orderBy('createdAt', 'desc').limit(75).get()
    const outcomes = new Map<string, { bookingId: string; status: string }>()
    for (const doc of recent.docs) {
      const event = text(doc.get('eventType'), 80)
      const bookingId = text(doc.get('data.bookingId'), 220)
      if (!event.startsWith('booking.') || !bookingId || doc.get('recipientType') !== 'customer') continue
      const key = `${bookingId}/${event}`
      if (!outcomes.has(key)) outcomes.set(key, { bookingId, status: text(doc.get('status'), 80) })
    }
    return { bookingIds: [...new Set([...outcomes.values()].filter(row =>
      ['delivery_failed', 'webhook_error', 'queued_no_live_sender'].includes(row.status)).map(row => row.bookingId))] }
  }

  if (!bookingId) throw new functions.https.HttpsError('invalid-argument', 'Choose a booking.')
  const booking = store.collection('integrationBookings').doc(bookingId)
  const mirror = defaultDb.collection('integrationBookings').doc(bookingId)
  const activity = booking.collection('collaborationActivity')
  const bookingSnap = await booking.get()
  if (!bookingSnap.exists) throw new functions.https.HttpsError('not-found', 'Booking unavailable.')
  if (action === 'verify' || action === 'resend') {
    const assigned = bookingSnap.get('assignedStaffUid')
    if (!owner && assigned && assigned !== uid) {
      throw new functions.https.HttpsError('permission-denied', 'This booking is assigned to another team member.')
    }
    if (action === 'resend') {
      const requestId = identifier(data?.requestId)
      if (!requestId || requestId.length < 20) throw new functions.https.HttpsError('invalid-argument', 'Invalid email request.')
      const result = await resendBookingCustomerEmail(storeId, bookingId, bookingSnap.data()!, requestId, data?.kind)
      return { accepted: result.accepted === true }
    }
    return verifyBookingPaymentOnDemand(storeId, bookingId, bookingSnap.data()!)
  }
  if (action === 'load') {
    const [activitySnap, team] = await Promise.all([
      activity.orderBy('createdAt', 'desc').limit(20).get(),
      owner ? members.where('storeId', '==', storeId).limit(100).get() : null,
    ])
    return {
      assignedStaffUid: text(bookingSnap.get('assignedStaffUid'), 220),
      assignedStaffName: text(bookingSnap.get('assignedStaffName'), 160),
      canAssign: owner,
      team: team?.docs.flatMap(doc => {
        const row = doc.data()
        return row.uid === doc.id && ['staff', 'owner'].includes(row.role)
          ? [{ uid: doc.id, name: text(row.displayName ?? row.name ?? row.email, 160) || 'Team member' }]
          : []
      }) ?? [],
      activity: activitySnap.docs.map(doc => ({
        id: doc.id, message: doc.get('message'), actor: doc.get('actor'),
        createdAtMs: doc.get('createdAt')?.toMillis() ?? null,
      })),
    }
  }
  if (action !== 'note' && action !== 'assign') throw new functions.https.HttpsError('invalid-argument', 'Unknown booking action.')
  if (action === 'assign' && !owner) throw new functions.https.HttpsError('permission-denied', 'Only the store owner can assign bookings.')
  const targetUid = identifier(data?.staffUid)
  if (action === 'assign' && data?.staffUid && !targetUid) {
    throw new functions.https.HttpsError('invalid-argument', 'Select a current team member.')
  }
  const note = text(data?.note, 1500)
  if (action === 'note' && !note) throw new functions.https.HttpsError('invalid-argument', 'Enter an internal note.')
  await defaultDb.runTransaction(async tx => {
    const [current, mirrored] = await tx.getAll(booking, mirror)
    if (!current.exists) throw new functions.https.HttpsError('not-found', 'Booking unavailable.')
    // Team members can leave a handover note on unassigned bookings or their own assignments.
    if (!owner && current.get('assignedStaffUid') && current.get('assignedStaffUid') !== uid) {
      throw new functions.https.HttpsError('permission-denied', 'This booking is assigned to another team member.')
    }
    let message = note
    const now = admin.firestore.FieldValue.serverTimestamp()
    if (action === 'assign') {
      let name = ''
      if (targetUid) {
        const target = (await tx.get(members.doc(targetUid))).data()
        if (target?.uid !== targetUid || target.storeId !== storeId || !['staff', 'owner'].includes(target.role)) {
          throw new functions.https.HttpsError('invalid-argument', 'Select a team member from this store.')
        }
        name = text(target.displayName ?? target.name ?? target.email, 160) || 'Team member'
      }
      if ((current.get('assignedStaffUid') || '') === targetUid) return
      const patch = { assignedStaffUid: targetUid || null, assignedStaffName: name || null, assignmentUpdatedAt: now }
      tx.update(booking, patch)
      if (mirrored.get('storeId') === storeId) tx.update(mirror, patch)
      message = targetUid ? `Assigned to ${name}` : 'Assignment cleared'
    }
    tx.create(activity.doc(), {
      kind: action, message, actorUid: uid,
      actor: text(member?.displayName ?? member?.name, 120) || (owner ? 'Store owner' : 'Team member'),
      createdAt: now,
    })
  })
  return { ok: true }
})
