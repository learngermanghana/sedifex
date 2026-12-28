import type { VercelRequest, VercelResponse } from '@vercel/node'
import { getAuth } from 'firebase-admin/auth'
import { db, getAdmin } from '../../api/_firebase-admin.js'
import { manualSms } from './manual-sms.js'
import { ToolError } from './chatgpt-tools.js'

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'private, no-store')
  if (req.method !== 'POST') return res.status(405).end()
  const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1]
  if (!token) return res.status(401).json({ error:'Sign in again.' })
  let uid: string
  try { uid = (await getAuth(getAdmin()).verifyIdToken(token, true)).uid }
  catch { return res.status(401).json({ error:'Sign in again.' }) }
  if (req.body?.action !== 'preview' && req.body?.action !== 'send') return res.status(400).json({ error:'Invalid SMS action.' })
  try { return res.status(200).json(await manualSms(db(), uid, req.body, req.body.action === 'send')) }
  catch (e) {
    if (e instanceof ToolError) return res.status(400).json({ error:e.message })
    return res.status(502).json({ error:'SMS outcome could not be verified. Do not resend without checking with support.' })
  }
}
