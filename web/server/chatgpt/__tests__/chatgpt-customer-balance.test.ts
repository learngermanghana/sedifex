import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Timestamp } from 'firebase-admin/firestore'
import { memoryDb } from './memory-db'
import mcp from '../chatgpt-mcp'

const { auth, holder } = vi.hoisted(() => ({
  auth: { uid: 'owner', scope: 'customer-balances:read' }, holder: { db: undefined as unknown },
}))
vi.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: async () => ({ payload: { sub: auth.uid, scope: auth.scope } }) }))
vi.mock('../../../api/_firebase-admin.js', () => ({ db: () => holder.db, getAdmin: () => ({}) }))
const path = 'customers/example'
function seed(debt?: unknown, status?: string) {
  const memory = memoryDb({ 'stores/shop': { ownerUid: 'owner' }, 'stores/other': { ownerUid: 'owner' },
    [path]: { storeId: 'shop', name: 'Fixture Customer', email: 'fixture@example.invalid', debt, status } })
  holder.db = memory.db
  return memory
}
async function call(arguments_ = { storeId: 'shop', customerId: 'example' }) {
  const response: any = { code: 200, result: null }
  const res = { setHeader: () => undefined, status: (n: number) => { response.code=n; return res },
    json: (result: unknown) => { response.result=result; return res } }
  await mcp({ method: 'POST', headers: { authorization: 'Bearer fixture' },
    body: { jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'get_customer_recorded_balance', arguments: arguments_ } } } as any, res as any)
  return response
}
const data = async () => (await call()).result.result.structuredContent
describe('Owner-only recorded customer balance', () => {
  beforeEach(() => {
    auth.uid='owner'; auth.scope='customer-balances:read'
    vi.stubEnv('SEDIFEX_MCP_OAUTH_ISSUER','https://issuer.example.invalid')
    vi.stubEnv('SEDIFEX_MCP_RESOURCE_URL','https://issuer.example.invalid/mcp')
    vi.stubEnv('SEDIFEX_MCP_JWKS_URL','https://issuer.example.invalid/keys')
    vi.stubEnv('SEDIFEX_OAUTH_ISSUER','https://unused.example.invalid')
  })
  afterEach(() => vi.unstubAllEnvs())
  it('reads the exact amount and due day without returning contact information or writing', async () => {
    const m=seed({outstandingCents:12345,dueDate:Timestamp.fromDate(new Date('2027-01-02T00:00:00Z'))})
    const before=m.entries()
    expect(await data()).toMatchObject({status:'recorded_open',amount:123.45,amountMinor:12345,currency:'GHS',dueDate:'2027-01-02',
      includesInvoicesOrBookings:false,paymentProviderVerified:false})
    expect(JSON.stringify(await data())).not.toContain('@example.invalid')
    expect(m.entries().filter(([key]) => !key.startsWith('chatgpt_rate_limits/'))).toEqual(before)
  })
  it('distinguishes explicit zero, missing and invalid data', async () => {
    seed({outstandingCents:0}); expect(await data()).toMatchObject({status:'recorded_zero',amountMinor:0})
    seed(); expect(await data()).toMatchObject({status:'not_recorded',amountMinor:null})
    for (const debt of [{outstandingCents:'99'},{outstandingCents:-1},{outstandingCents:3.5},{outstandingCents:5,currency:'USD'}]) {
      seed(debt); expect(await data()).toMatchObject({status:'needs_review',amountMinor:null})
    }
  })
  it('rejects staff, missing scope, a foreign record and an archived record', async () => {
    seed({outstandingCents:900}); auth.uid='staff'
    expect((await call()).result.result.isError).toBe(true)
    auth.uid='owner'; auth.scope='merchant-bookings:read'
    expect((await call()).code).toBe(403)
    auth.scope='customer-balances:read'
    expect((await call({storeId:'other',customerId:'example'})).result.result.isError).toBe(true)
    seed({outstandingCents:900}, 'archived')
    expect((await call()).result.result.isError).toBe(true)
    expect((await call({storeId:'shop',customerId:'../elsewhere'})).result.result.isError).toBe(true)
  })
})
