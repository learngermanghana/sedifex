import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { memoryDb } from './memory-db'
import mcp from '../chatgpt-mcp'

const { auth, holder } = vi.hoisted(() => ({
  auth: { uid: 'owner', scope: 'services:read services:edit' }, holder: { db: null as unknown },
}))
vi.mock('jose', () => ({
  createRemoteJWKSet: () => ({}),
  jwtVerify: async () => ({ payload: { sub: auth.uid, scope: auth.scope } }),
}))
vi.mock('../../../api/_firebase-admin.js', () => ({ db: () => holder.db, getAdmin: () => ({}) }))

const path = 'products/consultation'
const item = { storeId:'shop', itemType:'service', serviceKind:'consultation', salesMode:'book_now', name:'Coaching',
  price:100, priceMinor:10000, amountMinor:10000, sellingPrice:100, priceGhs:100, priceUsd:8, currency:'GHS', durationMinutes:45,
  status:'published', isPublished:true, isWebsiteVisible:true, publicBookingEnabled:false, publicListingId:'coaching-link', customFlag:'preserve' }
const listing = { storeId:'shop', sourceProductId:'consultation', itemType:'service', name:'Coaching', price:100,
  currency:'GHS', status:'published', isPublished:true, amountMinor:10000, fullFee:100, isVisible:true, slug:'coaching' }
const proposal = {storeId:'shop',serviceId:'consultation',name:'Career Coaching',price:125.5}
function database(changes: Record<string, Record<string, unknown>> = {}) {
  const m = memoryDb({
    'stores/shop':{ownerUid:'owner'}, 'teamMembers/staff':{uid:'staff',storeId:'shop',role:'staff'},
    [path]:item, 'publicListings/coaching-link':listing,
    'systemConfig/currencyRates':{usdToGhs:12.5,ghsToUsd:0.08,fetchedAtIso:new Date(Date.now()-86400000).toISOString()},
    'integrationBookings/booked':{storeId:'shop',serviceId:'consultation',serviceName:'Coaching',paymentAmount:100},
    ...changes,
  })
  // Extend the shared test double locally to support transaction query reads
  // and where-in on service aliases without touching other tests.
  const add = (collection: any, path: string) => {
    const doc = collection.doc.bind(collection), where = collection.where.bind(collection)
    collection.doc = (...a: any[]) => {
      const ref = doc(...a), child = ref.collection.bind(ref)
      ref.collection = (name: string) => add(child(name), ref.path + '/' + name)
      return ref
    }
    collection.where = (field: string, op: string, values: unknown[]) => {
      if (op !== 'in') return where(field,op,values)
      return {limit: () => ({ get: async () => ({
        empty: !m.entries().some(([key,row]) => key.startsWith(path+'/') && key.split('/').length === path.split('/').length+1 && values.includes(row[field])),
      }) })}
    }
    return collection
  }
  const base = m.db as any
  holder.db = { ...base, collection: (name: string) => add(base.collection(name),name),
    runTransaction: (fn: any) => base.runTransaction((tx: any) =>
      fn({...tx,get:(ref: any)=>ref.path ? tx.get(ref) : ref.get()})),
  }
  return m
}
async function call(name?: string, args: Record<string, unknown> = {}) {
  const response = { code: 200, payload: {} as any }
  const res = { setHeader: () => undefined, status: (code: number) => { response.code = code; return res },
    json: (data: unknown) => { response.payload = data; return res } }
  await mcp({ method:'POST', headers:{ authorization:'Bearer fixture' }, body:{
    jsonrpc:'2.0', id:1, method:name ? 'tools/call' : 'tools/list', params:name ? {name, arguments:JSON.parse(JSON.stringify(args))} : undefined,
  }} as any,res as any)
  return response.payload
}
const preview = (args: Record<string, unknown> = proposal) => call('preview_service_details',args)
const apply = (previewRevision: string, args: Record<string, unknown> = {}) =>
  call('update_service_details',{...proposal,previewRevision,confirmed:true,requestId:'edit-service-01',...args})
const content = (r: any) => r.result?.structuredContent
const error = (r: any) => r.result?.content?.[0]?.text ?? r.error?.message

describe('Service details through the real MCP endpoint',()=>{
  beforeEach(()=>{
    auth.uid='owner'; auth.scope='services:read services:edit'
    vi.stubEnv('SEDIFEX_MCP_OAUTH_ISSUER','https://issuer.example.test')
    vi.stubEnv('SEDIFEX_MCP_RESOURCE_URL','https://resource.example.test')
    vi.stubEnv('SEDIFEX_MCP_JWKS_URL','https://issuer.example.test/keys')
    vi.stubEnv('SEDIFEX_OAUTH_ISSUER','https://unused.example.test')
  })
  afterEach(()=>vi.unstubAllEnvs())
  it('previews exact values, rewrites all active price aliases and keeps the listing and historical booking consistent',async()=>{
    const m=database(), ticket=content(await preview())
    expect(ticket).toMatchObject({saved:false,before:{name:'Coaching',price:100,currency:'GHS'},after:{name:'Career Coaching',price:125.5,currency:'GHS',priceGhs:125.5,priceUsd:10.04}})
    expect(m.get(path)).toEqual(item)
    const result=content(await apply(ticket.previewRevision))
    expect(result).toMatchObject({saved:true,publicProjectionSaved:true,externalWebsiteVerified:false})
    expect(m.get(path)).toMatchObject({name:'Career Coaching',price:125.5,priceMinor:12550,amountMinor:12550,
      sellingPrice:125.5,priceGhs:125.5,priceUsd:10.04,currency:'GHS',publicBookingEnabled:false,isWebsiteVisible:true,durationMinutes:45,customFlag:'preserve'})
    expect(m.get('publicListings/coaching-link')).toMatchObject({name:'Career Coaching',amountMinor:12550,price:125.5,fullFee:125.5,slug:'coaching',isVisible:true})
    expect(m.get('integrationBookings/booked')).toMatchObject({paymentAmount:100,serviceName:'Coaching'})
    expect(content(await apply(ticket.previewRevision))).toMatchObject({duplicate:true,saved:true})
  })
  it('reports the paid-only rule without changing it and rejects a preview if it changes', async () => {
    const old = { publicBooking: { paidOnlineBookingsOnly: true, availability: { start: '10:00' } } }
    const m = database({ 'storeSettings/shop': old })
    const list = content(await call('list_services', { storeId: 'shop' }))
    expect(list.bookingPolicy).toMatchObject({ paidOnlineBookingsOnly: true, paymentConfirmsAppointment: false })
    const first = content(await preview())
    expect(first.bookingPolicy).toMatchObject({ thisServiceRequiresVerifiedPayment: true, existingBookingsChanged: false })
    m.put('storeSettings/shop', { publicBooking: { ...old.publicBooking, paidOnlineBookingsOnly: false } })
    expect(error(await apply(first.previewRevision))).toMatch(/booking policy changed/)
    m.put('storeSettings/shop', old)
    const fresh = content(await preview())
    expect(content(await apply(fresh.previewRevision))).toMatchObject({ saved: true, bookingPolicyChanged: false })
    expect(m.get('storeSettings/shop')).toEqual(old)
    expect(m.get('integrationBookings/booked')?.paymentAmount).toEqual(100)
  })
  it('requires owner, the dedicated edit scope, and exact confirmation',async()=>{
    const m=database(), ticket=content(await preview())
    auth.scope='services:read services:write services:publish'
    expect(error(await apply(ticket.previewRevision))).toMatch(/scope|permissions/i)
    auth.scope='services:read services:edit'
    expect(error(await apply(ticket.previewRevision,{confirmed:false}))).toMatch(/confirmation|invalid/i)
    auth.uid='staff'
    expect(error(await preview())).toMatch(/owner/i)
    expect(error(await apply(ticket.previewRevision))).toMatch(/owner/i)
    expect(m.get(path)).toEqual(item)
  })
  it('rejects stale previews, mismatched requested edits and changed exchange rates',async()=>{
    const m=database(), ticket=content(await preview())
    expect(error(await apply(ticket.previewRevision,{price:135}))).toMatch(/changed/i)
    m.put('systemConfig/currencyRates',{usdToGhs:10,ghsToUsd:0.1,fetchedAtIso:new Date().toISOString()})
    expect(error(await apply(ticket.previewRevision))).toMatch(/changed/i)
    expect(m.get(path)).toEqual(item)
  })
  it.each([{priceMinor:20000},{allowDepositPayment:true},{depositAmount:25},{checkoutUrl:'https://example.test/captured'},{itemType:'product'}])('fails closed for an incompatible record: %j',async patch=>{
    const m=database({[path]:{...item,...patch}})
    expect((await preview()).result?.isError).toBe(true)
    expect(m.get(path)).toEqual({...item,...patch})
  })
  it('rejects linked slots, unsafe slugs and out-of-sync public pricing',async()=>{
    database({'stores/shop/integrationAvailabilitySlots/slot':{serviceId:'draft-consultation',price:100}})
    expect(error(await preview())).toMatch(/slot/i)
    database({'publicListings/coaching-link':{...listing,price:110}})
    expect(error(await preview())).toMatch(/public listing/i)
    database({'products/draft-id':{...item,publicListingId:null}})
    expect(error(await preview({...proposal,serviceId:'draft-id'}))).toMatch(/address/i)
  })
  it('allows a simple draft name edit without publishing it or changing price',async()=>{
    const draft={...item,isPublished:false,status:'draft',isWebsiteVisible:false,publicListingId:null}
    const m=database({[path]:draft})
    const ticket=content(await preview({...proposal,price:undefined}))
    const result=content(await apply(ticket.previewRevision,{price:undefined}))
    expect(result).toMatchObject({saved:true,publicProjectionSaved:false})
    expect(m.get(path)).toMatchObject({name:'Career Coaching',status:'draft',isPublished:false,price:100})
  })
})
