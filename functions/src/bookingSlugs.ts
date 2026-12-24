// Short booking links have a separate, server-owned namespace. A reservation is
// stable and never inferred by looking up a (potentially private) display name.
const reserved = new Set(['api', 'assets', 'book', 'login', 'robots', 'sitemap', 'favicon', 'bookings', 'settings', 'booking-directory'])
const safeId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,180}$/.test(value)
export const validBookingSlug = (value: unknown): value is string =>
  typeof value === 'string' && value.length >= 3 && value.length <= 63
  && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) && !reserved.has(value)
export function bookingSlugFromName(value: unknown) {
  const slug = typeof value === 'string'
    ? value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63).replace(/-+$/g, '')
    : ''
  return validBookingSlug(slug) ? slug : ''
}
export const bookingSlugClaim = (db: FirebaseFirestore.Firestore, slug: string) => db.collection('bookingCheckoutClaims').doc('publicBookingLinks').collection('aliases').doc('slug:' + slug)
export const bookingSlugForStore = (db: FirebaseFirestore.Firestore, storeId: string) => db.collection('bookingCheckoutClaims').doc('publicBookingLinks').collection('aliases').doc('store:' + storeId)
export function claimedBookingStore(data: FirebaseFirestore.DocumentData | undefined, slug: string) {
  return data?.slug === slug && safeId(data.storeId) ? data.storeId as string : ''
}
