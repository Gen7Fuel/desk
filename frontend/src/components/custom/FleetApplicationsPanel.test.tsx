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
  ApprovalEmailError,
  DecisionError,
  checkGvmCards,
  clearFleetApplication,
  decideFleetApplication,
  getFleetApplications,
  getGvmAccounts,
  getMailboxStatus,
  getStations,
  sendApprovalEmail,
  updateFleetApplication,
} from '@/lib/fleet-application-api'
import { can } from '@/lib/permissions'

vi.mock('@/lib/permissions', () => ({ can: vi.fn(() => true) }))
vi.mock('@/lib/fleet-application-api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getFleetApplications: vi.fn(),
  checkGvmCards: vi.fn(),
  getGvmAccounts: vi.fn(),
  getStations: vi.fn(),
  clearFleetApplication: vi.fn(),
  decideFleetApplication: vi.fn(),
  getMailboxStatus: vi.fn(),
  sendApprovalEmail: vi.fn(),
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

// Card details already typed, so only the address is left to fill in.
const READY = {
  station: 'Springfield',
  creditLimit: null,
  gvmAccount: 'Example Haulage',
  cards: [
    {
      number: '7776890000001901',
      driverName: 'Jane',
      vehicle: '',
      makeModel: '',
      gvmCreatedAt: null,
    },
  ],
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
  vi.mocked(getGvmAccounts).mockResolvedValue(['Example Haulage', 'Other Co'])
  vi.mocked(checkGvmCards).mockImplementation(async (endings) =>
    endings.map((ending) => ({
      ending,
      number: ending,
      state: 'free' as const,
    })),
  )
  vi.mocked(getStations).mockResolvedValue([
    { stationName: 'Rankin', csoCode: '30901' },
    { stationName: 'Springfield', csoCode: '30900' },
  ])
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
    vi.mocked(getFleetApplications).mockResolvedValue([
      app({ approval: READY }),
    ])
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
    await waitFor(() =>
      expect((confirm as HTMLButtonElement).disabled).toBe(false),
    )

    fireEvent.click(confirm)
    await waitFor(() =>
      expect(decideFleetApplication).toHaveBeenCalledWith(
        'a1',
        'approve',
        expect.objectContaining({
          linkExisting: false,
          address: '12 Main St',
          province: 'Ontario',
        }),
      ),
    )
  })

  it('does not ask for an address once the CStoreOffice customer exists', async () => {
    vi.mocked(getFleetApplications).mockResolvedValue([
      app({
        sageCustomerId: 'C00411',
        csoCreatedAt: '2026-12-18T15:00:00.000Z',
        approval: READY,
      }),
    ])
    renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).queryByLabelText(/Address/)).toBeNull()
    await within(dialog).findByRole('option', { name: 'Rankin' })
    await waitFor(() =>
      expect(
        within(dialog).getByRole<HTMLButtonElement>('button', {
          name: 'Yes, approve',
        }).disabled,
      ).toBe(false),
    )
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
    vi.mocked(getFleetApplications).mockResolvedValue([
      app({ approval: READY }),
    ])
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
      expect(decideFleetApplication).toHaveBeenLastCalledWith(
        'a1',
        'approve',
        expect.objectContaining({
          linkExisting: true,
          address: '12 Main St',
          province: 'Ontario',
        }),
      ),
    )
  })

  it('tells the user the Sage customer exists when only the email is left to send', async () => {
    vi.mocked(getFleetApplications).mockResolvedValue([
      app({
        sageCustomerId: 'C00411',
        csoCreatedAt: '2026-12-18T15:00:00.000Z',
      }),
    ])
    renderPanel()
    const steps = within(await screen.findByLabelText('Approval progress'))
    expect(
      steps.getByText(/Sage Intacct customer created \(C00411\)/),
    ).toBeTruthy()
    expect(steps.getByText(/CStoreOffice customer created/)).toBeTruthy()
    expect(steps.getByText('Approval email')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
    const dialog = await screen.findByRole('dialog')
    expect(
      within(dialog).getByText(/create any missing GVM cards/),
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

  async function openApproval() {
    vi.mocked(getFleetApplications).mockResolvedValue([app()])
    vi.mocked(decideFleetApplication).mockResolvedValue(app())
    renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }))
    const dialog = await screen.findByRole('dialog')
    fillAddress(dialog)
    await within(dialog).findByRole('option', { name: 'Rankin' })
    fireEvent.change(within(dialog).getByLabelText('Station'), {
      target: { value: 'Springfield' },
    })
    return dialog
  }

  it('can approve with no cards at all', async () => {
    const dialog = await openApproval()
    fireEvent.change(within(dialog).getByLabelText('GVM account'), {
      target: { value: 'Example Haulage' },
    })
    const confirm = within(dialog).getByRole<HTMLButtonElement>('button', {
      name: 'Yes, approve',
    })
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Remove card 1' }),
    )
    expect(within(dialog).getByText(/No cards\./)).toBeTruthy()
    await waitFor(() => expect(confirm.disabled).toBe(false))
    fireEvent.click(confirm)
    await waitFor(() =>
      expect(decideFleetApplication).toHaveBeenCalledWith(
        'a1',
        'approve',
        expect.objectContaining({
          approval: expect.objectContaining({
            cards: [],
            gvmAccount: 'Example Haulage',
            newGvmAccount: false,
          }),
        }),
      ),
    )
    expect(checkGvmCards).not.toHaveBeenCalled()
  })

  it('creates a new GVM account from a typed name', async () => {
    const dialog = await openApproval()
    fireEvent.click(within(dialog).getByLabelText('Create a new account'))
    const name = within(dialog).getByLabelText(
      'New GVM account name',
    )
    expect(name.value).toBe('Example Haulage Ltd')
    fireEvent.change(name, { target: { value: 'Brand New Haulage' } })
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Remove card 1' }),
    )
    const confirm = within(dialog).getByRole<HTMLButtonElement>('button', {
      name: 'Yes, approve',
    })
    await waitFor(() => expect(confirm.disabled).toBe(false))
    fireEvent.click(confirm)
    await waitFor(() =>
      expect(decideFleetApplication).toHaveBeenCalledWith(
        'a1',
        'approve',
        expect.objectContaining({
          approval: expect.objectContaining({
            gvmAccount: 'Brand New Haulage',
            newGvmAccount: true,
          }),
        }),
      ),
    )
  })

  it('names the account and blocks the form when a card belongs to another account', async () => {
    vi.mocked(checkGvmCards).mockResolvedValue([
      {
        ending: '1901',
        number: '7776890000001901',
        state: 'other',
        accountName: 'Other Trucking Ltd',
      },
    ])
    const dialog = await openApproval()
    fireEvent.change(within(dialog).getByLabelText('GVM account'), {
      target: { value: 'Example Haulage' },
    })
    fireEvent.change(within(dialog).getByLabelText('Card 1 last digits'), {
      target: { value: '1901' },
    })
    expect(
      await within(dialog).findByText(
        /assigned to another account: Other Trucking Ltd/,
      ),
    ).toBeTruthy()
    const confirm = within(dialog).getByRole<HTMLButtonElement>('button', {
      name: 'Yes, approve',
    })
    expect(confirm.disabled).toBe(true)
    fireEvent.click(confirm)
    expect(decideFleetApplication).not.toHaveBeenCalled()
  })

  it('collects the card details, adding as many cards as needed', async () => {
    vi.mocked(getFleetApplications).mockResolvedValue([app()])
    vi.mocked(decideFleetApplication).mockResolvedValue(app())
    renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }))
    const dialog = await screen.findByRole('dialog')
    const confirm = within(dialog).getByRole<HTMLButtonElement>('button', {
      name: 'Yes, approve',
    })
    const type = (label: string, value: string) =>
      fireEvent.change(within(dialog).getByLabelText(label), {
        target: { value },
      })
    fillAddress(dialog)
    await within(dialog).findByRole('option', { name: 'Example Haulage' })
    await within(dialog).findByRole('option', { name: 'Rankin' })
    expect(confirm.disabled).toBe(true)
    type('Station', 'Springfield')
    type('GVM account', 'Example Haulage')
    type('Weekly credit limit (optional)', '5000')
    type('Card 1 last digits', '1901')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add card' }))
    expect(confirm.disabled).toBe(true)
    type('Card 2 last digits', '12a345')
    // Shown in groups of four from the right; the value sent stays plain digits.
    const second = () =>
      within(dialog).getByLabelText<HTMLInputElement>('Card 2 last digits')
    expect(second().value).toBe('1 2345')
    type('Card 2 last digits', '1234567')
    expect(second().value).toBe('123 4567')
    type('Card 2 last digits', '12345678')
    expect(second().value).toBe('1234 5678')
    type('Card 2 last digits', '12a345')
    await waitFor(() => expect(confirm.disabled).toBe(false))
    fireEvent.click(confirm)
    await waitFor(() =>
      expect(decideFleetApplication).toHaveBeenCalledWith('a1', 'approve', {
        linkExisting: false,
        address: '12 Main St',
        province: 'Ontario',
        approval: {
          station: 'Springfield',
          csoCode: '30900',
          creditLimit: '5000',
          gvmAccount: 'Example Haulage',
          newGvmAccount: false,
          cards: [
            { ending: '1901', driverName: '', vehicle: '', makeModel: '' },
            { ending: '12345', driverName: '', vehicle: '', makeModel: '' },
          ],
        },
      }),
    )
  })

  it('shows progress and hides the buttons while an approval runs', async () => {
    vi.mocked(getFleetApplications).mockResolvedValue([
      app({
        approvalProgress: {
          state: 'running',
          step: 'Creating GVM card 1 of 2',
          error: '',
          updatedAt: new Date().toISOString(),
        },
      }),
    ])
    renderPanel()
    expect(await screen.findByText(/Creating GVM card 1 of 2/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull()
  })

  it('shows why an approval stopped, and keeps created cards fixed on retry', async () => {
    vi.mocked(getFleetApplications).mockResolvedValue([
      app({
        sageCustomerId: 'C00411',
        approval: {
          station: 'Springfield',
          creditLimit: null,
          gvmAccount: 'Example Haulage',
          cards: [
            {
              number: '7776890000001901',
              driverName: 'Jane',
              vehicle: '',
              makeModel: '',
              gvmCreatedAt: '2026-12-18T15:00:00.000Z',
            },
          ],
        },
        approvalProgress: {
          state: 'failed',
          step: '',
          error: 'Card 7776890000001902: GVM: unclear',
          updatedAt: '2026-12-18T15:00:00.000Z',
        },
      }),
    ])
    renderPanel()
    expect(await screen.findByText(/Approval stopped: Card/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
    const dialog = await screen.findByRole('dialog')
    const first =
      within(dialog).getByLabelText<HTMLInputElement>('Card 1 last digits')
    expect(first.value).toBe('1901')
    expect(first.disabled).toBe(true)
  })

  describe('check GVM and send email', () => {
    const stopped = () =>
      app({
        sageCustomerId: 'C00411',
        csoCreatedAt: '2026-12-18T15:00:00.000Z',
        approval: {
          station: 'Springfield',
          creditLimit: null,
          gvmAccount: 'Example Haulage 2',
          newGvmAccount: true,
          gvmAccountReadyAt: '2026-12-18T15:00:00.000Z',
          cards: [
            { number: '7776890000009002', driverName: 'D1', vehicle: '', makeModel: '', gvmCreatedAt: null },
            { number: '7776890000009003', driverName: 'D2', vehicle: '', makeModel: '', gvmCreatedAt: null },
          ],
        },
        approvalProgress: { state: 'failed', step: '', error: 'Card 7776890000009002: GVM: refused', updatedAt: '2026-12-18T15:00:00.000Z' },
      })

    it('is offered only for a stopped approval whose Sage and CStoreOffice steps are done', async () => {
      vi.mocked(getFleetApplications).mockResolvedValue([app()])
      renderPanel()
      await screen.findByText('Example Haulage Ltd')
      expect(screen.queryByRole('button', { name: 'Check GVM and send email' })).toBeNull()
    })

    it('asks first, then sends after the check', async () => {
      vi.mocked(getFleetApplications).mockResolvedValue([stopped()])
      vi.mocked(sendApprovalEmail).mockResolvedValue(stopped())
      renderPanel()
      fireEvent.click(await screen.findByRole('button', { name: 'Check GVM and send email' }))
      const dialog = await screen.findByRole('dialog')
      expect(within(dialog).getByText(/Example Haulage 2/)).toBeTruthy()
      expect(sendApprovalEmail).not.toHaveBeenCalled()
      fireEvent.click(within(dialog).getByRole('button', { name: 'Check GVM and send email' }))
      await waitFor(() => expect(sendApprovalEmail).toHaveBeenCalledWith('a1', { sendPartial: false }))
    })

    it('lists the missing cards and offers to send for the ones that exist', async () => {
      vi.mocked(getFleetApplications).mockResolvedValue([stopped()])
      const failure = Object.assign(new ApprovalEmailError('1 of 2 cards are not on the GVM account'), {
        code: 'cards_missing',
        missing: [{ number: '7776890000009003', accountName: 'Other Co' }],
        confirmed: ['7776890000009002'],
      })
      vi.mocked(sendApprovalEmail).mockRejectedValueOnce(failure).mockResolvedValueOnce(stopped())
      renderPanel()
      fireEvent.click(await screen.findByRole('button', { name: 'Check GVM and send email' }))
      const dialog = await screen.findByRole('dialog')
      fireEvent.click(within(dialog).getByRole('button', { name: 'Check GVM and send email' }))
      expect(await within(dialog).findByText(/is on another account: Other Co/)).toBeTruthy()
      fireEvent.click(within(dialog).getByRole('button', { name: /Send for the 1 card that exist/ }))
      await waitFor(() => expect(sendApprovalEmail).toHaveBeenLastCalledWith('a1', { sendPartial: true }))
    })

    it('offers no send when no card exists', async () => {
      vi.mocked(getFleetApplications).mockResolvedValue([stopped()])
      vi.mocked(sendApprovalEmail).mockRejectedValue(
        Object.assign(new ApprovalEmailError('None of the cards are on the GVM account yet'), { code: 'no_cards', missing: [], confirmed: [] }),
      )
      renderPanel()
      fireEvent.click(await screen.findByRole('button', { name: 'Check GVM and send email' }))
      const dialog = await screen.findByRole('dialog')
      fireEvent.click(within(dialog).getByRole('button', { name: 'Check GVM and send email' }))
      expect(await within(dialog).findByText(/None of the cards are on the GVM account yet/)).toBeTruthy()
      expect(within(dialog).queryByRole('button', { name: /Send|Check GVM/ })).toBeNull()
    })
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

describe('FleetApplicationsPanel approval progress', () => {
  const approved = (over: Record<string, unknown> = {}) =>
    app({
      status: 'approved',
      sageCustomerId: 'C00411',
      csoCustomerNumber: '411',
      csoCreatedAt: '2026-12-21T15:00:00.000Z',
      emailsSent: {
        approved: '2026-12-21T15:05:00.000Z',
        declined: null,
        extended: null,
      },
      approval: {
        station: 'Springfield',
        csoCode: '30900',
        creditLimit: null,
        gvmAccount: 'Example Haulage',
        cards: [
          {
            number: '7776890000001901',
            driverName: 'Jane',
            vehicle: '',
            makeModel: '',
            gvmCreatedAt: '2026-12-21T15:03:00.000Z',
          },
        ],
      },
      ...over,
    })

  it('lists every step done once the approval and the price book push finished', async () => {
    vi.mocked(getFleetApplications).mockResolvedValue([
      approved({
        pricebook: {
          jobId: 'j1',
          state: 'done',
          startedAt: null,
          finishedAt: null,
          warned: false,
          error: '',
        },
      }),
    ])
    renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: /^Approved/ }))
    const steps = within(await screen.findByLabelText('Approval progress'))
    for (const text of [
      /Sage Intacct customer created \(C00411\)/,
      /CStoreOffice customer created \(#411\)/,
      /Price book pushed for Springfield/,
      /GVM cards created \(1 of 1\)/,
      /Approval email sent/,
    ])
      expect(steps.getByText(text)).toBeTruthy()
  })

  it('shows the price book push as running, and keeps following it', async () => {
    vi.mocked(getFleetApplications).mockResolvedValue([
      approved({
        pricebook: {
          jobId: 'j1',
          state: 'running',
          startedAt: null,
          finishedAt: null,
          warned: false,
          error: '',
        },
      }),
    ])
    renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: /^Approved/ }))
    expect(
      await screen.findByText(/Price book push for Springfield is running/),
    ).toBeTruthy()
  })

  it('says plainly when the price book was not pushed', async () => {
    vi.mocked(getFleetApplications).mockResolvedValue([
      approved({
        pricebook: {
          jobId: '',
          state: 'failed',
          startedAt: null,
          finishedAt: null,
          warned: false,
          error: 'not_started',
        },
      }),
    ])
    renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: /^Approved/ }))
    expect(
      await screen.findByText(/Price book was not pushed for Springfield/),
    ).toBeTruthy()
  })
})
