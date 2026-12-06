import { useEffect, useState } from 'react'
import { doc, getDoc, setDoc } from 'firebase/firestore'
import { db } from '../firebase'
import { useActiveStore } from '../hooks/useActiveStore'
const days = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday']
const defaults = { days: [0,1,2,3,4,5,6], start: '09:00', end: '17:00', duration: 30, windowDays: 30 }
export default function BookingPublicSettings() {
 const {storeId} = useActiveStore()
 const [settings,setSettings] = useState(defaults)
 const [enabled,setEnabled] = useState(true)
 const [ready,setReady] = useState(false)
 const [saving,setSaving] = useState(false)
 const [message,setMessage] = useState('')
 useEffect(() => {
   let active = true
   setReady(false); setMessage(''); setSettings(defaults); setEnabled(true)
   if(storeId) getDoc(doc(db,'storeSettings',storeId)).then(s => {
     if(!active) return
     const p = s.data()?.publicBooking || {}
     setSettings({...defaults,...p.availability}); setEnabled(p.enabled !== false); setReady(true)
   }).catch(() => {if(active) setMessage('Could not load settings. Please refresh.')})
   return () => {active = false}
 },[storeId])
 return <form className="booking-public-settings" onSubmit={async e => {
   e.preventDefault()
   if(!storeId || !ready || saving || !settings.days.length || settings.start >= settings.end) {setMessage('Choose working days and valid opening hours.'); return}
   setSaving(true); setMessage('')
   try {await setDoc(doc(db,'storeSettings',storeId),{publicBooking:{enabled,availability:settings}},{merge:true});setMessage('Booking settings saved.')} catch {setMessage('Unable to save settings.')} finally {setSaving(false)}
 }}>
 <h2>Online booking availability</h2><p>Choose when customers can request an appointment on book.sedifex.com. Existing bookings are not changed.</p>
 <label className="booking-settings-toggle"><input type="checkbox" checked={enabled} onChange={e=>setEnabled(e.target.checked)}/> Enable public booking page</label>
 <fieldset disabled={!ready || saving}><legend>Available days</legend><div className="booking-weekdays">{[1,2,3,4,5,6,0].map(day=><label key={day}><input type="checkbox" checked={settings.days.includes(day)} onChange={e=>setSettings(old=>({...old,days:e.target.checked?[...old.days,day]:old.days.filter(d=>d!==day)}))}/>{days[day]}</label>)}</div>
 <div className="booking-hours"><label>Opening time<input type="time" required value={settings.start} onChange={e=>setSettings(old=>({...old,start:e.target.value}))}/></label><label>Closing time<input type="time" required value={settings.end} onChange={e=>setSettings(old=>({...old,end:e.target.value}))}/></label><label>Appointment duration<select value={settings.duration} onChange={e=>setSettings(old=>({...old,duration:Number(e.target.value)}))}>{[15,30,45,60,90,120].map(n=><option key={n} value={n}>{n} minutes</option>)}</select></label><label>Booking window<select value={settings.windowDays} onChange={e=>setSettings(old=>({...old,windowDays:Number(e.target.value)}))}>{[7,14,30,60,90].map(n=><option key={n} value={n}>{n} days</option>)}</select></label></div></fieldset>
 <p>Times are in Ghana time (UTC). Appointment requests are subject to store confirmation.</p><button className="button button--primary" disabled={!ready||saving} type="submit">{saving?'Saving…':'Save availability'}</button><p role="status">{message}</p>
 </form>
}
