import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { memoryDb } from './memory-db'
import mcp from '../chatgpt-mcp'

const { auth, holder } = vi.hoisted(() => ({
  auth: {uid:'owner',scope:'customers:write'}, holder:{db:null as unknown},
}))
vi.mock('jose',()=>({createRemoteJWKSet:()=>({}),jwtVerify:async()=>({payload:{sub:auth.uid,scope:auth.scope}})}))
vi.mock('../../../api/_firebase-admin.js',()=>({db:()=>holder.db,getAdmin:()=>({})}))

function database(extra: Record<string,Record<string,unknown>>={}) {
  const m=memoryDb({'stores/shop':{ownerUid:'owner'},'teamMembers/staff':{uid:'staff',storeId:'shop',status:'active',role:'staff'},...extra})
  const base=m.db as any
  const wrap=(query:any):any=>{
    const {where,limit,doc}=query
    return {...query, select:()=>wrap(query), where:(...a:any[])=>wrap(where(...a)),limit:(...a:any[])=>wrap(limit(...a)),
      doc:(...a:any[])=>{const ref=doc(...a);return {...ref,collection:(name:string)=>wrap(ref.collection(name))}},
    }
  }
  holder.db={...base,collection:(name:string)=>wrap(base.collection(name)),
    runTransaction:(fn:any)=>base.runTransaction((tx:any)=>fn({...tx,get:(ref:any)=>ref.path ? tx.get(ref) : ref.get()}))}
  return m
}
const proposal={storeId:'shop',name:'New Client',phone:'024 123 4567',email:' Client@Example.org '}
async function call(name?:string,args:Record<string,unknown>={}){
  const response={code:200,payload:{} as any}
  const res={setHeader:()=>undefined,status:(code:number)=>{response.code=code;return res},
    json:(data:unknown)=>{response.payload=data;return res}}
  await mcp({method:'POST',headers:{authorization:'Bearer fixture'},body:{jsonrpc:'2.0',id:1,
    method:name?'tools/call':'tools/list',params:name?{name,arguments:JSON.parse(JSON.stringify(args))}:undefined}} as any,res as any)
  return response.payload
}
const preview=(args:Record<string,unknown>=proposal)=>call('preview_store_customer',args)
const apply=(previewRevision:string,args:Record<string,unknown>={})=>
  call('create_store_customer',{...proposal,previewRevision,confirmed:true,requestId:'create-client-1',...args})
const result=(r:any)=>r.result?.structuredContent
const error=(r:any)=>r.result?.content?.[0]?.text??r.error?.message
const customers=(m:ReturnType<typeof memoryDb>)=>m.entries().filter(([path])=>path.startsWith('customers/'))

describe('Create new customer via MCP JSON-RPC',()=>{
  beforeEach(()=>{
    auth.uid='owner';auth.scope='customers:write'
    vi.stubEnv('SEDIFEX_MCP_OAUTH_ISSUER','https://issuer.example.test')
    vi.stubEnv('SEDIFEX_MCP_RESOURCE_URL','https://resource.example.test')
    vi.stubEnv('SEDIFEX_MCP_JWKS_URL','https://issuer.example.test/keys')
    vi.stubEnv('SEDIFEX_OAUTH_ISSUER','https://unused.example.test')
  })
  afterEach(()=>vi.unstubAllEnvs())
  it('previews exact normalized fields and saves only one native contact without debt or notification',async()=>{
    const m=database({'customers/foreign':{storeId:'another',phone:'+233241234567',email:'client@example.org',name:'Other',debt:{outstandingCents:8200}}})
    const ticket=result(await preview())
    expect(ticket).toMatchObject({saved:false,notificationSent:false,contact:{name:'New Client',phone:'+233241234567',email:'client@example.org'}})
    expect(customers(m)).toHaveLength(1)
    const outcome=result(await apply(ticket.previewRevision))
    expect(outcome).toMatchObject({saved:true,debtChanged:false,notificationSent:false})
    const native=m.get('customers/'+outcome.customerId)
    expect(native).toMatchObject({storeId:'shop',name:'New Client',displayName:'New Client',
      email:'client@example.org',emailKey:'client@example.org',phone:'+233241234567',phoneKey:'233241234567'})
    expect(native).not.toHaveProperty('debt')
    expect(m.entries().filter(([path])=>/notification|invitation/.test(path))).toHaveLength(0)
    expect(result(await apply(ticket.previewRevision))).toMatchObject({duplicate:true,customerId:outcome.customerId})
    expect(customers(m)).toHaveLength(2)
  })
  it('rejects legacy case/phone formatting and booking-contact mirrors without disclosing or overwriting the match',async()=>{
    const fixtures=[
      {'customers/legacy':{storeId:'shop',email:'CLIENT@Example.org',name:'Must not disclose'}},
      {'customers/legacy':{storeId:'shop',phone:'(024) 123-4567',name:'Must not disclose'}},
      {'stores/shop/customers/booking-contact':{phone:'00233241234567',name:'Must not disclose'}},
    ]
    for(const fixture of fixtures){
      const m=database(fixture as Record<string,Record<string,unknown>>)
      const before=customers(m)
      const message=error(await preview())
      expect(message).toMatch(/already exists/i)
      expect(message).not.toContain('Must not disclose')
      expect(customers(m)).toEqual(before)
    }
  })
  it('requires owner, dedicated scope, explicit approval and the identical preview',async()=>{
    const m=database(),ticket=result(await preview())
    auth.scope='services:write'
    expect(error(await apply(ticket.previewRevision))).toMatch(/scope|permission/i)
    auth.scope='customers:write';auth.uid='staff'
    expect(error(await apply(ticket.previewRevision))).toMatch(/owner/i)
    expect(error(await preview())).toMatch(/owner/i)
    auth.uid='owner'
    expect(error(await apply(ticket.previewRevision,{confirmed:false}))).toMatch(/invalid|approval/i)
    expect(error(await apply(ticket.previewRevision,{phone:'025 123 4567'}))).toMatch(/changed/i)
    expect(error(await apply(ticket.previewRevision,{debt:100}))).toMatch(/invalid/i)
    expect(customers(m)).toHaveLength(0)
  })
  it('rechecks duplicates introduced between review and approval',async()=>{
    const m=database(),ticket=result(await preview())
    m.put('customers/native-add',{storeId:'shop',email:'Client@example.ORG',debt:{outstandingCents:1000}})
    expect(error(await apply(ticket.previewRevision))).toMatch(/already exists/i)
    expect(customers(m)).toHaveLength(1)
    expect(m.get('customers/native-add')?.debt).toEqual({outstandingCents:1000})
  })
  it('permits only one of two approved concurrent requests sharing email but not phone',async()=>{
    const m=database(), first=result(await preview()), second=result(await preview({...proposal,phone:'025 123 4567'}))
    const responses=await Promise.all([apply(first.previewRevision),apply(second.previewRevision,{phone:'025 123 4567',requestId:'create-client-2'})])
    expect(responses.filter(r=>result(r)?.saved)).toHaveLength(1)
    expect(customers(m)).toHaveLength(1)
  })
  it('does not guess about a large unchecked legacy workspace or validate a name-only record',async()=>{
    database(Object.fromEntries(Array.from({length:151},(_,i)=>['customers/legacy-'+i,{storeId:'shop',name:'Existing'}])))
    expect(error(await preview())).toMatch(/too many legacy/i)
    expect(error(await preview({storeId:'shop',name:'No verified contact'}))).toMatch(/phone number or email/i)
  })
})
