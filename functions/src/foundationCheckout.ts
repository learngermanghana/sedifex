import * as functions from 'firebase-functions/v1'
import { randomUUID } from 'crypto'
import { isIntegrationRequestAuthorized } from './integrationAuth'
import { createMerchantCheckout } from './integrationQuickPayCheckoutCreate'

const KWAKU_STORE = 'tAipWCKjLBgMJR5ofEIXEe6F8iw2'

// Only the authenticated Foundation path opts into donation tracking.
// Never forward client-supplied payment routing, metadata or callback URLs.
export const v1FoundationDonation = functions.https.onRequest(async (req, res): Promise<void> => {
  if (req.method !== 'POST') { res.status(405).end(); return }
  const { storeId, amount, currency, customer } = req.body ?? {}
  if (storeId !== KWAKU_STORE || !req.get('x-api-key')
    || !(await isIntegrationRequestAuthorized(req, storeId))) {
    res.status(403).json({ error: 'unauthorized' })
    return
  }
  const name = typeof customer?.name === 'string' ? customer.name.trim() : ''
  const email = typeof customer?.email === 'string' ? customer.email.trim().toLowerCase() : ''
  if (!name || name.length > 120 || email.length > 220 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    || currency !== 'GHS' || typeof amount !== 'number' || amount <= 0
    || !/^\d{1,7}(\.\d{1,2})?$/.test(String(amount))) {
    res.status(400).json({ error: 'invalid-donation' })
    return
  }

  const reference = 'KWF-' + randomUUID()
  try {
    const result = await createMerchantCheckout({
      storeId, reference, customer: { name, email }, amount, currency,
      orderType: 'donation', sourceChannel: 'kwaku-foundation',
      sourceLabel: 'Kwaku Lotteryy Foundation',
      returnUrl: 'https://www.kwakulotteryy.com/foundation/return',
      metadata: { pageType: 'donation', project: 'Kwaku Lotteryy Foundation' },
    }, false, true)
    const data = result.body as Record<string, unknown>
    if (result.status !== 200 || !data.checkoutUrl) {
      res.status(result.status === 200 ? 502 : result.status).json({ error: 'checkout-unavailable' })
      return
    }
    res.status(200).json({ ok: true, reference, checkoutUrl: data.checkoutUrl })
  } catch {
    functions.logger.error('Foundation checkout failed', { storeId, reference })
    res.status(502).json({ error: 'checkout-unavailable' })
  }
})
