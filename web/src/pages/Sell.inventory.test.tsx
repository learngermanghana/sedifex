import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import Sell from './Sell'

type InventorySnapshot = {
  metadata: { fromCache: boolean }
  docs: Array<{ id: string; data: () => { name: string; price: number } }>
}
const { subscribeToProducts, loadCachedProducts } = vi.hoisted(() => ({
  subscribeToProducts: vi.fn(),
  loadCachedProducts: vi.fn(async () => [] as unknown[]),
}))

vi.mock('../firebase', () => ({ db: {}, functions: {} }))
vi.mock('../hooks/useActiveStore', () => ({
  useActiveStore: () => ({ storeId: 'store-1', isLoading: false, error: null }),
}))
vi.mock('../hooks/useAuthUser', () => ({ useAuthUser: () => null }))
vi.mock('../hooks/useStoreBilling', () => ({ useStoreBilling: () => ({ billing: null }) }))
vi.mock('../components/ToastProvider', () => ({ useToast: () => ({ publish: vi.fn() }) }))
vi.mock('../components/StaffQuickPayButton', () => ({ default: () => null }))
vi.mock('../utils/offlineQueue', () => ({ queueCallableRequest: vi.fn(async () => false) }))
vi.mock('../utils/offlineCache', () => ({
  PRODUCT_CACHE_LIMIT: 200,
  CUSTOMER_CACHE_LIMIT: 200,
  loadCachedProducts,
  saveCachedProducts: vi.fn(async () => {}),
  loadCachedCustomers: vi.fn(async () => []),
  saveCachedCustomers: vi.fn(async () => {}),
}))
vi.mock('firebase/functions', () => ({ httpsCallable: vi.fn() }))
vi.mock('firebase/firestore', () => ({
  doc: vi.fn(),
  Timestamp: { fromDate: (date: Date) => date },
  collection: (_db: unknown, path: string) => path,
  query: (path: string) => path,
  where: vi.fn(),
  orderBy: vi.fn(),
  limit: vi.fn(),
  onSnapshot: (path: string, ...args: unknown[]) => (
    path === 'products' ? subscribeToProducts(...args) : () => {}
  ),
}))

function renderSell() {
  render(<MemoryRouter><Sell /></MemoryRouter>)
}

function updateInventory(snapshot: InventorySnapshot) {
  const callback = subscribeToProducts.mock.calls[0][1] as (snapshot: InventorySnapshot) => void
  callback(snapshot)
}

describe('Sell inventory loading', () => {
  beforeEach(() => {
    subscribeToProducts.mockReset()
    subscribeToProducts.mockReturnValue(() => {})
    loadCachedProducts.mockReset()
    loadCachedProducts.mockResolvedValue([])
  })

  it('waits for inventory instead of showing no matches for an empty local snapshot', async () => {
    renderSell()
    const search = screen.getByRole('textbox', { name: 'Search products' })
    expect(screen.getByText('Loading items…')).toBeInTheDocument()
    await act(async () => userEvent.type(search, 'unlisted'))
    await act(async () => updateInventory({ docs: [], metadata: { fromCache: true } }))
    expect(screen.getByText('Loading items…')).toBeInTheDocument()
    expect(screen.queryByText('No products match this search.')).not.toBeInTheDocument()

    await act(async () => updateInventory({
      docs: [{ id: 'coffee', data: () => ({ name: 'Iced Coffee', price: 12 }) }],
      metadata: { fromCache: false },
    }))
    expect(screen.getByText('No products match this search.')).toBeInTheDocument()
    await act(async () => userEvent.clear(search))
    expect(screen.getByRole('button', { name: /iced coffee/i })).toBeInTheDocument()
  })

  it('shows empty inventory only after a server-confirmed empty snapshot', async () => {
    renderSell()
    expect(screen.getByText('Loading items…')).toBeInTheDocument()
    await act(async () => updateInventory({ docs: [], metadata: { fromCache: false } }))
    expect(screen.getByText('No items yet. Add an item in Items to start selling.')).toBeInTheDocument()
  })

  it('keeps a saved item visible and sellable while the server is loading', async () => {
    loadCachedProducts.mockResolvedValue([{ id: 'coffee', name: 'Iced Coffee', price: 12 }])
    renderSell()
    const product = await screen.findByRole('button', { name: /iced coffee/i })
    await act(async () => updateInventory({ docs: [], metadata: { fromCache: true } }))
    expect(product).toBeEnabled()
    expect(product).toBeInTheDocument()
  })

  it('does not restore stale saved items after the live list arrives', async () => {
    let finishCache: (items: unknown[]) => void = () => {}
    loadCachedProducts.mockReturnValueOnce(new Promise(resolve => { finishCache = resolve }))
    renderSell()
    await act(async () => updateInventory({ docs: [], metadata: { fromCache: false } }))
    await act(async () => finishCache([{ id: 'stale', name: 'Old Item', price: 12 }]))
    expect(screen.getByText(/no items yet/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /old item/i })).not.toBeInTheDocument()
  })

  it('distinguishes failure from an empty inventory', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      renderSell()
      const onError = subscribeToProducts.mock.calls[0][2] as (error: Error) => void
      await act(async () => onError(new Error('unavailable')))
      expect(screen.getByText(/could not load the item list/i)).toBeInTheDocument()
    } finally {
      warn.mockRestore()
    }
  })
})
