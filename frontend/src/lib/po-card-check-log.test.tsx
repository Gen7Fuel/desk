// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { can, getExternalToken } from './permissions'
import { readPoCardCheckLog } from './po-card-check-log-api'
import { Route } from '@/routes/_appbar/_sidebar/hub/po-card-check-log'

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
  redirect: () => new Error('Desk access denied'),
}))

vi.mock('./permissions', () => ({
  can: vi.fn(),
  getExternalToken: vi.fn(),
  getTokenPayload: () => ({ userId: 'example-user' }),
}))

const Component = Route.options.component!
const filters = { site: '', status: '', from: '', to: '' }
const response = {
  events: [
    {
      id: 'check-1',
      site: 'Example Site',
      checkedAt: '2026-12-14T22:01:02.000Z',
      cardLast4: '1234',
      status: 'stolen',
      hubAccount: 'cashier@example.com',
      fleetCustomerName: 'Example Fleet',
      notificationStatus: 'sent',
    },
  ],
  sites: ['Example Site', 'Second Site'],
  nextCursor: 'opaque-cursor',
}

const fetchLog = vi.fn<typeof fetch>()

function jsonReply(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status })
}

function renderLog() {
  const queryClient = new QueryClient()
  render(
    <QueryClientProvider client={queryClient}>
      <Component />
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  fetchLog.mockReset()
  vi.mocked(can).mockReturnValue(true)
  vi.mocked(getExternalToken).mockReturnValue('synthetic-hub-token')
  vi.stubGlobal('fetch', fetchLog)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('PO card check log', () => {
  it('requires Desk Fleet Card Compliance read permission on direct navigation', () => {
    vi.mocked(can).mockReturnValue(false)
    const beforeLoad = Route.options.beforeLoad as () => unknown
    expect(() => beforeLoad()).toThrow('Desk access denied')
    expect(can).toHaveBeenCalledWith('hub.fleetCardCompliance', 'read')
  })

  it('loads a masked card, Hub account, customer and email status', async () => {
    fetchLog.mockResolvedValueOnce(jsonReply(response))
    renderLog()
    expect(screen.queryByRole('status')?.textContent).toBe(
      'Loading card checks…',
    )
    const row = (await screen.findByText('•••• 1234')).closest('tr')!
    expect(within(row).getByText('cashier@example.com')).toBeDefined()
    expect(within(row).getByText('Example Fleet')).toBeDefined()
    expect(within(row).getByText('Sent')).toBeDefined()
    expect(row.querySelector('time')?.dateTime).toBe(
      response.events[0].checkedAt,
    )
    expect(fetchLog.mock.calls[0][1]).toMatchObject({
      cache: 'no-store',
      headers: { Authorization: 'Bearer synthetic-hub-token' },
    })
  })

  it('uses an opaque cursor and resets paging when applying site and status filters', async () => {
    fetchLog
      .mockResolvedValueOnce(jsonReply(response))
      .mockResolvedValueOnce(
        jsonReply({ ...response, events: [], nextCursor: null }),
      )
      .mockResolvedValueOnce(jsonReply({ ...response, nextCursor: null }))
    renderLog()
    fireEvent.click(await screen.findByRole('button', { name: 'Next' }))
    await screen.findByText('No card checks matched these filters.')
    expect(
      new URL(String(fetchLog.mock.calls[1][0])).searchParams.get('cursor'),
    ).toBe('opaque-cursor')
    fireEvent.change(screen.getByLabelText('Site'), {
      target: { value: 'Second Site' },
    })
    fireEvent.change(screen.getByLabelText('Card status'), {
      target: { value: 'inactive' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }))
    await waitFor(() => expect(fetchLog).toHaveBeenCalledTimes(3))
    const query = new URL(String(fetchLog.mock.calls[2][0])).searchParams
    expect(query.get('site')).toBe('Second Site')
    expect(query.get('status')).toBe('inactive')
    expect(query.has('cursor')).toBe(false)
    expect(query.get('from')).toMatch(/Z$/)
    expect(query.get('to')).toMatch(/Z$/)
  })

  it('reports Hub permission denial separately from an empty log', async () => {
    fetchLog.mockResolvedValueOnce(jsonReply({}, 403))
    renderLog()
    expect((await screen.findByRole('alert')).textContent).toMatch(
      /Hub denied access/,
    )
    expect(screen.queryByText(/No card checks matched/)).toBeNull()
  })

  it('requires a Hub session before reading the log', async () => {
    vi.mocked(getExternalToken).mockReturnValue(null)
    await expect(readPoCardCheckLog(filters, null)).rejects.toThrow(
      /Sign in to Desk/,
    )
    expect(fetchLog).not.toHaveBeenCalled()
  })

  it('includes the full through date in the viewer’s timezone', async () => {
    fetchLog.mockResolvedValueOnce(jsonReply(response))
    await readPoCardCheckLog(
      { ...filters, from: '2026-12-12', to: '2026-12-13' },
      null,
    )
    const query = new URL(String(fetchLog.mock.calls[0][0])).searchParams
    expect(query.get('from')).toBe(new Date(2026, 11, 12).toISOString())
    expect(query.get('to')).toBe(new Date(2026, 11, 14).toISOString())
  })

  it('rejects a response containing an unmasked card number', async () => {
    fetchLog.mockResolvedValueOnce(
      jsonReply({
        ...response,
        events: [{ ...response.events[0], cardLast4: '0'.repeat(16) }],
      }),
    )
    await expect(readPoCardCheckLog(filters, null)).rejects.toThrow(
      /invalid card check log/,
    )
  })
})
