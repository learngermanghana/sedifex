// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'

const { load, save } = vi.hoisted(() => ({ load: vi.fn(), save: vi.fn() }))
vi.mock('firebase/functions', () => ({
  getFunctions: vi.fn(),
  httpsCallable: (_functions: unknown, name: string) => name === 'getAutomationCenterState' ? load : save,
}))
vi.mock('../firebase', () => ({ app: {} }))

import BusinessBookingEmailsToggle from './BusinessBookingEmailsToggle'

it('reads the existing preference and sends only the business-email switch when changed', async () => {
  load.mockResolvedValue({ data: { settings: { businessBookingEmailsEnabled: true } } })
  save.mockResolvedValue({ data: { ok: true, businessBookingEmailsEnabled: false } })
  render(<BusinessBookingEmailsToggle storeId="test-store" />)
  const checkbox = screen.getByRole('checkbox', { name: 'Send booking emails to my business' })
  expect(checkbox).toBeDisabled()
  await screen.findByText('Turn this off to stop Sedifex booking emails to your business. Customer emails stay the same. Saves automatically.')
  expect(checkbox).toBeChecked()
  expect(save).not.toHaveBeenCalled()
  fireEvent.click(checkbox)
  await screen.findByText('Booking email preference saved.')
  expect(save).toHaveBeenCalledWith({ storeId: 'test-store', businessBookingEmailsEnabled: false })
  expect(checkbox).not.toBeChecked()
})
