// @vitest-environment jsdom
import React from 'react'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'

const { addDoc, fixtures } = vi.hoisted(() => ({
  addDoc: vi.fn(),
  fixtures: {
    donor_profiles: [{ id: 'ada', name: 'Ada Donor' }, { id: 'lin', name: 'Lin Donor' }, { id: 'empty', name: 'New Donor' }],
    fund_transactions: [
      { id: 'one', donorId: 'ada', amount: 25, currency: 'USD', status: 'captured', date: '2026-12-20', reference: 'TEST-ONE' },
      { id: 'two', donorId: 'lin', amount: 100, status: 'pending_confirmation', date: '2026-12-21', reference: 'TEST-TWO' },
    ],
    donor_pledges: [{ id: 'pledge' }],
  } as Record<string, Array<{ id: string; [key: string]: unknown }>>,
}))

vi.mock('firebase/firestore', () => ({
  addDoc,
  collection: (_db: unknown, path: string) => path,
  query: (path: string) => path,
  onSnapshot: (path: string, receive: (snapshot: { docs: unknown[] }) => void) => {
    receive({ docs: (fixtures[path] ?? []).map(({ id, ...record }) => ({ id, data: () => record })) })
    return vi.fn()
  },
  orderBy: vi.fn(),
  serverTimestamp: () => 'test-timestamp',
  where: vi.fn(),
}))
vi.mock('../firebase', () => ({ db: {} }))
vi.mock('../hooks/useActiveStore', () => ({ useActiveStore: () => ({ storeId: 'test-store' }) }))
vi.mock('../hooks/useAuthUser', () => ({ useAuthUser: () => ({ uid: 'test-user' }) }))

import DonorManagement from './Expenses'

it('keeps giving history visible first, with readable records, filters and collapsible secondary tools', async () => {
  const user = userEvent.setup()
  render(<DonorManagement />)
  const [title, history] = screen.getAllByRole('heading')
  expect(title.textContent).toBe('Donor Management')
  expect(history.textContent).toBe('Giving history')
  const records = screen.getByRole('list', { name: 'Giving records' })
  const first = within(records).getAllByRole('listitem')[0]
  expect(first.textContent).toContain('Ada Donor')
  expect(first.textContent).toContain('USD 25.00')
  expect(first.textContent).toContain('TEST-ONE')

  const filter = screen.getByLabelText('Filter by donor')
  await user.selectOptions(filter, 'lin')
  expect(within(records).getAllByRole('listitem')).toHaveLength(1)
  expect(records.textContent).toContain('pending confirmation')
  await user.selectOptions(filter, 'empty')
  expect(screen.getByText('No giving records for this donor.')).toBeTruthy()

  const tools = screen.getByText('More donor tools').closest('details')!
  expect(tools.open).toBe(false)
  await user.click(screen.getByText('More donor tools'))
  expect(tools.open).toBe(true)
  expect(within(tools).getByText('1 saved')).toBeTruthy()
})

it('keeps the existing store-scoped create flow inside Add donor', async () => {
  const user = userEvent.setup()
  addDoc.mockResolvedValueOnce({})
  render(<DonorManagement />)
  const add = screen.getByText('Add donor').closest('details')!
  expect(add.open).toBe(false)
  await user.click(screen.getByText('Add donor'))
  await user.type(screen.getByLabelText('Donor name'), 'Test Person')
  await user.type(screen.getByLabelText('Email (optional)'), 'Test@Example.com')
  await user.click(within(add).getByRole('button', { name: 'Save donor' }))
  expect(addDoc).toHaveBeenCalledWith('donor_profiles', expect.objectContaining({
    storeId: 'test-store',
    name: 'Test Person',
    email: 'test@example.com',
    createdBy: 'test-user',
  }))
  expect(screen.getByRole('status').textContent).toBe('Donor saved.')
})
