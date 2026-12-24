import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Timestamp } from 'firebase-admin/firestore'
import { memoryDb } from './memory-db.js'
import mcp from '../chatgpt-mcp.js'

const { session, holder } = vi.hoisted(() => ({
  session: { uid: 'owner', scope: 'students:write' }, holder: { db: null as unknown },
}))
vi.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: async () => ({ payload: { sub: session.uid, scope: session.scope } }) }))
vi.mock('../../../api/_firebase-admin.js', () => ({ db: () => holder.db, getAdmin: () => ({}) }))

function fixture(extra: Record<string, Record<string, unknown>> = {}) {
  const m = memoryDb({ 'stores/academy': { ownerUid: 'owner', name: 'Sample Academy' },
    'stores/other': { ownerUid: 'another-owner' }, 'teamMembers/staff': { uid: 'staff', storeId: 'academy', role: 'staff' }, ...extra })
  const db = m.db as any
  const wrap = (query: any): any => ({
    ...query, select: () => wrap(query), where: (...args: any[]) => wrap(query.where(...args)), limit: (...args: any[]) => wrap(query.limit(...args)),
  })
  holder.db = { ...db, collection: (name: string) => wrap(db.collection(name)) }
  return m
}

const proposal = { storeId: 'academy', name: 'Sample Student', email: ' Student@Example.org ', phone: '024 123 4567', course: 'German A1' }
async function call(name: string, args: Record<string, unknown>) {
  const response = { payload: {} as any }
  const res = { setHeader: () => undefined, status: () => res, json: (data: unknown) => { response.payload = data; return res } }
  await mcp({ method: 'POST', headers: { authorization: 'Bearer fixture' },
    body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } } as any, res as any)
  return response.payload
}
const preview = (args: Record<string, unknown> = proposal) => call('preview_store_student', args)
const create = (ticket: string, args: Record<string, unknown> = {}) => call('create_store_student', {
  ...proposal, previewRevision: ticket, confirmed: true, requestId: 'create-student-001', ...args,
})
const result = (response: any) => response.result?.structuredContent
const error = (response: any) => response.result?.content?.[0]?.text ?? response.error?.message
const students = (m: ReturnType<typeof fixture>) => m.entries().filter(([key]) => key.startsWith('students/'))

describe('Approved student creation via MCP', () => {
  beforeEach(() => {
    session.uid = 'owner'; session.scope = 'students:write'
    vi.stubEnv('SEDIFEX_MCP_STUDENT_CREATION_ENABLED', 'true')
    vi.stubEnv('SEDIFEX_MCP_OAUTH_ISSUER', 'https://issuer.example.test')
    vi.stubEnv('SEDIFEX_MCP_RESOURCE_URL', 'https://resource.example.test')
    vi.stubEnv('SEDIFEX_MCP_JWKS_URL', 'https://issuer.example.test/keys')
  })
  afterEach(() => vi.unstubAllEnvs())

  it('defaults off, requires a dedicated grant, rejects staff and cross-store authority', async () => {
    const m = fixture()
    vi.stubEnv('SEDIFEX_MCP_STUDENT_CREATION_ENABLED', '')
    expect(error(await preview())).toMatch(/not enabled/i)
    vi.stubEnv('SEDIFEX_MCP_STUDENT_CREATION_ENABLED', 'true')
    session.scope = 'customers:write'
    expect(error(await preview())).toMatch(/permission|scope/i)
    session.scope = 'students:write'
    expect(error(await preview({ ...proposal, storeId: 'other' }))).toMatch(/owner/i)
    const ticket = result(await preview()).previewRevision
    session.uid = 'staff'
    expect(error(await preview())).toMatch(/owner/i)
    expect(error(await create(ticket))).toMatch(/owner/i)
    expect(students(m)).toHaveLength(0)
  })

  it('previews the exact normalized proposal and creates one native profile with no enrollment, bill or message', async () => {
    const m = fixture({ 'students/foreign': { storeId: 'other', email: 'student@example.org' } })
    const review = result(await preview())
    expect(review).toMatchObject({ saved: false, storeName: 'Sample Academy', student: {
      name: 'Sample Student', email: 'student@example.org', phone: '+233241234567', course: 'German A1',
    }, enrollmentCreated: false, paymentChanged: false, notificationSent: false, mayLinkCustomerIdentity: true })
    expect(students(m)).toHaveLength(1)
    const created = result(await create(review.previewRevision))
    expect(created).toMatchObject({ saved: true, paymentChanged: false, notificationSent: false })
    const row = m.get('students/' + created.studentId)
    expect(row).toMatchObject({ storeId: 'academy', displayName: 'Sample Student', studentCode: created.studentCode, studentRegistrationId: null, preferredClassTime: null, studentStatus: 'active' })
    expect(row).not.toHaveProperty('payment')
    expect(m.entries().filter(([key]) => /^(bookings|studentRegistrations|student_registrations|integrationOrders|notification)/.test(key))).toHaveLength(0)
    expect(result(await create(review.previewRevision))).toMatchObject({ duplicate: true, studentId: created.studentId })
    expect(error(await create(review.previewRevision, { course: 'Other course' }))).toMatch(/already used/i)
    expect(students(m)).toHaveLength(2)
  })

  it('rejects changed or expired previews, unsupported fields, and an already-used contact', async () => {
    const m = fixture(), review = result(await preview())
    expect(error(await create(review.previewRevision, { confirmed: false }))).toMatch(/invalid|approval/i)
    expect(error(await create(review.previewRevision, { course: 'Other course' }))).toMatch(/changed/i)
    expect(error(await create(review.previewRevision, { guardianName: 'Not collected' }))).toMatch(/invalid/i)
    m.put('students/native', { storeId: 'academy', email: 'STUDENT@example.org', name: 'Not disclosed' })
    const duplicate = error(await create(review.previewRevision))
    expect(duplicate).toMatch(/already uses/i)
    expect(duplicate).not.toContain('Not disclosed')
    const second = result(await preview({ ...proposal, email: 'another@example.org' , phone: '025 123 4567' }))
    const expiry = 'chatgpt_student_previews/' + second.previewRevision
    m.put(expiry, { ...m.get(expiry), expiresAt: Timestamp.fromMillis(Date.now() - 1) })
    expect(error(await create(second.previewRevision, { email: 'another@example.org', phone: '025 123 4567' }))).toMatch(/expired/i)
  })

  it('allows at most one commit for distinct approvals sharing a contact', async () => {
    const m = fixture(), a = result(await preview()), b = result(await preview({ ...proposal, phone: '025 123 4567' }))
    const responses = await Promise.all([
      create(a.previewRevision), create(b.previewRevision, { phone: '025 123 4567', requestId: 'create-student-002' }),
    ])
    expect(responses.filter(r => result(r)?.saved)).toHaveLength(1)
    expect(students(m)).toHaveLength(1)
  })
})
