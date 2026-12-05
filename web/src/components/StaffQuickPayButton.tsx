import { useState } from 'react'
import { httpsCallable } from 'firebase/functions'
import { functions } from '../firebase'

export default function StaffQuickPayButton({ storeId }: { storeId: string | null }) {
  const [opening, setOpening] = useState(false)
  const [error, setError] = useState('')

  async function open() {
    if (!storeId || opening) return
    setOpening(true)
    setError('')
    try {
      const start = httpsCallable<{ storeId: string }, { url: string }>(functions, 'startStaffQuickPay')
      const { data } = await start({ storeId })
      window.location.assign(data.url)
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not open Staff Quick Pay.')
      setOpening(false)
    }
  }

  return (
    <>
      <button className="btn btn-secondary" type="button" disabled={!storeId || opening} onClick={() => void open()}>
        {opening ? 'Opening Quick Pay…' : 'Open Staff Quick Pay'}
      </button>
      {error && <span role="alert">{error}</span>}
    </>
  )
}
