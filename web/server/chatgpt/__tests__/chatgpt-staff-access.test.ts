import { describe, expect, it } from 'vitest'
import { executeTool } from '../chatgpt-tools.js'
import { memoryDb } from './memory-db.js'

const storeId = 'assigned-store'
const staff = 'staff-user'
const owner = 'owner-user'
const membership = { uid: staff, role: 'staff', storeId, status: 'active' }
const booking = { storeId, bookingId: 'visit', source: 'storeBookings' }
const reads = [
  ['list_inventory', { storeId }, 'items'],
  ['list_services', { storeId }, 'services'],
  ['list_store_bookings', { storeId, source: booking.source }, 'bookings'],
  ['get_store_booking', booking, 'bookingId'],
] as const

function fixture() {
  return memoryDb({
    ['teamMembers/' + staff]: membership,
    ['stores/' + storeId]: { name: 'Assigned Shop', ownerUid: owner },
    'stores/other-store': { name: 'Other Shop', ownerUid: 'other' },
    'stores/child-store': { name: 'Linked Shop', ownerUid: owner, parentStoreId: storeId },
    'products/item': { storeId, itemType: 'product', name: 'Tote', price: 10, stockCount: 3 },
    'products/other': { storeId: 'other-store', itemType: 'product', name: 'Other item', price: 30 },
    'products/service': { storeId, itemType: 'service', name: 'Consult', price: 20 },
    ['stores/' + storeId + '/integrationBookings/visit']: { storeId, serviceName: 'Consult' },
  })
}

describe('ChatGPT Sedifex staff read access', () => {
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

  it('keeps merchant writes, private blog and payment operations owner-only', async () => {
    const { db } = fixture()
    const confirm = { confirmed: true, requestId: 'explicit-approval' }
    for (const tool of ['create_product', 'create_service', 'create_blog_draft', 'publish_blog_post',
      'record_sale', 'manage_store_booking', 'send_booking_reminder', 'list_blog_posts',
      'summarize_sales', 'get_booking_payment_options', 'prepare_booking_refund']) {
      await expect(executeTool(db, tool, { ...booking, ...confirm }, staff)).rejects.toThrow('Store owner required')
    }
  })
})
