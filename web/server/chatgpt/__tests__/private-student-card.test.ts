import { describe, expect, it, vi } from 'vitest'
import type { Firestore } from 'firebase-admin/firestore'
import type { VercelRequest, VercelResponse } from '@vercel/node'
import { isDirectCardOwner, makePrivateStudentCardHandler, validatedCardPhoto } from '../../students/private-student-card.js'

const sample = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAACAAIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDlaKKK9w8o/9k="
const initial = {
  'stores/school-1': { ownerUid: 'owner-a', displayName: 'Example Academy' },
  'teamMembers/owner-a': { uid: 'owner-a', storeId: 'school-1', role: 'owner', status: 'active' },
  'students/pupil-1': { storeId: 'school-1', name: 'Example Student', studentCode: 'ST-1', course: 'German', email: 'private-address@example.test', studentPhotoUrl: 'https://example.test/private' },
}
const privatePath = 'chatgpt_student_private_cards/school-1/photos/pupil-1'

function build(data: Record<string, Record<string, unknown>> = initial, enabled = true, uid = 'owner-a') {
  const values = new Map(Object.entries(data))
  const reads: string[] = []
  const collection = (path: string) => ({ doc: (id: string) => {
    const full = path + '/' + id
    return { full, collection: (name: string) => collection(full + '/' + name) }
  } })
  type Ref = { full: string }
  const read = ({ full }: Ref) => { reads.push(full); return { data: () => values.get(full) } }
  const firestore = {
    collection,
    runTransaction: async (callback: (a: Record<string, unknown>) => Promise<unknown>) => callback({
      getAll: async (...refs: Ref[]) => refs.map(read), get: async (ref: Ref) => read(ref),
      set: (ref: Ref, value: Record<string, unknown>) => values.set(ref.full, value),
      delete: (ref: Ref) => values.delete(ref.full),
    }),
  } as unknown as Firestore
  const handler = makePrivateStudentCardHandler({ firestore: () => firestore, verify: async () => ({ uid }), enabled: () => enabled })
  const call = async (method: string, body?: unknown, authorization = 'Bearer sample-token') => {
    const result: { status: number; headers: Record<string,string>; body?: unknown } = { status: 0, headers: {} }
    const res = {
      status: (status: number) => { result.status = status; return res },
      setHeader: (header: string, value: string) => { result.headers[header] = value; return res },
      json: (body: unknown) => { result.body = body; return res },
      end: vi.fn(),
    }
    await handler({ method, body, headers: { authorization }, query: { storeId: 'school-1', studentId: 'pupil-1' } } as unknown as VercelRequest, res as unknown as VercelResponse)
    return result
  }
  return { call, reads, values }
}

describe('private student card', () => {
  it('accepts a real baseline JPEG and rejects arbitrary URLs, scripts, trailing data, EXIF and oversize', () => {
    expect(validatedCardPhoto(sample)).toBe(sample)
    expect(validatedCardPhoto('https://example.test/photo.jpg')).toBeNull()
    expect(validatedCardPhoto(Buffer.from('<svg onload="run()">').toString('base64'))).toBeNull()
    const image = Buffer.from(sample, 'base64')
    expect(validatedCardPhoto(Buffer.concat([image, Buffer.from('extra')]).toString('base64'))).toBeNull()
    expect(validatedCardPhoto(Buffer.concat([image.subarray(0, 2), Buffer.from([0xff, 0xe1, 0x00, 0x04, 0x00, 0x00]), image.subarray(2)]).toString('base64'))).toBeNull()
    expect(validatedCardPhoto(Buffer.alloc(300_000).toString('base64'))).toBeNull()
  })
  it('requires an active direct owner, not staff or an alias', () => {
    expect(isDirectCardOwner('owner-a', 'school-1', initial['stores/school-1'], initial['teamMembers/owner-a'])).toBe(true)
    expect(isDirectCardOwner('owner-a', 'school-1', initial['stores/school-1'], { ...initial['teamMembers/owner-a'], role: 'staff' })).toBe(false)
    expect(isDirectCardOwner('owner-a', 'school-1', initial['stores/school-1'], { ...initial['teamMembers/owner-a'], status: 'disabled' })).toBe(false)
  })
  it('fails closed off or unauthenticated, and never reads photos across stores', async () => {
    const disabled = build(initial, false)
    expect((await disabled.call('GET')).status).toBe(404)
    expect(disabled.reads).toEqual([])
    const unauthorized = build()
    expect((await unauthorized.call('GET', undefined, '')).status).toBe(401)
    expect(unauthorized.reads).toEqual([])
    const other = build({ ...initial, 'students/pupil-1': { storeId: 'school-2' } })
    expect((await other.call('GET')).status).toBe(404)
    expect((await other.call('POST', { photoBase64: sample })).status).toBe(404)
    expect(other.reads).not.toContain(privatePath)
    expect(other.values.has(privatePath)).toBe(false)
  })
  it('saves and removes only a private portrait, returns only card fields and prevents HTTP caching', async () => {
    const { call, values } = build()
    expect((await call('POST', { photoBase64: sample })).status).toBe(200)
    expect(values.get(privatePath)?.photoBase64).toBe(sample)
    expect(values.get('students/pupil-1')).toEqual(initial['students/pupil-1'])
    const result = await call('GET')
    expect(result.headers['Cache-Control']).toContain('no-store')
    expect(result.body).toEqual({ schoolName: 'Example Academy', studentName: 'Example Student', studentCode: 'ST-1', course: 'German', photoBase64: sample })
    expect((await call('DELETE')).status).toBe(200)
    expect(values.has(privatePath)).toBe(false)
  })
})
