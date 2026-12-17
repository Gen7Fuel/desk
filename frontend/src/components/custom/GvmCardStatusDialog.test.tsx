// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GvmCardStatusDialog } from './GvmCardStatusDialog'
import type { FleetCard, GvmCardStatusChange } from '@/lib/fleet-card-api'
import { changeGvmCardStatus, getGvmCardStatus, verifyGvmCardStatus } from '@/lib/fleet-card-api'

vi.mock('@/lib/fleet-card-api', () => ({
  changeGvmCardStatus: vi.fn(),
  getGvmCardStatus: vi.fn(),
  verifyGvmCardStatus: vi.fn(),
}))

const card: FleetCard = {
  _id: 'test-card',
  fleetCardNumber: '1234567890123456',
  customerName: 'Test account',
  driverName: '',
  vehicleMakeModel: '',
  numberPlate: '',
  status: 'active',
  notes: '',
  site: '',
}

const queued: GvmCardStatusChange = {
  requestId: 'test-request',
  requestedStatus: 'inactive',
  requestedAt: '2026-12-17T15:00:00.000Z',
  state: 'queued',
}

function openDialog(selected: FleetCard = card) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <GvmCardStatusDialog card={selected} onClose={vi.fn()} />
    </QueryClientProvider>,
  )
  return queryClient
}

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

describe('GvmCardStatusDialog', () => {
  it('shows pending until the worker verifies GVM and refreshes the Fleet list once verified', async () => {
    vi.mocked(getGvmCardStatus).mockResolvedValueOnce(null).mockResolvedValue({
      ...queued,
      state: 'verified',
      observedStatus: 'inactive',
      verifiedAt: '2026-12-17T15:00:03.000Z',
    })
    vi.mocked(changeGvmCardStatus).mockResolvedValue(queued)
    const queryClient = openDialog()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

    fireEvent.click(await screen.findByRole('button', { name: 'Deactivate in GVM' }))
    fireEvent.click(screen.getByRole('button', { name: 'Yes, deactivate' }))
    await screen.findByText('Pending')
    expect(screen.queryByText('Verified in GVM')).toBeNull()
    expect(screen.getByRole('dialog').textContent).not.toContain(card.fleetCardNumber)
    expect(changeGvmCardStatus).toHaveBeenCalledWith(card._id, 'inactive')

    await queryClient.invalidateQueries({ queryKey: ['gvm-fleet-card-status', card._id] })
    await screen.findByText('Verified in GVM')
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['fleet-cards'] }))
  })

  it('sends nothing until deactivation is confirmed, and nothing if it is cancelled', async () => {
    vi.mocked(getGvmCardStatus).mockResolvedValue(null)
    vi.mocked(changeGvmCardStatus).mockResolvedValue(queued)
    openDialog()

    fireEvent.click(await screen.findByRole('button', { name: 'Deactivate in GVM' }))
    screen.getByText('Are you sure you want to deactivate this card?')
    expect(screen.queryByRole('button', { name: 'Activate in GVM' })).toBeNull()
    expect(changeGvmCardStatus).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByText('Are you sure you want to deactivate this card?')).toBeNull()
    expect(changeGvmCardStatus).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Deactivate in GVM' }))
    fireEvent.click(screen.getByRole('button', { name: 'Yes, deactivate' }))
    await waitFor(() => expect(changeGvmCardStatus).toHaveBeenCalledTimes(1))
    expect(changeGvmCardStatus).toHaveBeenCalledWith(card._id, 'inactive')
  })

  it('activates without a confirmation step', async () => {
    vi.mocked(getGvmCardStatus).mockResolvedValue(null)
    vi.mocked(changeGvmCardStatus).mockResolvedValue({ ...queued, requestedStatus: 'active' })
    openDialog({ ...card, status: 'inactive' })

    fireEvent.click(await screen.findByRole('button', { name: 'Activate in GVM' }))
    await waitFor(() => expect(changeGvmCardStatus).toHaveBeenCalledWith(card._id, 'active'))
  })

  it('asks for a read-only recheck after an uncertain result', async () => {
    vi.mocked(getGvmCardStatus).mockResolvedValue({ ...queued, state: 'needs_verification' })
    vi.mocked(verifyGvmCardStatus).mockResolvedValue({ ...queued, state: 'queued' })
    openDialog()

    await screen.findByText('Needs verification')
    expect(screen.queryByRole('button', { name: 'Deactivate in GVM' })).toBeNull()
    fireEvent.click(await screen.findByRole('button', { name: 'Check GVM again' }))
    await waitFor(() => expect(verifyGvmCardStatus).toHaveBeenCalledWith(card._id))
    expect(changeGvmCardStatus).not.toHaveBeenCalled()
  })

  it('shows saved results for a protected card without offering status changes', async () => {
    vi.mocked(getGvmCardStatus).mockResolvedValue(null)
    openDialog({ ...card, status: 'stolen' })

    await screen.findByText('No GVM status request yet.')
    expect(screen.queryByRole('button', { name: 'Activate in GVM' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Deactivate in GVM' })).toBeNull()
  })
})
