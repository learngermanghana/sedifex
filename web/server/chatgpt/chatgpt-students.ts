import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { FieldValue, Timestamp, type Firestore, type Transaction } from 'firebase-admin/firestore'
import { ownsStore } from './chatgpt-store-access.js'
import { ToolError } from './chatgpt-tools.js'

type Row = Record<string, unknown>
type Student = { name: string; email: string | null; phone: string | null; course: string | null }
const str = (value: unknown) => typeof value === 'string' ? value.trim() : ''
const fail = (message: string): never => { throw new ToolError(message) }
const hash = (...fields: unknown[]) => createHash('sha256').update(JSON.stringify(fields)).digest('hex')
const actions = { enrollmentCreated: false, paymentChanged: false, notificationSent: false, mayLinkCustomerIdentity: true } as const
const props = {
  storeId: { type: 'string', maxLength: 180 },
  name: { type: 'string', maxLength: 140 },
  email: { type: 'string', maxLength: 220 },
  phone: { type: 'string', maxLength: 40 },
  course: { type: 'string', maxLength: 160, description: 'Optional label shown in Students, not class selection or enrollment.' },
}
function tool(name: string, description: string, properties: Row, required: string[], readOnlyHint: boolean) {
  return { name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false },
    securitySchemes: [{ type: 'oauth2', scopes: ['students:write'] }],
    annotations: { readOnlyHint, destructiveHint: false, openWorldHint: false, idempotentHint: !readOnlyHint } }
}
const required = ['storeId', 'name']
export const studentTools = [
  tool('preview_store_student', 'Preview one new Students profile for a store you own. Use only the owner-supplied student name, phone or email, and optional course label; do not collect guardian details, date of birth, documents, or sensitive notes. Show the exact fields, workspace and the ordinary internal customer identity sync before requesting explicit owner approval. No enrollment, payment, or notification.', props, required, true),
  tool('create_store_student', 'Create one Students profile, never a class enrollment, admission workflow, payment or message. Use exactly the fields and previewRevision from preview_store_student. Send confirmed:true only after explicit owner approval and reuse the same requestId for retries. The native student profile may be linked to a Customers identity internally. Do not use this to approve an existing application.', {
    ...props, previewRevision: { type: 'string', maxLength: 36 }, requestId: { type: 'string', minLength: 8, maxLength: 100 }, confirmed: { type: 'boolean', enum: [true] },
  }, [...required, 'previewRevision', 'requestId', 'confirmed'], false),
]

function emailOf(value: unknown) {
  const email = str(value).toLowerCase()
  return email.length <= 220 && /^[a-z0-9.!#$%&'*+/=?^_{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(email)
    && !/^(?:quickpay|student)-[a-z0-9-]+@sedifex\.com$/i.test(email) ? email : ''
}

function phoneOf(value: unknown, input = false) {
  const raw = str(value)
  if (raw.length > 40 || !/^(?:\+|00)?[0-9 ()-]+$/.test(raw)) return ''
  let number = raw.replace(/\D/g, '')
  if (raw.startsWith('00')) number = number.slice(2)
  else if (!raw.startsWith('+') && number.startsWith('0')) {
    if (number.length !== 10) return ''
    number = '233' + number.slice(1)
  } else if (input && !raw.startsWith('+') && !number.startsWith('233')) return ''
  return /^[1-9]\d{7,14}$/.test(number) && (!number.startsWith('233') || number.length === 12) ? '+' + number : ''
}

function studentOf(args: Row): Student {
  const name = str(args.name), course = str(args.course), email = emailOf(args.email), phone = phoneOf(args.phone, true)
  const bad = /[\x00-\x1f\x7f]/
  if (!name || name.length > 140 || bad.test(name)) fail('Enter a valid student name')
  if (args.course !== undefined && (typeof args.course !== 'string' || !course || course.length > 160 || bad.test(course))) fail('Enter a valid course label or leave it out')
  if (args.email !== undefined && !email) fail('Enter a valid student email or leave it out')
  if (args.phone !== undefined && !phone) fail('Enter an international phone number with +country code or a ten-digit Ghana number')
  if (!email && !phone) fail('Provide a student phone number or email to avoid duplicate records')
  return { name, email: email || null, phone: phone || null, course: course || null }
}

const duplicate = () => fail('A student in this workspace already uses that email or phone. Review Students in Sedifex; nothing was changed.')
async function assertNoStudent(db: Firestore, storeId: string, student: Student, tx?: Transaction) {
  const root = db.collection('students').where('storeId', '==', storeId)
  const read = (query: FirebaseFirestore.Query) => tx ? tx.get(query) : query.get()
  const checks: [string, string][] = []
  if (student.email) checks.push(['email', student.email], ['emailKey', student.email])
  if (student.phone) checks.push(['phone', student.phone], ['phoneKey', student.phone.slice(1)])
  const direct = await Promise.all(checks.map(([key, value]) => read(root.where(key, '==', value).select('storeId').limit(1))))
  if (direct.some(page => !page.empty)) duplicate()
  // The native dashboard has legacy, unnormalized contact values. A bounded
  // read of only those contact fields detects variants without leaking rows.
  const cap = 200
  const page = await read(root.select('email', 'phone').limit(cap + 1))
  if (page.docs.some(doc => {
    const row = doc.data()
    return !!((student.email && emailOf(row.email) === student.email) || (student.phone && phoneOf(row.phone) === student.phone))
  })) duplicate()
  if (page.size > cap) fail('Sedifex could not check every legacy student here. Review or add the student in the Sedifex dashboard.')
}

export async function executeStudentTool(db: Firestore, name: string, args: Row, uid?: string): Promise<Row> {
  if (!uid) return fail('Connect Sedifex first')
  if (process.env.SEDIFEX_MCP_STUDENT_CREATION_ENABLED !== 'true') return fail('ChatGPT student creation is not enabled. Use Students in Sedifex.')
  if (name !== 'preview_store_student' && name !== 'create_store_student') return fail('Unknown student action')
  const storeId = str(args.storeId)
  if (!/^[\w-]{1,180}$/.test(storeId)) return fail('Invalid workspace ID')
  const student = studentOf(args)
  const store = db.collection('stores').doc(storeId)
  const previews = db.collection('chatgpt_student_previews')
  const fingerprint = hash(uid, storeId, student)
  if (name === 'preview_store_student') {
    const owner = await store.get()
    if (!owner.exists || !await ownsStore(db, owner.data() || {}, storeId, uid)) return fail('Store owner required')
    const label = str(owner.data()?.name ?? owner.data()?.storeName)
    await assertNoStudent(db, storeId, student)
    const previewRevision = randomUUID(), expiresAt = Timestamp.fromMillis(Date.now() + 10 * 60_000)
    await previews.doc(previewRevision).create({ fingerprint, expiresAt })
    // Reuse these input-shaped fields, omitting optional values not supplied.
    const fields = Object.fromEntries(Object.entries(student).filter(([, value]) => value !== null))
    return { storeId, storeName: label || storeId, student: fields, previewRevision, expiresAt: expiresAt.toDate().toISOString(), saved: false, ...actions }
  }

  const token = str(args.previewRevision), requestId = str(args.requestId)
  if (args.confirmed !== true || !/^[a-f0-9-]{36}$/.test(token) || !/^[\w-]{8,100}$/.test(requestId))
    return fail('Explicit approval of a fresh preview and a stable request ID are required')
  const request = db.collection('chatgpt_tool_requests').doc(hash(uid, storeId, name, requestId))
  const requestFingerprint = hash(fingerprint, token), preview = previews.doc(token)
  const students = db.collection('students')
  const stableCode = (storeId.replace(/[^a-z0-9]/gi, '').slice(0, 4).toUpperCase() || 'STU') + '-' +
    new Date().getUTCFullYear() + '-' + randomBytes(5).toString('hex').toUpperCase()
  const record = students.doc(storeId + '_' + stableCode)
  const guards = [
    ...(student.email ? [['email', student.email]] : []),
    ...(student.phone ? [['phone', student.phone]] : []),
  ].map(([field, value]) => db.collection('chatgpt_student_contact_claims').doc(hash(storeId, field, value)))
  return db.runTransaction(async tx => {
    const [owner, prior] = await Promise.all([tx.get(store), tx.get(request)])
    if (!owner.exists || !await ownsStore(db, owner.data() || {}, storeId, uid, tx)) return fail('Store owner required')
    if (prior.exists) {
      if (prior.data()?.fingerprint !== requestFingerprint) return fail('Request ID was already used with other details')
      return { ...prior.data()?.result, duplicate: true }
    }
    const [receipt, existing, ...claims] = await Promise.all([tx.get(preview), tx.get(record), ...guards.map(ref => tx.get(ref))])
    const approval = receipt.data()
    if (!(approval?.expiresAt instanceof Timestamp) || approval.expiresAt.toMillis() <= Date.now()) return fail('The preview is missing or expired; review and approve again')
    if (approval.fingerprint !== fingerprint) return fail('The student details or workspace changed; review and approve again')
    if (existing.exists) return fail('Unable to allocate a student ID; try again')
    for (const claim of claims) {
      const row = claim.data(), id = str(row?.studentId)
      if (row?.storeId !== storeId || !/^[\w-]{1,240}$/.test(id)) continue
      const candidate = (await tx.get(students.doc(id))).data()
      if (candidate?.storeId === storeId && ((student.email && emailOf(candidate.email) === student.email) ||
        (student.phone && phoneOf(candidate.phone) === student.phone))) duplicate()
    }
    await assertNoStudent(db, storeId, student, tx)
    const timestamp = FieldValue.serverTimestamp()
    tx.create(record, {
      storeId, name: student.name, displayName: student.name, studentCode: stableCode, studentStatus: 'active',
      source: 'chatgpt_manual', studentRegistrationId: null, course: student.course, preferredClassTime: null,
      phone: student.phone, email: student.email, phoneKey: student.phone?.slice(1) ?? null, emailKey: student.email,
      createdAt: timestamp, updatedAt: timestamp,
    })
    for (const guard of guards) tx.set(guard, { storeId, studentId: record.id })
    tx.delete(preview)
    // No contact information in the replay ledger.
    const result = { storeId, studentId: record.id, studentCode: stableCode, saved: true, ...actions }
    tx.create(request, { uid, storeId, fingerprint: requestFingerprint, result, createdAt: timestamp })
    return result
  })
}

