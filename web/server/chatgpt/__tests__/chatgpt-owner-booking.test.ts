import { createHash, generateKeyPairSync } from 'node:crypto'
import { SignJWT } from 'jose'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { memoryDb } from './memory-db'
const mock = vi.hoisted(() => ({ db: undefined as any }))
vi.mock('../../../api/_firebase-admin.js', () => ({ db: () => mock.db, getAdmin: () => ({}) }))
vi.mock('firebase-admin/auth', () => ({ getAuth: () => ({ getUser: async () => ({ disabled: false, tokensValidAfterTime: '2020-01-01T00:00:00Z' }) }) }))
vi.mock('jose', async original => {
  const jose = await original<typeof import('jose')>()
  return { ...jose, createRemoteJWKSet: () => async () => publicKey }
})
import handler from '../chatgpt-mcp'

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const issuer = 'https://owner-booking.test', resource = issuer + '/api/chatgpt-mcp'
const bookingSlot = 'stores/pilot-shop/integrationAvailabilitySlots/open-slot'
const servicePath = 'products/pilot-service'
const selection = { storeId: 'pilot-shop', serviceId: 'pilot-service', slotId: 'open-slot' }
const args = { ...selection, customerName: 'Test Guest', customerEmail: 'pilot@example.test' }
const details = { serviceId: 'pilot-service', storeId: 'pilot-shop', startAt: '2099-08-06T14:00:00Z', endAt: '2099-08-06T14:30:00Z', timezone: 'Africa/Accra', status: 'open', capacity: 1, seatsBooked: 0 }
const roles = 'merchant-bookings:read merchant-bookings:write owner-bookings:create'
let m: ReturnType<typeof memoryDb>
const key = (user: string) => createHash('sha256').update(user).digest('hex')
beforeEach(() => {
  m = memoryDb({
    'stores/pilot-shop': { ownerUid: 'shop-owner' },
    'stores/other-shop': { ownerUid: 'different-owner' },
    'teamMembers/staff': { uid: 'staff', role: 'staff', status: 'active', storeId: 'pilot-shop' },
    [servicePath]: { storeId: 'pilot-shop', name: 'Sample appointment', itemType: 'service', durationMinutes: 30, price: 80, currency: 'GHS' },
    [bookingSlot]: details,
    'stores/pilot-shop/integrationAvailabilitySlots/fake-alias': { ...details, serviceId: 'draft-pilot-service' },
    'stores/pilot-shop/integrationAvailabilitySlots/wrong-length': { ...details, endAt: '2099-08-06T15:30:00Z' },
    'stores/pilot-shop/integrationAvailabilitySlots/other-zone': { ...details, timezone: 'Europe/Berlin' },
  })
  for (const uid of ['shop-owner','staff','different-owner']) m.put('chatgpt_oauth_sessions/' + key(uid), { uid, expiresAt: Date.now() + 600_000, authTime: Date.now() })
  mock.db = m.db
  for (const [name, value] of Object.entries({ SEDIFEX_OAUTH_ISSUER: issuer, SEDIFEX_MCP_OAUTH_ISSUER: issuer, SEDIFEX_MCP_RESOURCE_URL: resource,
    SEDIFEX_MCP_JWKS_URL: issuer + '/jwks', SEDIFEX_MCP_OWNER_BOOKING_ENABLED: 'true' })) vi.stubEnv(name, value)
})
afterEach(() => vi.unstubAllEnvs())
async function token(uid = 'shop-owner', scope = roles) {
  return new SignJWT({ scope, sid: key(uid) }).setProtectedHeader({ alg: 'RS256' }).setIssuer(issuer).setAudience(resource)
    .setSubject(uid).setExpirationTime('5m').sign(privateKey)
}
async function call(name: string, input: Record<string, unknown>, credential: string) {
  const response: any = { statusCode: 200, body: undefined, setHeader: () => {}, status(n: number) { this.statusCode = n; return this }, json(value: any) { this.body = value } }
  await handler({ method: 'POST', headers: { authorization: 'Bearer ' + credential },
    body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: input } } } as any, response)
  return response
}
const output = (r: Awaited<ReturnType<typeof call>>) => r.body.result?.structuredContent
const isError = (r: Awaited<ReturnType<typeof call>>) => r.body.result?.isError
async function preview(credential: string, input = args) {
  const value = output(await call('preview_owner_booking', input, credential))
  expect(value?.previewRevision).toBeTypeOf('string')
  return { ...input, previewRevision: value.previewRevision, confirmed: true, requestId: 'test-request-1' }
}

describe('owner books for a guest via the authenticated MCP entry point', () => {
  it('lists exact Sedifex slots, previews one contact, and creates one pending booking plus a mirror', async () => {
    const owner = await token()
    const listed = output(await call('list_owner_booking_slots', { storeId: selection.storeId, serviceId: selection.serviceId }, owner))
    expect(listed.slots.map((s: any) => s.slotId)).toEqual(['open-slot'])
    expect(listed.directWebsiteAppointmentsSupported).toBe(false)
    const setup = await preview(owner)
    expect(m.get(bookingSlot)?.seatsBooked).toBe(0)
    const previewPath = 'chatgpt_owner_booking_previews/' + setup.previewRevision
    expect(JSON.stringify(m.get(previewPath))).not.toContain('pilot@example.test')
    const saved = output(await call('create_owner_booking', setup, owner))
    expect(saved).toMatchObject({ serviceName: 'Sample appointment', date: '2099-08-06', time: '14:00', timezone: 'Africa/Accra',
      amount: 80, currency: 'GHS', bookingStatus: 'pending_approval', paymentCollected: false, notificationSent: false, checkoutCreated: false })
    const booking = m.get('stores/pilot-shop/integrationBookings/' + saved.bookingId)!
    expect(booking).toMatchObject({ customer: { name: 'Test Guest', email: 'pilot@example.test', phone: null }, createdBy: 'shop-owner', paymentStatus: 'pending' })
    expect(booking).not.toHaveProperty('customerId')
    expect(booking).not.toHaveProperty('customerUid')
    expect(booking).not.toHaveProperty('checkoutUrl')
    expect(m.get('integrationBookings/' + saved.bookingId)).toEqual(booking)
    expect(m.get('chatgpt_owner_booking_records/' + saved.bookingId)?.storeId).toBe('pilot-shop')
    expect(m.get(previewPath)).toBeUndefined()
    expect(output(await call('create_owner_booking', setup, owner))).toMatchObject({ bookingId: saved.bookingId, duplicate: true })
    expect(m.get(bookingSlot)?.seatsBooked).toBe(1)
    expect(m.entries().filter(([path]) => /customer|notification|paymentLinks/i.test(path))).toHaveLength(0)
    const bookingArgs = { storeId: selection.storeId, source: 'storeBookings', bookingId: saved.bookingId }
    const current = output(await call('get_store_booking', bookingArgs, owner))
    const cancelled = output(await call('manage_store_booking', { ...bookingArgs, expectedRevision: current.revision,
      action: 'cancel', confirmed: true, requestId: 'cancel-pilot-1' }, owner))
    expect(cancelled).toMatchObject({ status: 'cancelled', slotId: null })
    expect(m.get('integrationBookings/' + saved.bookingId)).toHaveProperty('availabilitySlotReleasedAt')
    expect(m.get(bookingSlot)?.seatsBooked).toBe(0)
  })

  it('requires the pilot gate, OAuth scope, correct owner, valid contact and explicit approval', async () => {
    const owner = await token()
    const staff = await token('staff'), unrelated = await token('different-owner')
    const oldScope = await token('shop-owner', 'merchant-bookings:read')
    const setup = await preview(owner)
    expect((await call('create_owner_booking', setup, oldScope)).statusCode).toBe(403)
    for (const stranger of [staff, unrelated]) {
      expect(isError(await call('preview_owner_booking', args, stranger))).toBe(true)
      expect(isError(await call('create_owner_booking', setup, stranger))).toBe(true)
    }
    expect(isError(await call('preview_owner_booking', { ...args, customerPhone: '0123456789' }, owner))).toBe(true)
    expect((await call('create_owner_booking', { ...setup, confirmed: false }, owner)).body.error.code).toBe(-32602)
    expect(isError(await call('create_owner_booking', { ...setup, customerEmail: 'other@example.test' }, owner))).toBe(true)
    vi.stubEnv('SEDIFEX_MCP_OWNER_BOOKING_ENABLED', 'false')
    expect(isError(await call('create_owner_booking', setup, owner))).toBe(true)
    expect(m.get(bookingSlot)?.seatsBooked).toBe(0)
  })

  it('rejects price drift, expired approval and a competing reservation in the same slot', async () => {
    const owner = await token()
    const one = await preview(owner)
    const two = { ...(await preview(owner, { ...args, customerEmail: 'second@example.test' })), requestId: 'test-request-2' }
    const before = m.get(servicePath)!
    m.put(servicePath, { ...before, price: 200 })
    expect(isError(await call('create_owner_booking', one, owner))).toBe(true)
    m.put(servicePath, before)
    const path = 'chatgpt_owner_booking_previews/' + one.previewRevision, approval = m.get(path)!
    m.put(path, { ...approval, expiresAt: new Date(0) })
    expect(isError(await call('create_owner_booking', one, owner))).toBe(true)
    m.put(path, approval)
    const outcomes = await Promise.all([call('create_owner_booking', one, owner), call('create_owner_booking', two, owner)])
    expect(outcomes.filter(r => r.body.result.isError)).toHaveLength(1)
    expect(outcomes.filter(r => output(r)?.bookingId)).toHaveLength(1)
    expect(m.get(bookingSlot)?.seatsBooked).toBe(1)
  })
})
