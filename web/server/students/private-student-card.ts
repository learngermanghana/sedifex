import type { VercelRequest, VercelResponse } from '@vercel/node'
import type { Firestore } from 'firebase-admin/firestore'
import { getAuth } from 'firebase-admin/auth'
import { db, getAdmin } from '../../api/_firebase-admin.js'

const MAX_PHOTO_BYTES = 220 * 1024
const COLLECTION = 'chatgpt_student_private_cards'
const cleanId = (value: unknown) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,180}$/.test(value) ? value : ''
const label = (value: unknown, max = 100) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max) : ''

// Accept only tightly bounded baseline JPEGs matching the format produced by
// the card's canvas. No SVG, HTML, URLs, trailing data, or EXIF/comment sections.
export function validatedCardPhoto(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > Math.ceil(MAX_PHOTO_BYTES / 3) * 4 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length % 4 !== 0) return null
  const bytes = Buffer.from(value, 'base64')
  if (bytes.toString('base64') !== value || bytes.length < 32 || bytes.length > MAX_PHOTO_BYTES ||
    bytes.readUInt16BE(0) !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) return null
  let sizeFound = false
  for (let offset = 2; offset < bytes.length - 2;) {
    if (bytes[offset++] !== 0xff) return null
    while (bytes[offset] === 0xff) offset++
    const marker = bytes[offset++]
    if (![0xe0, 0xdb, 0xc0, 0xc4, 0xdd, 0xda].includes(marker) || offset + 2 > bytes.length) return null
    const length = bytes.readUInt16BE(offset)
    if (length < 2 || offset + length > bytes.length - 2) return null
    if (marker === 0xe0 && (length !== 16 || bytes.subarray(offset + 2, offset + 7).toString('ascii') !== 'JFIF\0' ||
      bytes[offset + 14] !== 0 || bytes[offset + 15] !== 0)) return null
    if (marker === 0xc0) {
      if (sizeFound || length < 11 || bytes[offset + 2] !== 8) return null
      const height = bytes.readUInt16BE(offset + 3)
      const width = bytes.readUInt16BE(offset + 5)
      const components = bytes[offset + 7]
      if (!width || !height || width > 640 || height > 640 || ![1, 3].includes(components) || length !== 8 + 3 * components) return null
      sizeFound = true
    }
    offset += length
    if (marker === 0xda) {
      if (!sizeFound || offset >= bytes.length - 2) return null
      for (let i = offset; i < bytes.length - 2; i++) {
        if (bytes[i] !== 0xff) continue
        const scanMarker = bytes[++i]
        if (scanMarker !== 0 && !(scanMarker >= 0xd0 && scanMarker <= 0xd7)) return null
      }
      return value
    }
  }
  return null
}

export function isDirectCardOwner(uid: string, storeId: string, store: FirebaseFirestore.DocumentData | undefined, member: FirebaseFirestore.DocumentData | undefined) {
  const canonical = store?.ownerUid || store?.ownerId || store?.userId || store?.createdBy || storeId
  return Boolean(store && canonical === uid && member?.uid === uid && member?.storeId === storeId &&
    member?.role === 'owner' && (member.status == null || member.status === 'active'))
}

type Dependencies = {
  firestore: () => Firestore
  verify: (token: string) => Promise<{ uid: string }>
  enabled: () => boolean
}

export function makePrivateStudentCardHandler(deps: Dependencies) {
  return async function studentCard(req: VercelRequest, res: VercelResponse) {
    res.setHeader('Cache-Control', 'private, no-store, max-age=0')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('X-Robots-Tag', 'noindex, nofollow')
    res.setHeader('Referrer-Policy', 'no-referrer')
    if (!deps.enabled()) return res.status(404).json({ error: 'Private student cards are not enabled.' })
    const method = req.method
    if (!['GET', 'POST', 'DELETE'].includes(method || '')) {
      res.setHeader('Allow', 'GET, POST, DELETE')
      return res.status(405).end()
    }
    const token = typeof req.headers.authorization === 'string' && /^Bearer (\S+)$/.exec(req.headers.authorization)?.[1]
    if (!token) return res.status(401).json({ error: 'Sign in again to continue.' })
    let uid: string
    try {
      uid = cleanId((await deps.verify(token)).uid)
      if (!uid) throw new Error('Invalid owner')
    } catch { return res.status(401).json({ error: 'Sign in again to continue.' }) }
    const storeId = cleanId(req.query.storeId)
    const studentId = cleanId(req.query.studentId)
    if (!storeId || !studentId) return res.status(400).json({ error: 'Invalid store or student.' })
    const photo = method === 'POST' ? validatedCardPhoto(req.body?.photoBase64) : null
    if (method === 'POST' && !photo) return res.status(400).json({ error: 'Choose a valid JPEG portrait under 220 KB.' })

    try {
      const firestore = deps.firestore()
      const storeRef = firestore.collection('stores').doc(storeId)
      const memberRef = firestore.collection('teamMembers').doc(uid)
      const studentRef = firestore.collection('students').doc(studentId)
      const photoRef = firestore.collection(COLLECTION).doc(storeId).collection('photos').doc(studentId)
      const result = await firestore.runTransaction(async (tx) => {
        const [storeSnap, memberSnap, studentSnap] = await tx.getAll(storeRef, memberRef, studentRef)
        const store = storeSnap.data()
        const student = studentSnap.data()
        if (!isDirectCardOwner(uid, storeId, store, memberSnap.data())) return null
        // An owner may also erase a private portrait if their student record was removed.
        if (!student && method === 'DELETE') { tx.delete(photoRef); return { removed: true } }
        if (!student || student.storeId !== storeId) return null

        if (method === 'DELETE') { tx.delete(photoRef); return { removed: true } }
        if (method === 'POST') {
          tx.set(photoRef, { studentId, storeId, photoBase64: photo, updatedBy: uid, updatedAt: new Date() })
          return { saved: true }
        }
        const existing = (await tx.get(photoRef)).data()
        return {
          studentName: label(student.displayName || student.name || [student.firstName, student.lastName].filter(Boolean).join(' ')),
          schoolName: label(store?.displayName || store?.businessName || store?.name),
          studentCode: label(student.studentCode, 42),
          course: label(student.course, 60),
          photoBase64: existing?.studentId === studentId && existing?.storeId === storeId ? validatedCardPhoto(existing.photoBase64) : null,
        }
      })
      if (!result) return res.status(404).json({ error: 'Student not found in your owned workspace.' })
      return res.status(200).json(result)
    } catch { return res.status(500).json({ error: 'Unable to complete the private card request.' }) }
  }
}

export default makePrivateStudentCardHandler({
  firestore: db,
  verify: token => getAuth(getAdmin()).verifyIdToken(token, true),
  // Enable only after tenant-specific Firestore rules for Students have deployed.
  enabled: () => process.env.SEDIFEX_PRIVATE_STUDENT_CARDS_ENABLED === 'true',
})
