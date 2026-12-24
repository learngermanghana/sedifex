import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { User } from 'firebase/auth'
import { pendingSidebarStore, useOnboardingRedirect } from './useOnboardingRedirect'

const state = vi.hoisted(() => ({
  navigate: vi.fn(), path: '/dashboard',
  listen: vi.fn(), unsubscribe: vi.fn(),
}))
vi.mock('react-router-dom', async importOriginal => ({
  ...await importOriginal<typeof import('react-router-dom')>(),
  useNavigate: () => state.navigate,
  useLocation: () => ({ pathname: state.path }),
}))
vi.mock('../firebase', () => ({ db: {} }))
vi.mock('firebase/firestore', () => ({
  doc: (_db: unknown, ...parts: string[]) => parts.join('/'),
  onSnapshot: (...args: unknown[]) => state.listen(...args),
}))

const uid = 'owner-1'
const owner = { uid } as User
const eligible = { uid, storeId: uid, role: 'owner', onboardingFlow: 'sidebar-pages', onboardingStatus: 'pending' }

beforeEach(() => {
  vi.clearAllMocks()
  state.path = '/dashboard'
  window.localStorage.clear()
  state.listen.mockImplementation(() => state.unsubscribe)
})

describe('signup entry routing', () => {
  it('redirects an explicitly pending primary owner to the page picker after bootstrap', async () => {
    const { result } = renderHook(() => useOnboardingRedirect(owner, true))
    expect(result.current).toBe('checking')
    act(() => state.listen.mock.calls[0][1]({ data: () => eligible }))
    await waitFor(() => expect(state.navigate).toHaveBeenCalledWith('/onboarding', { replace: true }))
  })

  it.each([
    ['missing', undefined],
    ['legacy', { ...eligible, onboardingFlow: undefined }],
    ['completed', { ...eligible, onboardingStatus: 'completed' }],
    ['staff', { ...eligible, role: 'staff' }],
    ['linked', { ...eligible, storeId: 'linked-store' }],
    ['other user', { ...eligible, uid: 'someone-else' }],
  ])('does not re-onboard a %s record', (_reason, data) => {
    expect(pendingSidebarStore(uid, data)).toBeNull()
    const { result } = renderHook(() => useOnboardingRedirect(owner, true))
    act(() => state.listen.mock.calls[0][1]({ data: () => data }))
    expect(result.current).toBe('idle')
    expect(state.navigate).not.toHaveBeenCalled()
  })

  it('leaves explicit deep links and pending bootstrap alone', () => {
    state.path = '/account'
    const { result, rerender } = renderHook(({ enabled }) => useOnboardingRedirect(owner, enabled), {
      initialProps: { enabled: true },
    })
    expect(state.listen).not.toHaveBeenCalled()
    expect(result.current).toBe('idle')
    state.path = '/'
    rerender({ enabled: false })
    expect(state.listen).not.toHaveBeenCalled()
  })
  it('keeps a linked active store out of primary-store setup', () => {
    window.localStorage.setItem('activeStoreId:' + uid, 'linked-store')
    renderHook(() => useOnboardingRedirect(owner, true))
    expect(state.listen).not.toHaveBeenCalled()
    expect(state.navigate).not.toHaveBeenCalled()
  })

})
