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
import { FleetApplicationsPanel } from './FleetApplicationsPanel'
import type { FleetApplication } from '@/lib/fleet-application-api'
import {
  DecisionError,
  clearFleetApplication,
  decideFleetApplication,
  getFleetApplications,
  getMailboxStatus,
  updateFleetApplication,
} from '@/lib/fleet-application-api'
import { can } from '@/lib/permissions'

vi.mock('@/lib/permissions', () => ({ can: vi.fn(() => true) }))
vi.mock('@/lib/fleet-application-api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getFleetApplications: vi.fn(),
  clearFleetApplication: vi.fn(),
  decideFleetApplication: vi.fn(),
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
    sageCustomerId: '',
    address: '',
    province: '',
    csoCustomerNumber: '',
    csoCreatedAt: null,
    welcomeEmail: { state: 'none', sentAt: null, error: '' },
    emailsSent: { approved: null, declined: null, extended: null },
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
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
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

  function fillAddress(dialog: HTMLElement) {
    fireEvent.change(within(dialog).getByLabelText(/Address/), {
      target: { value: '12 Main St' },
    })
    fireEvent.change(within(dialog).getByLabelText('Province'), {
      target: { value: 'Ontario' },
    })
  }

  it('asks to confirm before doing anything, and approves only after Confirm', async () => {
    vi.mocked(getFleetApplications).mockResolvedValue([app()])
    vi.mocked(decideFleetApplication).mockResolvedValue(
      app({ status: 'approved' }),
    )
    renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }))

    const dialog = await screen.findByRole('dialog')
    expect(
      within(dialog).getByText(/create the customer in Sage Intacct and in/),
    ).toBeTruthy()
    expect(within(dialog).getByText(/from ar@gen7fuel.com/)).toBeTruthy()
    expect(decideFleetApplication).not.toHaveBeenCalled()

    // Address and province are needed for CStoreOffice, so Confirm waits for them.
    const confirm = within(dialog).getByRole('button', { name: 'Yes, approve' })
    expect((confirm as HTMLButtonElement).disabled).toBe(true)
    fillAddress(dialog)
    expect((confirm as HTMLButtonElement).disabled).toBe(false)

    fireEvent.click(confirm)
    await waitFor(() =>
      expect(decideFleetApplication).toHaveBeenCalledWith('a1', 'approve', {
        linkExisting: false,
        address: '12 Main St',
        province: 'Ontario',
      }),
    )
  })

  it('does not ask for an address once the CStoreOffice customer exists', async () => {
    vi.mocked(getFleetApplications).mockResolvedValue([
      app({
        sageCustomerId: 'C00411',
        csoCreatedAt: '2026-12-18T15:00:00.000Z',
      }),
    ])
    renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).queryByLabelText(/Address/)).toBeNull()
    expect(
      within(dialog).getByRole<HTMLButtonElement>('button', {
        name: 'Yes, approve',
      }).disabled,
    ).toBe(false)
  })

  it('when CStoreOffice fails after Sage, says so and keeps what was typed for the retry', async () => {
    vi.mocked(getFleetApplications).mockResolvedValue([app()])
    vi.mocked(decideFleetApplication).mockRejectedValueOnce(
      Object.assign(new DecisionError('CStoreOffice: login failed'), {
        code: 'cso_failed',
        sageCustomerId: 'C00411',
      }),
    )
    renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }))
    const dialog = await screen.findByRole('dialog')
    fillAddress(dialog)
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Yes, approve' }),
    )

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toMatch(/login failed/)
    expect(alert.textContent).toMatch(/C00411.*no email was sent/)
    expect(
      within(dialog).getByLabelText<HTMLInputElement>(/Address/).value,
    ).toBe('12 Main St')
    expect(within(dialog).getByRole('button', { name: 'Retry' })).toBeTruthy()
  })

  it('does nothing when the confirmation is cancelled', async () => {
    vi.mocked(getFleetApplications).mockResolvedValue([app()])
    renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: 'Decline' }))
    const dialog = await screen.findByRole('dialog')
    expect(
      within(dialog).getByText(/Nothing is changed in Sage Intacct/),
    ).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(decideFleetApplication).not.toHaveBeenCalled()
  })

  it('extends with a confirmation that says Sage is untouched', async () => {
    vi.mocked(getFleetApplications).mockResolvedValue([app()])
    vi.mocked(decideFleetApplication).mockResolvedValue(
      app({ status: 'extended' }),
    )
    renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: 'Extend' }))
    const dialog = await screen.findByRole('dialog')
    expect(
      within(dialog).getByText(/Nothing is changed in Sage Intacct/),
    ).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Yes, extend' }))
    await waitFor(() =>
      expect(decideFleetApplication).toHaveBeenCalledWith('a1', 'extend', {
        linkExisting: false,
        address: '',
        province: '',
      }),
    )
  })

  it('offers Approve and Decline, but not Extend again, for an extended application', async () => {
    vi.mocked(getFleetApplications).mockResolvedValue([
      app({ status: 'extended' }),
    ])
    renderPanel()
    fireEvent.click(
      await screen.findByRole('button', { name: /Extended \(1\)/ }),
    )
    expect(screen.getByRole('button', { name: 'Approve' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Decline' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Extend' })).toBeNull()
  })

  it('offers no decision buttons once approved or declined', async () => {
    vi.mocked(getFleetApplications).mockResolvedValue([
      app({ status: 'approved' }),
      app({ _id: 'a2', status: 'declined' }),
    ])
    renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: 'All' }))
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Decline' })).toBeNull()
  })

  it('counts older Rejected applications as Declined', async () => {
    vi.mocked(getFleetApplications).mockResolvedValue([
      app({ status: 'rejected' }),
    ])
    renderPanel()
    expect(
      await screen.findByRole('button', { name: /Declined \(1\)/ }),
    ).toBeTruthy()
  })

  it('asks before linking when the customer already exists in Sage', async () => {
    vi.mocked(getFleetApplications).mockResolvedValue([app()])
    const exists = Object.assign(new DecisionError('exists'), {
      code: 'sage_customer_exists',
      existing: [
        { id: 'C00410', name: 'Example Haulage Ltd', status: 'active' },
      ],
    })
    vi.mocked(decideFleetApplication)
      .mockRejectedValueOnce(exists)
      .mockResolvedValueOnce(app({ status: 'approved' }))
    renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }))
    const approveDialog = await screen.findByRole('dialog')
    fillAddress(approveDialog)
    fireEvent.click(
      within(approveDialog).getByRole('button', { name: 'Yes, approve' }),
    )

    const dialog = await screen.findByText(/already exists in Sage/)
    expect(dialog).toBeTruthy()
    expect(screen.getByText(/C00410/)).toBeTruthy()
    fireEvent.click(
      screen.getByRole('button', { name: 'Link existing and send email' }),
    )
    await waitFor(() =>
      expect(decideFleetApplication).toHaveBeenLastCalledWith('a1', 'approve', {
        linkExisting: true,
        address: '12 Main St',
        province: 'Ontario',
      }),
    )
  })

  it('when the email fails after the Sage customer was created, says so and retries only the email', async () => {
    vi.mocked(getFleetApplications).mockResolvedValue([app()])
    const failed = Object.assign(
      new DecisionError(
        'Microsoft refused permission to send from the ar@ mailbox.',
      ),
      {
        code: 'email_failed',
        sageCustomerId: 'C00411',
      },
    )
    vi.mocked(decideFleetApplication).mockRejectedValueOnce(failed)
    renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }))
    const emailDialog = await screen.findByRole('dialog')
    fillAddress(emailDialog)
    fireEvent.click(
      within(emailDialog).getByRole('button', { name: 'Yes, approve' }),
    )

    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toMatch(/refused permission/)
    expect(screen.getByRole('alert').textContent).toMatch(
      /C00411.*only retries the email/,
    )
    expect(screen.getByRole('button', { name: 'Retry email' })).toBeTruthy()
  })

  it('tells the user the Sage customer exists when only the email is left to send', async () => {
    vi.mocked(getFleetApplications).mockResolvedValue([
      app({
        sageCustomerId: 'C00411',
        csoCreatedAt: '2026-12-18T15:00:00.000Z',
      }),
    ])
    renderPanel()
    expect(
      await screen.findByText(
        /Sage customer C00411 created, CStoreOffice customer created, approval email not sent yet/,
      ),
    ).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
    const dialog = await screen.findByRole('dialog')
    expect(
      within(dialog).getByText(/will only send the approval email/),
    ).toBeTruthy()
  })

  it('shows an error from the server, such as the email not being set up', async () => {
    vi.mocked(getFleetApplications).mockResolvedValue([app()])
    vi.mocked(decideFleetApplication).mockRejectedValue(
      new DecisionError(
        'The email for this decision has not been set up yet, so nothing was done.',
      ),
    )
    renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: 'Extend' }))
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'Yes, extend',
      }),
    )
    expect((await screen.findByRole('alert')).textContent).toMatch(
      /not been set up/,
    )
  })

  it('flags an application whose email could not be fully read', async () => {
    vi.mocked(getFleetApplications).mockResolvedValue([
      app({ warnings: ['Missing Company name'], companyName: '' }),
    ])
    renderPanel()
    expect(await screen.findByText('Check details')).toBeTruthy()
  })

  it('hides the action buttons for a user who can only read', async () => {
    vi.mocked(can).mockImplementation((_path, action) => action === 'read')
    vi.mocked(getFleetApplications).mockResolvedValue([app()])
    renderPanel()
    await screen.findByText('Example Haulage Ltd')
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Decline' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Extend' })).toBeNull()
  })

  it('saves notes from the details dialog', async () => {
    vi.mocked(getFleetApplications).mockResolvedValue([app()])
    vi.mocked(updateFleetApplication).mockResolvedValue(
      app({ notes: 'Called them' }),
    )
    renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: 'Details' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Notes'), {
      target: { value: 'Called them' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save notes' }))
    await waitFor(() =>
      expect(updateFleetApplication).toHaveBeenCalledWith('a1', {
        notes: 'Called them',
      }),
    )
  })

  it('says nothing about the welcome email when it was never switched on', async () => {
    vi.mocked(getFleetApplications).mockResolvedValue([app()])
    renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: 'Details' }))
    expect(screen.queryByText('Welcome email')).toBeNull()
    expect(screen.queryByText(/Welcome email problem/)).toBeNull()
  })

  it('shows when the welcome email was sent', async () => {
    vi.mocked(getFleetApplications).mockResolvedValue([
      app({
        welcomeEmail: {
          state: 'sent',
          sentAt: '2026-12-18T15:05:00.000Z',
          error: '',
        },
      }),
    ])
    renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: 'Details' }))
    expect(await screen.findByText('Welcome email')).toBeTruthy()
    expect(screen.getByText(/^Sent /)).toBeTruthy()
    expect(screen.queryByText(/Welcome email problem/)).toBeNull()
  })

  it('flags a welcome email that failed, with the reason in Details', async () => {
    vi.mocked(getFleetApplications).mockResolvedValue([
      app({
        welcomeEmail: {
          state: 'failed',
          sentAt: null,
          error: 'Microsoft refused permission to send from the ar@ mailbox.',
        },
      }),
    ])
    renderPanel()
    expect(await screen.findByText(/Welcome email problem/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Details' }))
    expect(await screen.findByText(/refused permission/)).toBeTruthy()
    expect(screen.getByText(/Desk will try again/)).toBeTruthy()
  })

  it('warns that an uncertain welcome email may not have been sent', async () => {
    vi.mocked(getFleetApplications).mockResolvedValue([
      app({
        welcomeEmail: {
          state: 'unsure',
          sentAt: null,
          error: 'Check the ar@ Sent Items before sending it again.',
        },
      }),
    ])
    renderPanel()
    expect(await screen.findByText(/Welcome email problem/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Details' }))
    expect(await screen.findByText(/May not have been sent/)).toBeTruthy()
  })

  it('clears a line only after confirming', async () => {
    vi.mocked(getFleetApplications).mockResolvedValue([app()])
    vi.mocked(clearFleetApplication).mockResolvedValue(undefined)
    renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: 'Clear' }))
    expect(screen.getByText(/No email is sent/)).toBeTruthy()
    expect(clearFleetApplication).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Yes, clear' }))
    await waitFor(() =>
      expect(clearFleetApplication).toHaveBeenCalledWith('a1'),
    )
    expect(decideFleetApplication).not.toHaveBeenCalled()
  })

  it('does not clear when cancelled', async () => {
    vi.mocked(getFleetApplications).mockResolvedValue([app()])
    renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: 'Clear' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(clearFleetApplication).not.toHaveBeenCalled()
  })

  it('offers no Clear button to a user who can only read', async () => {
    vi.mocked(can).mockReturnValue(false)
    vi.mocked(getFleetApplications).mockResolvedValue([app()])
    renderPanel()
    expect(await screen.findByText('Example Haulage Ltd')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull()
  })

  it('shows an empty message', async () => {
    vi.mocked(getFleetApplications).mockResolvedValue([])
    renderPanel()
    expect(await screen.findByText('No applications found.')).toBeTruthy()
  })

  describe('mailbox status line', () => {
    it('says the check is off when no mailbox is set up', async () => {
      vi.mocked(getFleetApplications).mockResolvedValue([])
      vi.mocked(getMailboxStatus).mockResolvedValue({
        ...WORKING,
        configured: false,
        lastCheckedAt: null,
        ok: null,
      })
      renderPanel()
      expect(await screen.findByText(/Mailbox check is off/)).toBeTruthy()
    })

    it('shows the last check and what it found when working', async () => {
      vi.mocked(getFleetApplications).mockResolvedValue([])
      renderPanel()
      expect(
        await screen.findByText(/Mailbox check working.*1 new, 4 already seen/),
      ).toBeTruthy()
    })

    it('shows the reason when the mailbox cannot be read', async () => {
      vi.mocked(getFleetApplications).mockResolvedValue([])
      vi.mocked(getMailboxStatus).mockResolvedValue({
        ...WORKING,
        ok: false,
        error:
          'Microsoft refused access to the mailbox (403). The app needs permission to read this mailbox.',
      })
      renderPanel()
      expect(
        await screen.findByText(
          /Last mailbox check failed.*refused access to the mailbox \(403\)/,
        ),
      ).toBeTruthy()
    })
  })
})
