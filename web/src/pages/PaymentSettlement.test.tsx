// @vitest-environment jsdom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  owner: true,
  storeId: 'test-store',
  write: vi.fn(),
  readiness: vi.fn(),
  read: vi.fn(),
  banks: vi.fn(),
  publish: vi.fn(),
}))
vi.mock('../components/PaymentNavigation', () => ({ default: () => null }))
vi.mock('../firebase', () => ({ functions: {} }))
vi.mock('../hooks/useActiveStore', () => ({ useActiveStore: () => ({ storeId: state.storeId }) }))
vi.mock('../hooks/useMemberships', () => ({
  useMemberships: () => ({ memberships: [{ storeId: state.storeId, role: state.owner ? 'owner' : 'staff' }] }),
}))
vi.mock('../components/ToastProvider', () => ({ useToast: () => ({ publish: state.publish }) }))
vi.mock('firebase/functions', () => ({
  httpsCallable: (_: unknown, name: string) => name === 'createPaystackMerchantSubaccount'
    ? state.write
    : name === 'fetchPaystackMerchantSubaccount' ? state.read
      : name === 'fetchFoundationDonationReadiness' ? state.readiness : state.banks,
}))
import PaymentSettlement from './PaymentSettlement'

beforeEach(() => {
  vi.clearAllMocks()
  state.owner = true
  state.storeId = 'test-store'
  state.read.mockResolvedValue({ data: { configured: false } })
  state.banks.mockResolvedValue({ data: { banks: [] } })
  state.write.mockResolvedValue({ data: { action: 'created' } })
})
afterEach(cleanup)

async function fillReview() {
  const user = userEvent.setup()
  await user.type(screen.getByLabelText('Business name'), 'Example Foundation')
  await user.type(screen.getByLabelText('Paystack routing code'), '123')
  await user.type(screen.getByLabelText('Payment number / account number'), '0123456789')
  await user.click(screen.getByRole('button', { name: 'Review payout details' }))
  return user
}

it('previews only a masked number and waits for confirmation before calling Paystack setup', async () => {
  render(<PaymentSettlement />)
  const user = await fillReview()
  const review = screen.getByRole('region', { name: 'Review payout details' })
  expect(review.textContent).toContain('•••• 6789')
  expect(review.textContent).not.toContain('0123456789')
  expect(screen.queryByDisplayValue('0123456789')).toBeNull()
  expect(state.write).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: 'Confirm payout setup' }))
  expect(state.write).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    storeId: 'test-store', businessName: 'Example Foundation', bankCode: '123', accountNumber: '0123456789',
  }))
})

it('does not allow the reviewed setup to be confirmed after switching workspaces', async () => {
  const { rerender } = render(<PaymentSettlement />)
  await fillReview()
  state.storeId = 'another-store'
  rerender(<PaymentSettlement />)
  expect(screen.queryByRole('button', { name: 'Confirm payout setup' })).toBeNull()
  expect(screen.queryByDisplayValue('0123456789')).toBeNull()
  expect(state.write).not.toHaveBeenCalled()
})

it('never loads or edits payout details as staff', () => {
  state.owner = false
  render(<PaymentSettlement />)
  expect(screen.getByRole('alert').textContent).toMatch(/only the workspace owner/i)
  expect(screen.queryByRole('button', { name: 'Review payout details' })).toBeNull()
  expect(state.read).not.toHaveBeenCalled()
  expect(state.write).not.toHaveBeenCalled()
})

it('shows a verified site and split only after the owner requests a read-only check', async () => {
  const user = userEvent.setup()
  state.readiness.mockResolvedValueOnce({ data: { ready: true, siteOrigin: 'https://example.org', commissionPercent: 0 } })
  render(<PaymentSettlement />)
  expect(state.readiness).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: 'Check donation setup' }))
  expect(await screen.findByText('Website and payout account verified.')).toBeTruthy()
  expect(screen.getByRole('status').textContent).toContain('100% to the payout account')
  expect(state.readiness).toHaveBeenCalledExactlyOnceWith({ storeId: 'test-store' })
  expect(state.write).not.toHaveBeenCalled()
})

it('shows next steps on missing routing and clears them when the workspace changes', async () => {
  const user = userEvent.setup()
  state.readiness.mockResolvedValueOnce({ data: { ready: false, reason: 'payout-not-linked' } })
  const { rerender } = render(<PaymentSettlement />)
  await user.click(screen.getByRole('button', { name: 'Check donation setup' }))
  expect(await screen.findByText(/rather than creating a duplicate/)).toBeTruthy()
  state.storeId = 'other-store'
  rerender(<PaymentSettlement />)
  expect(screen.queryByText(/rather than creating a duplicate/)).toBeNull()
})

it('never shows the readiness control or calls it for staff', () => {
  state.owner = false
  render(<PaymentSettlement />)
  expect(screen.queryByRole('button', { name: 'Check donation setup' })).toBeNull()
  expect(state.readiness).not.toHaveBeenCalled()
})

it('holds donation setup as unverified when Paystack is unavailable or returns an invalid result', async () => {
  const user = userEvent.setup()
  state.readiness.mockRejectedValueOnce(new Error('Unavailable'))
    .mockResolvedValueOnce({ data: { ready: true, siteOrigin: 'http://example.org', commissionPercent: -15 } })
  render(<PaymentSettlement />)
  await user.click(screen.getByRole('button', { name: 'Check donation setup' }))
  expect(await screen.findByText(/Paystack verification is unavailable/)).toBeTruthy()
  await user.click(screen.getByRole('button', { name: 'Check donation setup' }))
  expect(await screen.findByText(/Try checking again or contact Sedifex support/)).toBeTruthy()
  expect(screen.queryByText('Website and payout account verified.')).toBeNull()
})
