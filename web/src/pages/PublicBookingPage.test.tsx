// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import PublicBookingPage from './PublicBookingPage'

const bookingFetch = vi.fn()
const preferred = 'preferred_request'
function catalog(mode: string) {
  return { storeId: 'test-store', name: 'Test store', logoUrl: null, offers: [], directServices: [{
    id: 'consult', name: 'Consultation', price: 100, currency: 'GHS', description: '', direct: true,
    requiresAppointment: mode !== 'none', appointmentMode: mode, appointmentWindowDays: 30,
  }] }
}

async function open(mode: string) {
  bookingFetch.mockResolvedValueOnce({ ok: true, json: async () => catalog(mode) })
  vi.stubGlobal('fetch', bookingFetch)
  render(<MemoryRouter initialEntries={['/book/test-store']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <Routes><Route path="/book/:slug" element={<PublicBookingPage />} /></Routes>
  </MemoryRouter>)
  fireEvent.click(await screen.findByRole('button', { name: /Consultation/ }))
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); bookingFetch.mockReset() })

describe('public appointment defaults', () => {
  it('requests an unreserved preferred time without polling or opening Paystack', async () => {
    await open(preferred)
    expect(screen.getByRole('heading', { name: 'Request a time' })).toBeTruthy()
    expect(screen.getByText(/not reserved until the business confirms/)).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Continue' }) as HTMLButtonElement).disabled).toBe(true)
    const date = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10)
    fireEvent.change(screen.getByLabelText('Preferred date'), { target: { value: date } })
    fireEvent.change(screen.getByLabelText('Preferred time'), { target: { value: '18:15' } })
    expect(bookingFetch).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    fireEvent.change(screen.getByLabelText('Full name'), { target: { value: 'Example Guest' } })
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'guest@example.test' } })
    bookingFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true, reference: 'TEST-REF', message: 'Your preferred time was sent for review.' }) })
    fireEvent.click(screen.getByRole('button', { name: 'Request this time' }))
    expect(await screen.findByText('Your preferred time was sent for review.')).toBeTruthy()
    expect(bookingFetch).toHaveBeenCalledTimes(2)
    const [url, options] = bookingFetch.mock.calls[1]
    expect(url).toContain('publicService=1')
    expect(JSON.parse(options.body)).toMatchObject({ serviceId: 'consult', bookingDate: date, bookingTime: '18:15' })
    expect(screen.queryByRole('link', { name: 'Continue to payment' })).toBeNull()
  })

  it('does not ask for a time on explicit no-appointment items', async () => {
    await open('none')
    expect(screen.getByText('No appointment required')).toBeTruthy()
    expect(screen.queryByLabelText('Preferred date')).toBeNull()
  })
})
