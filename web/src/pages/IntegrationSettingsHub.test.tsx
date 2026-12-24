// @vitest-environment jsdom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import IntegrationBookingsSettings from './IntegrationBookingsSettings'
import IntegrationWebsiteSettings from './IntegrationWebsiteSettings'

vi.mock('firebase/firestore', () => ({
  doc: vi.fn(),
  getDoc: async () => ({ data: () => ({}) }),
  serverTimestamp: vi.fn(),
  setDoc: vi.fn(),
}))
vi.mock('firebase/functions', () => ({ httpsCallable: () => async () => ({ data: { keys: [] } }) }))
vi.mock('../firebase', () => ({ db: {}, functions: {} }))
vi.mock('../hooks/useActiveStore', () => ({
  useActiveStore: () => ({ storeId: 'example-store', isLoading: false, error: null }),
}))
vi.mock('../hooks/useAuthUser', () => ({ useAuthUser: () => ({ uid: 'example-owner' }) }))
vi.mock('../components/ToastProvider', () => {
  const publish = vi.fn()
  return { useToast: () => ({ publish }) }
})
vi.mock('../components/BookingIntegrationHealth', () => ({ default: () => <p>Booking sync health</p> }))

afterEach(cleanup)

function mount(path = '/settings/integrations/website') {
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/settings/integrations/website" element={<IntegrationWebsiteSettings />} />
        <Route path="/settings/integrations/bookings" element={<IntegrationBookingsSettings />} />
        <Route path="/social-links" element={<h1>Social link editor</h1>} />
      </Routes>
    </MemoryRouter>,
  )
}

describe('Website integration settings', () => {
  it('makes social links discoverable alongside media without exposing advanced settings by default', () => {
    mount()
    expect(screen.getByRole('heading', { name: 'Website content' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Media Manager' }).getAttribute('href')).toBe('/settings/integrations/media')
    expect(screen.getByText('Advanced').closest('details')?.open).toBe(false)
    fireEvent.click(screen.getByRole('link', { name: 'Social links' }))
    expect(screen.getByRole('heading', { name: 'Social link editor' })).toBeTruthy()
  })

  it('retains direct routes and opens the same booking sync settings from Website integration', () => {
    mount('/settings/integrations/bookings')
    expect(screen.getByRole('heading', { name: 'Booking sheet sync' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /all website settings/i }))
    expect(screen.getByRole('link', { name: 'Bulk email setup' }).getAttribute('href')).toBe('/settings/integrations/email')
    fireEvent.click(screen.getByRole('button', { name: 'Google Sheets booking sync' }))
    expect(screen.getByRole('heading', { name: 'Booking sheet sync' })).toBeTruthy()
  })
})
