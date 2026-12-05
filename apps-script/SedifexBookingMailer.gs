/**
 * Deploy as a web app running as the mailbox owner. Configure these Script Properties:
 * BOOKING_EMAIL_SHARED_SECRET and BOOKING_EMAIL_LOG_SHEET_ID.
 * Sedifex generates the email and payment link. This project only delivers booking mail.
 */
function doPost(e) {
  try {
    const raw = e && e.postData && e.postData.contents;
    if (!raw || raw.length > 450000) return reply_({ ok: false, error: 'invalid-request' });
    const job = JSON.parse(raw);
    const properties = PropertiesService.getScriptProperties();
    const secret = properties.getProperty('BOOKING_EMAIL_SHARED_SECRET');
    if (!secret || secret.length < 32 || !equalSecret_(job.secret, secret)) {
      return reply_({ ok: false, error: 'unauthorized' });
    }
    if (!/^booking\.(?:[a-z_]+|reminder_[123]d)$/.test(job.eventType) || !job.storeId || !job.reference
      || !['customer', 'store'].includes(job.recipientType)
      || !isEmail_(job.to) || typeof job.subject !== 'string' || !job.subject.trim()
      || typeof job.text !== 'string' || !job.text.trim()) {
      return reply_({ ok: false, error: 'invalid-booking-email' });
    }

    const sheetId = properties.getProperty('BOOKING_EMAIL_LOG_SHEET_ID');
    if (!sheetId) return reply_({ ok: false, error: 'delivery-log-not-configured' });
    const deliveryId = digest_([job.storeId, job.eventType, job.reference, job.recipientType, job.to.toLowerCase()].join('|'));
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(5000)) return reply_({ ok: false, error: 'sender-busy' });

    try {
      const book = SpreadsheetApp.openById(sheetId);
      let log = book.getSheetByName('Booking Email Log');
      if (!log) {
        log = book.insertSheet('Booking Email Log');
        log.appendRow(['Delivery ID', 'Status', 'Updated']);
      }
      const lastRow = log.getLastRow();
      const previous = lastRow > 1
        ? log.getRange(2, 1, lastRow - 1, 1).createTextFinder(deliveryId).matchEntireCell(true).findNext()
        : null;
      if (previous) {
        const status = log.getRange(previous.getRow(), 2).getValue();
        return status === 'sent'
          ? reply_({ ok: true, sent: 0, duplicate: true })
          : reply_({ ok: false, error: 'delivery-needs-review' });
      }
      if (MailApp.getRemainingDailyQuota() < 1) {
        return reply_({ ok: false, error: 'daily-email-quota-exhausted' });
      }

      const row = lastRow + 1;
      log.getRange(row, 1, 1, 3).setValues([[deliveryId, 'sending', new Date()]]);
      SpreadsheetApp.flush();
      const message = { to: job.to, subject: job.subject, body: job.text };
      if (typeof job.html === 'string' && job.html) message.htmlBody = job.html;
      if (typeof job.senderName === 'string' && job.senderName) message.name = job.senderName.slice(0, 150);
      if (isEmail_(job.replyToEmail)) message.replyTo = job.replyToEmail;

      MailApp.sendEmail(message);
      log.getRange(row, 2, 1, 2).setValues([['sent', new Date()]]);
      SpreadsheetApp.flush();
      return reply_({ ok: true, sent: 1 });
    } finally {
      lock.releaseLock();
    }
  } catch (error) {
    console.error('Booking email delivery failed', error && error.name);
    return reply_({ ok: false, error: 'booking-email-delivery-failed' });
  }
}

function isEmail_(value) {
  return typeof value === 'string' && /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(value);
}

function digest_(value) {
  return Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, value, Utilities.Charset.UTF_8));
}

function equalSecret_(candidate, expected) {
  if (typeof candidate !== 'string' || candidate.length > 1024) return false;
  const a = digest_(candidate);
  const b = digest_(expected);
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) difference |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return difference === 0;
}

function reply_(body) {
  return ContentService.createTextOutput(JSON.stringify(body)).setMimeType(ContentService.MimeType.JSON);
}
