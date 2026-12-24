import { describe, expect, it, vi } from 'vitest'
import type { Firestore } from 'firebase-admin/firestore'
import { Timestamp } from 'firebase-admin/firestore'
import { executeTool, requiredScope } from '../chatgpt-tools'
import { executeWorkspacePageTool } from '../chatgpt-workspace-pages'

function fixture() {
  const entries: Record<string, Record<string, unknown>> = {
    'stores/store-1': { ownerUid: 'owner', bulkEmailIntegration: { webAppUrl: 'https://script.example.com/private', sharedToken: 'NEVER_EXPOSE_THE_TOKEN', fromName: 'Owner name' } },
    'stores/store-2': { ownerUid: 'someone-else' },
    'storeSettings/store-1': { unrelatedSecret: 'SHOULD_NEVER_BE_EXPOSED' },
    'students/st-1': { storeId: 'store-1', studentStatus: 'active', course: 'Level 1', email: 'hidden@example.test', guardianName: 'PRIVATE', studentPhotoUrl: 'https://private.example' },
    'expenses/x': { storeId: 'store-1', amount: 99, currency: 'GHS', category: 'Supplies', expenseDate: '2026-12-24', payerName: 'PRIVATE', receiptUrl: 'https://private.example' },
    'expenses/y': { storeId: 'store-2', amount: 444, currency: 'USD', category: 'Cross-store' },
    'stores/store-1/invoices/inv-1': { storeId: 'store-1', invoiceNumber: 'INV-123', status: 'draft', total: 80, customer: { email: 'hidden@example.test' } },
    'stores/store-1/integrationAvailabilitySlots/event': { listingType: 'event', status: 'open', serviceName: 'Workshop', startAt: Timestamp.fromDate(new Date('2099-12-25T12:00:00Z')), timezone: 'Africa/Accra' },
    'stores/store-1/integrationAvailabilitySlots/appointment': { listingType: 'appointment', status: 'open', serviceName: 'Private appointment' },
  }
  const scoped = vi.fn()
  function col(path: string) {
    let storeId: string | null = null, cursor = '', limit = Infinity
    return {
      doc: (id: string) => ({ get: async () => ({ exists: Object.hasOwn(entries, path + '/' + id), data: () => entries[path + '/' + id] }), collection: (name: string) => col(path + '/' + id + '/' + name) }),
      where(field: string, op: string, value: string) { scoped(path, field, op, value); storeId = value; return this },
      orderBy() { return this },
      limit(n: number) { limit = n; return this },
      startAfter(id: string) { cursor = id; return this },
      async get() {
        const docs = Object.keys(entries).filter(p => p.startsWith(path + '/') && p.split('/').length === path.split('/').length + 1)
          .sort().filter(p => (!storeId || entries[p].storeId === storeId) && p.split('/').at(-1)! > cursor)
          .slice(0, limit).map(p => ({ id: p.split('/').at(-1), data: () => entries[p] }))
        return { docs, size: docs.length }
      },
    }
  }
  return { db: { collection: col } as unknown as Firestore, scoped }
}

describe('get_store_workspace_page', () => {
  it('requires the distinct OAuth scope and does not let non-owners read records', async () => {
    const { db, scoped } = fixture()
    expect(requiredScope('get_store_workspace_page')).toMatchObject({ type: 'oauth2', scopes: ['workspace-pages:read'] })
    await expect(executeTool(db, 'get_store_workspace_page', { storeId: 'store-1', page: 'expenses' }, 'staff')).rejects.toThrow('Store owner required')
    await expect(executeWorkspacePageTool(db, { storeId: 'store-2', page: 'bulk_email' }, 'owner')).rejects.toThrow('Store owner required')
    expect(scoped).not.toHaveBeenCalled()
  })

  it('reads only the requested store’s expense records and returns allowlisted fields', async () => {
    const { db, scoped } = fixture()
    const result = await executeTool(db, 'get_store_workspace_page', { storeId: 'store-1', page: 'expenses' }, 'owner')
    expect(scoped).toHaveBeenCalledWith('expenses', 'storeId', '==', 'store-1')
    expect(result.rows).toEqual([{ expenseDate: '2026-12-24', category: 'Supplies', amount: 99, currency: 'GHS', reimbursementStatus: null }])
    expect(JSON.stringify(result)).not.toMatch(/receiptUrl|PRIVATE|Cross-store/)
  })

  it('does not expose student images or contacts, invoice customers or bulk email credentials', async () => {
    const { db } = fixture()
    const result = await Promise.all(['students', 'invoices', 'bulk_email'].map(page => executeWorkspacePageTool(db, { storeId: 'store-1', page }, 'owner')))
    expect(result[0].rows).toEqual([{ status: 'active', course: 'Level 1' }])
    expect(result[1].rows).toEqual([expect.objectContaining({ invoiceNumber: 'INV-123' })])
    expect(result[2]).toMatchObject({ configured: true, verifiedDelivery: false })
    expect(JSON.stringify(result)).not.toMatch(/NEVER_EXPOSE|SHOULD_NEVER|script.example|hidden@example|private.example|PRIVATE/)
  })

  it('only hands off a matching student to the authenticated dashboard when enabled', async () => {
    const { db } = fixture()
    const args = { storeId: 'store-1', page: 'students', studentId: 'st-1' }
    try {
      vi.stubEnv('SEDIFEX_PRIVATE_STUDENT_CARDS_ENABLED', 'false')
      expect(await executeWorkspacePageTool(db, args, 'owner')).toMatchObject({ available: false })
      vi.stubEnv('SEDIFEX_PRIVATE_STUDENT_CARDS_ENABLED', 'true')
      const result = await executeWorkspacePageTool(db, args, 'owner')
      expect(result.studentCardUrl).toBe('https://sedifex.com/students/st-1/id-card')
      expect(JSON.stringify(result)).not.toContain('private.example')
      await expect(executeWorkspacePageTool(db, { ...args, studentId: 'missing' }, 'owner')).rejects.toThrow('Student not found')
      await expect(executeWorkspacePageTool(db, args, 'staff')).rejects.toThrow('Store owner required')
    } finally { vi.unstubAllEnvs() }
  })

  it('lists future events separately from appointments and is honest about local design data', async () => {
    const { db } = fixture()
    const result = await executeWorkspacePageTool(db, { storeId: 'store-1', page: 'upcoming_events' }, 'owner')
    expect(result.rows).toEqual([expect.objectContaining({ title: 'Workshop' })])
    const design = await executeWorkspacePageTool(db, { storeId: 'store-1', page: 'design_studio' }, 'owner')
    expect(design.workspaceLimitation).toMatch(/local/)
  })
})
