import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { executeTool, tools } from '../chatgpt-tools'
import { memoryDb } from './memory-db'

const primary = 'stores/shop/integrationBookings/demo'
const mirror = 'integrationBookings/demo'
const field = { storeId: 'shop', bookingId: 'demo' }
const book = { storeId: 'shop', reference: 'IB-DEMO', bookingStatus: 'pending_approval', status: 'pending', paymentStatus: 'payment_pending', paymentInitializationStatus: 'not_requested', payment: { status: 'pending', confirmed: false }, customer: { name: 'Sample', email: 'not-returned@example.test' }, bookingDate: '2027-01-03' }
const create = () => memoryDb({ 'stores/shop': { ownerUid: 'owner' }, [primary]: book, [mirror]: book, 'stores/shop/customers/keep': { name: 'Sample' } })
const call = (db: ReturnType<typeof create>, name: string, args: object, uid = 'owner') => executeTool(db.db, name, args, uid)
const preview = (db: ReturnType<typeof create>, uid?: string) => call(db,'preview_store_booking_deletion',field,uid)
async function args(db: ReturnType<typeof create>) {
  const { previewAtMs, previewRevision } = await preview(db)
  return { ...field, previewAtMs, previewRevision, confirmed: true, requestId: 'booking-delete-demo' }
}
describe('Owner confirmed booking deletion', () => {
  it('previews without writes, then deletes both copies atomically and preserves customers', async () => {
    const db = create()
    const before = db.entries()
    const result = await preview(db)
    expect(result).toMatchObject({ reference: 'IB-DEMO', customerName: 'Sample', deleted:false, irreversible:true })
    expect(JSON.stringify(result)).not.toContain('example.test')
    expect(db.entries()).toEqual(before)
    const command = await args(db)
    await expect(call(db,'delete_store_booking',command)).resolves.toMatchObject({ deleted:true, refundIssued:false })
    expect(db.get(primary)).toBeUndefined()
    expect(db.get(mirror)).toBeUndefined()
    expect(db.get('stores/shop/customers/keep')).toEqual({ name:'Sample' })
    await expect(call(db,'delete_store_booking',command)).resolves.toMatchObject({ duplicate:true })
    await expect(call(db,'delete_store_booking',{...command, requestId:'booking-delete-another'})).rejects.toThrow('not found')
  })
  it('denies non-owners, unconfirmed requests, expired previews and changed owner', async () => {
    const db = create(), command = await args(db)
    await expect(preview(db,'staff')).rejects.toThrow('Store owner')
    await expect(call(db,'delete_store_booking',command,'staff')).rejects.toThrow('Store owner')
    await expect(call(db,'delete_store_booking',{...command,confirmed:false})).rejects.toThrow('confirmation')
    vi.spyOn(Date,'now').mockReturnValue(command.previewAtMs + 600001)
    try { await expect(call(db,'delete_store_booking',command)).rejects.toThrow('expired') } finally { vi.restoreAllMocks() }
    db.put('stores/shop',{ ownerUid:'new-owner' })
    await expect(call(db,'delete_store_booking',command)).rejects.toThrow('Store owner')
    expect(db.get(primary)).toBeDefined()
  })
  it('rechecks both mirrors and never deletes after payment, checkout or slot changes', async () => {
    for (const [path, patch] of [
      [mirror,{ storeId:'another' }], [mirror,{ payment_status:'paid' }],
      [mirror,{ amountReceived:10 }], [mirror,{ paymentInitializationStatus:'initializing' }],
      [primary,{ checkoutUrl:'https://checkout.paystack.com/example' }], [primary,{slotId:'slot'}],
      [primary,{ bookingStatus:'confirmed' }], [primary,{ customer:{ name:'Changed' } }],
    ] as const) {
      const db = create(), command = await args(db)
      db.put(path,{ ...book,...patch })
      await expect(call(db,'delete_store_booking',command)).rejects.toThrow()
      expect(db.get(primary)).toBeDefined()
      expect(db.get(mirror)).toBeDefined()
    }
  })
  it('blocks linked order, checkout and customer payment-link state', async () => {
    const linkState = createHash('sha256').update(JSON.stringify(['shop','demo'])).digest('hex')
    for (const path of ['integrationOrders/IB-DEMO','checkoutIntents/BOOKING-demo','bookingPaymentLinkState/'+linkState]) {
      const db = create(), command = await args(db)
      db.put(path,{ storeId:'shop', bookingId:'demo' })
      await expect(call(db,'delete_store_booking',command)).rejects.toThrow()
      expect(db.get(primary)).toBeDefined()
    }
  })
  it('advertises separate consent and destructive behavior', () => {
    expect(tools.find(t=>t.name==='delete_store_booking')).toMatchObject({
      securitySchemes:[{type:'oauth2',scopes:['merchant-bookings:delete']}],
      annotations:{readOnlyHint:false,destructiveHint:true},
    })
  })
})
