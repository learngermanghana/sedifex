import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { memoryDb } from './memory-db'
import mcp from '../chatgpt-mcp'

const { auth, holder } = vi.hoisted(() => ({
  auth: { uid: 'owner', scope: 'services:read services:publish' },
  holder: { db: null as unknown },
}))
vi.mock('jose', () => ({
  createRemoteJWKSet: () => ({}),
  jwtVerify: async () => ({ payload: { sub: auth.uid, scope: auth.scope } }),
}))
vi.mock('../../../api/_firebase-admin.js', () => ({ db: () => holder.db, getAdmin: () => ({}) }))

const path = 'products/service'
const choices = { storeId: 'shop', serviceId: 'service', website: true, sedifexBook: false }
const seed = { storeId: 'shop', itemType: 'service', name: 'Consultation', category: 'General Services',
  price: 50, currency: 'GHS', durationMinutes: 30, isPublished: false, isWebsiteVisible: false, customFlag: 'preserve' }

function setup(row = seed) {
  const memory = memoryDb({
    'stores/shop': { ownerUid: 'owner', verified: true, eligibleForBuy: true, status: 'active' },
    'teamMembers/staff': { uid: 'staff', role: 'staff', storeId: 'shop' },
    [path]: row,
  })
  holder.db = memory.db
  return memory
}
async function call(name?: string, args: Record<string, unknown> = {}) {
  const response = { code: 200, payload: {} as any }
  const res = { setHeader: () => undefined,
    status: (code: number) => { response.code = code; return res },
    json: (data: unknown) => { response.payload = data; return res },
  }
  await mcp({ method: 'POST', headers: { authorization: 'Bearer fixture' },
    body: { jsonrpc: '2.0', id: 1, method: name ? 'tools/call' : 'tools/list',
      params: name ? { name, arguments: args } : undefined },
  } as any, res as any)
  return response
}
const preview = async (overrides = {}) => (await call('preview_service_publication', { ...choices, ...overrides })).payload.result?.structuredContent
const publish = async (previewRevision: unknown, overrides = {}) => call('publish_service', {
  ...choices, previewRevision, confirmed: true, requestId: 'publish_0001', ...overrides,
})
const toolMessage = (response: Awaited<ReturnType<typeof call>>) => response.payload.result?.content?.[0]?.text ?? response.payload.error?.message

describe('Service publication through the MCP endpoint', () => {
  beforeEach(() => {
    auth.uid = 'owner'; auth.scope = 'services:read services:publish'
    vi.stubEnv('SEDIFEX_MCP_OAUTH_ISSUER', 'https://issuer.example.test')
    vi.stubEnv('SEDIFEX_MCP_RESOURCE_URL', 'https://resource.example.test')
    vi.stubEnv('SEDIFEX_MCP_JWKS_URL', 'https://issuer.example.test/keys')
    vi.stubEnv('SEDIFEX_OAUTH_ISSUER', 'https://unused.example.test')
  })
  afterEach(() => vi.unstubAllEnvs())

  it('advertises a distinct write scope and does not let existing draft consent publish', async () => {
    setup()
    const tools = (await call()).payload.result.tools
    expect(tools.find((tool: any) => tool.name === 'publish_service')).toMatchObject({
      annotations: { readOnlyHint: false, destructiveHint: true }, securitySchemes: [{ type: 'oauth2', scopes: ['services:publish'] }],
    })
    const first = await preview()
    auth.scope = 'services:read services:write'
    expect((await publish(first.previewRevision)).code).toBe(403)
  })

  it('publishes an existing draft without changing its terms, verifies the saved state, and dedupes retries', async () => {
    const memory = setup()
    const first = await preview()
    expect(first).toMatchObject({ price: 50, currency: 'GHS', durationMinutes: 30, saved: false,
      after: { published: true, website: true, sedifexBook: false } })
    expect(memory.get(path)).toEqual(seed)
    const result = (await publish(first.previewRevision)).payload.result.structuredContent
    expect(result).toMatchObject({ saved: true, published: true, publicVisibilityVerified: false })
    expect(memory.get(path)).toMatchObject({ ...seed, status: 'published', isPublished: true, isWebsiteVisible: true,
      publicBookingEnabled: false, listingType: 'service', serviceKind: 'consultation', salesMode: 'book_now' })
    expect((await publish(first.previewRevision)).payload.result.structuredContent.duplicate).toBe(true)
    expect(toolMessage(await publish(first.previewRevision, { requestId: 'publish_0002' }))).toMatch(/missing or expired/)
  })

  it('allows Sedifex Book without switching on website visibility', async () => {
    const memory = setup()
    const alternate = { website: false, sedifexBook: true }
    const first = await preview(alternate)
    expect((await publish(first.previewRevision, alternate)).payload.result.structuredContent.saved).toBe(true)
    expect(memory.get(path)).toMatchObject({ isWebsiteVisible: false, publicBookingEnabled: true })
  })

  it.each([{ priceMinor: 1000 }, { amountMinor: 1000 }])('rejects a conflicting minor price for either destination: %j', async conflicting => {
    const draft = { ...seed, ...conflicting }
    const memory = setup(draft)
    for (const destination of [choices, { ...choices, website: false, sedifexBook: true }]) {
      expect(toolMessage(await call('preview_service_publication', destination))).toMatch(/exact saved price/)
    }
    expect(memory.get(path)).toEqual(draft)
  })

  it('allows matching minor prices and keeps quote-only services off Sedifex Book', async () => {
    setup({ ...seed, priceMinor: 5000, amountMinor: 5000, serviceKind: 'quote_request', salesMode: 'request_quote' })
    expect(await preview()).toMatchObject({ price: 50, saved: false })
    expect(toolMessage(await call('preview_service_publication', { ...choices, sedifexBook: true }))).toMatch(/Quote-only/)
  })

  it('rejects staff and rejects an owner targeting another tenant', async () => {
    const memory = setup()
    const first = await preview()
    auth.uid = 'staff'
    expect(toolMessage(await publish(first.previewRevision))).toMatch(/owner required/)
    expect(toolMessage(await call('preview_service_publication', choices))).toMatch(/owner required/)
    auth.uid = 'owner'
    memory.put('products/foreign', { ...seed, storeId: 'other' })
    expect(toolMessage(await call('preview_service_publication', { ...choices, serviceId: 'foreign' }))).toMatch(/not found/)
    expect(memory.get(path)).toEqual(seed)
  })

  it('rejects stale, expired, retargeted or unconfirmed previews', async () => {
    const memory = setup()
    const first = await preview()
    expect(toolMessage(await publish(first.previewRevision, { confirmed: false }))).toMatch(/invalid tool argument/i)
    expect(toolMessage(await publish(first.previewRevision, { sedifexBook: true }))).toMatch(/changed/)
    memory.put(path, { ...seed, price: 55 })
    expect(toolMessage(await publish(first.previewRevision))).toMatch(/changed/)
    const second = await preview()
    const savedPreview = 'chatgpt_service_publication_previews/' + second.previewRevision
    memory.put(savedPreview, { ...memory.get(savedPreview), expiresAt: new Date(0) })
    expect(toolMessage(await publish(second.previewRevision))).toMatch(/expired/)
    expect(memory.get(path)?.isPublished).toBe(false)
  })

  it('rejects invalid duration with the correct dashboard instruction', async () => {
    setup({ ...seed, durationMinutes: 0 })
    expect(toolMessage(await call('preview_service_publication', choices))).toMatch(/duration in Items → Edit service/)
  })
})
