import { admin, defaultDb } from './firestore'

type PaidEvent = {
  reference?: string
  status?: string
  amount?: number
  currency?: string
  channel?: string | null
  paid_at?: string | null
  metadata?: Record<string, unknown> | null
}

// Only called after the provider webhook signature is verified.
export async function recordMerchantPaymentLink(event: string, data: PaidEvent) {
  const reference = data.reference ?? ''
  if (!/^SPL-[a-f0-9]{34}$/.test(reference)) throw new Error('Invalid payment link reference')
  const intentRef = defaultDb.collection('checkoutIntents').doc(reference)
  await defaultDb.runTransaction(async tx => {
    const intent = (await tx.get(intentRef)).data()
    if (!intent?.merchantPaymentLink || intent.reference !== reference ||
      intent.storeId !== data.metadata?.storeId || intent.sourceChannel !== 'quick_pay' ||
      data.currency !== intent.currency || data.amount !== intent.amountMinor) {
      throw new Error('Payment does not match the saved link')
    }
    if (intent.paymentStatus === 'paid') return
    const now = admin.firestore.FieldValue.serverTimestamp()
    if (event === 'charge.failed') {
      tx.update(intentRef, { paymentStatus: 'failed', payment_status: 'failed', updatedAt: now })
      return
    }
    if (event !== 'charge.success' || data.status !== 'success') throw new Error('Unconfirmed payment')
    const { storeId } = intent
    const isDonation = intent.recordType === 'donation'
    const fundId = 'SPL-' + storeId
    const fundRef = defaultDb.collection('funds').doc(fundId)
    const fund = isDonation ? await tx.get(fundRef) : null
    if (isDonation) {
      if (!fund?.exists) tx.create(fundRef, {
        storeId, fundName: 'Payment link donations', sourceName: 'Sedifex Payments',
        restrictionType: 'unrestricted', openingBalance: 0, status: 'active', createdAt: now,
      })
      tx.create(defaultDb.collection('fund_transactions').doc(reference), {
        storeId, fundId, donor: { name: 'Anonymous donor' },
        date: new Date(data.paid_at ?? Date.now()).toISOString().slice(0, 10),
        source: 'payment_link', category: 'Donation', direction: 'inflow',
        description: intent.itemName, amount: intent.baseAmountMinor / 100, currency: intent.currency,
        reference, paymentReference: reference, status: 'captured', confirmedAmount: intent.amountMinor / 100,
        payment: { provider: 'paystack', status: 'captured', reference, amountPaid: intent.amountMinor / 100 },
        createdAt: now, confirmedAt: now, updatedAt: now,
      })
    }
    const status = {
      paymentStatus: 'paid', payment_status: 'paid', orderStatus: 'paid', order_status: 'paid',
      paymentConfirmedAt: now, updatedAt: now,
    }
    const { authorizationUrl, checkoutUrl, customer, customerEmail, customer_email, ...retained } = intent
    void authorizationUrl; void checkoutUrl; void customer; void customerEmail; void customer_email
    const order = {
      ...retained, ...status, amountPaid: intent.amountMinor / 100,
      provider: 'paystack', paystackChannel: data.channel ?? null,
      fulfillmentStatus: 'not_applicable', checkoutIntent: false, persistedAsOrder: true,
    }
    tx.set(defaultDb.collection('stores').doc(storeId).collection('integrationOrders').doc(reference), order)
    tx.set(defaultDb.collection('integrationOrders').doc(reference), order)
    tx.update(intentRef, status)
  })
}
