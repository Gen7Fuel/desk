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

const order = (name: string, amount: number) => ({
  _id: name,
  date: '2027-01-05',
  stationName: 'Example Ontario',
  customerName: name,
  purchaseType: 'fuel',
  poNumber: name,
  quantity: 1,
  amount,
})

let links: Array<Record<string, string>>
const saved = () =>
  vi
    .mocked(apiFetch)
    .mock.calls.filter(([, init]) => init?.method === 'PUT')
    .map(([, init]) => JSON.parse(String(init?.body)).links)

beforeEach(() => {
  vi.clearAllMocks()
  links = []
  vi.stubGlobal('fetch', (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/api/ar-customers'))
      return Promise.resolve(
        json([
          { customerId: '1', name: 'Exact Customer' },
          { customerId: '2', name: 'GPMC Account' },
          { customerId: '3', name: '000087' },
        ]),
      )
    if (url.includes('/api/purchase-orders'))
      return Promise.resolve(json([order('GPMC Account', 58.01)]))
    return Promise.resolve(json([]))
  })
  vi.mocked(apiFetch).mockImplementation((path, init) => {
    if (path === '/api/sage/ar-links') {
      if (init?.method === 'PUT')
        links = links.concat(
          JSON.parse(String(init.body)).links.map(
            (l: Record<string, string>) => ({ _id: l.name, ...l }),
          ),
        )
      return Promise.resolve(json({ links }))
    }
    return Promise.resolve(
      json({
        'ia::result': [
          { id: 'C00032', name: 'GPMC Management' },
          { id: 'C00001', name: 'Exact Customer' },
        ],
      }),
    )
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const renderPage = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Component />
    </QueryClientProvider>,
  )

describe('AR Entries customer links', () => {
  it('lists an unmatched sale and saves the chosen customer', async () => {
    renderPage()
    await screen.findByText(/not on any customer/)
    expect(screen.getByText('$58.01')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'Link GPMC Account' }))
    const tick = (name: RegExp) =>
      screen.getByRole<HTMLInputElement>('checkbox', { name })
    fireEvent.click(tick(/Exact Customer/))
    fireEvent.click(tick(/GPMC Management/))
    // Only one can be ticked, and nothing is saved before Done.
    expect(tick(/Exact Customer/).checked).toBe(false)
    expect(saved()).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    await waitFor(() =>
      expect(screen.queryByText(/not on any customer/)).toBeNull(),
    )
    expect(saved()).toEqual([
      [
        {
          name: 'GPMC Account',
          csoCustomerId: '2',
          sageCustomerId: 'C00032',
          sageCustomerName: 'GPMC Management',
        },
      ],
    ])
  })

  it('saves links for names that already match, skipping spare cards', async () => {
    renderPage()
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Save links for 1 matching names',
      }),
    )
    await waitFor(() => expect(saved()).toHaveLength(1))
    expect(saved()[0]).toEqual([
      {
        name: 'Exact Customer',
        csoCustomerId: '1',
        sageCustomerId: 'C00001',
        sageCustomerName: 'Exact Customer',
      },
    ])
    expect(screen.queryByText('000087')).toBeNull()
  })
})
