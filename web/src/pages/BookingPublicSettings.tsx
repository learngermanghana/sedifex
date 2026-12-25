import { useEffect, useState } from 'react'
import { collection, doc, getDoc, getDocs, query, setDoc, where } from 'firebase/firestore'
import { db } from '../firebase'
import BusinessBookingEmailsToggle from './BusinessBookingEmailsToggle'
import { useActiveStore } from '../hooks/useActiveStore'

const days = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday']
type Hours = { days: number[]; start: string; end: string; duration: number; windowDays: number }
const defaultHours: Hours = { days: [0,1,2,3,4,5,6], start: '09:00', end: '20:00', duration: 30, windowDays: 30 }
const defaults = {...defaultHours, defaultServiceAppointments: true, enforceWebsiteAvailability: false, preventDoubleBooking: false, blockedDates: [] as string[], blockedTimes: [] as string[], serviceOverrides: {} as Record<string, Hours>}
const baseUrl = (import.meta.env.VITE_FIREBASE_FUNCTIONS_BASE_URL || import.meta.env.VITE_SEDIFEX_FUNCTIONS_BASE_URL || 'https://us-central1-sedifex-web.cloudfunctions.net').replace(/\/$/, '')
export default function BookingPublicSettings({ canManagePaymentVisibility }: { canManagePaymentVisibility: boolean }) {
 const {storeId} = useActiveStore()
 const [paidOnly,setPaidOnly] = useState(false)
 const [originalPaidOnly,setOriginalPaidOnly] = useState(false)
 const [settings,setSettings] = useState(defaults)
 const [enabled,setEnabled] = useState(true)
 const [ready,setReady] = useState(false)
 const [saving,setSaving] = useState(false)
 const [message,setMessage] = useState('')
 const [blockDate,setBlockDate] = useState('')
 const [blockTime,setBlockTime] = useState('')
 const [selectedService,setSelectedService] = useState('')
 const [services,setServices] = useState<{id:string;name:string}[]>([])
 useEffect(() => {
   let active = true
   setReady(false); setMessage(''); setSettings(defaults); setEnabled(true); setPaidOnly(false); setOriginalPaidOnly(false); setSelectedService(''); setServices([]); setBlockDate(''); setBlockTime('')
   if(storeId) {
     getDoc(doc(db,'storeSettings',storeId)).then(s => {
       if(!active) return
       const p = s.data()?.publicBooking || {}
       setSettings({...defaults,...p.availability}); setEnabled(p.enabled !== false); setPaidOnly(p.paidOnlineBookingsOnly === true); setOriginalPaidOnly(p.paidOnlineBookingsOnly === true); setReady(true)
     }).catch(() => {if(active) setMessage('Could not load settings. Please refresh.')})
     getDocs(query(collection(db,'products'),where('storeId','==',storeId),where('itemType','==','service'))).then(s=>{
       if(active) setServices(s.docs.map(d=>({id:d.id,name:String(d.data().name || d.id)})))
     }).catch(()=>{if(active) setServices([])})
   }
   return () => {active = false}
 },[storeId])
 const hours = settings.serviceOverrides[selectedService] || settings
 const changeHours = (change: Partial<Hours>) => setSettings(old => {
   if(!selectedService) return {...old,...change}
   const h = old.serviceOverrides[selectedService] || old
   const next = {days:h.days,start:h.start,end:h.end,duration:h.duration,windowDays:h.windowDays,...change}
   return {...old,serviceOverrides:{...old.serviceOverrides,[selectedService]:next}}
 })
 const removeOverride = () => setSettings(old=>{
   const next = {...old.serviceOverrides}; delete next[selectedService]
   return {...old,serviceOverrides:next}
 })
 const addBlock = () => {
   if(!blockDate) return
   setSettings(old => blockTime
     ? {...old,blockedTimes:Array.from(new Set([...old.blockedTimes,blockDate+'T'+blockTime])).sort().slice(0,500)}
     : {...old,blockedDates:Array.from(new Set([...old.blockedDates,blockDate])).sort().slice(0,366)})
   setBlockDate(''); setBlockTime('')
 }
 const copyInstructions = async () => {
   try {
     await navigator.clipboard.writeText([
       'Fetch on booking date selection (no polling):',
       baseUrl+'/v1IntegrationBookings?publicAppointments=1&storeId='+encodeURIComponent(storeId || '')+'&serviceId=SERVICE_ID&date=YYYY-MM-DD',
       'Use the returned times array (Ghana time / UTC). For services not publicly published, call this URL from your website backend with the store Website API key in x-api-key. Never expose the key in browser code.',
       'Submit serviceId, bookingDate and bookingTime through the existing booking API. Handle HTTP 409 appointment-unavailable by refreshing the times and letting the customer choose again.',
       'Keep existing event-slot integrations unchanged. Cache availability at most 60 seconds; do not poll.'
     ].join('\n'))
     setMessage('Website integration instructions copied.')
   } catch { setMessage('Unable to copy. Open Integrations → API endpoints for the endpoint.') }
 }
 return <form className="booking-public-settings" onSubmit={async e => {
   e.preventDefault()
   const valid = (h:Hours) => h.days.length > 0 && h.start < h.end
   if(!storeId || !ready || saving || !valid(settings) || !Object.values(settings.serviceOverrides).every(valid)) {setMessage('Choose working days and valid opening hours.'); return}
   setSaving(true); setMessage('')
   try {
     const visibilityChange = paidOnly !== originalPaidOnly ? { paidOnlineBookingsOnly: paidOnly } : {}
     await setDoc(doc(db,'storeSettings',storeId),{publicBooking:{enabled,availability:settings,...visibilityChange}},{mergeFields:['publicBooking.enabled','publicBooking.availability',...(paidOnly !== originalPaidOnly ? ['publicBooking.paidOnlineBookingsOnly'] : [])]})
     setOriginalPaidOnly(paidOnly)
     setMessage('Booking settings saved. Website availability may take up to 60 seconds to refresh.')
   } catch {setMessage('Unable to save settings.')} finally {setSaving(false)}
 }}>
 <h2>Online booking availability</h2><p>Set working hours once for your booking page and connected websites. Existing bookings are not changed.</p>
 <fieldset disabled={!ready || saving}>
 <label className="booking-settings-toggle"><input type="checkbox" checked={enabled} onChange={e=>setEnabled(e.target.checked)}/> Enable public booking page</label>
 <label className="booking-settings-toggle"><input type="checkbox" checked={settings.enforceWebsiteAvailability} onChange={e=>setSettings(old=>({...old,enforceWebsiteAvailability:e.target.checked,preventDoubleBooking:e.target.checked && old.preventDoubleBooking}))}/> Apply availability to connected website bookings</label>
 <label className="booking-settings-toggle"><input type="checkbox" checked={settings.preventDoubleBooking} onChange={e=>setSettings(old=>({...old,preventDoubleBooking:e.target.checked,enforceWebsiteAvailability:e.target.checked || old.enforceWebsiteAvailability}))}/> Prevent overlapping online bookings for the same service</label>
 <p>Leave both options off to keep your existing website booking process.</p>
 <label className="booking-settings-toggle"><input type="checkbox" checked={settings.defaultServiceAppointments !== false} onChange={e=>setSettings(old=>({...old,defaultServiceAppointments:e.target.checked}))}/> Require appointments for bookable services by default</label>
 <p>On Sedifex Book, bookable services use saved hours or the 9:00 AM to 8:00 PM Ghana-time default. Customers can pay when booking; confirmation is separate. Item exceptions, quotes and fixed events keep their own settings.</p>
 <label className="booking-settings-toggle"><input type="checkbox" disabled={!canManagePaymentVisibility} checked={paidOnly} onChange={e=>setPaidOnly(e.target.checked)}/> Only show online bookings after full payment</label>
 <p>Store owners can apply this to new paid service bookings on Sedifex Book and connected websites. Payment does not confirm the appointment. Free services, manual bookings, and scheduled event slots are unchanged.</p>
 {canManagePaymentVisibility && storeId && <BusinessBookingEmailsToggle key={storeId} storeId={storeId} />}
 <label>Service hours<select value={selectedService} onChange={e=>setSelectedService(e.target.value)}><option value="">Default hours (all services)</option>{services.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
 {selectedService && settings.serviceOverrides[selectedService] && <button type="button" onClick={removeOverride}>Use default hours</button>}
 <legend>Available days</legend><div className="booking-weekdays">{[1,2,3,4,5,6,0].map(day=><label key={day}><input type="checkbox" checked={hours.days.includes(day)} onChange={e=>changeHours({days:e.target.checked?[...hours.days,day]:hours.days.filter(d=>d!==day)})}/>{days[day]}</label>)}</div>
 <div className="booking-hours"><label>Opening time<input type="time" required value={hours.start} onChange={e=>changeHours({start:e.target.value})}/></label><label>Closing time<input type="time" required value={hours.end} onChange={e=>changeHours({end:e.target.value})}/></label><label>Appointment duration<select value={hours.duration} onChange={e=>changeHours({duration:Number(e.target.value)})}>{[15,30,45,60,90,120].map(n=><option key={n} value={n}>{n} minutes</option>)}</select></label><label>Booking window<select value={hours.windowDays} onChange={e=>changeHours({windowDays:Number(e.target.value)})}>{[7,14,30,60,90].map(n=><option key={n} value={n}>{n} days</option>)}</select></label></div>
 <details><summary>Blocked dates and times</summary><p>Leave time empty to close the entire day, or enter a time to block appointments that include it. Applies to all services.</p>
 <div className="booking-hours"><label>Date<input type="date" value={blockDate} onChange={e=>setBlockDate(e.target.value)}/></label><label>Time (optional)<input type="time" value={blockTime} onChange={e=>setBlockTime(e.target.value)}/></label></div>
 <button type="button" disabled={!blockDate} onClick={addBlock}>Add blocked time</button>
 {settings.blockedDates.map(v=><div key={v}>{v} — closed <button type="button" onClick={()=>setSettings(old=>({...old,blockedDates:old.blockedDates.filter(d=>d!==v)}))}>Remove</button></div>)}
 {settings.blockedTimes.map(v=><div key={v}>{v.replace('T',' ')} <button type="button" onClick={()=>setSettings(old=>({...old,blockedTimes:old.blockedTimes.filter(d=>d!==v)}))}>Remove</button></div>)}</details>
 </fieldset>
 <p>Times are in Ghana time (UTC). Appointment requests are subject to store confirmation.</p>
 <button className="button button--primary" disabled={!ready||saving} type="submit">{saving?'Saving…':'Save availability'}</button>
 <button className="button button--secondary" disabled={!ready||saving} type="button" onClick={copyInstructions}>Copy website integration instructions</button>
 <p role="status">{message}</p>
 </form>
}
