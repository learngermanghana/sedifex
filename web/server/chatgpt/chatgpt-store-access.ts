import type { Firestore, Transaction } from 'firebase-admin/firestore'

type Row = Record<string, unknown>

export function storeOwner(data: Row, storeId: string) {
  return data.ownerUid || data.ownerId || data.userId || data.createdBy || storeId
}

// The dashboard grants an active canonical owner membership access to its
// workspace and directly linked children. Never infer ownership from a name,
// alias membership, arbitrary descendant chain or caller-supplied parent ID.
const validStoreId = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-zA-Z0-9_-]{1,220}$/.test(value)

export async function getOwnerMembershipStoreId(db: Firestore, uid: string, tx?: Transaction): Promise<string | null> {
  const ref = db.collection('teamMembers').doc(uid)
  const member = (await (tx ? tx.get(ref) : ref.get())).data()
  return member?.uid === uid && member.role === 'owner' &&
    (member.status == null || member.status === 'active') && validStoreId(member.storeId)
    ? member.storeId : null
}

export async function ownsStore(db: Firestore, data: Row, storeId: string, uid: string, tx?: Transaction): Promise<boolean> {
  if (storeOwner(data, storeId) === uid) return true
  const membershipStoreId = await getOwnerMembershipStoreId(db, uid, tx)
  if (membershipStoreId === storeId) return true
  const parentId = data.parentStoreId
  if (!validStoreId(parentId) || parentId === storeId) return false
  const parentRef = db.collection('stores').doc(parentId)
  const parent = await (tx ? tx.get(parentRef) : parentRef.get())
  return parent.exists && (membershipStoreId === parentId || storeOwner(parent.data() || {}, parentId) === uid)
}

// Match the canonical direct membership used by Firestore rules. Never use a
// caller-supplied role, a query match on an alias document, or a parent store.
export async function getStaffStoreId(db: Firestore, uid: string, tx?: Transaction): Promise<string | null> {
  const ref = db.collection('teamMembers').doc(uid)
  const member = (await (tx ? tx.get(ref) : ref.get())).data()
  if (member?.uid !== uid || member.role !== 'staff') return null
  if (member.status != null && member.status !== 'active') return null
  return typeof member.storeId === 'string' && /^[a-zA-Z0-9_-]{1,220}$/.test(member.storeId)
    ? member.storeId
    : null
}

const staffReadTools = new Set([
  'list_inventory', 'list_services', 'list_store_bookings', 'list_branch_bookings', 'get_store_booking',
])

export async function canReadAsStaff(db: Firestore, tool: string, uid: string, storeId: string) {
  return staffReadTools.has(tool) && await getStaffStoreId(db, uid) === storeId
}

const staffWriteTools = new Set(['record_sale', 'manage_store_booking'])

export async function canOperateAsStaff(db: Firestore, tool: string, uid: string, storeId: string, tx?: Transaction) {
  return staffWriteTools.has(tool) && await getStaffStoreId(db, uid, tx) === storeId
}

// Match the booking permission in Sedifex: staff may change appointments
// assigned to them or not assigned to anyone. Do not treat malformed data
// as an unassigned booking.
export function staffCanEditBooking(data: Row, uid: string) {
  return data.assignedStaffUid == null || data.assignedStaffUid === '' || data.assignedStaffUid === uid
}

