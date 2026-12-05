import { createHmac, timingSafeEqual } from 'crypto'
import type * as functions from 'firebase-functions/v1'

export function verifyPaystackWebhookSignature(req: functions.https.Request, legacySecret: string) {
  if (!Buffer.isBuffer(req.rawBody)) return false
  const signingSecret = process.env.PAYSTACK_WEBHOOK_SIGNING_SECRET?.trim()
  if (signingSecret) {
    const header = req.get('paystack-signature') || ''
    const parts = header.split(',').map(part => part.trim())
    const timestamps = parts.filter(part => part.startsWith('t='))
    if (timestamps.length !== 1) return false
    const timestamp = timestamps[0].slice(2)
    if (!/^\d+$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false

    const expected = createHmac('sha512', signingSecret).update(timestamp + '.').update(req.rawBody).digest()
    return parts.some(part => {
      const match = /^v1=whk_[A-Za-z0-9_-]+:([0-9a-f]{128})$/.exec(part)
      return !!match && timingSafeEqual(expected, Buffer.from(match[1], 'hex'))
    })
  }

  const signature = req.get('x-paystack-signature') || ''
  if (!legacySecret || legacySecret.startsWith('rk_') || !/^[0-9a-f]{128}$/.test(signature)) return false
  const expected = createHmac('sha512', legacySecret).update(req.rawBody).digest()
  return timingSafeEqual(expected, Buffer.from(signature, 'hex'))
}
