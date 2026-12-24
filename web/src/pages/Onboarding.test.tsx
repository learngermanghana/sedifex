import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import Onboarding from './Onboarding'

const state = vi.hoisted(() => ({
  save: vi.fn(), complete: vi.fn(),
  eligibility: 'owner-1' as string | null,
  activeStore: 'owner-1' as string | null,
  checking: false,
  preferences: { navigation: {
    industry: 'shop', labelPolicy: 'shared', enabledModules: ['dashboard', 'products', 'automations', 'media-library'],
    dashboardModules: ['summary'], primaryMetrics: [], customLabels: {}, customNavItems: [],
  } },
}))
vi.mock('../hooks/useAuthUser', () => ({ useAuthUser: () => ({ uid: 'owner-1' }) }))
vi.mock('../hooks/useActiveStore', () => ({
  useActiveStore: () => ({ storeId: state.activeStore, isLoading: false, error: null }),
}))
vi.mock('../hooks/useOnboardingRedirect', () => ({
  useSidebarOnboarding: () => ({ storeId: state.eligibility, loading: state.checking }),
}))
vi.mock('../hooks/useStorePreferences', () => ({
  useStorePreferences: () => ({ preferences: state.preferences, loading: false, updatePreferences: state.save }),
}))
vi.mock('../utils/onboarding', () => ({ setOnboardingStatus: state.complete }))

function openPlayground() {
  render(<MemoryRouter initialEntries={['/onboarding']}>
    <Routes>
      <Route path="/onboarding" element={<Onboarding />} />
      <Route path="/dashboard" element={<h1>Dashboard destination</h1>} />
    </Routes>
  </MemoryRouter>)
}

beforeEach(() => {
  state.save.mockReset().mockResolvedValue(undefined)
  state.complete.mockReset().mockResolvedValue(undefined)
  state.eligibility = 'owner-1'
  state.activeStore = 'owner-1'
  state.checking = false
})

describe('onboarding entry', () => {
  it('opens directly to optional page selection, updates the preview, and then goes home', async () => {
    openPlayground()
    expect(screen.getByRole('heading', { name: 'Choose the pages you need' })).toBeTruthy()
    expect(screen.queryByLabelText('Business name')).toBeNull()
    expect(screen.queryByRole('checkbox', { name: 'Automations' })).toBeNull()
    expect(screen.queryByRole('checkbox', { name: 'Media Manager' })).toBeNull()
    const alwaysOn = within(screen.getByRole('region', { name: 'Always on' }))
    expect(alwaysOn.getAllByRole('listitem').map(item => item.textContent)).toEqual(['Dashboard', 'Payments', 'Design Studio', 'Settings'])
    expect(alwaysOn.queryByRole('checkbox')).toBeNull()
    const menu = within(screen.getByRole('complementary', { name: 'Preview your menu' }))
    expect(menu.getByText('Dashboard', { exact: true })).toBeTruthy()
    expect(menu.getByText('Settings', { exact: true })).toBeTruthy()
    expect(menu.queryByText('Bookings', { exact: true })).toBeNull()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Bookings' }))
    expect(menu.getByText('Bookings', { exact: true })).toBeTruthy()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Items' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save and go to dashboard' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Dashboard destination' })).toBeTruthy())
    expect(state.save).toHaveBeenCalledWith({ navigation: expect.objectContaining({
      enabledModules: ['dashboard', 'account', 'bookings'], dashboardModules: ['summary'],
    }) })
    expect(state.complete).toHaveBeenCalledWith('owner-1', 'completed', { requireRemote: true })
    expect(state.save.mock.invocationCallOrder[0]).toBeLessThan(state.complete.mock.invocationCallOrder[0])
  })

  it('waits for durable saves and keeps the selection on failures', async () => {
    let fail!: (error: Error) => void
    state.save.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject }))
    openPlayground()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Bookings' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save and go to dashboard' }))
    expect(screen.queryByRole('heading', { name: 'Dashboard destination' })).toBeNull()
    expect(state.complete).not.toHaveBeenCalled()
    await act(async () => fail(new Error('network unavailable')))
    expect(screen.getByRole('alert').textContent).toContain('Please try again')
    expect((screen.getByRole('checkbox', { name: 'Bookings' }) as HTMLInputElement).checked).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Save and go to dashboard' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Dashboard destination' })).toBeTruthy())
  })

  it.each([[null, 'owner-1'], ['owner-1', 'linked-store']])(
    'cannot enter the picker with eligibility %s and active store %s',
    (eligibility, activeStore) => {
      state.eligibility = eligibility
      state.activeStore = activeStore
      openPlayground()
      expect(screen.getByRole('heading', { name: 'Dashboard destination' })).toBeTruthy()
      expect(state.save).not.toHaveBeenCalled()
      expect(state.complete).not.toHaveBeenCalled()
    },
  )
})
