import { useEffect, useState } from 'react'
import { getFunctions, httpsCallable } from 'firebase/functions'
import { app } from '../firebase'

type AutomationEmailState = { settings?: { businessBookingEmailsEnabled?: boolean } }

export default function BusinessBookingEmailsToggle({ storeId }: { storeId: string }) {
  const [enabled, setEnabled] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  useEffect(() => {
    let active = true
    httpsCallable<{ storeId: string }, AutomationEmailState>(getFunctions(app), 'getAutomationCenterState')({ storeId }).then(({ data }) => {
      if (active) setEnabled(typeof data.settings?.businessBookingEmailsEnabled === 'boolean' ? data.settings.businessBookingEmailsEnabled : null)
    }).catch(() => { if (active) setMessage('Could not load the email preference. Refresh to try again.') })
    return () => { active = false }
  }, [storeId])

  const update = async (checked: boolean) => {
    if (enabled === null || busy) return
    setBusy(true)
    setMessage('')
    try {
      const save = httpsCallable<{ storeId: string; businessBookingEmailsEnabled: boolean }, { ok?: boolean; businessBookingEmailsEnabled?: boolean }>(getFunctions(app), 'saveAutomationCenterSettings')
      const { data } = await save({ storeId, businessBookingEmailsEnabled: checked })
      if (data.ok !== true || data.businessBookingEmailsEnabled !== checked) throw new Error('Booking email setting not saved')
      setEnabled(checked)
      setMessage('Booking email preference saved.')
    } catch {
      setMessage('Could not save the email preference. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <label className="booking-settings-toggle">
        <input type="checkbox" checked={enabled === true} disabled={enabled === null || busy} onChange={event => void update(event.target.checked)} /> Send booking emails to my business
      </label>
      <p>Turn this off to stop Sedifex booking emails to your business. Customer emails stay the same. Saves automatically.</p>
      {message && <p role="status">{message}</p>}
    </>
  )
}
