// Shared appointment policy for website reads and authoritative booking transactions.
// Dates and times are Ghana time (UTC). No timer, listener or scheduled cleanup.
type Obj = Record<string, unknown>
const object = (value: unknown): Obj => value && typeof value === 'object' && !Array.isArray(value) ? value as Obj : {}
export const validDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value+'T00:00:00Z')) && new Date(value+'T00:00:00Z').toISOString().slice(0,10) === value
export const minutes = (value: unknown) => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? Number(value.slice(0,2))*60+Number(value.slice(3)) : -1
const defaults = { days: [0,1,2,3,4,5,6], start: '09:00', end: '17:00', duration: 30, windowDays: 30 }
// Booking records historically strip a single draft prefix. Product lookups
// must still use the exact document ID; this alias is for availability only.
export function appointmentServiceKey(value: string) {
  return /^draft-/i.test(value) ? value.slice(6).trim() : value
}

export function appointmentPolicy(value: unknown, serviceId = '') {
  const raw = object(value)
  const overrides = object(raw.serviceOverrides)
  const serviceKey = appointmentServiceKey(serviceId)
  const alternateId = serviceKey === serviceId ? 'draft-' + serviceKey : serviceKey
  const override = object(serviceId && Object.prototype.hasOwnProperty.call(overrides, serviceId) ? overrides[serviceId]
    : serviceKey && Object.prototype.hasOwnProperty.call(overrides, alternateId) ? overrides[alternateId] : undefined)
  const a = {...raw, ...override}
  const start = minutes(a.start), end = minutes(a.end)
  return {
    strict: raw.preventDoubleBooking === true,
    enforce: raw.enforceWebsiteAvailability === true || raw.preventDoubleBooking === true,
    days: Array.isArray(a.days) ? a.days.filter(d => Number.isInteger(d) && d >= 0 && d <= 6) as number[] : defaults.days,
    start: start >= 0 && end > start ? String(a.start) : defaults.start,
    end: start >= 0 && end > start ? String(a.end) : defaults.end,
    duration: [15,30,45,60,90,120].includes(Number(a.duration)) ? Number(a.duration) : defaults.duration,
    windowDays: [7,14,30,60,90].includes(Number(a.windowDays)) ? Number(a.windowDays) : defaults.windowDays,
    blockedDates: Array.isArray(raw.blockedDates) ? raw.blockedDates.filter((v): v is string => typeof v === 'string' && validDate(v)).slice(0,366) : [],
    blockedTimes: Array.isArray(raw.blockedTimes) ? raw.blockedTimes.filter((v): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v)).slice(0,500) : [],
  }
}
export type PublicAppointmentMode = 'none' | 'legacy_optional' | 'legacy_slots' | 'live_slots' | 'preferred_request'

export function publicAppointmentMode(record: Obj, raw: Obj, serviceId: string): PublicAppointmentMode {
  const exempt = record.enrollmentMode === 'scheduled' || record.listingType === 'course'
    || ['course_enrollment','tour_package','quote_request'].includes(String(record.serviceKind))
    || ['register','request_quote'].includes(String(record.salesMode))
  const legacy = record.requiresDateTime !== false || record.enrollmentMode === 'scheduled'
  if (exempt) return legacy ? 'legacy_slots' : 'legacy_optional'
  if (record.appointmentRequirement === 'none') return 'none'
  const enabled = raw.defaultServiceAppointments === true
  // Old Items forms wrote false for every consultation without asking the
  // owner. An explicit new per-service override is distinct from that default.
  if (!enabled) return record.appointmentRequirement === 'required' || legacy ? 'legacy_slots' : 'legacy_optional'
  const effective = appointmentPolicy(raw, serviceId)
  const usableHours = Array.isArray(raw.days) && raw.days.length > 0
    && raw.days.every(day => Number.isInteger(day) && day >= 0 && day <= 6)
    && minutes(raw.start) >= 0 && minutes(raw.end) > minutes(raw.start)
    && effective.days.length > 0
  return raw.publishDefaultServiceHours === true && usableHours && effective.enforce && effective.strict ? 'live_slots' : 'preferred_request'
}

type Policy = ReturnType<typeof appointmentPolicy>

export function validPreferredAppointment(policy: Policy, date: string, time: string, now: number) {
  if (!validDate(date) || minutes(time) < 0 || policy.blockedDates.includes(date)
    || date > new Date(now + policy.windowDays * 86400000).toISOString().slice(0, 10)) return false
  return Date.parse(date + 'T' + time + ':00Z') > now
    && !policy.blockedTimes.includes(date + 'T' + time)
}
export function appointmentTimes(policy: Policy, date: string, now: number, bookings: Obj[] = [], serviceId = '', overflow = false) {
  if (!validDate(date) || overflow || policy.blockedDates.includes(date) ||
    date > new Date(now+policy.windowDays*86400000).toISOString().slice(0,10) ||
    !policy.days.includes(new Date(date+'T00:00:00Z').getUTCDay())) return []
  const serviceKey = appointmentServiceKey(serviceId)
  const busy = bookings.flatMap(b => {
    const status = String(b.bookingStatus ?? b.booking_status ?? b.status ?? '').toLowerCase()
    if (['cancelled','canceled','deleted','rejected'].includes(status) || b.cancelledAt) return []
    if (b.appointmentPaymentAfterApproval === true && !b.confirmedAt
      && !['confirmed', 'completed'].includes(status)) return []
    // Unknown/manual services conservatively block every service. Existing event slots
    // are managed by their independent capacity counter, not appointment intervals.
    if (b.slotId || b.slot_id || (b.serviceId && b.serviceId !== serviceId && b.serviceId !== serviceKey &&
      !(serviceKey && typeof b.serviceId === 'string' && appointmentServiceKey(b.serviceId) === serviceKey))) return []
    const start = minutes(b.bookingTime ?? b.time)
    if (start < 0) return []
    const length = Number(b.appointmentDurationMinutes)
    return [{start, end:start+(length > 0 && length <= 1440 ? length : policy.duration)}]
  })
  const blocked = policy.blockedTimes.filter(v=>v.startsWith(date+'T')).map(v=>minutes(v.slice(11))).filter(v=>v>=0)
  const times: string[] = []
  for (let m=minutes(policy.start); m+policy.duration<=minutes(policy.end); m+=policy.duration) {
    const t = String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0')
    if (Date.parse(date+'T'+t+':00Z')<=now || blocked.some(x=>x>=m && x<m+policy.duration)) continue
    if (policy.strict && busy.some(b=>m<b.end && m+policy.duration>b.start)) continue
    times.push(t)
  }
  return times
}
export const APPOINTMENT_DAY_LIMIT = 200
// A bounded per-instance cache/rate guard; not a global security boundary.
// No Firestore writes for availability reads, and no background invalidation.
const cache = new Map<string,{until:number,times:string[]}>()
const rates = new Map<string,{until:number,count:number}>()
function boundedSet<T>(map: Map<string,T>, key:string, value:T, limit:number) {
  if (map.size >= limit && !map.has(key)) map.delete(map.keys().next().value!)
  map.set(key,value)
}
export function allowAvailabilityRead(ip:string,now:number) {
  const old = rates.get(ip)
  if (old && old.until>now) { if (old.count>=60) return false; old.count++; return true }
  boundedSet(rates,ip,{until:now+60000,count:1},2000)
  return true
}
export function cachedTimes(key:string,now:number) {
  const hit=cache.get(key)
  return hit && hit.until>now ? hit.times : undefined
}
export function rememberTimes(key:string,now:number,times:string[]) {
  boundedSet(cache,key,{until:now+60000,times},500)
}
export function invalidateAppointmentDay(storeId:string,date:string) {
  for (const key of cache.keys()) if (key.startsWith(storeId+'|'+date+'|')) cache.delete(key)
}
