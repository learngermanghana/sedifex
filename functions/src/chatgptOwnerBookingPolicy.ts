import { defaultDb } from './firestore'

export async function isSilentOwnerBooking(storeId: string, bookingId: string, ...records: Record<string, unknown>[]) {
  // Avoid extra reads for ordinary bookings. The channel field alone does not
  // authorize suppression: only the matching Admin-created marker does.
  if (!records.some(row => row.sourceChannel === 'chatgpt_owner_booking' || row.source_channel === 'chatgpt_owner_booking')) return false
  const marker = await defaultDb.collection('chatgpt_owner_booking_records').doc(bookingId).get()
  return marker.exists && marker.get('storeId') === storeId
}
