import { describe, expect, it } from 'vitest'
import { executeTool } from '../chatgpt-tools.js'
import { memoryDb } from './memory-db.js'

const storeId = 'assigned-store'
const staff = 'staff-user'
const owner = 'owner-user'
const membership = { uid: staff, role: 'staff', storeId, status: 'active' }
const booking = { storeId, bookingId: 'visit', source: 'storeBookings' }
const bookingPath = 'stores/' + storeId + '/integrationBookings/visit'
const bookingRow = { storeId, serviceName: 'Consult', bookingStatus: 'pending_approval' }
const sale = { storeId, productId: 'item', quantity: 1, expectedUnitPrice: 10,
  expectedCurrency: 'GHS', paymentMethod: 'cash', confirmed: true, requestId: 'staff-sale-001' }
const reads = [
  ['list_inventory', { storeId }, 'items'],
  ['list_services', { storeId }, 'services'],
  ['list_store_bookings', { storeId, source: booking.source }, 'bookings'],
  ['get_store_booking', booking, 'bookingId'],
] as const

function fixture() {
  return memoryDb({
    ['teamMembers/' + staff]: membership,
    ['stores/' + storeId]: { name: 'Assigned Shop', ownerUid: owner, currency: 'GHS' },
    'stores/other-store': { name: 'Other Shop', ownerUid: 'other' },
    'stores/child-store': { name: 'Linked Shop', ownerUid: owner, parentStoreId: storeId },
    'products/item': { storeId, itemType: 'product', name: 'Tote', price: 10, stockCount: 3 },
    'products/other': { storeId: 'other-store', itemType: 'product', name: 'Other item', price: 30 },
    'products/service': { storeId, itemType: 'service', name: 'Consult', price: 20 },
    [bookingPath]: bookingRow,
  })
}

describe('ChatGPT Sedifex staff access', () => {
  it('discovers a directly assigned store without listing linked or unrelated stores', async () => {
    const { db } = fixture()
    expect(await executeTool(db, 'list_stores', {}, staff)).toEqual({
      stores: [{ storeId, name: 'Assigned Shop', role: 'staff' }],
    })
    expect(await executeTool(db, 'list_stores', {}, owner)).toMatchObject({
      stores: expect.arrayContaining([{ storeId, name: 'Assigned Shop' }]),
    })
  })

  it('reads stock, services and bookings only in the assigned store', async () => {
    const { db } = fixture()
    expect((await executeTool(db, 'list_inventory', { storeId }, staff)).items).toEqual([
      expect.objectContaining({ productId: 'item', stockCount: 3 }),
    ])
    for (const [tool, args, resultField] of reads) {
      expect(await executeTool(db, tool, args, staff)).toHaveProperty(resultField)
      for (const unrelated of ['other-store', 'child-store']) {
        await expect(executeTool(db, tool, { ...args, storeId: unrelated }, staff)).rejects.toThrow('Store owner required')
      }
    }
  })

  it.each([
    { ...membership, status: 'inactive' },
    { ...membership, status: 'pending' },
    { ...membership, uid: 'another-person' },
    { ...membership, role: 'customer' },
  ])('fails closed when the canonical membership is not active staff', async (invalid) => {
    const { db, put } = fixture()
    put('teamMembers/' + staff, invalid)
    put('teamMembers/alias-only', membership)
    expect(await executeTool(db, 'list_stores', {}, staff)).toEqual({ stores: [] })
    for (const [tool, args] of reads) {
      await expect(executeTool(db, tool, args, staff)).rejects.toThrow('Store owner required')
    }
  })

  it('records a confirmed offline sale for active staff without double-decrementing stock', async () => {
    const { db, get, put } = fixture()
    await expect(executeTool(db, 'record_sale', { ...sale, confirmed: false }, staff)).rejects.toThrow('confirmation')
    await expect(executeTool(db, 'record_sale', { ...sale, expectedUnitPrice: 9 }, staff)).rejects.toThrow('Price/currency')
    await expect(executeTool(db, 'record_sale', { ...sale, productId: 'other' }, staff)).rejects.toThrow('Product not found')
    expect(get('products/item')?.stockCount).toBe(3)
    const result = await executeTool(db, 'record_sale', sale, staff)
    expect(result).toMatchObject({ total: 10, stockCount: 2, paymentEvidence: 'merchant_reported' })
    expect(get('sales/' + result.saleId)).toMatchObject({ cashierId: staff, storeId })
    expect(await executeTool(db, 'record_sale', sale, staff)).toMatchObject({ duplicate: true })
    expect(get('products/item')?.stockCount).toBe(2)
    put('teamMembers/' + staff, { ...membership, status: 'inactive' })
    await expect(executeTool(db, 'record_sale', sale, staff)).rejects.toThrow('Store owner required')
    expect(get('products/item')?.stockCount).toBe(2)
  })

  it('rechecks the active store assignment inside a transaction', async () => {
    const { db } = fixture()
    const start = db.runTransaction.bind(db)
    db.runTransaction = ((callback: any) => start(async tx => {
      const get = tx.get.bind(tx)
      tx.get = (async (ref: any) => ref.path === 'teamMembers/' + staff
        ? { exists: true, data: () => ({ ...membership, status: 'inactive' }) }
        : get(ref)) as typeof tx.get
      return callback(tx)
    })) as typeof db.runTransaction
    await expect(executeTool(db, 'record_sale', sale, staff)).rejects.toThrow('Store owner required')
  })

  it.each([null, staff])('lets staff confirm an eligible appointment (assignee %s)', async (assignedStaffUid) => {
    const { db, get, put } = fixture()
    put(bookingPath, { ...bookingRow, assignedStaffUid })
    const { revision } = await executeTool(db, 'get_store_booking', booking, staff)
    const change = { ...booking, expectedRevision: revision, action: 'confirm', requestId: 'staff-book-001', confirmed: true }
    await expect(executeTool(db, 'manage_store_booking', { ...change, confirmed: false }, staff)).rejects.toThrow('confirmation')
    await expect(executeTool(db, 'manage_store_booking', { ...change, expectedRevision: 'stale' }, staff)).rejects.toThrow('Booking changed')
    expect(await executeTool(db, 'manage_store_booking', change, staff)).toMatchObject({ status: 'confirmed', refundIssued: false })
    expect(get(bookingPath)).toMatchObject({ assignedStaffUid, bookingStatus: 'confirmed' })
    put(bookingPath, { ...get(bookingPath), assignedStaffUid: 'other-staff' })
    await expect(executeTool(db, 'manage_store_booking', change, staff)).rejects.toThrow('assigned staff member')
  })

  it.each([bookingPath, 'integrationBookings/visit'])('does not let staff change an appointment assigned to someone else (%s)', async (path) => {
    const { db, get, put } = fixture()
    put(path, { ...bookingRow, assignedStaffUid: 'other-staff' })
    const { revision } = await executeTool(db, 'get_store_booking', booking, staff)
    await expect(executeTool(db, 'manage_store_booking', {
      ...booking, expectedRevision: revision, action: 'confirm', requestId: 'staff-book-001', confirmed: true,
    }, staff)).rejects.toThrow('assigned staff member')
    expect(get(bookingPath)?.bookingStatus).toBe('pending_approval')
  })

  it('keeps other business writes, private blog and payment operations owner-only', async () => {
    const { db } = fixture()
    const confirm = { confirmed: true, requestId: 'explicit-approval' }
    for (const tool of ['create_product', 'create_service', 'create_blog_draft', 'publish_blog_post',
      'send_booking_reminder', 'list_blog_posts',
      'summarize_sales', 'get_booking_payment_options', 'prepare_booking_refund']) {
      await expect(executeTool(db, tool, { ...booking, ...confirm }, staff)).rejects.toThrow('Store owner required')
    }
  })
})
