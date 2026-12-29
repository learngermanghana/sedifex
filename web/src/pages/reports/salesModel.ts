export type Sale = {
  id:string; collection:string; reference:string; booking:string; source:string; staff:string
  item:string; kind:string; customer:string; contact:string; methods:string[]; status:string
  date:number; updated:number; paidAt:number; voided:number; reason:string
  currency:string; amount:number; paid:number; due:number; cash:number; online:number; discount:number
}
export type Page = { rows:Sale[]; owner:boolean; people?:{id:string; name:string}[]; branch?:string; next:string|null }
export type Row = Sale & { store:string; branch:string; person:string; identity:string }

export function joinBranch(store:string, pages:Page[]): Row[] {
  const people = new Map(pages.flatMap(p=>p.people || []).map(m=>[m.id,m.name]))
  const branch = pages[0].branch || store
  const records = pages.flatMap(p=>p.rows)
  const bookingRefs = new Map<string,string>()
  for (const r of records) if (r.booking) bookingRefs.set(r.reference,r.booking)
  const unique = new Map<string,Row>()
  // Prefer the canonical booking over its mirrored order, and an order over an intent.
  function priority(r:Sale) {
    if (r.collection==='checkoutIntents') return 0
    const canonical=r.collection==='integrationBookings' || r.collection==='cashOrders'
    if (canonical && ['Refunded','Voided','Cancelled'].includes(r.status)) return 8
    return (r.status==='Paid' ? 5 : r.status==='Partial' ? 3 : 1) + Number(canonical)
  }
  for (const r of records) {
    const booking = r.booking || bookingRefs.get(r.reference)
    const identity = JSON.stringify([store,r.currency,r.source==='Sell/POS' ? ['pos',r.id] : booking ? ['booking',booking] : ['order',r.reference]])
    const old = unique.get(identity)
    if (old && (priority(old)>priority(r) || (priority(old)===priority(r) && old.updated>r.updated))) continue
    unique.set(identity,{...r,identity,store,branch,person:r.staff ? people.get(r.staff) || r.staff : 'Unassigned'})
  }
  return [...unique.values()]
}

export function dayKey(ms:number) {
  if (!ms) return ''
  const date = new Date(ms)
  return [date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-')
}
export function inPeriod(ms:number,range:string,from:string,to:string,now=new Date()) {
  if (range==='All dates') return true
  if (!ms) return false
  const date=dayKey(ms)
  if (range==='Custom') return (!from || date>=from) && (!to || date<=to)
  const today=dayKey(now.getTime())
  const start=new Date(now)
  if (range==='Yesterday') start.setDate(now.getDate()-1)
  if (range==='This week') start.setDate(now.getDate()-(now.getDay()+6)%7)
  if (range==='This month') start.setDate(1)
  return range==='Yesterday' ? date===dayKey(start.getTime()) : date>=dayKey(start.getTime()) && date<=today
}

export function totals(rows:Sale[]) {
  const groups=new Map<string,number[]>()
  for (const r of rows) {
    const sums=groups.get(r.currency) || [0,0,0,0,0]
    ;[r.paid+r.due,r.paid,r.due,r.cash,r.online].forEach((amount,i)=>{ sums[i]+=amount })
    groups.set(r.currency,sums)
  }
  return [...groups.entries()]
}

export function excelXml(data:Record<string,string|number>[]) {
  const escape=(v:unknown)=>String(v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g,'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
  const row=(values:(string|number)[])=>'<Row>'+values.map(v=>'<Cell><Data ss:Type="'+(typeof v==='number'?'Number':'String')+'">'+escape(v)+'</Data></Cell>').join('')+'</Row>'
  return '<?xml version="1.0"?><?mso-application progid="Excel.Sheet"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="Sales"><Table>'+
    row(Object.keys(data[0]))+data.map(r=>row(Object.values(r))).join('')+'</Table></Worksheet></Workbook>'
}
