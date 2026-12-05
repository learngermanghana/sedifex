const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const vm = require('node:vm')

const secret = 'test-secret-at-least-thirty-two-characters'
const rows = []
const sent = []
const sheet = {
  appendRow: row => rows.push(row),
  getLastRow: () => rows.length,
  getRange(row, column) {
    return {
      getValue: () => rows[row - 1]?.[column - 1],
      setValues: ([values]) => {
        rows[row - 1] ??= []
        rows[row - 1].splice(column - 1, values.length, ...values)
      },
      createTextFinder: id => ({
        matchEntireCell: () => ({
          findNext: () => {
            const index = rows.findIndex(item => item[0] === id)
            return index === -1 ? null : { getRow: () => index + 1 }
          },
        }),
      }),
    }
  },
}
const globals = {
  console,
  PropertiesService: { getScriptProperties: () => ({
    getProperty: key => key === 'BOOKING_EMAIL_SHARED_SECRET' ? secret : 'test-sheet',
  }) },
  LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
  SpreadsheetApp: {
    openById: () => ({ getSheetByName: () => rows.length ? sheet : null, insertSheet: () => sheet }),
    flush() {},
  },
  MailApp: { getRemainingDailyQuota: () => 10, sendEmail: job => sent.push(job) },
  ContentService: {
    MimeType: { JSON: 'json' },
    createTextOutput: value => ({ setMimeType: () => value }),
  },
  Utilities: {
    DigestAlgorithm: { SHA_256: 'sha256' },
    Charset: { UTF_8: 'utf8' },
    computeDigest: (algorithm, value) => createHash(algorithm).update(value).digest(),
    base64EncodeWebSafe: bytes => bytes.toString('base64url'),
  },
}
vm.runInNewContext(readFileSync(join(__dirname, '../../apps-script/SedifexBookingMailer.gs'), 'utf8'), globals)
const job = {
  eventType: 'booking.received', storeId: 's1', reference: 'b1', recipientType: 'customer',
  to: 'client@example.test', subject: 'Booking payment pending', secret,
  text: 'Pay at https://pay.sedifex.com/booking-payment/test',
}
const deliver = overrides => JSON.parse(globals.doPost({ postData: { contents: JSON.stringify({ ...job, ...overrides }) } }))
assert.equal(deliver({ secret: 'wrong' }).error, 'unauthorized')
assert.equal(deliver({ eventType: 'order.created' }).error, 'invalid-booking-email')
assert.deepEqual(deliver(), { ok: true, sent: 1 })
assert.match(sent[0].body, /https:\/\/pay\.sedifex\.com/)
assert.deepEqual(deliver(), { ok: true, sent: 0, duplicate: true })
assert.deepEqual(deliver({ recipientType: 'store', to: 'store@example.test' }), { ok: true, sent: 1 })
assert.deepEqual(deliver({ eventType: 'booking.payment_confirmed' }), { ok: true, sent: 1 })
for (const days of [1, 2, 3]) {
  assert.deepEqual(deliver({ eventType: `booking.reminder_${days}d` }), { ok: true, sent: 1 })
  assert.deepEqual(deliver({ eventType: `booking.reminder_${days}d` }), { ok: true, sent: 0, duplicate: true })
}
assert.equal(deliver({ eventType: 'booking.reminder_9d' }).error, 'invalid-booking-email')
assert.equal(sent.length, 6)
console.log('booking Apps Script delivery checks passed')
