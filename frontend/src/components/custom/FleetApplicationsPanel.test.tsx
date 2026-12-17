// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FleetApplicationsPanel } from './FleetApplicationsPanel'
import type { FleetApplication } from '@/lib/fleet-application-api'
import { getFleetApplications, getMailboxStatus, updateFleetApplication } from '@/lib/fleet-application-api'
import { can } from '@/lib/permissions'

vi.mock('@/lib/permissions', () => ({ can: vi.fn(() => true) }))
vi.mock('@/lib/fleet-application-api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getFleetApplications: vi.fn(),
  getMailboxStatus: vi.fn(),
  updateFleetApplication: vi.fn(),
}))

function app(overrides: Partial<FleetApplication> = {}): FleetApplication {
  return {
    _id: 'a1',
    receivedAt: '2026-12-17T17:54:07.000Z',
    name: 'Jane Example',
    email: 'jane@example.test',
    phone: '555-0100',
    companyName: 'Example Haulage Ltd',
    firstNations: true,
    bandNumber: '123',
    vehicles: 8,
    vehiclesRaw: '8',
    mainStation: 'Springfield, BC',
    extraFields: [],
    warnings: [],
    status: 'new',
    notes: '',
    reviewedBy: '',
    reviewedAt: null,
    ...overrides,
  }
}

const WORKING = {
  configured: true,
  lastCheckedAt: '2026-12-17T20:05:00.000Z',
  ok: true,
  created: 1,
  duplicate: 4,
  ignored: 2,
  error: '',
}

function renderPanel() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <FleetApplicationsPanel />
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  vi.mocked(getMailboxStatus).mockResolvedValue({ ...WORKING })
})

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
  vi.mocked(can).mockReturnValue(true)
})

describe('FleetApplicationsPanel', () => {
  it('shows the application with the band number and the details as received', async () => {
    vi.mocked(getFleetApplications).mockResolvedValue([app()])
    renderPanel()
    expect(await screen.findByText('Example Haulage Ltd')).toBeTruthy()
    expect(screen.getByText('Yes, Band 123')).toBeTruthy()
    expect(screen.getByText('Springfield, BC')).toBeTruthy()
    expect(screen.getByText('jane@example.test')).toBeTruthy()
    expect(screen.queryByText(/tax/i)).toBeNull()
  })

  it('shows New applications first and the others under their own filter', async () => {
    vi.mocked(getFleetApplications).mockResolvedValue([
      app({ _id: 'a1', companyName: 'New Co' }),
      app({ _id: 'a2', companyName: 'Done Co', status: 'approved' }),
    ])
    renderPanel()
    expect(await screen.findByText('New Co')).toBeTruthy()
    expect(screen.queryByText('Done Co')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Approved \(1\)/ }))
    expect(screen.getByText('Done Co')).toBeTruthy()
    expect(screen.queryByText('New Co')).toBeNull()
  })

  it('approves from the list', async () => {
    vi.mocked(getFleetApplications).mockResolvedValue([app()])
    vi.mocked(updateFleetApplication).mockResolvedValue(app({ status: 'approved' }))
    renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }))
    await waitFor(() => expect(updateFleetApplication).toHaveBeenCalledWith('a1', { status: 'approved' }))
  })

  it('flags an application whose email could not be fully read', async () => {
    vi.mocked(getFleetApplications).mockResolvedValue([app({ warnings: ['Missing Company name'], companyName: '' })])
    renderPanel()
    expect(await screen.findByText('Check details')).toBeTruthy()
  })

  it('hides the action buttons for a user who can only read', async () => {
    vi.mocked(can).mockImplementation((_path, action) => action === 'read')
    vi.mocked(getFleetApplications).mockResolvedValue([app()])
    renderPanel()
    await screen.findByText('Example Haulage Ltd')
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Reject' })).toBeNull()
  })

  it('saves notes from the details dialog', async () => {
    vi.mocked(getFleetApplications).mockResolvedValue([app()])
    vi.mocked(updateFleetApplication).mockResolvedValue(app({ notes: 'Called them' }))
    renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: 'Details' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Notes'), { target: { value: 'Called them' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save notes' }))
    await waitFor(() => expect(updateFleetApplication).toHaveBeenCalledWith('a1', { notes: 'Called them' }))
  })

  it('shows an empty message', async () => {
    vi.mocked(getFleetApplications).mockResolvedValue([])
    renderPanel()
    expect(await screen.findByText('No applications found.')).toBeTruthy()
  })

  describe('mailbox status line', () => {
    it('says the check is off when no mailbox is set up', async () => {
      vi.mocked(getFleetApplications).mockResolvedValue([])
      vi.mocked(getMailboxStatus).mockResolvedValue({ ...WORKING, configured: false, lastCheckedAt: null, ok: null })
      renderPanel()
      expect(await screen.findByText(/Mailbox check is off/)).toBeTruthy()
    })

    it('shows the last check and what it found when working', async () => {
      vi.mocked(getFleetApplications).mockResolvedValue([])
      renderPanel()
      expect(await screen.findByText(/Mailbox check working.*1 new, 4 already seen/)).toBeTruthy()
    })

    it('shows the reason when the mailbox cannot be read', async () => {
      vi.mocked(getFleetApplications).mockResolvedValue([])
      vi.mocked(getMailboxStatus).mockResolvedValue({
        ...WORKING,
        ok: false,
        error: 'Microsoft refused access to the mailbox (403). The app needs permission to read this mailbox.',
      })
      renderPanel()
      expect(await screen.findByText(/Last mailbox check failed.*refused access to the mailbox \(403\)/)).toBeTruthy()
    })
  })
})
