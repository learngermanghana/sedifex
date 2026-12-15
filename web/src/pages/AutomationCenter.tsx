import { useCallback, useEffect, useMemo, useState } from 'react'
import { getFunctions, httpsCallable } from 'firebase/functions'
import { Link } from 'react-router-dom'
import { app } from '../firebase'
import { useActiveStore } from '../hooks/useActiveStore'
import './AutomationCenter.css'

type ChannelRule = { email: boolean; sms: boolean; businessEmail?: boolean; customerEmail?: boolean }
type AutomationSettings = {
  emailEnabled: boolean
  smsEnabled: boolean
  paidBookingEmailOnly: boolean
  requireBookingConfirmation?: boolean
  channels: Record<string, ChannelRule>
}
type Readiness = {
  sms: { configured: boolean; senderId: string | null; creditBalance: number }
}
type AutomationState = { settings: AutomationSettings; readiness: Readiness }

type Rule = {
  eventType: string
  label: string
  detail: string
  group: 'Booking' | 'Payments' | 'Reminders' | 'Follow-up'
  smsSupported: boolean
}

const RULES: Rule[] = [
  { eventType: 'booking.received', label: 'Booking received · payment pending', detail: 'Acknowledge the booking while payment is pending.', group: 'Booking', smsSupported: true },
  { eventType: 'booking.confirmed', label: 'Booking confirmed', detail: 'Send confirmation after the booking is approved.', group: 'Booking', smsSupported: true },
  { eventType: 'booking.rescheduled', label: 'Booking rescheduled', detail: 'Send the updated date and time after a schedule change.', group: 'Booking', smsSupported: true },
  { eventType: 'booking.cancelled', label: 'Booking cancelled', detail: 'Tell the customer when a booking is cancelled.', group: 'Booking', smsSupported: true },
  { eventType: 'booking.payment_submitted', label: 'Payment submitted', detail: 'Acknowledge payment details that are awaiting verification.', group: 'Payments', smsSupported: false },
  { eventType: 'booking.payment_received', label: 'Partial payment received', detail: 'Confirm a recorded part-payment and remaining balance.', group: 'Payments', smsSupported: false },
  { eventType: 'booking.payment_confirmed', label: 'Payment confirmed', detail: 'Confirm a verified payment or completed payment collection.', group: 'Payments', smsSupported: true },
  { eventType: 'booking.payment_reminder', label: 'Payment reminder', detail: 'Remind customers with an outstanding balance.', group: 'Reminders', smsSupported: false },
  { eventType: 'booking.reminder_3d', label: '3-day booking reminder', detail: 'Remind confirmed, paid customers three days before the booking.', group: 'Reminders', smsSupported: true },
  { eventType: 'booking.reminder_2d', label: '2-day booking reminder', detail: 'Remind confirmed, paid customers two days before the booking.', group: 'Reminders', smsSupported: true },
  { eventType: 'booking.reminder_1d', label: '1-day booking reminder', detail: 'Remind confirmed, paid customers the day before the booking.', group: 'Reminders', smsSupported: true },
  { eventType: 'booking.completed', label: 'Completion thank-you', detail: 'Thank the customer after the booking is marked completed.', group: 'Follow-up', smsSupported: true },
]

function cloneSettings(settings: AutomationSettings): AutomationSettings {
  return {
    ...settings,
    channels: Object.fromEntries(Object.entries(settings.channels).map(([key, rule]) => [key, { ...rule }])),
  }
}

function Toggle({ checked, disabled, onChange, label }: { checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void; label: string }) {
  return (
    <label className={`automation-toggle ${disabled ? 'is-disabled' : ''}`}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={event => onChange(event.target.checked)} aria-label={label} />
      <span className="automation-toggle-track"><span className="automation-toggle-knob" /></span>
    </label>
  )
}

export default function AutomationCenter() {
  const { storeId, isLoading, error } = useActiveStore()
  return <AutomationWorkspace key={storeId || 'no-workspace'} storeId={storeId} storeLoading={isLoading} storeError={error} />
}

function AutomationWorkspace({storeId, storeLoading, storeError}: {storeId: string | null; storeLoading: boolean; storeError: string | null}) {
  const [state, setState] = useState<AutomationState | null>(null)
  const [draft, setDraft] = useState<AutomationSettings | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [savedMessage, setSavedMessage] = useState('')
  const [history, setHistory] = useState<Array<{id: string; event: string; recipient: string; subject: string; status: string; reason: string; createdAt: number | null}> | null>(null)
  const [preview, setPreview] = useState<{subject: string; html: string; recipient: string} | null>(null)
  const [toolBusy, setToolBusy] = useState(false)
  const [toolMessage, setToolMessage] = useState('')
  useEffect(() => { setHistory(null); setPreview(null); setToolMessage('') }, [storeId])

  const load = useCallback(async () => {
    if (!storeId || storeError) return
    setLoading(true)
    setError('')
    try {
      const callable = httpsCallable<{ storeId: string }, AutomationState>(getFunctions(app), 'getAutomationCenterState')
      const response = await callable({ storeId })
      setState(response.data)
      setDraft(cloneSettings(response.data.settings))
    } catch (loadError) {
      console.error('[automations] Failed to load Automation Center', loadError)
      setError('We could not load automation settings. Only the workspace owner can manage this page.')
    } finally {
      setLoading(false)
    }
  }, [storeId, storeError])

  useEffect(() => {
    if (storeLoading) return
    if (!storeId || storeError) {
      setLoading(false)
      return
    }
    void load()
  }, [load, storeId, storeLoading, storeError])

  const changed = useMemo(() => Boolean(state && draft && JSON.stringify(state.settings) !== JSON.stringify(draft)), [draft, state])
  const allEmails = Boolean(draft?.emailEnabled && RULES.every(rule => {
    const channel = draft.channels[rule.eventType]
    return (channel?.businessEmail ?? channel?.email ?? true) && (channel?.customerEmail ?? channel?.email ?? true)
  }))
  const preset = draft?.paidBookingEmailOnly ? (draft.requireBookingConfirmation ? 'paid' : 'legacy') : allEmails ? 'all' : 'custom'
  const [customSelected, setCustomSelected] = useState(false)
  useEffect(() => { setCustomSelected(false) }, [storeId])
  const selectedPreset = customSelected && preset === 'all' ? 'custom' : preset
  const choosePreset = (value: string) => {
    setCustomSelected(value === 'custom')
    setDraft(current => {
      if (!current) return current
      const next = cloneSettings(current)
      next.paidBookingEmailOnly = value === 'paid' || value === 'legacy'
      next.requireBookingConfirmation = value === 'paid'
      if (value === 'all' || value === 'paid') next.emailEnabled = true
      if (value === 'all') {
        for (const rule of RULES) next.channels[rule.eventType] = {
          ...next.channels[rule.eventType], email: true, businessEmail: true, customerEmail: true,
        }
      }
      return next
    })
    setSavedMessage('')
  }
  const updateRule = (eventType: string, channel: 'businessEmail' | 'customerEmail' | 'sms', enabled: boolean) => {
    setDraft(current => {
      if (!current) return current
      const next = cloneSettings(current)
      const existing = next.channels[eventType] || { email: true, sms: false }
      const rule = { ...existing, businessEmail: existing.businessEmail ?? existing.email, customerEmail: existing.customerEmail ?? existing.email, [channel]: enabled }
      rule.email = rule.businessEmail || rule.customerEmail
      next.channels[eventType] = rule
      return next
    })
    setSavedMessage('')
  }

  const runTool = async (kind: 'history' | 'preview' | 'test') => {
    if (!storeId || storeError || toolBusy) return
    setToolBusy(true)
    setToolMessage('')
    try {
      const functions = getFunctions(app)
      if (kind === 'history') {
        const call = httpsCallable<{storeId: string}, {rows: NonNullable<typeof history>}>(functions, 'getAutomationEmailHistory')
        setHistory((await call({storeId})).data.rows)
      } else if (kind === 'preview') {
        const call = httpsCallable<{storeId: string}, NonNullable<typeof preview>>(functions, 'previewAutomationEmail')
        setPreview((await call({storeId})).data)
      } else {
        const call = httpsCallable<{storeId: string}, {accepted: boolean; status: string}>(functions, 'sendAutomationTestEmail')
        const result = (await call({storeId})).data
        setToolMessage(result.accepted ? 'Test accepted by the email provider. Check your inbox.' : 'Test not accepted: ' + result.status)
      }
    } catch (e) {
      setToolMessage(e instanceof Error ? e.message : 'Unable to complete the request.')
    } finally { setToolBusy(false) }
  }

  const save = async () => {
    if (!storeId || storeError || !draft) return
    setSaving(true)
    setError('')
    setSavedMessage('')
    try {
      const callable = httpsCallable<{ storeId: string; settings: AutomationSettings }, AutomationState & { ok: boolean }>(getFunctions(app), 'saveAutomationCenterSettings')
      const response = await callable({ storeId, settings: draft })
      const nextState = { settings: response.data.settings, readiness: response.data.readiness }
      setState(nextState)
      setDraft(cloneSettings(nextState.settings))
      setSavedMessage('Automation settings saved.')
    } catch (saveError) {
      console.error('[automations] Failed to save Automation Center', saveError)
      setError('We could not save these automation settings. Please try again.')
    } finally {
      setSaving(false)
    }
  }

  if (storeLoading || loading) {
    return <main className="automation-page"><section className="automation-card"><p className="automation-muted">Loading automations…</p></section></main>
  }

  if (!storeId || storeError) {
    return <main className="automation-page"><section className="automation-card"><h1>Automations</h1><p className="automation-error">{storeError || 'Select a workspace to manage automations.'}</p><button className="automation-secondary" onClick={() => window.location.reload()}>Retry workspace access</button></section></main>
  }

  if (!draft || !state) {
    return <main className="automation-page"><section className="automation-card"><h1>Automations</h1><p className="automation-error">{error || 'Automation settings are unavailable.'}</p><button className="automation-secondary" onClick={() => void load()}>Retry</button></section></main>
  }

  const readiness = state.readiness
  const statusLabel = (status: string) => ({delivery_accepted: 'Accepted by sender', suppressed: 'Suppressed', delivery_failed: 'Failed', queued_no_live_sender: 'No sender configured', webhook_error: 'Delivery error', queued: 'Queued'} as Record<string, string>)[status] || status
  return (
    <main className="automation-page automation-simple">
      <section className="automation-card">
        <h1>Automations</h1>
        <p>Choose when Sedifex sends booking emails.</p>
        {error && <p role="alert" className="automation-banner error">{error}</p>}
        {savedMessage && <p role="status" className="automation-banner success">{savedMessage}</p>}
        <fieldset className="automation-presets">
          <legend>Booking emails</legend>
          {[
            ['all', 'All booking notifications', 'Send emails throughout the booking process.'],
            ['paid', 'Paid and confirmed only', 'One confirmation email after both verified payment and booking approval, to the business and customer.'],
            ['custom', 'Custom notifications', 'Choose who receives each email.'],
            ...(preset === 'legacy' ? [['legacy', 'Payment verified only (existing setting)', 'Sends a receipt even before booking approval.']] : []),
          ].map(([value, label, description]) => (
            <label key={value} className="automation-preset">
              <input type="radio" name="booking-email-preset" checked={selectedPreset === value} onChange={() => choosePreset(value)} />
              <span><strong>{label}</strong><small>{description}</small></span>
            </label>
          ))}
        </fieldset>
        {selectedPreset === 'custom' && <div className="automation-custom">
          <div className="automation-card-heading"><strong>Enable booking emails</strong><Toggle checked={draft.emailEnabled} onChange={checked => setDraft(current => current ? {...current, emailEnabled: checked} : current)} label="Enable booking emails" /></div>
          <div className="automation-table-wrap"><table className="automation-simple-table"><thead><tr><th>Event</th><th>Business</th><th>Customer</th></tr></thead><tbody>
            {RULES.map(rule => { const channel = draft.channels[rule.eventType] || {email: true, sms: false}; return <tr key={rule.eventType}><td>{rule.label}</td><td><Toggle checked={channel.businessEmail ?? channel.email} disabled={!draft.emailEnabled} onChange={checked => updateRule(rule.eventType, 'businessEmail', checked)} label={rule.label + ' business email'} /></td><td><Toggle checked={channel.customerEmail ?? channel.email} disabled={!draft.emailEnabled} onChange={checked => updateRule(rule.eventType, 'customerEmail', checked)} label={rule.label + ' customer email'} /></td></tr> })}
          </tbody></table></div>
        </div>}
        <div className="automation-simple-actions">
          <button className="automation-primary" disabled={!changed || saving} onClick={() => void save()}>{saving ? 'Saving…' : 'Save changes'}</button>
          {changed && <button className="automation-secondary" disabled={saving} onClick={() => {setDraft(cloneSettings(state.settings)); setCustomSelected(false)}}>Discard</button>}
        </div>
      </section>
      <details className="automation-card automation-disclosure">
        <summary>SMS settings</summary>
        <div className="automation-card-heading"><strong>Enable SMS automations</strong><Toggle checked={draft.smsEnabled} onChange={checked => setDraft(current => current ? {...current, smsEnabled: checked} : current)} label="Enable SMS automations" /></div>
        <p>{readiness.sms.configured ? `${readiness.sms.senderId || 'Approved sender'} · ${readiness.sms.creditBalance.toLocaleString()} credits` : 'Configure an approved SMS sender before enabling SMS.'} <Link to="/bulk-messaging">Manage SMS &amp; credits</Link></p>
        {RULES.filter(rule => rule.smsSupported).map(rule => <div key={rule.eventType} className="automation-card-heading"><span>{rule.label}</span><Toggle checked={draft.channels[rule.eventType]?.sms ?? false} disabled={!draft.smsEnabled || !readiness.sms.configured} onChange={checked => updateRule(rule.eventType, 'sms', checked)} label={rule.label + ' SMS'} /></div>)}
        <button className="automation-primary" disabled={!changed || saving} onClick={() => void save()}>Save changes</button>
      </details>
      <details className="automation-card automation-disclosure">
        <summary>Email preview &amp; history</summary>
        <p className="automation-muted">Preview a sample or review the latest 30 recorded email events. Test messages go only to your verified login email.</p>
        <div className="automation-simple-actions"><button className="automation-secondary" disabled={toolBusy} onClick={() => void runTool('preview')}>Preview email</button><button className="automation-secondary" disabled={toolBusy} onClick={() => void runTool('history')}>Load email history</button></div>
        {toolMessage && <p role="status">{toolMessage}</p>}
        {preview && <div><strong>{preview.subject}</strong><iframe title="Sample booking confirmation" sandbox="" srcDoc={preview.html} className="automation-preview" /><button className="automation-secondary" disabled={toolBusy || !preview.recipient} onClick={() => void runTool('test')}>{preview.recipient ? 'Send test to ' + preview.recipient : 'Verify login email to send a test'}</button></div>}
        {history && (history.length ? <div className="automation-table-wrap"><table className="automation-simple-table"><thead><tr><th>Time / message</th><th>Recipient</th><th>Status</th></tr></thead><tbody>{history.map(row => <tr key={row.id}><td>{row.subject || row.event}<small>{row.createdAt ? new Date(row.createdAt).toLocaleString() : ''}</small></td><td>{row.recipient === 'store' ? 'Business' : row.recipient}</td><td>{statusLabel(row.status)}<small>{row.reason}</small></td></tr>)}</tbody></table></div> : <p>No recorded email events yet.</p>)}
      </details>
    </main>
  )
}
