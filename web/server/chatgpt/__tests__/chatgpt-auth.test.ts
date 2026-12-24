import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'
import { generateKeyPairSync, createHash } from 'node:crypto'
import { jwtVerify } from 'jose'
import { memoryDb } from './memory-db'
const mock = vi.hoisted(() => ({ db: undefined as any, user: { uid: 'customer', disabled: false, tokensValidAfterTime: '2020-01-01T00:00:00Z' } }))
vi.mock('../../../api/_firebase-admin.js', () => ({ db: () => mock.db, getAdmin: () => ({}) }))
vi.mock('firebase-admin/auth', () => ({ getAuth: () => ({ getUser: async () => mock.user, verifyIdToken: async () => ({ uid: mock.user.uid, auth_time: Math.floor(Date.now() / 1000) }) }) }))
// Use real JWT signing and verification, but avoid external JWKS network calls.
vi.mock('jose', async importOriginal => {
  const actual = await importOriginal<typeof import('jose')>()
  return { ...actual, createRemoteJWKSet: () => async () => publicKey }
})
import authorize from '../chatgpt-oauth-authorize'
import token from '../chatgpt-oauth-token'
import revoke from '../chatgpt-oauth-revoke'
import mcp from '../chatgpt-mcp'
import metadata from '../chatgpt-oauth-metadata'
import { clearSedifexClientMetadataCacheForTests } from '../chatgpt-oauth-client'
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const issuer = 'https://sedifex.example', resource = issuer + '/api/chatgpt-mcp'
function response() {
  const r: any = { statusCode: 200, headers: {}, body: undefined, setHeader: (k: string, v: string) => { r.headers[k] = v }, status: (n: number) => { r.statusCode = n; return r }, json: (body: any) => { r.body = body; return r }, end: () => r, redirect: (code: number, url: string) => { r.statusCode = code; r.body = url; return r } }
  return r
}
async function call(handler: any, body: any, authorization?: string) {
  const res = response(); await handler({ method: 'POST', body, headers: { authorization }, query: {} }, res); return res
}
const sha = (s: string) => createHash('sha256').update(s).digest('base64url')
const verifier = 'a'.repeat(43)
async function connect(scope = 'bookings:read bookings:write') {
  const authorization = await call(authorize, { client_id: 'client', redirect_uri: 'https://chatgpt.example/callback?existing=1', code_challenge: sha(verifier), code_challenge_method: 'S256', scope, state: 'state', resource }, 'Bearer firebase-token')
  expect(authorization.statusCode).toBe(200)
  const url = new URL(authorization.body.redirect_url)
  expect(url.searchParams.get('existing')).toBe('1')
  const body = { grant_type: 'authorization_code', code: url.searchParams.get('code'), code_verifier: verifier, client_id: 'client', redirect_uri: 'https://chatgpt.example/callback?existing=1', resource }
  const result = await call(token, body)
  return { result, body }
}
beforeEach(() => {
  mock.db = memoryDb().db; mock.user.uid = 'customer'; mock.user.disabled = false
  for (const [k, v] of Object.entries({ SEDIFEX_OAUTH_ISSUER: issuer, SEDIFEX_MCP_OAUTH_ISSUER: issuer, SEDIFEX_MCP_RESOURCE_URL: resource, SEDIFEX_MCP_JWKS_URL: issuer + '/jwks', SEDIFEX_OAUTH_PRIVATE_KEY: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(), SEDIFEX_OAUTH_KEY_ID: 'test', SEDIFEX_OAUTH_CLIENT_ID: 'client', SEDIFEX_OAUTH_REDIRECT_URI: 'https://chatgpt.example/callback?existing=1', SEDIFEX_MCP_TEST_UIDS: 'customer' })) vi.stubEnv(k, v)
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  clearSedifexClientMetadataCacheForTests()
})
describe('OAuth and MCP authorization', () => {
  it('advertises ChatGPT CIMD and issuer-bound OAuth callbacks', async () => {
    const r = response()
    metadata({ method: 'GET' } as any, r)
    expect(r.body.client_id_metadata_document_supported).toBe(true)
    expect(r.body.authorization_response_iss_parameter_supported).toBe(true)
    expect(r.body.token_endpoint_auth_methods_supported).toContain('none')
  })
  it('authorizes verified stable ChatGPT CIMD client with PKCE, issuer and token exchange', async () => {
    const clientId = 'https://chatgpt.com/oauth/client.json'
    const redirectUri = 'https://chatgpt.com/connector_platform_oauth_redirect'
    const fetchMetadata = vi.fn(async () => ({
      ok: true, text: async () => JSON.stringify({
        client_id: clientId, redirect_uris: [redirectUri],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'],
        token_endpoint_auth_method: 'private_key_jwt',
      }),
    }))
    vi.stubGlobal('fetch', fetchMetadata)
    vi.stubEnv('SEDIFEX_OAUTH_CLIENT_ID', '')
    const body = { response_type: 'code', client_id: clientId, redirect_uri: redirectUri,
      code_challenge: sha(verifier), code_challenge_method: 'S256',
      scope: 'stores:read services:read', state: 'state-1', resource }
    const granted = await call(authorize, body, 'Bearer firebase-token')
    expect(granted.statusCode).toBe(200)
    const destination = new URL(granted.body.redirect_url)
    expect(destination.origin + destination.pathname).toBe(redirectUri)
    expect(destination.searchParams.get('iss')).toBe(issuer)
    expect(destination.searchParams.get('state')).toBe('state-1')
    expect(fetchMetadata).toHaveBeenCalledTimes(1)
    const exchange = await call(token, { grant_type: 'authorization_code',
      code: destination.searchParams.get('code'), client_id: clientId,
      redirect_uri: redirectUri, code_verifier: verifier, resource })
    expect(exchange.statusCode).toBe(200)
    const { payload } = await jwtVerify(exchange.body.access_token, publicKey, { issuer, audience: resource })
    expect(payload.sub).toBe('customer')
    expect(payload.scope).toBe('stores:read services:read')
    const refreshed = await call(token, { grant_type: 'refresh_token',
      client_id: clientId, refresh_token: exchange.body.refresh_token, resource })
    expect(refreshed.statusCode).toBe(200)
    expect(refreshed.body.refresh_token).not.toBe(exchange.body.refresh_token)
    expect((await call(revoke, { client_id: clientId, token: refreshed.body.refresh_token })).statusCode).toBe(200)
    expect((await call(token, { grant_type: 'refresh_token',
      client_id: clientId, refresh_token: refreshed.body.refresh_token, resource })).statusCode).toBe(400)
  })
  it('supports callback-ID-specific CIMD when ChatGPT publishes a matching verified document', async () => {
    const clientId = 'https://chatgpt.com/oauth/testcallbackid2026/client.json'
    const redirectUri = 'https://chatgpt.com/connector/oauth/testcallbackid2026'
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true,
      text: async () => JSON.stringify({ client_id: clientId, redirect_uris: [redirectUri],
        grant_types: ['authorization_code'], response_types: ['code'],
        token_endpoint_auth_methods_supported: ['none'] }) })))
    const granted = await call(authorize, { client_id: clientId, redirect_uri: redirectUri,
      code_challenge: sha(verifier), code_challenge_method: 'S256',
      scope: 'bookings:read', state: 'state', resource }, 'Bearer firebase')
    expect(granted.statusCode).toBe(200)
    expect(new URL(granted.body.redirect_url).searchParams.get('iss')).toBe(issuer)
  })
  it('rejects unverified CIMD metadata, spoofed clients, redirect substitution and resource mismatch', async () => {
    const clientId = 'https://chatgpt.com/oauth/client.json'
    const redirectUri = 'https://chatgpt.com/connector_platform_oauth_redirect'
    const candidate = { client_id: clientId, redirect_uri: redirectUri,
      code_challenge: sha(verifier), code_challenge_method: 'S256',
      scope: 'stores:read', state: 'state', resource }
    const fetchMetadata = vi.fn(async () => ({ ok: true,
      text: async () => JSON.stringify({ client_id: 'https://attacker.example/oauth',
        redirect_uris: [redirectUri], grant_types: ['authorization_code'], response_types: ['code'],
        token_endpoint_auth_methods_supported: ['none'] }) }))
    vi.stubGlobal('fetch', fetchMetadata)
    expect((await call(authorize, candidate, 'Bearer firebase')).statusCode).toBe(400)
    expect((await call(authorize, { ...candidate,
      client_id: 'https://attacker.example/oauth/client.json' }, 'Bearer firebase')).statusCode).toBe(400)
    expect((await call(authorize, { ...candidate,
      redirect_uri: 'https://attacker.example/oauth' }, 'Bearer firebase')).statusCode).toBe(400)
    expect((await call(authorize, { ...candidate,
      resource: 'https://attacker.example/mcp' }, 'Bearer firebase')).statusCode).toBe(400)
    expect(fetchMetadata).toHaveBeenCalledTimes(1)
  })
  it('exchanges one-time PKCE codes for scoped tokens and rotates refresh tokens', async () => {
    const { result, body } = await connect()
    expect(result.statusCode).toBe(200)
    const { payload } = await jwtVerify(result.body.access_token, publicKey, { issuer, audience: resource })
    expect(payload.sub).toBe('customer'); expect(payload.scope).toBe('bookings:read bookings:write')
    expect((await call(token, body)).statusCode).toBe(400)
    const refreshBody = { grant_type: 'refresh_token', refresh_token: result.body.refresh_token, client_id: 'client', resource }
    const refreshed = await call(token, refreshBody)
    expect(refreshed.statusCode).toBe(200); expect(refreshed.body.refresh_token).not.toBe(result.body.refresh_token)
    expect((await call(token, refreshBody)).statusCode).toBe(400)
  })
  it('rejects incorrect PKCE and never grants undeclared scopes', async () => {
    const authorization = await call(authorize, { client_id: 'client', redirect_uri: process.env.SEDIFEX_OAUTH_REDIRECT_URI, code_challenge: sha(verifier), code_challenge_method: 'S256', scope: 'bookings:read', state: 'state', resource }, 'Bearer firebase')
    const code = new URL(authorization.body.redirect_url).searchParams.get('code')
    const body = { grant_type: 'authorization_code', client_id: 'client', redirect_uri: process.env.SEDIFEX_OAUTH_REDIRECT_URI, code, code_verifier: 'b'.repeat(43), resource }
    expect((await call(token, body)).statusCode).toBe(400)
    expect((await call(token, { ...body, code_verifier: verifier })).statusCode).toBe(200)
    expect((await call(authorize, { client_id: 'client', redirect_uri: process.env.SEDIFEX_OAUTH_REDIRECT_URI, code_challenge: sha(verifier), code_challenge_method: 'S256', scope: 'admin:all', state: 'state', resource }, 'Bearer firebase')).body.error).toBe('invalid_scope')
  })
  it('enforces missing authentication, scope, disabled users and revocation', async () => {
    const { result } = await connect()
    const read = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_my_bookings', arguments: { storeId: 'shop' } } }
    expect((await call(mcp, read)).statusCode).toBe(401)
    expect((await call(mcp, read, 'Bearer ' + result.body.access_token)).body.result.structuredContent.bookings).toEqual([])
    const blogRead = { ...read, params: { name: 'list_blog_posts', arguments: { storeId: 'shop' } } }
    expect((await call(mcp, blogRead, 'Bearer ' + result.body.access_token)).statusCode).toBe(403)
    mock.user.disabled = true
    expect((await call(mcp, read, 'Bearer ' + result.body.access_token)).statusCode).toBe(401)
    mock.user.disabled = false
    vi.stubEnv('SEDIFEX_MCP_TEST_UIDS', '')
    expect((await call(mcp, read, 'Bearer ' + result.body.access_token)).statusCode).toBe(200)
    vi.stubEnv('SEDIFEX_MCP_TEST_UIDS', 'customer')
    expect((await call(revoke, { client_id: 'client', token: result.body.refresh_token })).statusCode).toBe(200)
    expect((await call(mcp, read, 'Bearer ' + result.body.access_token)).statusCode).toBe(401)
    expect((await call(token, { grant_type: 'refresh_token', refresh_token: result.body.refresh_token, client_id: 'client' })).statusCode).toBe(400)
  })
  it('allows accounts outside the former pilot list to connect, refresh and use their bookings', async () => {
    vi.stubEnv('SEDIFEX_MCP_TEST_UIDS', 'another-account')
    const { result } = await connect()
    expect(result.statusCode).toBe(200)
    const refreshed = await call(token, { grant_type: 'refresh_token', refresh_token: result.body.refresh_token, client_id: 'client', resource })
    expect(refreshed.statusCode).toBe(200)
    const request = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_my_bookings', arguments: { storeId: 'shop' } } }
    expect((await call(mcp, request, 'Bearer ' + refreshed.body.access_token)).statusCode).toBe(200)
  })
  it('requires the new inventory scope and checks store ownership', async () => {
    mock.db = memoryDb({ 'stores/shop': { ownerUid: 'customer' } }).db
    const request = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_inventory', arguments: { storeId: 'shop' } } }
    const oldScope = await connect('bookings:read')
    expect((await call(mcp, request, 'Bearer ' + oldScope.result.body.access_token)).statusCode).toBe(403)
    const newScope = await connect('inventory:read')
    expect((await call(mcp, request, 'Bearer ' + newScope.result.body.access_token)).body.result.structuredContent.items).toEqual([])
  })
  it('requires inventory:write consent to create a product and confirms it stays a draft', async () => {
    mock.db = memoryDb({ 'stores/shop': { ownerUid: 'customer', currency: 'GHS' } }).db
    const request = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'create_product', arguments: { storeId: 'shop', name: 'Trial Product', category: 'General Products', price: 15, currency: 'GHS', stockCount: 3, confirmed: true, requestId: 'create-product-1' } } }
    const oldScope = await connect('inventory:read')
    expect((await call(mcp, request, 'Bearer ' + oldScope.result.body.access_token)).statusCode).toBe(403)
    const writeScope = await connect('inventory:write')
    const created = await call(mcp, request, 'Bearer ' + writeScope.result.body.access_token)
    expect(created.statusCode).toBe(200)
    expect(created.body.result.structuredContent).toMatchObject({name:'Trial Product',published:false,status:'draft'})
    const noConfirmation = { ...request, params: { ...request.params, arguments: { ...request.params.arguments, confirmed: false, requestId: 'create-product-2' } } }
    expect((await call(mcp, noConfirmation, 'Bearer ' + writeScope.result.body.access_token)).body.error.code).toBe(-32602)
  })
  it('previews and saves navigation through MCP with separate OAuth consent and explicit confirmation', async () => {
    const db = memoryDb({ 'stores/shop': { ownerUid: 'customer' } })
    mock.db = db.db
    const run = (name: string, args: Record<string, unknown>, token: string) => call(mcp, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, 'Bearer ' + token)
    const { result: read } = await connect('navigation:read')
    const { result: both } = await connect('navigation:read navigation:write')
    const change = { storeId: 'shop', show: ['donor-management'] }
    const preview = await run('preview_store_navigation', change, read.body.access_token)
    expect(preview.body.result.structuredContent).toMatchObject({ saved: false })
    expect(db.get('storeSettings/shop')).toBeUndefined()
    const update = { ...change, previewRevision: preview.body.result.structuredContent.previewRevision, requestId: 'nav_mcp_001', confirmed: true }
    expect((await run('update_store_navigation', update, read.body.access_token)).statusCode).toBe(403)
    expect((await run('update_store_navigation', { ...update, confirmed: false }, both.body.access_token)).body.error.code).toBe(-32602)
    expect((await run('update_store_navigation', update, both.body.access_token)).body.result.structuredContent.saved).toBe(true)
    expect(db.get('storeSettings/shop')?.navigation.enabledModules).toContain('donor-management')
  })
  it('previews and saves selected service appointment hours through the owner MCP endpoint', async () => {
    const db = memoryDb({
      'stores/shop': { ownerUid: 'customer' },
      'products/draft-consult': { storeId: 'shop', itemType: 'service', name: 'Consultation', price: 100 },
      'products/coach': { storeId: 'shop', itemType: 'service', name: 'Coaching', price: 80 },
      'stores/shop/integrationBookings/prior': { serviceId: 'consult', bookingTime: '09:00' },
      'storeSettings/shop': { navigation: { industry: 'shop' }, publicBooking: { enabled: true, availability: {
        start: '09:00', end: '17:00', duration: 30, blockedDates: ['2099-09-04'], enforceWebsiteAvailability: false,
        serviceOverrides: { consult: { duration: 45 }, other: { start: '10:00', end: '14:00' } },
      } } },
    })
    mock.db = db.db
    const run = (name: string, args: Record<string, unknown>, token: string) => call(mcp, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, 'Bearer ' + token)
    const { result: read } = await connect('service-hours:read')
    const { result: both } = await connect('service-hours:read service-hours:write')
    const readToken = read.body.access_token, writeToken = both.body.access_token
    const init = db.get('storeSettings/shop')!
    const current = await run('get_service_appointment_hours', { storeId: 'shop', serviceIds: ['draft-consult'] }, readToken)
    expect(current.body.result.structuredContent).toMatchObject({ timezone: 'Africa/Accra', enforcedForWebsite: false, services: [{ before: { duration: 45 } }] })
    const change = { storeId: 'shop', changes: [{ serviceId: 'draft-consult', days: [5, 1], start: '10:00' }, { serviceId: 'coach', end: '16:00' }] }
    const preview = (await run('preview_service_appointment_hours', change, readToken)).body.result.structuredContent
    expect(preview).toMatchObject({ saved: false, services: [
      { serviceId: 'coach', before: { end: '17:00' }, after: { end: '16:00' } },
      { serviceId: 'draft-consult', before: { duration: 45, start: '09:00' }, after: { duration: 45, days: [1, 5], start: '10:00' } },
    ] })
    expect(db.get('storeSettings/shop')).toEqual(init)
    const previewRef = 'chatgpt_service_hours_previews/' + preview.previewRevision
    const savedPreview = db.get(previewRef)!
    const payload = { storeId: 'shop', changes: preview.changes, previewRevision: preview.previewRevision, requestId: 'service_hours_mcp_01', confirmed: true }
    expect((await run('update_service_appointment_hours', payload, readToken)).statusCode).toBe(403)
    expect((await run('update_service_appointment_hours', { ...payload, confirmed: false }, writeToken)).body.error.code).toBe(-32602)
    const tampered = await run('update_service_appointment_hours', { ...payload, changes: [{ serviceId: 'coach', end: '15:00' }] }, writeToken)
    expect(tampered.body.result.isError).toBe(true)
    db.put('storeSettings/shop', { ...init, publicBooking: { ...init.publicBooking, availability: { ...init.publicBooking.availability, end: '18:00' } } })
    expect((await run('update_service_appointment_hours', payload, writeToken)).body.result.isError).toBe(true)
    db.put('storeSettings/shop', init)
    db.put(previewRef, { ...savedPreview, expiresAt: new Date(0) })
    expect((await run('update_service_appointment_hours', payload, writeToken)).body.result.isError).toBe(true)
    db.put(previewRef, savedPreview)
    expect((await run('update_service_appointment_hours', payload, writeToken)).body.result.structuredContent).toMatchObject({ saved: true, availabilityRefreshSeconds: 60 })
    expect((await run('update_service_appointment_hours', payload, writeToken)).body.result.structuredContent).toMatchObject({ saved: true, duplicate: true })
    expect(db.get('storeSettings/shop')).toMatchObject({ navigation: init.navigation, publicBooking: { enabled: true, availability: {
      start: '09:00', end: '17:00', duration: 30, blockedDates: ['2099-09-04'], enforceWebsiteAvailability: false,
      serviceOverrides: { consult: { duration: 45 }, other: { start: '10:00', end: '14:00' }, 'draft-consult': { start: '10:00', days: [1, 5], duration: 45 }, coach: { end: '16:00' } },
    } } })
    expect(db.get('stores/shop/integrationBookings/prior')).toEqual({ serviceId: 'consult', bookingTime: '09:00' })
    expect(db.get('products/draft-consult')?.price).toBe(100)
    expect(db.get(previewRef)).toBeUndefined()
  })
  it('pilots a single service as owner and blocks the same OAuth scopes for active staff', async () => {
    const db = memoryDb({
      'stores/shop': { ownerUid: 'customer' },
      'teamMembers/staff': { uid: 'staff', role: 'staff', status: 'active', storeId: 'shop' },
      'products/lesson': { storeId: 'shop', itemType: 'service', name: 'Lesson', price: 40 },
      'stores/shop/integrationBookings/visit': { storeId: 'shop', serviceName: 'Lesson', bookingStatus: 'pending_approval' },
    })
    mock.db = db.db
    vi.stubEnv('SEDIFEX_MCP_TEST_UIDS', 'customer,staff')
    const scopes = 'service-hours:read service-hours:write services:read'
    const ownerToken = (await connect(scopes)).result.body.access_token
    mock.user.uid = 'staff'
    const staffToken = (await connect(scopes)).result.body.access_token
    const run = (name: string, args: Record<string, unknown>, token: string) => call(mcp, { jsonrpc: '2.0', id: 1,
      method: 'tools/call', params: { name, arguments: args } }, 'Bearer ' + token)
    const storeId = 'shop'
    expect((await run('list_services', { storeId }, staffToken)).body.result.structuredContent.services[0].serviceId).toBe('lesson')
    const change = { storeId, changes: [{ serviceId: 'lesson', start: '11:00' }] }
    const read = await run('get_service_appointment_hours', { storeId, serviceIds: ['lesson'] }, staffToken)
    expect(read.body.result).toMatchObject({ isError: true })
    expect(JSON.stringify(read.body.result)).toContain('Store owner required')
    expect((await run('preview_service_appointment_hours', change, staffToken)).body.result.isError).toBe(true)
    mock.user.uid = 'customer'
    const preview = (await run('preview_service_appointment_hours', change, ownerToken)).body.result.structuredContent
    expect(preview.services[0]).toMatchObject({ serviceId: 'lesson', before: { start: '09:00' }, after: { start: '11:00' } })
    const save = { ...change, previewRevision: preview.previewRevision, requestId: 'single-owner-approve', confirmed: true }
    // A service migration between preview and confirmation must not change
    // the effective hours of either real product through the alias fallback.
    db.put('products/draft-lesson', { storeId, itemType: 'service', name: 'An actual second service' })
    expect((await run('update_service_appointment_hours', save, ownerToken)).body.result.isError).toBe(true)
    expect(db.get('storeSettings/shop')).toBeUndefined()
    // A legacy twin in another tenant is not a collision for this store.
    db.put('products/draft-lesson', { storeId: 'another-store', itemType: 'service' })
    mock.user.uid = 'staff'
    expect((await run('update_service_appointment_hours', save, staffToken)).body.result.isError).toBe(true)
    expect(db.get('storeSettings/shop')).toBeUndefined()
    mock.user.uid = 'customer'
    expect((await run('update_service_appointment_hours', save, ownerToken)).body.result.structuredContent.saved).toBe(true)
    expect(db.get('storeSettings/shop')?.publicBooking.availability.serviceOverrides.lesson.start).toBe('11:00')
    expect(db.get('stores/shop/integrationBookings/visit')?.bookingStatus).toBe('pending_approval')
  })
  it('limits authenticated tool traffic across requests', async () => {
    const { result } = await connect('bookings:read')
    const request = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_my_bookings', arguments: { storeId: 'shop' } } }
    for (let i = 0; i < 60; i++) expect((await call(mcp, request, 'Bearer ' + result.body.access_token)).statusCode).toBe(200)
    expect((await call(mcp, request, 'Bearer ' + result.body.access_token)).statusCode).toBe(429)
  })
  it('advertises current product and blog write schemas for the ChatGPT plugin scan', async () => {
    const response = await call(mcp, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    expect(response.statusCode).toBe(200)
    const definitions = new Map<string, any>(response.body.result.tools.map((tool: any) => [tool.name, tool]))
    for (const [name, scope, required] of [
      ['update_service_appointment_hours', 'service-hours:write', ['storeId', 'changes', 'previewRevision', 'requestId', 'confirmed']],
      ['create_product', 'inventory:write', ['storeId', 'name', 'price', 'currency', 'requestId', 'confirmed']],
      ['create_service', 'services:write', ['storeId', 'name', 'price', 'durationMinutes', 'requestId', 'confirmed']],
      ['create_blog_draft', 'blog:write', ['storeId', 'title', 'content', 'requestId', 'confirmed']],
      ['update_blog_draft', 'blog:write', ['storeId', 'postId', 'expectedRevision', 'title', 'content', 'requestId', 'confirmed']],
    ] as const) {
      const definition = definitions.get(name)
      expect(definition, name + ' is missing from tools/list').toBeDefined()
      expect(definition.securitySchemes).toEqual([{ type: 'oauth2', scopes: [scope] }])
      for (const key of required) expect(definition.inputSchema.required).toContain(key)
      expect(definition.inputSchema.properties.confirmed).toMatchObject({ type: 'boolean', enum: [true] })
    }
  })
  it('rejects stale blog-draft calls without approval and explains how to refresh the plugin', async () => {
    mock.db = memoryDb({ 'stores/shop': { ownerUid: 'customer' } }).db
    const request = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'create_blog_draft', arguments: {
      storeId: 'shop', title: 'Review Test: Business Tips for [DEMO STORE]',
      content: 'A short business article.', requestId: 'review-test-business-tips-1',
    } } }
    const response = await call(mcp, request)
    expect(response.body.error.code).toBe(-32602)
    expect(response.body.error.message).toContain('refresh the Sedifex tool scan')
    const storePosts = await mock.db.collection('blogPosts').get()
    expect(storePosts.size).toBe(0)
  })
  it('lists tools and public services without exposing account data', async () => {
    const advertised = (await call(mcp, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).body.result.tools
    expect(advertised).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'search_services', securitySchemes: [{ type: 'noauth' }] }),
      expect.objectContaining({ name: 'preview_service_publication', securitySchemes: [{ type: 'oauth2', scopes: ['services:read'] }] }),
      expect.objectContaining({ name: 'publish_service', securitySchemes: [{ type: 'oauth2', scopes: ['services:publish'] }] }),
    ]))
    expect((await call(mcp, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'search_services', arguments: {} } })).body.result.structuredContent.services).toEqual([])
    expect((await call(mcp, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'search_services', arguments: { maliciousExtra: true } } })).body.error.code).toBe(-32602)
  })
})

