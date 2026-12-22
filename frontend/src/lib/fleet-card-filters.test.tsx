// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getFleetCards } from './fleet-card-api'
import type { FleetCard } from './fleet-card-api'
import { Route } from '@/routes/_appbar/_sidebar/hub/fleet-cards'

let routeSearch: { account?: string; site?: string } = {}

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: unknown) => ({
    options,
    useSearch: () => routeSearch,
  }),
  useNavigate: () => vi.fn(),
}))

vi.mock('./fleet-card-api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getFleetCards: vi.fn(),
}))

const FleetCardsPage = Route.options.component!

const defaultCard: FleetCard = {
  _id: 'fleet-card-1',
  fleetCardNumber: '1111222233334444',
  customerName: 'Example Fleet',
  driverName: 'First Driver',
  vehicleMakeModel: '',
  numberPlate: '',
  status: 'active',
  notes: '',
  site: 'Example Site',
}

function renderFleetCards(filters: typeof routeSearch = {}) {
  routeSearch = filters
  vi.mocked(getFleetCards).mockResolvedValue([
    defaultCard,
    {
      ...defaultCard,
      _id: 'fleet-card-2',
      fleetCardNumber: '1111222233335555',
      driverName: 'Second Driver',
      status: 'inactive',
    },
    {
      ...defaultCard,
      _id: 'fleet-card-3',
      fleetCardNumber: '1111222233336666',
      customerName: 'Another Example Fleet',
      driverName: 'Third Driver',
      site: 'Another Site',
    },
  ])
  render(
    <QueryClientProvider client={new QueryClient()}>
      <FleetCardsPage />
    </QueryClientProvider>,
  )
}

afterEach(cleanup)

describe('Fleet Cards filters', () => {
  it('combines status with account or formatted number searches', async () => {
    renderFleetCards()
    await screen.findByText('First Driver')

    const search = screen.getByRole('searchbox', {
      name: /card number or account/i,
    })
    const status = screen.getByRole('combobox', { name: 'Status' })
    fireEvent.change(search, { target: { value: '  ANOTHER EXAMPLE fl ' } })
    expect(screen.getByText('Third Driver')).toBeDefined()
    expect(screen.queryByText('First Driver')).toBeNull()
    fireEvent.change(search, { target: { value: '  EXAMPLE fl ' } })
    expect(screen.getByText('Second Driver')).toBeDefined()
    fireEvent.change(status, { target: { value: 'active' } })
    expect(screen.queryByText('Second Driver')).toBeNull()
    expect(screen.getByText('2 of 3 cards')).toBeDefined()

    fireEvent.change(search, { target: { value: '2222-3333 4444' } })
    expect(screen.getByText('First Driver')).toBeDefined()
    expect(screen.queryByText('Third Driver')).toBeNull()
    fireEvent.change(status, { target: { value: 'inactive' } })
    expect(
      screen.getByText('No fleet cards match these filters.'),
    ).toBeDefined()
    fireEvent.change(status, { target: { value: '' } })
    expect(screen.getByText('First Driver')).toBeDefined()
  })

  it('preserves exact account and site drilldowns when searching', async () => {
    renderFleetCards({ account: 'Example Fleet', site: 'Example Site' })
    await screen.findByText('First Driver')
    fireEvent.change(screen.getByRole('searchbox'), {
      target: { value: '6666' },
    })
    expect(
      screen.getByText('No fleet cards match these filters.'),
    ).toBeDefined()
    expect(screen.queryByText('Third Driver')).toBeNull()
  })
})
