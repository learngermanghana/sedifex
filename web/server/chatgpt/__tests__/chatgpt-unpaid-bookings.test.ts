import { Timestamp } from 'firebase-admin/firestore'
import { afterEach, expect, it, vi } from 'vitest'
import { executeTool, tools } from '../chatgpt-tools'
import { accraWeek } from '../chatgpt-unpaid-bookings'
import { memoryDb } from './memory-db'

const fixed = new Date('2026-12-24T08:00:00.000Z')
const booking = { storeId:'shop', bookingStatus:'confirmed', createdAt:Timestamp.fromDate(new Date('2026-12-21T00:00:00.000Z')),
  bookingDate:'2027-01-02', timezone:'Africa/Accra', serviceName:'Consultation',
  customer:{name:'Client', email:'owner-approved-address@example.com', phone:'+12025550142'},
  paymentStatus:'unpaid', paymentAmount:100, amountOutstanding:100, currency:'GHS', reference:'review-1' }
const run = (m: ReturnType<typeof memoryDb>, preview = false, uid = 'owner', dateBasis?: string) =>
  executeTool(m.db, preview ? 'preview_unpaid_booking_reminders' : 'list_unpaid_bookings_this_week', {storeId:'shop', dateBasis}, uid)
const store = {'stores/shop': {ownerUid:'owner'}, 'teamMembers/staff':{uid:'staff',role:'staff',status:'active',storeId:'shop'}}
afterEach(()=>vi.useRealTimers())

it('uses the Ghana Monday boundary and distinguishes booked from scheduled',async()=>{
  vi.useFakeTimers(); vi.setSystemTime(fixed)
  expect(accraWeek(new Date('2026-12-20T23:59:59.999Z'))).toMatchObject({start:'2026-12-14',endExclusive:'2026-12-21'})
  expect(accraWeek(new Date('2026-12-21T00:00:00.000Z'))).toMatchObject({start:'2026-12-21',endExclusive:'2026-12-28'})
  const m = memoryDb({...store,
    'stores/shop/integrationBookings/item':booking,
    'integrationBookings/item':booking,
    'integrationBookings/foreign':{...booking,storeId:'other',reference:'different'},
    'integrationBookings/next':{...booking,createdAt:Timestamp.fromDate(new Date('2026-12-28T00:00:00.000Z')),reference:'next'},
    'stores/shop/integrationOrders/merchandise':{storeId:'shop',recordType:'physical_order',createdAt:booking.createdAt},
  })
  const result = await run(m)
  expect(result).toMatchObject({complete:true,totalMatching:1,dateBasis:'booked',bookings:[{bookingId:'item',outstandingAmount:100,date:'2026-12-21'}]})
  expect(JSON.stringify(result)).not.toMatch(/example.com|12025550142/)
  expect((await run(m,false,'owner','scheduled')).totalMatching).toBe(0)
})

it('drafts for the exact saved recipient and does not write or send',async()=>{
  vi.useFakeTimers(); vi.setSystemTime(fixed)
  const m = memoryDb({...store, 'stores/shop/integrationBookings/item':booking})
  const before = m.entries()
  const result = await run(m,true)
  expect(result).toMatchObject({status:'preview_only',sent:false,drafts:[{to:'owner-approved-address@example.com'}]})
  expect(result.drafts[0].body).toContain('GHS 100.00')
  expect(m.entries()).toEqual(before)
  expect(tools.find(t=>t.name==='preview_unpaid_booking_reminders')).toMatchObject({
    securitySchemes:[{type:'oauth2',scopes:['merchant-bookings:read']}],annotations:{readOnlyHint:true}})
  await expect(run(m,true,'staff')).rejects.toThrow('Store owner')
  await expect(run(m,false,'outside')).rejects.toThrow('Store owner')
})

it('withholds conflicting mirrors, uncertain payments and changed recipients from drafts',async()=>{
  vi.useFakeTimers(); vi.setSystemTime(fixed)
  const row = (reference:string, extra:Record<string, unknown>={}) => ({...booking,reference,...extra})
  const m = memoryDb({...store,
    'stores/shop/integrationBookings/mirror1':row('mirror'),
    'integrationOrders/mirror1':row('mirror',{createdAt:null,recordType:'service_booking',paymentStatus:'paid',amountOutstanding:0}),
    'integrationBookings/unknown':row('unknown',{paymentStatus:'manual_review'}),
    'integrationBookings/noamount':row('noamount',{amountOutstanding:null}),
    'integrationBookings/failed':row('failed',{paymentStatus:'failed'}),
    'integrationBookings/partial':row('partial',{paymentStatus:'partially_paid',amountPaid:50,amountOutstanding:50}),
    'integrationBookings/disagreement':row('disagreement',{customerEmail:'changed@example.com'}),
    'integrationBookings/cancelled':row('cancelled',{bookingStatus:'cancelled'}),
  })
  const result = await run(m,true)
  expect(result).toMatchObject({paymentNeedsReview:5,recipientNeedsReview:1,totalMatching:2,sent:false,drafts:[{bookingId:'partial'}]})
  expect(result.drafts[0].body).toContain('GHS 50.00')
  expect(JSON.stringify(result)).not.toContain('changed@example.com')
})

it('fails closed instead of presenting a partial or unsafe batch from a capped scan',async()=>{
  vi.useFakeTimers(); vi.setSystemTime(fixed)
  const data = Object.fromEntries(Array.from({length:401},(_,i)=>['integrationBookings/book-'+i,{...booking,reference:'reference-'+i}]))
  const m = memoryDb({...store,...data})
  expect(await run(m,true)).toMatchObject({complete:false,drafts:[],sent:false})
})

it('does not scan older rows and distinguishes the indexed result from legacy coverage', async()=>{
  vi.useFakeTimers(); vi.setSystemTime(fixed)
  const older = Object.fromEntries(Array.from({length:450},(_,i)=>['integrationBookings/historical-'+i,
    {...booking,createdAt:Timestamp.fromDate(new Date('2025-12-21T00:00:00.000Z')),reference:'history-'+i}]))
  const m=memoryDb({...store,...older,'integrationBookings/current':booking,
    'integrationBookings/legacy':{...booking,createdAt:'2026-12-24T00:00:00.000Z',reference:'legacy'},
    'stores/shop/integrationBookings/scheduled':{...booking,bookingDate:null,startAt:'2026-12-24T10:00:00.000Z',
      createdAt:Timestamp.fromDate(new Date('2026-12-20T10:00:00.000Z')),reference:'scheduled'},
  })
  expect(await run(m)).toMatchObject({complete:true,totalMatching:1,bookings:[{bookingId:'current'}],
    coverage:{legacyRecordsVerified:false,fields:['createdAt (Firestore Timestamp)']}})
  expect(await run(m,false,'owner','scheduled')).toMatchObject({complete:true,totalMatching:1,
    bookings:[{bookingId:'scheduled'}],coverage:{legacyRecordsVerified:false}})
})
