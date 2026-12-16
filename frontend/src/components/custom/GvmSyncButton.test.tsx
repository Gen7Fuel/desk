// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GvmSyncButton } from './GvmSyncButton'
import { getGvmSync, startGvmSync } from '@/lib/fleet-card-api'

vi.mock('@/lib/fleet-card-api', () => ({
  startGvmSync: vi.fn(),
  getGvmSync: vi.fn(),
}))

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

describe('GvmSyncButton', () => {
  it.each([
    [7, '7 removed, '],
    [0, '0 removed, '],
    [undefined, ''],
  ])('reports result with removal count %s', async (removed, removalMessage) => {
    const summary = { created: 2, updated: 3, gvmCards: 10, review: 1 }
    vi.mocked(startGvmSync).mockResolvedValue('job-1')
    vi.mocked(getGvmSync).mockResolvedValue({
      jobId: 'job-1',
      state: 'completed',
      summary: removed === undefined ? summary : { ...summary, removed },
      error: null,
    })
    const onFinished = vi.fn()
    const queryClient = new QueryClient()

    render(
      <QueryClientProvider client={queryClient}>
        <GvmSyncButton onFinished={onFinished} />
      </QueryClientProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Sync from GVM' }))

    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toBe(
        `2 added, 3 updated, ${removalMessage}1 to review`,
      )
      expect(onFinished).toHaveBeenCalledOnce()
    })
    expect(getGvmSync).toHaveBeenCalledWith('job-1')
  })
})
