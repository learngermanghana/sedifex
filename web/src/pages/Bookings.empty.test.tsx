// @vitest-environment jsdom
import React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

const { getDocs, getDoc, setDoc, memberships } = vi.hoisted(() => ({
  getDocs: vi.fn(),
  getDoc: vi.fn(),
  setDoc: vi.fn(),
  memberships: vi.fn(),
}))
vi.mock('firebase/firestore', () => ({
  collection: (_db: unknown, ...path: string[]) => path.join('/'),
  query: (path: string) => path,
  limit: vi.fn(), orderBy: vi.fn(), where: vi.fn(), startAfter: vi.fn(),
  getDocs, getDoc, setDoc, doc: vi.fn(), runTransaction: vi.fn(),
}))
vi.mock('../firebase', () => ({ db: {} }))
vi.mock('../hooks/useActiveStore', () => ({ useActiveStore: () => ({ storeId: 'test/store' }) }))
vi.mock('../hooks/useMemberships', () => ({ useMemberships: () => ({ memberships: memberships() }) }))
vi.mock('../hooks/useStorePreferenceSync', () => ({ useStorePreferenceSync: vi.fn() }))

import Bookings from './Bookings'

const bookingUrl = 'https://book.sedifex.com/book/~test%2Fstore'
function page(docs: unknown[] = []) {
  return { docs, size: docs.length, forEach: (callback: (doc: unknown) => void) => docs.forEach(callback) }
}
function showBookings() {
  render(<MemoryRouter initialEntries={['/bookings']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><Bookings /></MemoryRouter>)
}

beforeEach(() => {
  getDoc.mockReset().mockResolvedValue({ data: () => ({}) })
  getDocs.mockReset().mockResolvedValue(page())
  setDoc.mockReset()
  memberships.mockReset().mockReturnValue([])
})

describe('Bookings first-booking setup', () => {
  it('offers ordered actions after loading and reaches the real settings and share panels', async () => {
    showBookings()
    expect(screen.getByText('Loading bookings…')).toBeVisible()
    expect(screen.queryByRole('list', { name: 'Get your first online booking' })).not.toBeInTheDocument()
    await screen.findByRole('heading', { name: 'No bookings yet' })
    const actions = screen.getByRole('list', { name: 'Get your first online booking' })
    expect(within(actions).getAllByRole('listitem').map(item => item.textContent)).toEqual([
      'Set availability', 'Preview booking page', 'Share link',
    ])
    expect(within(actions).getByRole('link', { name: /Preview booking page/ })).toHaveAttribute('href', bookingUrl)
    expect(within(actions).getByRole('link', { name: /Preview booking page/ })).toHaveAttribute('target', '_blank')

    fireEvent.click(within(actions).getByRole('button', { name: 'Set availability' }))
    expect(await screen.findByRole('button', { name: 'Save availability' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Settings' })).toHaveFocus()
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Booking sections' })).getByRole('button', { name: 'Bookings' }))
    fireEvent.click(within(screen.getByRole('list', { name: 'Get your first online booking' })).getByRole('button', { name: 'Share link' }))
    expect(screen.getByRole('heading', { name: 'Your booking link' })).toBeVisible()
    expect(screen.getByRole('textbox', { name: 'Your booking link' })).toHaveValue(bookingUrl)
    expect(setDoc).not.toHaveBeenCalled()
  })

  it('takes owners from the booking shortcut to the Settings email section', async () => {
    memberships.mockReturnValue([{ storeId: 'test/store', role: 'owner' }])
    showBookings()
    await screen.findByRole('heading', { name: 'No bookings yet' })
    expect(screen.getByRole('link', { name: 'Notification settings' }))
      .toHaveAttribute('href', '/account?section=booking-settings')
    expect(setDoc).not.toHaveBeenCalled()
  })

  it('keeps the notification shortcut hidden for staff', async () => {
    memberships.mockReturnValue([{ storeId: 'test/store', role: 'staff' }])
    showBookings()
    await screen.findByRole('heading', { name: 'No bookings yet' })
    expect(screen.queryByRole('link', { name: 'Notification settings' })).not.toBeInTheDocument()
  })

  it('hides an online checkout attempt even if its status is paid, then shows a verified payment', async () => {
    const rows = [
      { id: 'held', data: () => ({ requireVerifiedOnlinePayment: true, bookingStatus: 'pending_approval', paymentStatus: 'paid', serviceName: 'Hidden checkout' }) },
      { id: 'verified', data: () => ({ requireVerifiedOnlinePayment: true, verifiedOnlinePaymentAt: new Date(), bookingStatus: 'pending_approval', paymentStatus: 'paid', serviceName: 'Verified checkout' }) },
    ]
    getDocs.mockImplementation(async (path: string) => path === 'stores/test/store/integrationBookings' ? page(rows) : page())
    showBookings()
    await screen.findByRole('tab', { name: 'All (1)' })
    expect(screen.queryByText('Hidden checkout')).not.toBeInTheDocument()
    expect(screen.getAllByText('Verified checkout').length).toBeGreaterThan(0)
    expect(screen.getByText('Paid · awaiting confirmation')).toBeInTheDocument()
  })

  it('keeps the filters-only empty state instead of showing setup', async () => {
    showBookings()
    await screen.findByRole('heading', { name: 'No bookings yet' })
    fireEvent.change(screen.getByRole('textbox', { name: 'Search bookings' }), { target: { value: 'not found' } })
    expect(screen.getByRole('heading', { name: 'No matching bookings' })).toBeVisible()
    expect(screen.queryByRole('list', { name: 'Get your first online booking' })).not.toBeInTheDocument()
  })

  it('does not suggest initial setup on an empty tab if bookings already exist', async () => {
    getDocs.mockImplementation(async (path: string) => path === 'stores/test/store/integrationBookings'
      ? page([{ id: 'one', data: () => ({ bookingStatus: 'pending', paymentStatus: 'unpaid', serviceName: 'Sample lesson' }) }])
      : page())
    showBookings()
    await screen.findByRole('tab', { name: 'All (1)' })
    fireEvent.click(screen.getByRole('tab', { name: 'Confirmed (0)' }))
    expect(screen.getByRole('heading', { name: 'No confirmed bookings yet' })).toBeVisible()
    expect(screen.queryByRole('list', { name: 'Get your first online booking' })).not.toBeInTheDocument()
  })
})
