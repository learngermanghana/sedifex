import React from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import AccountOverview from '../AccountOverview'

const mockPublish = vi.fn()

vi.mock('../../components/ToastProvider', () => ({
  useToast: () => ({ publish: mockPublish }),
}))

const mockUseActiveStore = vi.fn()
vi.mock('../../hooks/useActiveStore', () => ({
  useActiveStore: () => mockUseActiveStore(),
}))

const mockUseMemberships = vi.fn()
vi.mock('../../hooks/useMemberships', () => ({
  useMemberships: () => mockUseMemberships(),
}))

const mockUpdatePreferences = vi.fn()
vi.mock('../../hooks/useStorePreferences', () => ({
  useStorePreferences: () => ({
    preferences: {
      navigation: {
        industry: 'shop',
        enabledModules: ['account'],
      },
    },
    updatePreferences: mockUpdatePreferences,
  }),
}))

vi.mock('react-router-dom', () => ({
  useLocation: () => ({ pathname: '/account' }),
  useSearchParams: () => React.useState(() => new URLSearchParams()),
  Link: ({ children, ...props }: React.PropsWithChildren<React.AnchorHTMLAttributes<HTMLAnchorElement>>) => (
    <a {...props}>{children}</a>
  ),
}))

const mockUseAuthUser = vi.fn()
vi.mock('../../hooks/useAuthUser', () => ({
  useAuthUser: () => mockUseAuthUser(),
}))


const collectionMock = vi.fn((_db: unknown, path: string) => ({ type: 'collection', path }))
const docMock = vi.fn((_db: unknown, path: string, id?: string) => ({
  type: 'doc',
  path: id ? `${path}/${id}` : path,
}))
const getDocMock = vi.fn()
const getDocsMock = vi.fn()
const queryMock = vi.fn((ref: unknown, ...clauses: unknown[]) => ({ ref, clauses }))
const whereMock = vi.fn((field: string, op: string, value: unknown) => ({ field, op, value }))
const setDocMock = vi.fn()
const deleteDocMock = vi.fn()
let serverTimestampMock: ReturnType<typeof vi.fn>

vi.mock('firebase/firestore', () => ({
  Timestamp: class {
    static now() {
      return { toDate: () => new Date('2024-01-01T00:00:00Z') }
    }
  },
  get serverTimestampMock() {
    return serverTimestampMock
  },
  set serverTimestampMock(value) {
    serverTimestampMock = value
  },
  collection: (...args: Parameters<typeof collectionMock>) => collectionMock(...args),
  doc: (...args: Parameters<typeof docMock>) => docMock(...args),
  getDoc: (...args: Parameters<typeof getDocMock>) => getDocMock(...args),
  getDocs: (...args: Parameters<typeof getDocsMock>) => getDocsMock(...args),
  query: (...args: Parameters<typeof queryMock>) => queryMock(...args),
  where: (...args: Parameters<typeof whereMock>) => whereMock(...args),
  setDoc: (...args: Parameters<typeof setDocMock>) => setDocMock(...args),
  deleteDoc: (...args: Parameters<typeof deleteDocMock>) => deleteDocMock(...args),
  serverTimestamp: () => {
    serverTimestampMock ||= vi.fn(() => 'server-timestamp')
    return serverTimestampMock()
  },
}))

const deleteWorkspaceDataMock = vi.fn()
vi.mock('../../controllers/dataDeletion', () => ({
  deleteWorkspaceData: (...args: Parameters<typeof deleteWorkspaceDataMock>) =>
    deleteWorkspaceDataMock(...args),
}))

const deleteUserMock = vi.fn()
const verifyBeforeUpdateEmailMock = vi.fn()
vi.mock('firebase/auth', () => ({
  deleteUser: (...args: Parameters<typeof deleteUserMock>) => deleteUserMock(...args),
  verifyBeforeUpdateEmail: (...args: Parameters<typeof verifyBeforeUpdateEmailMock>) =>
    verifyBeforeUpdateEmailMock(...args),
}))

const httpsCallableMock = vi.fn()
vi.mock('firebase/functions', () => ({
  httpsCallable: (...args: Parameters<typeof httpsCallableMock>) => httpsCallableMock(...args),
}))

vi.mock('../../lib/paystackClient', () => ({
  startPaystackCheckout: vi.fn(),
  checkSignupUnlockStatus: vi.fn(),
}))

vi.mock('../../firebase', () => ({
  app: {},
  auth: {},
  functions: {},
  storage: {},
  db: {},
}))

const originalConsoleError = console.error
let consoleErrorSpy: ReturnType<typeof vi.spyOn> | null = null

beforeAll(() => {
  consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    const [first] = args
    if (typeof first === 'string' && first.includes('act(...)')) {
      return
    }

    originalConsoleError(...(args as Parameters<typeof console.error>))
  })
})

afterAll(() => {
  consoleErrorSpy?.mockRestore()
})

describe('AccountOverview', () => {
  async function openOperationsTab() {
    await userEvent.click(
      await screen.findByRole('button', { name: /^billing$/i }),
    )
  }

  beforeEach(() => {
    mockPublish.mockReset()
    mockUseActiveStore.mockReset()
    mockUseMemberships.mockReset()
    mockUseAuthUser.mockReset()
    collectionMock.mockClear()
    docMock.mockClear()
    getDocMock.mockReset()
    getDocsMock.mockReset()
    queryMock.mockClear()
    whereMock.mockClear()
    setDocMock.mockReset()
    deleteDocMock.mockReset()
    serverTimestampMock?.mockReset()
    deleteWorkspaceDataMock.mockReset()
    deleteUserMock.mockReset()
    verifyBeforeUpdateEmailMock.mockReset()
    httpsCallableMock.mockReset()

    mockUseActiveStore.mockReturnValue({ storeId: 'store-123', isLoading: false, error: null })
    mockUseAuthUser.mockReturnValue({
      uid: 'owner-1',
      email: 'owner@example.com',
    })
    mockUseMemberships.mockReturnValue({
      memberships: [],
      loading: false,
      error: null,
    })
    serverTimestampMock = vi.fn(() => 'server-timestamp')
    getDocMock.mockImplementation(async ref => {
      const path = (ref as { path?: string } | undefined)?.path
      if (path === 'stores/store-123') {
        return {
          exists: () => true,
          data: () => ({
            displayName: 'Sedifex Coffee',
            status: 'Active',
            currency: 'GHS',
            billingPlan: 'Monthly',
            paymentProvider: 'Stripe',
            createdAt: { toDate: () => new Date('2023-01-01T00:00:00Z') },
            updatedAt: { toDate: () => new Date('2023-02-01T00:00:00Z') },
          }),
        }
      }

      if (path === 'subscriptions/store-123') {
        return {
          exists: () => true,
          data: () => ({
            status: 'active',
            plan: 'starter-monthly',
            provider: 'paystack',
          }),
        }
      }

      return { exists: () => false }
    })
    getDocsMock.mockResolvedValue({
      docs: [
        {
          id: 'member-1',
          data: () => ({
            uid: 'uid-member-1',
            storeId: 'store-123',
            email: 'owner@example.com',
            role: 'owner',
            invitedBy: 'admin@example.com',
            phone: '+233201234567',
            firstSignupEmail: 'owner-invite@example.com',
            updatedAt: { toDate: () => new Date('2023-02-01T00:00:00Z') },
          }),
        },
      ],
    })
    httpsCallableMock.mockReturnValue(async () => ({ data: { keys: [] } }))
    verifyBeforeUpdateEmailMock.mockResolvedValue(undefined)
  })

  it('keeps account settings on one navigation layer and renders workspace status as a badge', async () => {
    render(<AccountOverview />)
    await act(async () => {
      await Promise.resolve()
    })

    await waitFor(() => expect(getDocMock).toHaveBeenCalledTimes(2))

    expect(screen.getAllByRole('button', { name: /^sidebar pages$/i })).toHaveLength(1)
    expect(screen.getByRole('button', { name: /^manage sidebar pages$/i })).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /^plan & billing$/i })).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: /^team & access$/i })).toHaveLength(1)

    const status = await screen.findByText('Active')
    expect(status).toHaveClass('account-overview__status')
    expect(status).toHaveAttribute('data-variant', 'active')
  })

  it('shows an edit control for owners when roster data is available', async () => {
    mockUseMemberships.mockReturnValue({
      memberships: [
        {
          id: 'm-1',
          uid: 'owner-1',
          role: 'owner',
          storeId: 'store-123',
          email: 'owner@example.com',
          phone: null,
          invitedBy: null,
          firstSignupEmail: null,
          createdAt: null,
          updatedAt: null,
        },
      ],
      loading: false,
      error: null,
    })

    render(<AccountOverview />)
    await act(async () => {
      await Promise.resolve()
    })

    await waitFor(() => expect(getDocMock).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(getDocsMock).toHaveBeenCalledTimes(1))
    await openOperationsTab()

    const rosterRow = await screen.findByTestId('account-roster-member-1')
    expect(rosterRow).toHaveAttribute('data-uid', 'uid-member-1')
    expect(rosterRow).toHaveAttribute('data-store-id', 'store-123')
    expect(rosterRow).toHaveAttribute('data-phone', '+233201234567')
    expect(rosterRow).toHaveAttribute('data-first-signup-email', 'owner-invite@example.com')

    expect(await screen.findByTestId('account-edit-team')).toBeInTheDocument()
    expect(screen.queryByTestId('account-invite-form')).not.toBeInTheDocument()
  })

  it('lets owners edit business details from the account page', async () => {
    setDocMock.mockResolvedValueOnce(undefined)
    mockUseMemberships.mockReturnValue({
      memberships: [
        {
          id: 'm-1',
          uid: 'owner-1',
          role: 'owner',
          storeId: 'store-123',
          email: 'owner@example.com',
          phone: null,
          invitedBy: null,
          firstSignupEmail: null,
          createdAt: null,
          updatedAt: null,
        },
      ],
      loading: false,
      error: null,
    })

    render(<AccountOverview />)
    await act(async () => {
      await Promise.resolve()
    })

    await userEvent.click(
      await screen.findByRole('button', { name: /edit business details/i }),
    )

    const nameInput = await screen.findByTestId('account-profile-name')
    const emailInput = await screen.findByTestId('account-profile-email')
    expect(nameInput).toHaveValue('Sedifex Coffee')
    expect(emailInput).toHaveValue('')

    await userEvent.clear(nameInput)
    await userEvent.type(nameInput, 'Sedifex Coffee Ltd')
    await userEvent.type(emailInput, 'hello@sedifex.com')
    await userEvent.type(
      screen.getByTestId('account-profile-phone'),
      '+254712345678',
    )
    await userEvent.type(
      screen.getByTestId('account-profile-address1'),
      '123 Market Street',
    )
    await userEvent.type(
      screen.getByTestId('account-profile-address2'),
      'Suite 4',
    )
    await userEvent.type(screen.getByTestId('account-profile-city'), 'Nairobi')
    await userEvent.type(
      screen.getByTestId('account-profile-region'),
      'Nairobi County',
    )
    await userEvent.type(
      screen.getByTestId('account-profile-postal'),
      '00100',
    )
    await userEvent.type(
      screen.getByTestId('account-profile-country'),
      'Kenya',
    )

    await userEvent.click(screen.getByRole('button', { name: /save business details/i }))

    await waitFor(() => expect(setDocMock).toHaveBeenCalled())
    const [, payload, options] = setDocMock.mock.calls[0]
    expect(payload).toMatchObject({
      displayName: 'Sedifex Coffee Ltd',
      name: 'Sedifex Coffee Ltd',
      email: 'hello@sedifex.com',
      phone: '+254712345678',
      addressLine1: '123 Market Street',
      addressLine2: 'Suite 4',
      city: 'Nairobi',
      region: 'Nairobi County',
      postalCode: '00100',
      country: 'Kenya',
    })
    expect(payload.updatedAt?.toDate).toBeInstanceOf(Function)
    expect(options).toEqual({ merge: true })
    expect(verifyBeforeUpdateEmailMock).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'owner@example.com' }),
      'hello@sedifex.com',
    )
    expect(mockPublish).toHaveBeenCalledWith({
      message: 'Business details updated.',
      tone: 'success',
    })
  })

  it('shows website sync call-to-action controls on workspace tab', async () => {
    mockUseMemberships.mockReturnValue({
      memberships: [
        {
          id: 'm-1',
          uid: 'owner-1',
          role: 'owner',
          storeId: 'store-123',
          email: 'owner@example.com',
          phone: null,
          invitedBy: null,
          firstSignupEmail: null,
          createdAt: null,
          updatedAt: null,
        },
      ],
      loading: false,
      error: null,
    })

    render(<AccountOverview />)
    await act(async () => {
      await Promise.resolve()
    })

    expect(await screen.findByText('Turn on website sync.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /copy website api token/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /test endpoint/i })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /install on wordpress/i })).toHaveAttribute(
      'href',
      '/docs/wordpress-install-guide',
    )
  })

  it('hides team editing until roster data is available', async () => {
    getDocsMock.mockResolvedValueOnce({ docs: [] })
    mockUseMemberships.mockReturnValue({
      memberships: [
        {
          id: 'm-1',
          uid: 'owner-1',
          role: 'owner',
          storeId: 'store-123',
          email: 'owner@example.com',
          phone: null,
          invitedBy: null,
          firstSignupEmail: null,
          createdAt: null,
          updatedAt: null,
        },
      ],
      loading: false,
      error: null,
    })

    render(<AccountOverview />)
    await act(async () => {
      await Promise.resolve()
    })
    await openOperationsTab()

    expect(await screen.findByText(/Team members will appear here once they are available/i)).toBeInTheDocument()
    expect(screen.queryByTestId('account-edit-team')).not.toBeInTheDocument()
  })

  it('renders a read-only roster for staff members', async () => {
    mockUseMemberships.mockReturnValue({
      memberships: [
        {
          id: 'm-2',
          uid: 'staff-1',
          role: 'staff',
          storeId: 'store-123',
          email: 'staff@example.com',
          phone: null,
          invitedBy: null,
          firstSignupEmail: null,
          createdAt: null,
          updatedAt: null,
        },
      ],
      loading: false,
      error: null,
    })

    render(<AccountOverview />)
    await act(async () => {
      await Promise.resolve()
    })

    await waitFor(() => expect(getDocMock).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(getDocsMock).toHaveBeenCalledTimes(1))
    await openOperationsTab()

    expect(screen.queryByTestId('account-invite-form')).not.toBeInTheDocument()
    expect(screen.getByText(/read-only access/i)).toBeInTheDocument()
    expect(screen.queryByTestId('account-edit-team')).not.toBeInTheDocument()
  })

  it('lets owners approve pending staff signups that used the Store ID', async () => {
    const user = userEvent.setup()

    mockUseMemberships.mockReturnValue({
      memberships: [
        {
          id: 'm-4',
          uid: 'owner-1',
          role: 'owner',
          storeId: 'store-123',
          email: 'owner@example.com',
          phone: null,
          invitedBy: null,
          firstSignupEmail: null,
          createdAt: null,
          updatedAt: null,
        },
      ],
      loading: false,
      error: null,
    })

    getDocsMock.mockResolvedValueOnce({
      docs: [
        {
          id: 'member-pending',
          data: () => ({
            uid: 'uid-member-pending',
            storeId: 'store-123',
            email: 'pending@example.com',
            role: 'staff',
            status: 'pending',
            invitedBy: null,
            updatedAt: { toDate: () => new Date('2023-04-01T00:00:00Z') },
          }),
        },
      ],
    })

    render(<AccountOverview />)
    await openOperationsTab()

    expect(await screen.findByTestId('account-pending-approvals')).toBeInTheDocument()
    const approveButton = screen.getByRole('button', { name: /approve/i })

    await user.click(approveButton)

    await waitFor(() => {
      expect(setDocMock).toHaveBeenCalledWith(
        { type: 'doc', path: 'teamMembers/member-pending' },
        { status: 'active', updatedAt: 'server-timestamp' },
        { merge: true },
      )
    })
  })

  it('shows a profile error when the store document is missing', async () => {
    mockUseActiveStore.mockReturnValue({ storeId: 'owner-1', isLoading: false, error: null })
    mockUseMemberships.mockReturnValue({
      memberships: [
        {
          id: 'm-3',
          uid: 'owner-1',
          role: 'owner',
          storeId: 'owner-1',
          email: 'owner@example.com',
          phone: null,
          invitedBy: null,
          firstSignupEmail: null,
          createdAt: null,
          updatedAt: null,
        },
      ],
      loading: false,
      error: null,
    })

    getDocMock.mockResolvedValueOnce({
      exists: () => false,
    })

    getDocsMock.mockResolvedValue({
      docs: [
        {
          id: 'member-owner',
          data: () => ({
            uid: 'owner-1',
            storeId: 'owner-1',
            email: 'owner@example.com',
            role: 'owner',
            invitedBy: null,
            phone: '+1-555-0000',
            firstSignupEmail: null,
            updatedAt: { toDate: () => new Date('2023-03-02T00:00:00Z') },
          }),
        },
      ],
    })

    render(<AccountOverview />)
    await act(async () => {
      await Promise.resolve()
    })

    await waitFor(() => expect(getDocMock).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(getDocsMock).toHaveBeenCalledTimes(1))
    await openOperationsTab()

    expect(screen.getByText('We could not find this workspace profile.')).toBeInTheDocument()
    const rosterRow = await screen.findByTestId('account-roster-member-owner')
    expect(rosterRow).toHaveAttribute('data-uid', 'owner-1')
  })

  it('falls back to the document ID when a team member is missing a uid', async () => {
    getDocsMock.mockResolvedValueOnce({
      docs: [
        {
          id: 'member-2',
          data: () => ({
            storeId: 'store-456',
            email: 'staff2@example.com',
            role: 'staff',
            invitedBy: 'owner@example.com',
          }),
        },
      ],
    })

    mockUseMemberships.mockReturnValue({
      memberships: [
        {
          id: 'm-3',
          uid: 'owner-1',
          role: 'owner',
          storeId: 'store-123',
          email: 'owner@example.com',
          phone: null,
          invitedBy: null,
          firstSignupEmail: null,
          createdAt: null,
          updatedAt: null,
        },
      ],
      loading: false,
      error: null,
    })

    render(<AccountOverview />)
    await act(async () => {
      await Promise.resolve()
    })
    await openOperationsTab()

    const rosterRow = await screen.findByTestId('account-roster-member-2')
    expect(rosterRow).toHaveAttribute('data-uid', 'member-2')
    expect(rosterRow).toHaveAttribute('data-store-id', 'store-456')
    expect(rosterRow).not.toHaveAttribute('data-first-signup-email')
  })

  it('allows owners to delete workspace data from account settings', async () => {
    deleteWorkspaceDataMock.mockResolvedValueOnce(12)
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true)

    mockUseMemberships.mockReturnValue({
      memberships: [
        {
          id: 'm-1',
          uid: 'owner-1',
          role: 'owner',
          storeId: 'store-123',
          email: 'owner@example.com',
          phone: null,
          invitedBy: null,
          firstSignupEmail: null,
          createdAt: null,
          updatedAt: null,
        },
      ],
      loading: false,
      error: null,
    })

    render(<AccountOverview />)
    await act(async () => {
      await Promise.resolve()
    })
    await openOperationsTab()

    const deleteButton = await screen.findByTestId('account-delete-data')
    await userEvent.click(deleteButton)

    await waitFor(() =>
      expect(deleteWorkspaceDataMock).toHaveBeenCalledWith('store-123'),
    )
    expect(confirmSpy).toHaveBeenCalled()
    expect(mockPublish).toHaveBeenCalledWith({
      message: 'All workspace data deleted.',
      tone: 'success',
    })

    confirmSpy.mockRestore()
  })

  it('allows users to delete their account from account settings', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const user = { uid: 'user-123', email: 'user@example.com' }

    mockUseAuthUser.mockReturnValue(user as unknown as any)

    getDocsMock.mockResolvedValueOnce({
      docs: [
        {
          id: 'member-1',
          data: () => ({
            uid: 'uid-member-1',
            storeId: 'store-123',
            email: 'owner@example.com',
            role: 'owner',
            invitedBy: 'admin@example.com',
            phone: '+233201234567',
            firstSignupEmail: 'owner-invite@example.com',
            updatedAt: { toDate: () => new Date('2023-02-01T00:00:00Z') },
          }),
        },
      ],
    })

    getDocsMock.mockResolvedValueOnce({
      docs: [
        { id: 'member-1', data: () => ({ uid: 'user-123' }) },
        { id: 'member-2', data: () => ({ uid: 'user-123' }) },
      ],
    })

    render(<AccountOverview />)
    await act(async () => {
      await Promise.resolve()
    })
    await openOperationsTab()

    const deleteButton = await screen.findByTestId('account-delete-account')
    await userEvent.click(deleteButton)

    await waitFor(() => expect(deleteUserMock).toHaveBeenCalledWith(user))
    expect(deleteDocMock).toHaveBeenCalledWith({
      type: 'doc',
      path: 'teamMembers/member-1',
    })
    expect(deleteDocMock).toHaveBeenCalledWith({
      type: 'doc',
      path: 'teamMembers/member-2',
    })
    expect(mockPublish).toHaveBeenCalledWith({
      message: 'Your account has been deleted.',
      tone: 'success',
    })
    expect(confirmSpy).toHaveBeenCalled()

    confirmSpy.mockRestore()
  })

  it('disables workspace deletion for non-owners', async () => {
    mockUseMemberships.mockReturnValue({
      memberships: [
        {
          id: 'm-1',
          uid: 'staff-1',
          role: 'staff',
          storeId: 'store-123',
          email: 'staff@example.com',
          phone: null,
          invitedBy: null,
          firstSignupEmail: null,
          createdAt: null,
          updatedAt: null,
        },
      ],
      loading: false,
      error: null,
    })

    render(<AccountOverview />)
    await act(async () => {
      await Promise.resolve()
    })
    await openOperationsTab()

    const deleteButton = await screen.findByTestId('account-delete-data')
    expect(deleteButton).toBeDisabled()
  })

  it('shows integration callable error details when loading API keys fails', async () => {
    httpsCallableMock.mockReturnValue(async () => {
      throw {
        code: 'functions/failed-precondition',
        message: 'Missing index for integrationApiKeys',
      }
    })

    render(<AccountOverview />)
    await act(async () => {
      await Promise.resolve()
    })

    await waitFor(() =>
      expect(mockPublish).toHaveBeenCalledWith({
        message:
          'Unable to load integration API keys. (functions/failed-precondition: Missing index for integrationApiKeys)',
        tone: 'error',
      }),
    )
  })

  it('shows integration settings links and overview health cards', async () => {
    render(<AccountOverview defaultAccountTab="integrations" />)

    expect(await screen.findByRole('link', { name: /open settings page/i })).toHaveAttribute('href', '/settings/integrations/website')
    expect(screen.getByRole('link', { name: /bookings settings/i })).toHaveAttribute('href', '/settings/integrations/bookings')
    expect(screen.getByRole('link', { name: /email settings/i })).toHaveAttribute('href', '/settings/integrations/email')
    expect(screen.queryByRole('button', { name: /google business/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /google settings/i })).not.toBeInTheDocument()
    expect(screen.getByText(/integration health summary/i)).toBeInTheDocument()
  })

  it('surfaces navigation settings from the account tab', async () => {
    render(<AccountOverview />)

    expect(await screen.findByRole('heading', { name: /navigation settings/i })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /open navigation settings/i }))

    expect(await screen.findByText(/tick the pages you want in the sidebar/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /save navigation settings/i })).toBeInTheDocument()
  })

  it('switches integration sections from shortcut buttons', async () => {
    render(<AccountOverview defaultAccountTab="integrations" />)

    await userEvent.click(await screen.findByRole('button', { name: /booking setup/i }))
    expect(await screen.findByText(/booking ingestion mapping can be managed in/i)).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: /email setup/i }))
    expect(await screen.findByText(/bulk email delivery integration/i)).toBeInTheDocument()
  })


  it('passes the active store when creating integration API keys', async () => {
    const createCallable = vi.fn(async () => ({ data: { token: 'sedx_test_token' } }))
    httpsCallableMock.mockReturnValue(createCallable)
    mockUseMemberships.mockReturnValue({
      memberships: [{ storeId: 'store-123', role: 'owner', status: 'active', email: 'owner@example.com' }],
      loading: false,
      error: null,
    })
    Object.assign(navigator, {
      clipboard: { writeText: vi.fn(async () => undefined) },
    })

    render(<AccountOverview defaultAccountTab="integrations" defaultIntegrationTab="keys" />)

    await userEvent.type(await screen.findByLabelText(/new integration key name/i), 'Website key')
    await userEvent.click(screen.getByRole('button', { name: /create integration key/i }))

    await waitFor(() =>
      expect(createCallable).toHaveBeenCalledWith({ name: 'Website key', storeId: 'store-123' }),
    )
  })

  it('keeps owner-only integration key controls restricted for non-owners', async () => {
    mockUseMemberships.mockReturnValue({
      memberships: [{ storeId: 'store-123', role: 'staff', status: 'active', email: 'staff@example.com' }],
      loading: false,
      error: null,
    })

    render(<AccountOverview defaultAccountTab="integrations" defaultIntegrationTab="keys" />)
    expect(await screen.findByRole('button', { name: /copy website api token/i })).toBeInTheDocument()
    expect(screen.queryByText(/new integration key name/i)).not.toBeInTheDocument()
  })
})
