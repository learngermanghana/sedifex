import { defaultDb } from './firestore'

export type AutomationChannelRule = { email: boolean; businessEmail?: boolean; customerEmail?: boolean }
export type AutomationSettings = {
  emailEnabled: boolean
  businessBookingEmailsEnabled?: boolean
  paidBookingEmailOnly: boolean
  requireBookingConfirmation?: boolean
  channels: Record<string, AutomationChannelRule>
}

type RecordMap = Record<string, unknown>

export const AUTOMATION_EMAIL_EVENTS = [
  'booking.received',
  'booking.confirmed',
  'booking.rescheduled',
  'booking.cancelled',
  'booking.completed',
  'booking.payment_submitted',
  'booking.payment_received',
  'booking.payment_confirmed',
  'booking.payment_reminder',
  'booking.reminder_3d',
  'booking.reminder_2d',
  'booking.reminder_1d',
] as const

const EMAIL_EVENT_SET = new Set<string>(AUTOMATION_EMAIL_EVENTS)
function record(value: unknown): RecordMap {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as RecordMap : {}
}

export function defaultAutomationSettings(): AutomationSettings {
  const channels: Record<string, AutomationChannelRule> = {}
  for (const eventType of AUTOMATION_EMAIL_EVENTS) {
    channels[eventType] = {
      email: true,
      businessEmail: true,
      customerEmail: true,
    }
  }
  return {
    emailEnabled: true,
    businessBookingEmailsEnabled: true,
    paidBookingEmailOnly: false,
    requireBookingConfirmation: false,
    channels,
  }
}

export function parseAutomationSettings(value: unknown): AutomationSettings {
  const defaults = defaultAutomationSettings()
  const source = record(value)
  const rawChannels = record(source.channels)
  const channels: Record<string, AutomationChannelRule> = {}

  for (const eventType of AUTOMATION_EMAIL_EVENTS) {
    const rawRule = record(rawChannels[eventType])
    channels[eventType] = {
      email: typeof rawRule.email === 'boolean' ? rawRule.email : defaults.channels[eventType].email,
      businessEmail: typeof rawRule.businessEmail === 'boolean' ? rawRule.businessEmail : (typeof rawRule.email === 'boolean' ? rawRule.email : true),
      customerEmail: typeof rawRule.customerEmail === 'boolean' ? rawRule.customerEmail : (typeof rawRule.email === 'boolean' ? rawRule.email : true),
    }
  }

  return {
    emailEnabled: source.emailEnabled !== false,
    businessBookingEmailsEnabled: source.businessBookingEmailsEnabled !== false,
    paidBookingEmailOnly: source.paidBookingEmailOnly === true,
    requireBookingConfirmation: source.paidBookingEmailOnly === true && source.requireBookingConfirmation === true,
    channels,
  }
}

export function sanitizeAutomationSettings(value: unknown): AutomationSettings {
  return parseAutomationSettings(value)
}

export function isKnownEmailAutomationEvent(eventType: string) {
  return EMAIL_EVENT_SET.has(eventType)
}

export function isEmailAutomationEnabled(settings: AutomationSettings, eventType: string, automaticBookingEmail = false) {
  if (settings.paidBookingEmailOnly && (eventType.startsWith('booking.') || automaticBookingEmail)) {
    return settings.emailEnabled && eventType === 'booking.payment_confirmed'
  }
  if (!isKnownEmailAutomationEvent(eventType)) return true
  const rule = settings.channels[eventType]
  return settings.emailEnabled && ((rule?.businessEmail ?? rule?.email ?? true) || (rule?.customerEmail ?? rule?.email ?? true))
}

export function isBookingEmailDeliveryEnabled(settings: AutomationSettings, eventType: string, automaticBookingEmail: boolean, recipientType: string, data: RecordMap) {
  if (!isEmailAutomationEnabled(settings, eventType, automaticBookingEmail)) return false
  if (recipientType === 'store' && settings.businessBookingEmailsEnabled === false
      && (eventType.startsWith('booking.') || automaticBookingEmail)) return false
  if (settings.paidBookingEmailOnly && (eventType.startsWith('booking.') || automaticBookingEmail)) {
    if (settings.requireBookingConfirmation) {
      return eventType === 'booking.payment_confirmed' && data.paidConfirmedAutomation === true
        && data.paymentVerified === true && data.bookingStatus === 'confirmed'
    }
    return true
  }
  if (!isKnownEmailAutomationEvent(eventType)) return true
  const rule = settings.channels[eventType]
  if (recipientType === 'store') return rule?.businessEmail ?? rule?.email ?? true
  if (recipientType === 'customer') return rule?.customerEmail ?? rule?.email ?? true
  return true
}

export function automationSettingsRef(storeId: string) {
  return defaultDb.collection('stores').doc(storeId).collection('automationSettings').doc('config')
}

export async function loadAutomationSettings(storeId: string): Promise<AutomationSettings> {
  const snapshot = await automationSettingsRef(storeId).get()
  return parseAutomationSettings(snapshot.data())
}
