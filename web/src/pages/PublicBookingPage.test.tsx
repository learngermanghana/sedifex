// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import PublicBookingPage from './PublicBookingPage'

const bookingFetch = vi.fn()
const live = 'live_slots'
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
  it('offers the live default slots and opens paid-booking checkout for the selected time', async () => {
    await open(live)
    expect(screen.getByRole('heading', { name: 'Choose date and time' })).toBeTruthy()
    expect(screen.getByText(/Paying does not confirm the appointment/)).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Continue' }) as HTMLButtonElement).disabled).toBe(true)
    const date = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10)
    bookingFetch.mockResolvedValueOnce({ ok: true, json: async () => ({times:['09:00','19:30']}) })
    fireEvent.change(screen.getByLabelText('Preferred date'), { target: { value: date } })
    await screen.findByRole('option',{name:'19:30'})
    expect(bookingFetch.mock.calls[1][0]).toContain('sedifexBook=1')
    fireEvent.change(screen.getByLabelText('Preferred time'), { target: { value: '19:30' } })
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    fireEvent.change(screen.getByLabelText('Full name'), { target: { value: 'Example Guest' } })
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'guest@example.test' } })
    bookingFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true, reference: 'TEST-REF', requiresPaymentBeforeBooking: true, recoveryUrl: 'https://pay.sedifex.com/booking-payment/example' }) })
    fireEvent.click(screen.getByRole('button', { name: 'Book and continue to payment' }))
    expect(await screen.findByRole('link',{name:'Continue to payment'})).toBeTruthy()
    expect(screen.getByRole('heading',{name:'Payment required to submit booking'})).toBeTruthy()
    expect(screen.queryByRole('heading',{name:'Booking saved'})).toBeNull()
    expect(bookingFetch).toHaveBeenCalledTimes(3)
    const [url, options] = bookingFetch.mock.calls[2]
    expect(url).toContain('publicService=1')
    expect(JSON.parse(options.body)).toMatchObject({ serviceId: 'consult', bookingDate: date, bookingTime: '19:30' })
  })

  it('does not ask for a time on explicit no-appointment items', async () => {
    await open('none')
    expect(screen.getByText('No appointment required')).toBeTruthy()
    expect(screen.queryByLabelText('Preferred date')).toBeNull()
  })
})
