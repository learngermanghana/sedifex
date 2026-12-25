const assert = require('node:assert/strict')
const {
  defaultAutomationSettings,
  isEmailAutomationEnabled,
  isBookingEmailDeliveryEnabled,
  parseAutomationSettings,
} = require('../lib/automationSettings')

const defaults = defaultAutomationSettings()
assert.equal(defaults.emailEnabled, true)
assert.equal(defaults.paidBookingEmailOnly, false)
assert.equal(isEmailAutomationEnabled(defaults, 'booking.confirmed'), true)

const disabled = parseAutomationSettings({
  emailEnabled: false,
  smsEnabled: false,
  deliveryPreference: 'store_email',
  fallbackToSedifex: false,
  channels: {},
})
assert.equal(isEmailAutomationEnabled(disabled, 'booking.confirmed'), false)
assert.equal(disabled.paidBookingEmailOnly, false, 'older configurations keep their individual email rules')

const perRule = parseAutomationSettings({
  channels: {
    'booking.payment_confirmed': { email: false, sms: false },
    'booking.reminder_3d': { email: true, sms: false },
    'booking.confirmed': { email: false, sms: true },
    'booking.rescheduled': { email: true, sms: false },
    'booking.payment_received': { email: true, sms: true },
  },
})
assert.equal(isEmailAutomationEnabled(perRule, 'booking.payment_confirmed'), false)
assert.equal(isEmailAutomationEnabled(perRule, 'booking.confirmed'), false)

assert.equal(isEmailAutomationEnabled(defaults, 'order.confirmed'), true, 'unknown/non-booking email events must keep existing behavior')
const paidOnly = parseAutomationSettings({
  paidBookingEmailOnly: true,
  channels: { 'booking.payment_confirmed': { email: false, sms: true } },
})
assert.equal(isEmailAutomationEnabled(paidOnly, 'booking.payment_confirmed'), true)
for (const event of ['booking.received', 'booking.created', 'booking.confirmed', 'booking.payment_submitted', 'booking.payment_received', 'booking.reminder']) {
  assert.equal(isEmailAutomationEnabled(paidOnly, event), false, event)
}
assert.equal(isEmailAutomationEnabled(paidOnly, 'customer.portal_shared', true), false)
assert.equal(isEmailAutomationEnabled(paidOnly, 'customer.portal_shared'), true, 'manual portal sharing remains available')
assert.equal(isEmailAutomationEnabled({ ...paidOnly, emailEnabled: false }, 'booking.payment_confirmed'), false)

const strict = parseAutomationSettings({ paidBookingEmailOnly: true, requireBookingConfirmation: true })
assert.equal(isBookingEmailDeliveryEnabled(strict, 'booking.payment_confirmed', false, 'store', { paymentVerified: true, bookingStatus: 'pending', paidConfirmedAutomation: true }), false)
assert.equal(isBookingEmailDeliveryEnabled(strict, 'booking.payment_confirmed', false, 'store', { paymentVerified: true, bookingStatus: 'confirmed', paidConfirmedAutomation: true }), true)
assert.equal(isBookingEmailDeliveryEnabled(strict, 'booking.payment_confirmed', false, 'store', { paymentVerified: true, bookingStatus: 'confirmed' }), false)
const split = parseAutomationSettings({ channels: { 'booking.received': { email: true, businessEmail: false, customerEmail: true } } })
assert.equal(isBookingEmailDeliveryEnabled(split, 'booking.received', false, 'store', {}), false)
assert.equal(isBookingEmailDeliveryEnabled(split, 'booking.received', false, 'customer', {}), true)

const mutedBusiness = parseAutomationSettings({ businessBookingEmailsEnabled: false })
assert.equal(isBookingEmailDeliveryEnabled(mutedBusiness, 'booking.received', false, 'store', {}), false)
assert.equal(isBookingEmailDeliveryEnabled(mutedBusiness, 'booking.received', false, 'customer', {}), true)
assert.equal(isBookingEmailDeliveryEnabled(mutedBusiness, 'order.confirmed', false, 'store', {}), true)
assert.equal(isBookingEmailDeliveryEnabled(mutedBusiness, 'customer.portal_shared', true, 'store', {}), false)
const paidConfirmed = { paymentVerified: true, bookingStatus: 'confirmed', paidConfirmedAutomation: true }
const strictMuted = { ...strict, businessBookingEmailsEnabled: false }
assert.equal(isBookingEmailDeliveryEnabled(strictMuted, 'booking.payment_confirmed', false, 'store', paidConfirmed), false)
assert.equal(isBookingEmailDeliveryEnabled(strictMuted, 'booking.payment_confirmed', false, 'customer', paidConfirmed), true)

async function checkTransactionalDelivery() {
  const { defaultDb } = require('../lib/firestore')
  const { deliverTransactionalEmail } = require('../lib/emailDelivery')
  const originalCollection = defaultDb.collection
  const originalFetch = global.fetch
  const originalUrl = process.env.SEDIFEX_NOTIFICATION_WEBHOOK_URL
  const senderUrl = 'https://email.sedifex.example/notifications'
  const requests = []
  let savedSettings = {
    deliveryPreference: 'store_email',
    fallbackToSedifex: false,
    paidBookingEmailOnly: true,
  }

  defaultDb.collection = name => ({
    doc: () => ({
      get: async () => ({
        data: () => name === 'stores'
          ? { displayName: 'Business', email: 'business@example.test' }
          : { notifications: {
              customWebhookEnabled: true,
              customWebhookUrl: 'https://business.example.test/webhook',
            } },
      }),
      collection: () => ({ doc: () => ({ get: async () => ({ data: () => savedSettings }) }) }),
    }),
  })
  global.fetch = async (url, options) => {
    requests.push({ url, body: JSON.parse(options.body) })
    return new Response('{}')
  }

  const input = {
    storeId: 'store',
    reference: 'booking',
    recipientType: 'store',
    to: 'business@example.test',
    subject: 'Booking update',
    html: '<p>Booking update</p>',
    text: 'Booking update',
  }

  try {
    process.env.SEDIFEX_NOTIFICATION_WEBHOOK_URL = senderUrl
    const pending = await deliverTransactionalEmail({ ...input, eventType: 'booking.received' })
    assert.equal(pending.deliveryStatus, 'suppressed')
    assert.equal(requests.length, 0)

    const paid = await deliverTransactionalEmail({ ...input, eventType: 'booking.payment_confirmed' })
    assert.equal(paid.channel, 'sedifex_notification')
    assert.equal(requests.length, 1)
    assert.equal(requests[0].url, senderUrl)
    assert.equal(requests[0].body.replyToEmail, 'business@example.test')

    savedSettings = { channels: { 'booking.received': { email: false } } }
    const disabled = await deliverTransactionalEmail({
      ...input,
      recipientType: 'customer',
      eventType: 'booking.received',
    })
    assert.equal(disabled.deliveryStatus, 'suppressed')
    assert.equal(requests.length, 1)

    process.env.SEDIFEX_NOTIFICATION_WEBHOOK_URL = ''
    const unavailable = await deliverTransactionalEmail({ ...input, eventType: 'booking.payment_confirmed' })
    assert.equal(unavailable.attempted, false)
    assert.equal(requests.length, 1)
  } finally {
    defaultDb.collection = originalCollection
    global.fetch = originalFetch
    if (originalUrl === undefined) delete process.env.SEDIFEX_NOTIFICATION_WEBHOOK_URL
    else process.env.SEDIFEX_NOTIFICATION_WEBHOOK_URL = originalUrl
  }
}

checkTransactionalDelivery().then(
  () => console.log('automation settings and delivery tests passed'),
  error => { console.error(error); process.exitCode = 1 },
)
