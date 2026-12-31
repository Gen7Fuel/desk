// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { apiFetch } from './api'
import { Route } from '@/routes/_appbar/_sidebar/hub/intacct/ar-entries'

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
  redirect: () => new Error('Desk access denied'),
}))
vi.mock('./permissions', () => ({
  can: () => true,
  getExternalToken: () => 'synthetic-hub-token',
  getTokenPayload: () => ({ externalToken: 'synthetic-hub-token' }),
}))
vi.mock('./sage-site', () => ({
  getSageToken: () => Promise.resolve('synthetic-sage-token'),
  resolveSiteEntity: vi.fn(),
}))
vi.mock('./api', () => ({ apiFetch: vi.fn() }))

const Component = Route.options.component!

const json = (data: unknown) => new Response(JSON.stringify(data))

const provinces = [
  { stationName: 'Example Ontario', province: 'Ontario' },
  { stationName: 'Example BC', province: 'British Columbia' },
]
const order = {
  _id: 'po-1',
  date: '2027-01-05',
  stationName: 'Example Ontario',
  customerName: 'Example Customer',
  purchaseType: 'fuel',
  poNumber: 'PO-1',
  quantity: 1,
  amount: 113,
}
const kardpoll = {
  _id: 'kp-1',
  site: 'Example BC',
  date: '2027-01-05',
  ar_rows: [
    { customer: '000001 Example Customer', card: 'CARD-1', amount: 105 },
  ],
}

function stubBackend(firstNations: boolean | null, orders: Array<unknown>) {
  vi.stubGlobal('fetch', (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/api/ar-customers')) return Promise.resolve(json([]))
    if (url.includes('/api/locations')) return Promise.resolve(json(provinces))
    if (url.includes('/api/purchase-orders'))
      return Promise.resolve(json(orders))
    return Promise.resolve(json([kardpoll]))
  })
  vi.mocked(apiFetch).mockImplementation((path) => {
    if (path === '/api/sage/ar-links')
      return Promise.resolve(json({ links: [] }))
    if (path.startsWith('/api/sage/customers'))
      return Promise.resolve(
        json({
          'ia::result': [
            { id: 'C1', name: 'Example Customer', 'nsp::FN': firstNations },
          ],
        }),
      )
    if (path.startsWith('/api/sage/vendors'))
      return Promise.resolve(json({ 'ia::result': [] }))
    return Promise.resolve(json({ 'ia::result': { id: 'INV-1', key: '1' } }))
  })
}

async function selectCustomer() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Component />
    </QueryClientProvider>,
  )
  const search = await screen.findByPlaceholderText('Click or type to search…')
  fireEvent.focus(search)
  fireEvent.click(await screen.findByText('Example Customer'))
  await screen.findByText('CARD-1')
}

async function createdInvoiceLines() {
  const button = screen.getByRole<HTMLButtonElement>('button', {
    name: 'Create Invoice (Draft)',
  })
  await waitFor(() => expect(button.disabled).toBe(false))
  fireEvent.click(button)
  await screen.findByText(/Draft invoice created/)
  const call = vi
    .mocked(apiFetch)
    .mock.calls.find(([path]) => path === '/api/sage/invoice')!
  const payload = JSON.parse(String(call[1]?.body)) as {
    lines: Array<{
      txnAmount: string
      taxEntries: Array<{
        txnTaxAmount: string
        orderEntryTaxDetail: { key: string }
      }>
    }>
  }
  return payload.lines.map((line) => ({
    net: line.txnAmount,
    taxes: line.taxEntries.map((t) => [
      t.orderEntryTaxDetail.key,
      t.txnTaxAmount,
    ]),
  }))
}

beforeEach(() => {
  vi.clearAllMocks()
  // The page opens on last week: Monday 4 to Sunday 10 January 2027.
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2027, 0, 11, 12))
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('AR Entries customer invoice tax', () => {
  it('taxes each line by the province of its station', async () => {
    stubBackend(null, [order])
    await selectCustomer()
    await screen.findByText(/Includes HST \(13%\)/)
    expect(screen.queryByText(/NO TAX FLEET/)).toBeNull()
    expect(screen.getByText(/Includes GST \(5%\)/)).toBeDefined()
    expect(await createdInvoiceLines()).toEqual([
      { net: '100.00', taxes: [['23', '13.00']] },
      { net: '100.00', taxes: [['21', '5.00']] },
    ])
  })

  it('sends exempt lines for a First Nations customer', async () => {
    stubBackend(true, [order])
    await selectCustomer()
    expect(screen.getByText(/NO TAX FLEET/)).toBeDefined()
    expect(await createdInvoiceLines()).toEqual([
      { net: '113.00', taxes: [['74', '0.00']] },
      { net: '105.00', taxes: [['74', '0.00']] },
    ])
  })

  it('blocks the invoice when Hub does not say which station a sale is from', async () => {
    stubBackend(false, [{ ...order, stationName: undefined }])
    await selectCustomer()
    await screen.findByText('A sale has no station, so it cannot be taxed.')
    expect(
      screen.getByRole<HTMLButtonElement>('button', {
        name: 'Create Invoice (Draft)',
      }).disabled,
    ).toBe(true)
  })
})
