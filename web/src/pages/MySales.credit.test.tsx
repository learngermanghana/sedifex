import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { expect, it, vi } from 'vitest'
import MySales from './MySales'

vi.mock('../firebase', () => ({ functions: {} }))
vi.mock('../hooks/useActiveStore', () => ({ useActiveStore: () => ({ storeId: 'store' }) }))
vi.mock('../components/StaffQuickPayButton', () => ({ default: () => null }))
vi.mock('firebase/functions', () => ({
  httpsCallable: () => async () => ({ data: { team: [], rows: [
    { reference:'a', source:'pos', amount:100, paid:false, collected:40, outstanding:60, currency:'GHS', status:'Partial' },
    { reference:'b', source:'quick_pay', amount:10, paid:true, collected:10, currency:'GHS', status:'Paid' },
  ] } }),
}))

it('shows paid and due separately and sums only receipts', async () => {
  render(<MemoryRouter><MySales /></MemoryRouter>)
  expect(await screen.findByText(/Collected in these results/)).toHaveTextContent(/50\.00/)
  expect(screen.getByText(/Outstanding GHS 60\.00/)).toHaveTextContent(/Collected GHS 40\.00/)
})
