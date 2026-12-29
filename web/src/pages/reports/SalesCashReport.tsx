import { useEffect, useMemo, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { httpsCallable } from 'firebase/functions'
import { functions } from '../../firebase'
import { useActiveStore } from '../../hooks/useActiveStore'
import { useAuthUser } from '../../hooks/useAuthUser'
import { useMemberships } from '../../hooks/useMemberships'
import { exportReportPdf, formatDate, formatMoney } from './reportUtils'
import { excelXml, inPeriod, joinBranch, totals, type Page, type Row } from './salesModel'
import './unifiedSales.css'

const fetchPage = httpsCallable<{storeId:string;source:string;cursor:string|null},Page>(functions,'salesReportPage')
const channels=['All sales','Sell/POS','Quick Pay','Website','Bookings']
const ranges=['Today','Yesterday','This week','This month','All dates','Custom']
const money=(value:number, currency:string)=>formatMoney(value/100,currency)
const date=(value:number)=>value ? formatDate(value) : '—'
const size=25
type Branch = { id:string; name:string; owner:boolean; rows:Row[] }

async function loadBranch(storeId:string, cancelled:()=>boolean):Promise<Branch> {
  async function read(source:string) {
    let cursor:string|null=null
    const pages:Page[]=[]
    do {
      if (cancelled()) throw new Error('Cancelled')
      const result:Page=(await fetchPage({storeId,source,cursor})).data
      pages.push(result)
      cursor=result.next
    } while(cursor)
    return pages
  }
  const pos=await read('sales')
  const owner=pos[0].owner
  const sources=owner ? ['cashOrders','integrationOrders','integrationBookings','checkoutIntents'] : ['cashOrders']
  const pages=pos.concat(...await Promise.all(sources.map(read)))
  if (pages.some(p=>p.owner!==owner)) throw new Error('Store access changed. Refresh to continue.')
  return {id:storeId,name:pos[0].branch || storeId,owner,rows:joinBranch(storeId,pages)}
}

export default function SalesCashReport() {
  const {storeId,error}=useActiveStore()
  const user=useAuthUser()
  const {memberships,loading,linkedLoadFailed}=useMemberships(storeId)
  const {search}=useLocation()
  if (!storeId || !user || loading) return <p role="status">{error || 'Loading store…'}</p>
  const owner=memberships.some(m=>m.uid===user.uid && m.storeId===storeId && m.role==='owner')
  const stores=[...new Set([storeId,...memberships.flatMap(m=>owner && m.uid===user.uid && m.role==='owner' && m.storeId ? [m.storeId] : [])])]
  const scope=JSON.stringify(stores)
  return <Report key={JSON.stringify([user.uid,scope,search])} scope={scope} search={search} limited={linkedLoadFailed}/>
}

function Report({scope,search,limited}:{scope:string;search:string;limited:boolean}) {
  const params=new URLSearchParams(search)
  const [source,setSource]=useState(params.get('source')==='pos'?'Sell/POS':params.get('source')==='website'?'Website':'All sales')
  const [range,setRange]=useState(params.get('range')==='all'?'All dates':'Today')
  const [branches,setBranches]=useState<Branch[]>([])
  const [branch,setBranch]=useState<string>(()=>JSON.parse(scope)[0])
  const [refresh,setRefresh]=useState(0)
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const [filters,setFilters]=useState({staff:'',method:'',kind:'',status:'',query:'',from:'',to:''})
  const [asOf,setAsOf]=useState(0)
  const [page,setPage]=useState(0)
  const [advanced,setAdvanced]=useState(false)
  const update=(key:keyof typeof filters,value:string)=>{setFilters(f=>({...f,[key]:value}));setPage(0)}
  useEffect(()=>{
    let stopped=false
    setBranches([]);setError('')
    async function load() {
      const results:Branch[]=[]
      for (const id of JSON.parse(scope) as string[]) {
        if (stopped) return
        results.push(await loadBranch(id,()=>stopped))
      }
      if (!stopped) {setAsOf(Date.now());setBranches(results)}
    }
    load().catch(e=>{if (!stopped) setError(e instanceof Error ? e.message : 'Could not load sales. Try again.')})
    return ()=>{stopped=true}
  },[scope,refresh])
  const owner=branches.length>0 && branches.every(b=>b.owner)
  const all=useMemo(()=>branches.flatMap(b=>b.rows).sort((a,b)=>b.date-a.date),[branches])
  const people=new Map(all.filter(r=>r.staff).map(r=>[r.staff,r.person]))
  const invalid=range==='Custom' && filters.from && filters.to && filters.from>filters.to
  const rows=all.filter(r=>
    !invalid && (!branch || branch===r.store) && (source==='All sales' || source===r.source) &&
    inPeriod(r.date,range,filters.from,filters.to) &&
    (!filters.staff || (r.staff||'__none')===filters.staff) && (!filters.method || r.methods.includes(filters.method)) &&
    (!filters.kind || filters.kind===r.kind) && (!filters.status || filters.status===r.status) &&
    [r.customer,r.contact,r.reference,r.person,r.item,r.booking,r.id].join(' ').toLowerCase().includes(filters.query.toLowerCase().trim()))
  const sums=totals(rows)
  const start=Math.min(page*size,Math.max(0,Math.floor((rows.length-1)/size)*size))
  const count=Number(!!filters.staff)+Number(!!filters.method)+Number(!!filters.kind)+Number(!!filters.status)
  function reset(){
    setFilters({staff:'',method:'',kind:'',status:'',query:'',from:'',to:''})
    setRange('All dates');setSource('All sales');setPage(0)
  }
  async function voidSale(r:Row) {
    const reason=window.prompt('Why void this receipt? Enter at least five characters.')?.trim()
    if (!reason) return
    if (reason.length<5) return window.alert('Please enter at least five characters.')
    if (!window.confirm('Void '+r.reference+' at '+r.branch+' and restore stock? This cannot be undone. Refund separately through the payment provider.')) return
    setBusy(true)
    try {
      await httpsCallable(functions,'voidSale')({storeId:r.store,saleId:r.id,reason})
      setRefresh(x=>x+1)
    } catch(e) {window.alert(e instanceof Error ? e.message : 'Unable to void sale.')}
    finally {setBusy(false)}
  }
  function download(pdf:boolean) {
    const data=rows.map(r=>({Date:date(r.date),Branch:r.branch,Reference:r.reference,Customer:r.customer,Staff:r.person,Source:r.source,
      Items:r.item,Method:r.methods.join(', '),Currency:r.currency,Amount:r.amount/100,Collected:r.paid/100,Outstanding:r.due/100,Status:r.status}))
    if (pdf) return exportReportPdf({
      title:'Sales',subtitle:source+' · '+(range==='Custom' ? [filters.from,filters.to].join(' – ') : range)+' · '+rows.length+' transactions',
      rows:rows.map(r=>({Date:r.date ? new Date(r.date).toLocaleDateString() : '—',Reference:r.reference,Branch:r.branch,Customer:r.customer,
        Staff:r.person,Source:r.source,Total:money(r.amount,r.currency),Collected:money(r.paid,r.currency),Status:r.status}))
    })
    const url=URL.createObjectURL(new Blob([excelXml(data)],{type:'application/vnd.ms-excel'}))
    const a=document.createElement('a')
    a.href=url;a.download='Sedifex-sales.xml';a.click()
    setTimeout(()=>URL.revokeObjectURL(url),30000)
  }
  const select=(label:string,key:'status'|'method'|'kind',options:string[])=>
    <label>{label}<select value={filters[key]} onChange={e=>update(key,e.target.value)}>
      <option value="">All</option>{options.map(x=><option key={x}>{x}</option>)}</select></label>
  return <div className="workspace-page unified-sales">
    <header><div><Link to="/reports">Reports</Link><h1>Sales</h1></div>
      <div className="us-tools"><button type="button" onClick={()=>setRefresh(x=>x+1)}>Refresh</button>
      <button type="button" disabled={!rows.length} onClick={()=>download(true)}>PDF</button>
      <button type="button" disabled={!rows.length} onClick={()=>download(false)}>Excel</button></div>
    </header>
    {limited && <p role="alert">Some linked branches could not be loaded. Only available stores are shown.</p>}
    {error ? <p role="alert">{error}</p> : !branches.length ? <p role="status">Loading sales…</p> : <>
    <div className="us-tools">
      <label>Period<select value={range} onChange={e=>{setRange(e.target.value);setPage(0)}}>{ranges.map(v=><option key={v}>{v}</option>)}</select></label>
      {range==='Custom' && <><label>From<input type="date" value={filters.from} onChange={e=>update('from',e.target.value)}/></label>
        <label>Through<input type="date" value={filters.to} onChange={e=>update('to',e.target.value)}/></label></>}
      {owner ? <label>Branch<select value={branch} onChange={e=>{setBranch(e.target.value);setPage(0)}}>
        {branches.length>1 && <option value="">All available branches</option>}
        {branches.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label> : <p>My transactions · {branches[0].name}</p>}
    </div>
    {invalid && <p role="alert">Choose an end date on or after the start date.</p>}
    <div className="us-stats">{['Total sales','Collected','Outstanding','Cash received','Online payments','Transactions'].map((label,i)=>
      <section key={label}><span>{label}</span>{i===5 ? <strong>{rows.length}</strong> : sums.length ? sums.map(([currency,values])=>
        <strong key={currency}>{money(values[i],currency)}</strong>) : <strong>—</strong>}</section>)}</div>
    <small>Updated {date(asOf)}. Total sales includes outstanding amounts. Failed, cancelled, refunded and voided records count only toward transactions.</small>
    <div className="us-panel">
      <nav aria-label="Sales source">{channels.map(x=><button type="button" key={x} aria-pressed={source===x} onClick={()=>{setSource(x);setPage(0)}}>{x}</button>)}</nav>
      <div className="us-tools"><input type="search" aria-label="Search sales" placeholder="Customer, staff, item or reference" value={filters.query} onChange={e=>update('query',e.target.value)}/>
        <button type="button" aria-expanded={advanced} onClick={()=>setAdvanced(!advanced)}>Filters{count?' ('+count+')':''}</button>
        <button type="button" onClick={reset}>Reset</button></div>
      {advanced && <div className="us-tools">
        {owner && <label>Staff<select value={filters.staff} onChange={e=>update('staff',e.target.value)}><option value="">All staff</option>
          <option value="__none">Unassigned</option>{[...people].map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label>}
        {select('Payment method','method',[...new Set(all.flatMap(r=>r.methods))].sort())}
        {select('Status','status',['Paid','Pending','Partial','Failed','Refunded','Cancelled','Voided'])}
        {select('Type','kind',['Product','Service','Booking','Donation','Course','Other'])}
      </div>}
      {!rows.length ? <p>No transactions match these filters.</p> : <>
      <div className="us-grid us-head">{['Customer / Date','Recorded by','Source','Amount','Status'].map(x=><span key={x}>{x}</span>)}</div>
      {rows.slice(start,start+size).map(r=><details key={r.identity}>
        <summary className="us-grid"><span><b>{r.customer}</b><small>{date(r.date)}</small></span>
          <span>{r.person}<small>{r.branch}</small></span><span>{r.source}</span><b>{money(r.amount,r.currency)}</b>
          <span className="us-status" data-status={r.status}>{r.status}</span></summary>
        <dl>{Object.entries({Reference:r.reference,Contact:r.contact,Items:r.item,Type:r.kind,Payment:r.methods.join(' + '),
          Collected:money(r.paid,r.currency),Outstanding:money(r.due,r.currency),Discount:r.discount?money(r.discount,r.currency):'',
          Booking:r.booking,Created:date(r.date),Paid:r.paidAt?date(r.paidAt):'',Updated:r.updated?date(r.updated):'',
          Voided:r.voided?date(r.voided):'',Reason:r.reason}).filter(([,v])=>v).map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
        {owner && r.source==='Sell/POS' && ['Paid','Pending','Partial'].includes(r.status) && <button type="button" disabled={busy} onClick={()=>void voidSale(r)}>Void sale</button>}
        {owner && !r.staff && r.source==='Quick Pay' && r.store===branches[0].id && <Link to="/sell/history">Assign by reference in My Sales</Link>}
      </details>)}
      <footer className="us-tools"><span>{start+1}–{Math.min(rows.length,start+size)} of {rows.length}</span>
        <button type="button" disabled={!start} onClick={()=>setPage(start/size-1)}>Previous</button>
        <button type="button" disabled={start+size>=rows.length} onClick={()=>setPage(start/size+1)}>Next</button></footer></>}
    </div></>}
  </div>
}
