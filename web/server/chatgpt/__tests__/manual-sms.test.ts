import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { executeTool, tools } from '../chatgpt-tools'
import { segments, smsInput } from '../manual-sms'
import { memoryDb } from './memory-db'

const configPath = 'chatgpt_manual_sms_config/shop'
const config = { enabled:true, senderId:'ShopOne', balance:100, rates:{sms:{GH:{perSegment:12}}} }
const data = { storeId:'shop', message:'The shop closes early today.', recipients:['+233550000000','+233550000001'] }
const make = () => memoryDb({
  'stores/shop': {ownerUid:'owner',bulkMessagingCredits:500},
  'teamMembers/staff':{role:'staff',storeId:'shop'},
  [configPath]: config,
})
const preview = (m: ReturnType<typeof make>, uid='owner') => executeTool(m.db,'preview_store_sms',data,uid)
const send = (m: ReturnType<typeof make>, p: object, overrides: object = {}, uid='owner') =>
  executeTool(m.db,'send_store_sms',{...data,...p,confirmed:true,authorizedRecipients:true,...overrides},uid)
beforeEach(()=>{
  vi.stubEnv('SEDIFEX_MANUAL_SMS_PREVIEW_SECRET','fake-preview-secret-32-characters-minimum')
  vi.stubEnv('HUBTEL_CLIENT_ID','fake-id')
  vi.stubEnv('HUBTEL_CLIENT_SECRET','fake-secret')
  vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({status:'success',messageId:'fake-message'}))))
})
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();vi.restoreAllMocks()})

describe('one-time manual SMS',()=>{
  it('previews without sending or writing and accounts for both encodings',async()=>{
    const m=make(), before=m.entries()
    await expect(preview(m)).resolves.toMatchObject({credits:24,balance:100,providerStatus:'not_sent'})
    expect(m.entries()).toEqual(before)
    expect(fetch).not.toHaveBeenCalled()
    expect(segments('^'.repeat(81))).toBe(2)
    expect(segments('你'.repeat(71))).toBe(2)
    expect(()=>smsInput({...data,recipients:['+233550000000','+233 550000000']})).toThrow('duplicate')
  })
  it('denies staff, stale previews, altered content and missing consent',async()=>{
    const m=make(), p=await preview(m)
    await expect(preview(m,'staff')).rejects.toThrow('owner')
    await expect(send(m,p,{ message:'Different' })).rejects.toThrow('no longer matches')
    await expect(send(m,p,{authorizedRecipients:false})).rejects.toThrow('Confirm')
    vi.spyOn(Date,'now').mockReturnValue(p.previewAtMs+301_000)
    await expect(send(m,p)).rejects.toThrow('fresh')
    expect(fetch).not.toHaveBeenCalled()
    expect(m.get(configPath)?.balance).toBe(100)
  })
  it('debits only the protected balance, once, and suppresses retries',async()=>{
    const m=make(), p=await preview(m)
    await Promise.all([send(m,p),send(m,p)])
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(m.get(configPath)?.balance).toBe(76)
    expect(m.get('stores/shop')?.bulkMessagingCredits).toBe(500)
    await expect(send(m,p)).resolves.toMatchObject({providerStatus:'accepted',accepted:2})
    expect(fetch).toHaveBeenCalledTimes(2)
  })
  it('keeps unverified outcomes locked and blocks a disabled workspace',async()=>{
    const m=make(), p=await preview(m)
    vi.mocked(fetch).mockRejectedValue(new Error('synthetic timeout'))
    await expect(send(m,p)).resolves.toMatchObject({providerStatus:'review_required',unverified:2})
    await send(m,p)
    expect(fetch).toHaveBeenCalledTimes(2)
    m.put(configPath,{...config,enabled:false})
    await expect(preview(m)).rejects.toThrow('not enabled')
  })
  it('publishes a confirm-gated tool, not a booking automation',()=>{
    expect(tools.find(t=>t.name==='send_store_sms')).toMatchObject({annotations:{destructiveHint:true},securitySchemes:[{scopes:['sms:send']}]})
    const index = new URL('../../../../functions/src/index.ts', import.meta.url)
    if (existsSync(index)) expect(readFileSync(index,'utf8')).not.toMatch(/booking(?:Lifecycle)?Sms|scheduleManualSms/)
  })
})
