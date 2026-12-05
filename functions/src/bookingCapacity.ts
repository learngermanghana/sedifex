import { admin, defaultDb } from './firestore'

export async function releaseCancelledBookingCapacity(storeId: string, bookingId: string) {
  const store = defaultDb.collection('stores').doc(storeId)
  const bookingRef = store.collection('integrationBookings').doc(bookingId)
  const mirrorRef = defaultDb.collection('integrationBookings').doc(bookingId)
  return defaultDb.runTransaction(async tx => {
    const [booking, mirror] = await tx.getAll(bookingRef, mirrorRef)
    const data = booking.data()
    const slotId = data?.slotId ?? data?.slot_id
    const status = String(data?.bookingStatus ?? data?.booking_status ?? data?.status ?? '').trim().toLowerCase()
    if (!data || !['cancelled', 'canceled'].includes(status) || data.availabilitySlotReleasedAt
      || typeof slotId !== 'string' || !/^[A-Za-z0-9_-]{1,220}$/.test(slotId)) return false
    const slot = await tx.get(store.collection('integrationAvailabilitySlots').doc(slotId))
    if (!slot.exists) return false
    const seats = Math.max(0, Math.floor(Number(slot.get('seatsBooked')) || 0))
    const quantity = Math.max(1, Math.floor(Number(data.quantity) || 1))
    const now = admin.firestore.FieldValue.serverTimestamp()
    const patch = { availabilitySlotReleasedAt: now, previousSlotId: slotId, slotId: null, slot_id: null }
    tx.update(slot.ref, { seatsBooked: Math.max(0, seats - quantity), updatedAt: now })
    tx.update(bookingRef, patch)
    if (mirror.get('storeId') === storeId) tx.update(mirrorRef, patch)
    return true
  })
}
