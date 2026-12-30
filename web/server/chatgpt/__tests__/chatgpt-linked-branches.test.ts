import { describe, expect, it } from 'vitest'
import { Timestamp } from 'firebase-admin/firestore'
import { executeTool } from '../chatgpt-tools.js'
import { memoryDb } from './memory-db.js'

const owner = 'master-owner'
const membership = {uid:owner,role:'owner',storeId:'master',status:'active'}
function fixture() {
  return memoryDb({
    'teamMembers/master-owner': membership,
    'teamMembers/staff': {uid:'staff',role:'staff',storeId:'branch-a',status:'active'},
    'stores/master': {name:'Master',ownerUid:'legacy',currency:'GHS'},
    'stores/branch-a': {name:'Branch A',parentStoreId:'master',ownerUid:'a',currency:'GHS'},
    'stores/branch-b': {name:'Branch B',parentStoreId:'master',ownerUid:'b',currency:'GHS'},
    'stores/branch-c': {name:'Branch C',parentStoreId:'master',ownerUid:'c',currency:'GHS'},
    'stores/foreign': {name:'Foreign',ownerUid:'other',currency:'GHS'},
    'stores/grandchild': {name:'Grandchild',parentStoreId:'branch-a',ownerUid:'other'},
    'products/a': {storeId:'branch-a',name:'Soap',price:10,currency:'GHS',stockCount:5},
    'products/b': {storeId:'branch-b',name:'Soap',price:20,currency:'GHS',stockCount:3},
    'products/service': {storeId:'branch-c',name:'Massage',itemType:'service',price:50},
    'stores/branch-a/integrationBookings/visit': {storeId:'branch-a',reference:'ref-1',customerName:'Actual Customer A',serviceName:'Consult'},
    'integrationBookings/visit': {storeId:'branch-a',reference:'ref-1',customerName:'Actual Customer A'},
    'stores/branch-b/integrationBookings/visit': {storeId:'branch-b',reference:'ref-1',customerName:'Actual Customer B'},
    'sales/a': {storeId:'branch-a',currency:'GHS',total:10,createdAt:Timestamp.fromDate(new Date('2026-12-30T10:00:00Z'))},
    'sales/b': {storeId:'branch-b',currency:'USD',total:20,createdAt:Timestamp.fromDate(new Date('2026-12-30T10:00:00Z'))},
  })
}
const day = {startAt:'2026-12-30T00:00:00Z',endAt:'2026-12-31T00:00:00Z'}
const sale = {storeId:'branch-a',productId:'a',quantity:1,expectedUnitPrice:10,expectedCurrency:'GHS',paymentMethod:'cash',confirmed:true,requestId:'branch-sale-001'}

describe('master owner branch access', () => {
  it('discovers the master and all three direct children, not unrelated stores or grandchildren', async () => {
    const {db} = fixture()
    const result = await executeTool(db,'list_stores',{},owner)
    expect(result.stores.map((s:any)=>s.storeId).sort()).toEqual(['branch-a','branch-b','branch-c','master'])
    expect(result.stores).toContainEqual({storeId:'branch-b',name:'Branch B',parentStoreId:'master',role:'owner'})
    expect((await executeTool(db,'list_stores',{},'staff')).stores).toEqual([{storeId:'branch-a',name:'Branch A',role:'staff'}])
  })
  it('uses exact selected branch records for catalog, services, bookings and offline sales', async () => {
    const {db,get} = fixture()
    expect(await executeTool(db,'list_inventory',{storeId:'branch-a'},owner)).toMatchObject({storeId:'branch-a',items:[{productId:'a',name:'Soap',price:10}]})
    expect(await executeTool(db,'list_services',{storeId:'branch-c'},owner)).toMatchObject({storeId:'branch-c',services:[{serviceId:'service',name:'Massage'}]})
    const a = await executeTool(db,'list_branch_bookings',{storeId:'branch-a'},owner)
    expect(a).toMatchObject({complete:true,bookingCount:1,bookings:[{storeId:'branch-a',customer:{name:'Actual Customer A'}}]})
    const b = await executeTool(db,'list_branch_bookings',{storeId:'branch-b'},owner)
    expect(b.bookings[0].customer.name).toBe('Actual Customer B')
    await expect(executeTool(db,'record_sale',{...sale,productId:'b'},owner)).rejects.toThrow('Product not found')
    expect(await executeTool(db,'record_sale',sale,owner)).toMatchObject({storeId:'branch-a',total:10,stockCount:4})
    expect(get('products/b')?.stockCount).toBe(3)
  })
  it('does not guess a customer name when mirrored records conflict', async () => {
    const {db,put} = fixture()
    put('integrationBookings/visit',{storeId:'branch-a',reference:'ref-1',customerName:'Conflicting name'})
    const result = await executeTool(db,'list_branch_bookings',{storeId:'branch-a'},owner)
    expect(result.bookings).toMatchObject([{requiresReview:true,customer:{name:null,email:null,phone:null}}])
  })
  it.each(['bookingId','booking_id'])('deduplicates a checkout linked via %s while retaining the appointment document ID', async (linkField) => {
    const {db,put} = fixture()
    put('stores/branch-a/integrationOrders/checkout-doc',{
      storeId:'branch-a',reference:'payment-ref-2',recordType:'service_booking',
      [linkField]:'visit',customerName:'Actual Customer A',
    })
    put('integrationOrders/checkout-mirror',{
      storeId:'branch-a',reference:'payment-ref-2',recordType:'service_booking',
      [linkField]:'visit',customerName:'Actual Customer A',
    })
    // Same name is not a valid identifier; an independent appointment stays separate.
    put('stores/branch-a/integrationBookings/second-visit',{
      storeId:'branch-a',reference:'ref-2',customerName:'Actual Customer A',
    })
    const result = await executeTool(db,'list_branch_bookings',{storeId:'branch-a'},owner)
    expect(result).toMatchObject({complete:true,bookingCount:2})
    expect(result.bookings).toContainEqual(expect.objectContaining({
      bookingId:'visit',source:'storeBookings',reference:'ref-1',requiresReview:false,
      customer:expect.objectContaining({name:'Actual Customer A'}),
    }))
    const appointment = await executeTool(db,'get_store_booking',{storeId:'branch-a',source:'storeBookings',bookingId:'visit'},owner)
    expect(appointment).toMatchObject({bookingId:'visit',customer:{name:'Actual Customer A'}})
  })
  it('flags conflicting names between a booking and its differently referenced checkout order', async () => {
    const {db,put} = fixture()
    put('integrationOrders/payment-ref-2',{
      storeId:'branch-a',reference:'payment-ref-2',recordType:'service_booking',
      bookingId:'visit',booking_id:'visit',customerName:'Wrong Customer',
    })
    const result = await executeTool(db,'list_branch_bookings',{storeId:'branch-a'},owner)
    expect(result).toMatchObject({complete:true,bookingCount:1,bookings:[{
      bookingId:'visit',source:'storeBookings',requiresReview:true,customer:{name:null,email:null,phone:null},
    }]})
  })
  it('keeps checkout document IDs callable when the linked appointment document is unavailable', async () => {
    const {db,put} = fixture()
    put('stores/branch-c/integrationOrders/checkout-doc',{
      storeId:'branch-c',reference:'payment-ref-3',recordType:'service_booking',
      booking_id:'missing-appointment',customerName:'Checkout Customer',
    })
    put('integrationOrders/mirror-doc',{
      storeId:'branch-c',reference:'payment-ref-4',recordType:'service_booking',
      bookingId:'missing-appointment',customerName:'Checkout Customer',
    })
    const result = await executeTool(db,'list_branch_bookings',{storeId:'branch-c'},owner)
    expect(result).toMatchObject({complete:true,bookingCount:1,bookings:[{
      bookingId:'checkout-doc',source:'storeOrders',requiresReview:false,
    }]})
    expect(await executeTool(db,'get_store_booking',{storeId:'branch-c',source:'storeOrders',bookingId:'checkout-doc'},owner))
      .toMatchObject({bookingId:'checkout-doc',customer:{name:'Checkout Customer'}})
  })
  it('aggregates complete branch sales and separates currencies', async () => {
    const {db} = fixture()
    const report = await executeTool(db,'get_branch_sales_report',{storeIds:['branch-a','branch-b','branch-c'],...day},owner)
    expect(report).toMatchObject({complete:true,totalsByCurrency:{GHS:10,USD:20},branches:[
      {storeId:'branch-a',saleCount:1,totalsByCurrency:{GHS:10}},
      {storeId:'branch-b',saleCount:1,totalsByCurrency:{USD:20}},
      {storeId:'branch-c',saleCount:0,totalsByCurrency:{}},
    ]})
    await expect(executeTool(db,'get_branch_sales_report',{storeIds:['branch-a','foreign'],...day},owner)).rejects.toThrow('Store owner required')
    await expect(executeTool(db,'get_branch_sales_report',{storeIds:['branch-a'],...day},'staff')).rejects.toThrow('Store owner required')
  })
  it('never expands staff access, accepts alias memberships, or permits writes after unlinking', async () => {
    const {db,put,get} = fixture()
    await expect(executeTool(db,'list_branch_bookings',{storeId:'branch-b'},'staff')).rejects.toThrow('Store owner required')
    await expect(executeTool(db,'list_inventory',{storeId:'grandchild'},owner)).rejects.toThrow('Store owner required')
    put('teamMembers/master-owner',{...membership,status:'inactive'})
    put('teamMembers/alias',membership)
    await expect(executeTool(db,'record_sale',sale,owner)).rejects.toThrow('Store owner required')
    put('teamMembers/master-owner',membership)
    put('stores/branch-a',{name:'Branch A',parentStoreId:'foreign',ownerUid:'a'})
    await expect(executeTool(db,'record_sale',sale,owner)).rejects.toThrow('Store owner required')
    expect(get('products/a')?.stockCount).toBe(5)
  })
  it('rechecks the linked owner inside write transactions', async () => {
    const {db,get} = fixture()
    const original = db.runTransaction.bind(db)
    db.runTransaction = ((fn:any)=>original(async tx=>{
      const read = tx.get.bind(tx)
      tx.get = (async (ref:any)=>ref.path==='teamMembers/master-owner'
        ? {exists:true,data:()=>({...membership,status:'inactive'})}
        : read(ref)) as typeof tx.get
      return fn(tx)
    })) as typeof db.runTransaction
    await expect(executeTool(db,'record_sale',sale,owner)).rejects.toThrow('Store owner required')
    expect(get('products/a')?.stockCount).toBe(5)
  })
})

