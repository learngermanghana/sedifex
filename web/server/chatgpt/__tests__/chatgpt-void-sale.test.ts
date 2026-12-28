import { describe, expect, it, vi } from 'vitest'
import { executeTool, tools } from '../chatgpt-tools'
import { memoryDb } from './memory-db'

const path = 'sales/example-sale'
const product = 'products/example-product'
const sale = {
  storeId:'shop', branchId:'shop', source:'pos', total:45, createdAt:'2026-12-28T09:00:00Z',
  payment:{method:'cash',amountPaid:45}, customer:{phone:'private-phone'},
  items:[
    {productId:'example-product',name:'Sample product',qty:1,type:'product'},
    {productId:'example-product',name:'Sample product',qty:2,type:'product'},
    {productId:'example-service',name:'Sample service',qty:1,type:'service',isService:true},
  ],
}
const create = () => memoryDb({
  'stores/shop':{ownerUid:'owner',currency:'GHS'},
  'stores/other':{ownerUid:'other-owner',currency:'GHS'},
  'teamMembers/cashier':{uid:'cashier',storeId:'shop',role:'staff',status:'active'},
  [path]:sale, [product]:{storeId:'shop',stockCount:7},
})
const base = {storeId:'shop',saleId:'example-sale',reason:'Cashier entered the wrong item'}
const preview = (db: ReturnType<typeof create>, uid = 'owner', args = base) => executeTool(db.db,'preview_store_sale_void',args,uid)
const voidSale = (db: ReturnType<typeof create>, args: object, uid = 'owner') => executeTool(db.db,'void_store_sale',args,uid)
async function command(db: ReturnType<typeof create>) {
  const { previewAtMs, previewRevision } = await preview(db)
  return { ...base, previewAtMs, previewRevision, requestId:'example-void-001',confirmed:true }
}

describe('ChatGPT confirmed offline sale correction', () => {
  it('previews the exact reversal without writes or customer contact details', async () => {
    const db = create(), before = db.entries()
    const result = await preview(db)
    expect(result).toMatchObject({ saleId:base.saleId,total:45,currency:'GHS',reason:base.reason,
      stockToRestore:[{productId:'example-product',quantity:3}],voided:false,refundIssued:false })
    expect(JSON.stringify(result)).not.toContain('private-phone')
    expect(db.entries()).toEqual(before)
  })
  it('voids, reverses stock and keeps one audit entry and a safe retry', async () => {
    const db = create(), args = await command(db)
    await expect(voidSale(db,args)).resolves.toMatchObject({status:'voided',refundIssued:false})
    expect(db.get(product)?.stockCount).toBe(10)
    expect(db.get(path)).toMatchObject({status:'voided',voidedBy:'owner',voidReason:base.reason,total:45,payment:sale.payment})
    const entries = db.entries()
    expect(entries.filter(([k])=>k.startsWith('ledger/')).map(([,v])=>v)).toMatchObject([{refId:base.saleId,type:'sale_void',qtyChange:3}])
    expect(entries.filter(([k])=>k.startsWith('activity/')).map(([,v])=>v)).toMatchObject([{refId:base.saleId,actor:'owner'}])
    await expect(voidSale(db,args)).resolves.toMatchObject({duplicate:true})
    await expect(voidSale(db,{...args,requestId:'example-void-002'})).rejects.toThrow('already been voided')
    expect(db.entries()).toEqual(entries)
  })
  it('denies staff, another owner, stale previews, and unconfirmed or changed requests', async () => {
    const db = create(), args = await command(db), before = db.entries()
    await expect(preview(db,'cashier')).rejects.toThrow('Store owner')
    await expect(voidSale(db,args,'cashier')).rejects.toThrow('Store owner')
    await expect(preview(db,'other-owner',{...base,storeId:'other'})).rejects.toThrow('not found in this store')
    await expect(voidSale(db,{...args,confirmed:false})).rejects.toThrow('confirmation')
    await expect(voidSale(db,{...args,reason:'An entirely different reason'})).rejects.toThrow('changed')
    vi.spyOn(Date,'now').mockReturnValue(args.previewAtMs + 600001)
    try { await expect(voidSale(db,args)).rejects.toThrow('expired') } finally { vi.restoreAllMocks() }
    expect(db.entries()).toEqual(before)
  })
  it('rejects changes after preview, provider payments and cross-store stock', async () => {
    for (const [key, patch] of [
      [path,{...sale,total:46}], [path,{...sale,paystackReference:'already-paid'}],
      [path,{...sale,status:'refunded'}], [path,{...sale,payment:{...sale.payment,amountPaid:20}}], [product,{storeId:'other',stockCount:7}],
      ['stores/shop',{ownerUid:'next-owner',currency:'GHS'}],
    ] as const) {
      const db = create(), args = await command(db)
      db.put(key,patch)
      const before = db.entries()
      await expect(voidSale(db,args)).rejects.toThrow()
      expect(db.entries()).toEqual(before)
    }
  })
  it('advertises a separate OAuth scope and a destructive confirmed action', () => {
    expect(tools.find(t=>t.name==='preview_store_sale_void')?.annotations.readOnlyHint).toBe(true)
    expect(tools.find(t=>t.name==='void_store_sale')).toMatchObject({
      securitySchemes:[{type:'oauth2',scopes:['sales:void']}],
      annotations:{readOnlyHint:false,destructiveHint:true},
    })
  })
})
