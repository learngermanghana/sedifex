import { createHash } from 'crypto'
import { admin, defaultDb } from './firestore'

type EventData = {
  reference?: string; status?: string; amount?: number; currency?: string; paid_at?: string
  metadata?: Record<string, unknown>
}

// Called only after Paystack signature verification. Use the protected checkout
// intent as the source of truth. No public donor/ledger entries before payment.
export async function recordFoundationPayment(event: string, data: EventData) {
  const reference = data.reference ?? ''
  if (!/^KWF-[a-f0-9-]{36}$/.test(reference)) return false
  const intentRef = defaultDb.collection('checkoutIntents').doc(reference)
  await defaultDb.runTransaction(async tx => {
    const intent = (await tx.get(intentRef)).data()
    if (!intent?.foundationDonation || intent.reference !== reference ||
      intent.storeId !== data.metadata?.storeId || intent.recordType !== 'donation' ||
      data.currency !== 'GHS' || data.amount !== intent.amountMinor) {
      throw new Error('Foundation payment does not match checkout')
    }
    if (intent.paymentStatus === 'paid') return
    const now = admin.firestore.FieldValue.serverTimestamp()
    if (event === 'charge.failed') {
      tx.update(intentRef, { paymentStatus: 'failed', payment_status: 'failed', status: 'failed', updatedAt: now })
      return
    }
    if (event !== 'charge.success' || data.status !== 'success') throw new Error('Unconfirmed Foundation payment')
    const { storeId, customer, baseAmountMinor } = intent
    const amount = baseAmountMinor / 100
    const day = new Date(data.paid_at || Date.now()).toISOString().slice(0, 10)
    const id = createHash('sha256').update(JSON.stringify([storeId, customer.email])).digest('hex')
    const donorRef = defaultDb.collection('donor_profiles').doc('KWF-' + id)
    const donor = (await tx.get(donorRef)).data()
    const fundRef = defaultDb.collection('funds').doc('KWF-' + storeId)
    const fund = await tx.get(fundRef)
    if (!fund.exists) tx.set(fundRef, {
      storeId, fundName: 'Kwaku Lotteryy Foundation', sourceName: 'Website donations',
      restrictionType: 'unrestricted', openingBalance: 0, status: 'active', createdAt: now,
    })
    tx.set(donorRef, {
      storeId, name: customer.name, email: customer.email, source: 'kwaku-foundation',
      status: 'active', createdAt: donor?.createdAt ?? now, updatedAt: now,
      lifetimeGiving: (Math.round(Number(donor?.lifetimeGiving ?? 0) * 100) + baseAmountMinor) / 100,
      ...(donor?.lastGiftDate > day ? {} : { lastGiftAmount: amount, lastGiftDate: day, lastDonationReference: reference }),
    }, { merge: true })
    tx.set(defaultDb.collection('fund_transactions').doc(reference), {
      storeId, donorId: donorRef.id, fundId: fundRef.id, donor: customer, date: day,
      source: 'kwaku-foundation', project: 'Kwaku Lotteryy Foundation', category: 'Donation',
      direction: 'inflow', amount, currency: 'GHS', reference, paymentReference: reference,
      status: 'captured', confirmedAmount: intent.amountMinor / 100,
      payment: { provider: 'paystack', status: 'captured', reference, amountPaid: intent.amountMinor / 100 },
      createdAt: now, confirmedAt: now, updatedAt: now,
    })
    tx.update(intentRef, { paymentStatus: 'paid', payment_status: 'paid', status: 'paid',
      orderStatus: 'paid', order_status: 'paid', updatedAt: now })
  })
  return true
}
