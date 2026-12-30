import { createHash, randomUUID } from 'node:crypto'
import { FieldValue, Timestamp, type Firestore, type Transaction } from 'firebase-admin/firestore'
import { onlineBookingPolicy } from './chatgpt-online-booking-policy.js'
import { ownsStore } from './chatgpt-store-access.js'
import { ToolError } from './chatgpt-tools.js'

type Row = Record<string, unknown>
const str = (value: unknown) => typeof value === 'string' ? value.trim() : ''
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const fail = (reason: string): never => { throw new ToolError(reason) }
const manual = (reason: string): never => fail(reason + ' Open Items → Edit service.')
const string = { type: 'string' }
const proposal = { storeId: string, serviceId: string, name: { type: 'string', minLength: 1, maxLength: 220 },
  price: { type: 'number', minimum: 0, maximum: 100000000 } }
const required = ['storeId', 'serviceId']
function tool(name: string, description: string, properties: Row, required: string[], scope: string, readOnlyHint: boolean) {
  return { name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false },
    securitySchemes: [{ type: 'oauth2', scopes: [scope] }],
    annotations: { readOnlyHint, destructiveHint: !readOnlyHint, openWorldHint: !readOnlyHint } }
}
export const serviceDetailTools = [
  tool('preview_service_details', 'Preview an existing owned consultation service’s proposed name, price, or both. Use its exact service ID from list_services. Show before and after including currency and whether paid direct online bookings follow the store’s Paystack verification rule, then ask the owner to confirm. Does not save the catalog change. Existing bookings and checkout offers are not edited.', proposal, required, 'services:read', true),
  tool('update_service_details', 'Update only the exact name and/or price approved by the store owner after preview_service_details. Pass the same proposal, preview token and a stable requestId. Never confirm unseen details. Does not change the store’s paid-only booking setting, currency, availability, visibility, existing bookings or payment links. Never claim an independent website has updated.', { ...proposal, previewRevision: string, requestId: string, confirmed: {type:'boolean', enum:[true]} }, [...required,'previewRevision','requestId','confirmed'], 'services:edit', false),
]
const exactId = (value: unknown) => /^[\w-]{1,180}$/.test(str(value)) ? str(value) : fail('Invalid exact service or store ID')
const numericMoney = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) &&
  value >= 0 && value <= 100000000 && Math.abs(value * 100 - Math.round(value * 100)) < 0.00001
const rounded = (value: number) => Math.round(value * 100) / 100
const majorAliases = ['sellingPrice', 'salePrice', 'amount', 'fee', 'fullFee']
const minorAliases = ['priceMinor', 'amountMinor']
const linkFields = ['paymentLink','paymentLinkId','paymentLinkUrl','payLink','payLinkId','checkoutUrl','authorizationUrl','quickPayLink','quickPayLinkId']
const statusForManual = ['private','inactive','archived','deleted','removed','hidden']
const hasValue = (value: unknown) => value != null && value !== '' && value !== false
const supportedRate = (rate: Row, now = Date.now()) => {
  const observed = Date.parse(str(rate.fetchedAtIso))
  const usdToGhs = rate.usdToGhs, ghsToUsd = rate.ghsToUsd
  if (typeof usdToGhs !== 'number' || !Number.isFinite(usdToGhs) || usdToGhs <= 0 ||
      !Number.isFinite(observed) || observed > now || now - observed > 8 * 86_400_000) return null
  if (ghsToUsd != null && (typeof ghsToUsd !== 'number' || !Number.isFinite(ghsToUsd) || Math.abs(ghsToUsd * usdToGhs - 1) > 1e-6)) return null
  return { usdToGhs, ghsToUsd: 1 / usdToGhs, fetchedAtIso: str(rate.fetchedAtIso) }
}
const slug = (value: unknown) => str(value).toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'')
const shortId = (id: string) => (id.toLowerCase().replace(/[^a-z0-9]/g,'') || '000000').slice(-6)
function mirrors(data: Row, current: number, next: number, label: string) {
  const patch: Row = {}
  for (const key of majorAliases) if (data[key] != null) {
    if (data[key] !== current) manual(label + ' has inconsistent saved price fields.')
    patch[key] = next
  }
  for (const key of minorAliases) if (data[key] != null) {
    if (data[key] !== Math.round(current * 100)) manual(label + ' has inconsistent saved price fields.')
    patch[key] = Math.round(next * 100)
  }
  return patch
}
function displayAmounts(data: Row, price: number, nextPrice: number, currency: string, rateDoc: Row) {
  const convertedKey = currency === 'GHS' ? 'priceUsd' : 'priceGhs'
  const localKey = currency === 'GHS' ? 'priceGhs' : 'priceUsd'
  if (data[localKey] != null && data[localKey] !== price) manual('The local-currency price display differs from the saved price.')
  const rate = supportedRate(rateDoc)
  if (!rate && (currency === 'USD' || data[convertedKey] != null || data.exchangeRateUsdToGhs != null)) {
    manual('The exchange rate needed to update both price displays is unavailable.')
  }
  const converted = rate ? rounded(nextPrice * (currency === 'GHS' ? rate.ghsToUsd : rate.usdToGhs)) : null
  if (converted !== null && !numericMoney(converted)) manual('The converted price is outside the supported range.')
  return { [localKey]: nextPrice, [convertedKey]: converted, exchangeRateUsdToGhs: rate?.usdToGhs ?? null,
    exchangeRateUpdatedAt: rate?.fetchedAtIso ?? null }
}
async function calculate(db: Firestore, tx: Transaction | undefined, uid: string, storeId: string, serviceId: string, args: Row) {
  const storeRef = db.collection('stores').doc(storeId), ref = db.collection('products').doc(serviceId)
  const read = (r: typeof ref) => tx ? tx.get(r) : r.get()
  const [store, snap, settings] = await Promise.all([read(storeRef), read(ref), read(db.collection('storeSettings').doc(storeId))])
  if (!store.exists || !await ownsStore(db, store.data() || {}, storeId, uid, tx)) fail('Store owner required')
  const d = snap.data() || {}
  if (!snap.exists || d.storeId !== storeId || d.itemType !== 'service') return fail('Service not found')
  if ((d.listingType != null && d.listingType !== 'service') || statusForManual.includes(str(d.status).toLowerCase()) ||
      (d.serviceKind != null && d.serviceKind !== 'consultation') || (d.salesMode != null && d.salesMode !== 'book_now') ||
      d.enrollmentMode === 'scheduled' || (d.sourceProductId != null && d.sourceProductId !== serviceId)) {
    manual('Only simple consultation services can be edited safely here.')
  }
  const { name, price, currency } = d
  if (typeof name !== 'string' || !name.trim() || !numericMoney(price) || (currency !== 'GHS' && currency !== 'USD'))
    return manual('The current service name, price, or currency needs review.')
  if (args.name === undefined && args.price === undefined) fail('Provide a name, price, or both')
  const nextName = args.name === undefined ? name : str(args.name)
  const nextPrice = args.price === undefined ? price : args.price
  if (!nextName || nextName.length > 220 || /[\x00-\x1f\x7f]/.test(nextName) || !numericMoney(nextPrice)) return fail('Enter a valid name and/or price with no more than two decimals')
  const rename = nextName !== name, reprice = nextPrice !== price
  if (!rename && !reprice) fail('No service detail changed')
  if (reprice && ((price === 0) !== (nextPrice === 0))) manual('Moving between a free and a paid listing requires a checkout review.')
  if (linkFields.some(k => hasValue(d[k])) || d.allowDepositPayment === true || (d.depositAmount != null && d.depositAmount !== 0))
    manual('An existing payment offer or deposit needs review before changing service details.')
  const aliases = [...new Set([serviceId, serviceId.replace(/^draft-/i,''), 'draft-' + serviceId.replace(/^draft-/i,'')])].filter(Boolean)
  const slots = storeRef.collection('integrationAvailabilitySlots')
  const linked = slots.where('serviceId','in',aliases).limit(1)
  const legacy = slots.where('productId','in',aliases).limit(1)
  const [linkedSlots, legacySlots] = await Promise.all([tx ? tx.get(linked) : linked.get(), tx ? tx.get(legacy) : legacy.get()])
  if (!linkedSlots.empty || !legacySlots.empty) manual('A linked appointment or event slot may have its own price or title.')
  const publicId = d.publicListingId != null ? exactId(d.publicListingId) : /^draft-/i.test(serviceId)
    ? 'service-' + (slug(d.slug ?? name) || 'listing') + '-' + shortId(serviceId) : serviceId
  const listingRef = db.collection('publicListings').doc(publicId)
  const listing = await read(listingRef), display = listing.data() || {}
  const shouldProject = d.isMarketplaceVisible !== false && d.isPublished !== false &&
    (d.isPublished === true || str(d.status).toLowerCase() === 'published')
  if (rename && shouldProject && /^draft-/i.test(serviceId) && !d.publicListingId && !slug(d.slug))
    manual('Renaming may change the public listing address.')
  if (listing.exists !== shouldProject || (listing.exists && (display.storeId !== storeId ||
      display.sourceProductId !== serviceId || display.itemType !== 'service' ||
      display.name !== name || display.price !== price || display.currency !== currency)))
    manual('The saved service and its public listing do not agree.')
  if (typeof d.serviceName === 'string' && d.serviceName !== name) manual('Alternate saved service names do not agree.')
  if (listing.exists && (linkFields.some(k => hasValue(display[k])) || display.allowDepositPayment === true ||
      (display.depositAmount != null && display.depositAmount !== 0))) manual('The public listing has its own payment offer or deposit.')
  const rate = reprice ? (await read(db.collection('systemConfig').doc('currencyRates'))).data() || {} : {}
  const originalAliases = mirrors(d, price, nextPrice, 'This service')
  const listingAliases = listing.exists ? mirrors(display, price, nextPrice, 'The public listing') : {}
  const money = reprice ? displayAmounts(d, price, nextPrice, currency, rate) : {}
  if (reprice && listing.exists) displayAmounts(display, price, nextPrice, currency, rate)
  const patch = { ...(rename ? { name: nextName, ...(d.serviceName != null ? {serviceName:nextName} : {}) } : {}),
    ...(reprice ? { price:nextPrice, ...originalAliases, ...money } : {}) }
  const listingPatch = { ...(rename ? {name:nextName} : {}), ...(reprice ? {price:nextPrice, ...listingAliases,
    ...Object.fromEntries(Object.entries(money).filter(([key]) => display[key] != null))} : {}) }
  const projections = (data: Row) => ({ priceGhs: data.priceGhs ?? null, priceUsd: data.priceUsd ?? null })
  const before = {name, price, currency, ...projections(d)}
  const after = {name:nextName, price:nextPrice, currency, ...projections({...d, ...money})}
  const bookingPolicy = onlineBookingPolicy(settings.data() || {})
  const serviceBookingPolicy = { ...bookingPolicy, thisServiceRequiresVerifiedPayment: price > 0 && bookingPolicy.paidOnlineBookingsOnly }
  const fingerprint = hash([uid,storeId,serviceId, args.name ?? null,args.price ?? null, serviceBookingPolicy,
    snap.updateTime ? [snap.updateTime.seconds, snap.updateTime.nanoseconds] : d.updatedAt ?? null,
    listing.updateTime ? [listing.updateTime.seconds, listing.updateTime.nanoseconds] : display.updatedAt ?? null, publicId, before, after, patch, listingPatch])
  return { ref, listingRef: listing.exists ? listingRef : null, patch, listingPatch, before, after, fingerprint, bookingPolicy: serviceBookingPolicy }
}
export async function executeServiceDetailTool(db: Firestore, name: string, args: Row, uid?: string): Promise<Row> {
  if (!uid) return fail('Connect Sedifex first')
  const storeId = exactId(args.storeId), serviceId = exactId(args.serviceId)
  const previews = db.collection('chatgpt_service_edit_previews')
  if (name === 'preview_service_details') {
    const change = await calculate(db, undefined, uid, storeId, serviceId, args)
    const previewRevision = randomUUID(), expiresAtMs = Date.now() + 10 * 60_000
    await previews.doc(previewRevision).create({ fingerprint: change.fingerprint, expiresAt: Timestamp.fromMillis(expiresAtMs) })
    return { storeId, serviceId, before: change.before, after: change.after, previewRevision,
      expiresAt: new Date(expiresAtMs).toISOString(), saved: false, affectsExistingBookings: false, bookingPolicy: change.bookingPolicy }
  }
  if (args.confirmed !== true || !/^[\w-]{8,100}$/.test(str(args.requestId)) ||
      !/^[a-f0-9-]{36}$/.test(str(args.previewRevision))) return fail('A fresh preview and explicit approval with a stable request ID are required')
  const preview = previews.doc(str(args.previewRevision))
  const request = db.collection('chatgpt_tool_requests').doc(hash([uid, storeId, name, args.requestId]))
  const requestFingerprint = hash(Object.keys(args).sort().map(key => [key,args[key]]))
  const result = await db.runTransaction(async tx => {
    const [owner, previous] = await Promise.all([tx.get(db.collection('stores').doc(storeId)), tx.get(request)])
    if (!owner.exists || !await ownsStore(db, owner.data() || {}, storeId, uid, tx)) fail('Store owner required')
    if (previous.exists) {
      if (previous.data()?.fingerprint !== requestFingerprint) fail('Request ID already used with different details')
      return {...previous.data()?.result,duplicate:true} as Row
    }
    const receipt = (await tx.get(preview)).data()
    if (!(receipt?.expiresAt instanceof Timestamp) || receipt.expiresAt.toMillis() <= Date.now())
      fail('Preview is missing or expired; review again')
    const change = await calculate(db, tx, uid, storeId, serviceId, args)
    if (receipt?.fingerprint !== change.fingerprint) fail('The service, public listing, price projection or booking policy changed; review again')
    const timestamp = FieldValue.serverTimestamp()
    tx.update(change.ref, {...change.patch, updatedAt:timestamp})
    if (change.listingRef) tx.update(change.listingRef, {...change.listingPatch,updatedAt:timestamp})
    tx.delete(preview)
    const outcome = {storeId,serviceId,before:change.before,after:change.after,saved:true,affectsExistingBookings:false,
      publicProjectionSaved: !!change.listingRef, externalWebsiteVerified:false, bookingPolicy: change.bookingPolicy, bookingPolicyChanged: false}
    tx.create(request,{uid,storeId,fingerprint:requestFingerprint,result:outcome,createdAt:timestamp})
    return outcome
  })
  const saved = (await db.collection('products').doc(serviceId).get()).data() || {}
  const after = result.after as Row
  const matches = saved.storeId === storeId && saved.itemType === 'service' &&
    saved.name === after.name && saved.price === after.price && saved.currency === after.currency &&
    (saved.priceGhs ?? null) === after.priceGhs && (saved.priceUsd ?? null) === after.priceUsd
  return { ...result, saved: matches, ...(matches ? {} : {
    publicProjectionSaved: false,
    message: 'The current service no longer matches this saved revision. Review it again before acting.',
  }) }
}

