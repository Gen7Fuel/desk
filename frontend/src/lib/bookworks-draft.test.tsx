// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { BookworksDraft } from '@/components/custom/BookworksDraft'
import { inspectInvoiceText } from '@/lib/bookworks-pdf'

const { api, inspect } = vi.hoisted(() => ({
  api: {
    context: vi.fn(),
    vendors: vi.fn(),
    saveMapping: vi.fn(),
    preview: vi.fn(),
    createDraft: vi.fn(),
  },
  inspect: vi.fn(),
}))
vi.mock('@/lib/bookworks-api', () => ({ bookworksIntacct: api }))
vi.mock('@/lib/bookworks-pdf', async (original) => ({
  ...(await original<{ inspectInvoiceText: typeof inspectInvoiceText }>()),
  inspectBookworksPdf: inspect,
}))
const invoice = {
  id: 501,
  invoiceNumber: 'TEST-501',
  vendorCode: 'EXAMPLE',
  vendorName: 'Example',
  posted: true,
  totalAmount: 113,
  invoiceDate: '2026-10-20',
  dueDate: '2026-10-28',
  discountDate: null,
  description: '',
  distributions: [],
}
const vendor = { id: 'V001', key: '11', name: 'Example Ltd' }
const mapping = { vendorId: vendor.id, vendorName: vendor.name }
const preview = {
  hash: 'a'.repeat(64),
  invoiceId: 501,
  invoiceNumber: 'TEST-501',
  vendor,
  cogsType: 'fuel',
  cogsAccount: '50200',
  entityId: 'A210',
  company: 'Gen7 LP',
  currency: 'CAD',
  costCents: 10000,
  hstCents: 1300,
  hstAccount: '20302',
  totalCents: 11300,
  invoiceDate: '2026-10-20',
  postingDate: '2026-10-20',
  dueDate: '2026-10-28',
}
const context = {
  mapping,
  entry: null,
  entityId: 'A210',
  company: 'Gen7 LP',
}
beforeEach(() => {
  vi.resetAllMocks()
  api.context.mockResolvedValue(context)
  api.vendors.mockResolvedValue({ vendors: [vendor], hasMore: false })
  api.saveMapping.mockResolvedValue(mapping)
  api.preview.mockResolvedValue(preview)
  api.createDraft.mockResolvedValue({
    billKey: '9001',
    alreadyCreated: false,
    entityId: 'A210',
    state: 'draft',
  })
})
afterEach(cleanup)
async function ready() {
  await waitFor(
    () => expect(screen.getByLabelText<HTMLSelectElement>('COGS account')).toBeTruthy(),
    { timeout: 5000 },
  )
}
const upload = () =>
  fireEvent.change(screen.getByLabelText('Invoice PDF (optional)'), {
    target: {
      files: [
        new File(['synthetic'], 'invoice.pdf', { type: 'application/pdf' }),
      ],
    },
  })
it('defaults to Fuel and requires an explicit preview and create action', async () => {
  render(<BookworksDraft entityId="A210" invoice={invoice} />)
  await ready()
  expect(screen.getByText(/A210 · Gen7 LP · CAD/)).toBeTruthy()
  expect(screen.getByLabelText<HTMLSelectElement>('COGS account').value).toBe('fuel')
  expect(api.createDraft).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole<HTMLButtonElement>('button', { name: 'Preview draft' }))
  await waitFor(() =>
    expect(screen.getByText('Accounts Payable — vendor default')).toBeTruthy(),
  )
  expect(screen.getByText('HST — 20302')).toBeTruthy()
  expect(screen.getByText('113.00')).toBeTruthy()
  expect(
    screen.getByText(/unposted for review in Intacct \(A210 · Gen7 LP\)/),
  ).toBeTruthy()
  fireEvent.click(
    screen.getByRole<HTMLButtonElement>('button', { name: 'Create draft in production Intacct' }),
  )
  await waitFor(() =>
    expect(screen.getByText(/Intacct draft reference: 9001/)).toBeTruthy(),
  )
  expect(screen.getByText(/Draft 9001 created in A210/)).toBeTruthy()
  expect(api.createDraft).toHaveBeenCalledWith('A210', 501, 'fuel', preview.hash)
  expect(
    screen.queryByRole('button', { name: 'Create draft in production Intacct' }),
  ).toBeNull()
})
it('requires a saved vendor mapping before previewing', async () => {
  api.context.mockResolvedValue({ ...context, mapping: null })
  render(<BookworksDraft entityId="A210" invoice={invoice} />)
  const search = await screen.findByLabelText('Intacct vendor name')
  expect(screen.queryByRole('button', { name: 'Preview draft' })).toBeNull()
  fireEvent.change(search, {
    target: { value: 'Example' },
  })
  fireEvent.click(screen.getByRole<HTMLButtonElement>('button', { name: 'Find vendors' }))
  await waitFor(() =>
    expect(screen.getByRole('option', { name: /V001/ })).toBeTruthy(),
  )
  fireEvent.change(screen.getByLabelText('Intacct vendor'), {
    target: { value: 'V001' },
  })
  fireEvent.click(screen.getByRole<HTMLButtonElement>('button', { name: 'Save vendor mapping' }))
  await waitFor(() => expect(api.saveMapping).toHaveBeenCalledWith('A210', 501, 'V001'))
  await waitFor(() =>
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Preview draft' }).disabled).toBe(
      false,
    ),
  )
})
it('blocks draft actions when setup returns a different destination', async () => {
  render(<BookworksDraft entityId="T010" invoice={invoice} />)
  expect(
    await screen.findByText(/returned a different Intacct entity/),
  ).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Find vendors' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Preview draft' })).toBeNull()
  expect(api.context).toHaveBeenCalledWith('T010', 501, expect.any(AbortSignal))
})
it('blocks creation when a preview returns a different destination', async () => {
  api.preview.mockResolvedValue({ ...preview, entityId: 'T010' })
  render(<BookworksDraft entityId="A210" invoice={invoice} />)
  await ready()
  fireEvent.click(screen.getByRole('button', { name: 'Preview draft' }))
  expect(await screen.findByText(/preview for a different Intacct entity/)).toBeTruthy()
  expect(
    screen.queryByRole('button', { name: 'Create draft in production Intacct' }),
  ).toBeNull()
  expect(api.createDraft).not.toHaveBeenCalled()
})
it('blocks creation when a preview has HST without the destination account', async () => {
  api.preview.mockResolvedValue({ ...preview, hstAccount: undefined })
  render(<BookworksDraft entityId="A210" invoice={invoice} />)
  await ready()
  fireEvent.click(screen.getByRole('button', { name: 'Preview draft' }))
  expect(await screen.findByText(/missing the Intacct HST account/)).toBeTruthy()
  expect(
    screen.queryByRole('button', { name: 'Create draft in production Intacct' }),
  ).toBeNull()
  expect(api.createDraft).not.toHaveBeenCalled()
})
it('blocks unposted invoices', async () => {
  render(<BookworksDraft entityId="A210" invoice={{ ...invoice, posted: false }} />)
  await waitFor(() =>
    expect(
      screen.getByText(
        'Only posted Bookworks invoices can be sent to Intacct.',
      ),
    ).toBeTruthy(),
  )
  expect(screen.queryByRole('button', { name: 'Preview draft' })).toBeNull()
})
it.each([
  [true, 'fuel'],
  [false, 'freight'],
])(
  'suggests an account using matching PDF text (litre=%s)',
  async (hasLitre, account) => {
    inspect.mockResolvedValue({ hasText: true, matchesInvoice: true, hasLitre })
    render(<BookworksDraft entityId="A210" invoice={invoice} />)
    await ready()
    upload()
    await waitFor(() =>
      expect(screen.getByLabelText<HTMLSelectElement>('COGS account').value).toBe(account),
    )
    await waitFor(() =>
      expect(screen.getByText(/you can override it/)).toBeTruthy(),
    )
    fireEvent.change(screen.getByLabelText<HTMLSelectElement>('COGS account'), {
      target: { value: account === 'fuel' ? 'freight' : 'fuel' },
    })
    expect(screen.getByLabelText<HTMLSelectElement>('COGS account').value).not.toBe(account)
  },
)
it('keeps Fuel for scanned PDFs and blocks a mismatched PDF', async () => {
  inspect
    .mockResolvedValueOnce({
      hasText: false,
      matchesInvoice: false,
      hasLitre: false,
    })
    .mockResolvedValueOnce({
      hasText: true,
      matchesInvoice: false,
      hasLitre: true,
    })
  render(<BookworksDraft entityId="A210" invoice={invoice} />)
  await ready()
  upload()
  await waitFor(() => expect(screen.getByText(/no readable text/)).toBeTruthy())
  expect(screen.getByLabelText<HTMLSelectElement>('COGS account').value).toBe('fuel')
  upload()
  await waitFor(() =>
    expect(
      screen.getByText(/does not contain the selected invoice number/),
    ).toBeTruthy(),
  )
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Preview draft' }).disabled).toBe(
    true,
  )
  fireEvent.click(screen.getByRole<HTMLButtonElement>('button', { name: 'Clear PDF suggestion' }))
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Preview draft' }).disabled).toBe(
    false,
  )
})
it('invalidates the preview when COGS changes', async () => {
  render(<BookworksDraft entityId="A210" invoice={invoice} />)
  await ready()
  fireEvent.click(screen.getByRole<HTMLButtonElement>('button', { name: 'Preview draft' }))
  await waitFor(() =>
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Create draft in production Intacct' }),
    ).toBeTruthy(),
  )
  fireEvent.click(screen.getByRole('button', { name: 'Change coding' }))
  fireEvent.change(screen.getByLabelText<HTMLSelectElement>('COGS account'), {
    target: { value: 'freight' },
  })
  expect(
    screen.queryByRole('button', { name: 'Create draft in production Intacct' }),
  ).toBeNull()
  expect(api.createDraft).not.toHaveBeenCalled()
})
const withBill = (billState?: string) =>
  api.context.mockResolvedValue({
    ...context,
    entry: { status: 'created', billKey: '9001', entityId: 'A210', billState },
  })
it.each([
  ['draft', /Draft \(not posted\)/],
  ['posted', /· Posted/],
  ['paid', /· Paid/],
  ['unknown', /Status could not be checked right now/],
])('shows the bill as %s from Intacct and does not offer a new draft', async (state, text) => {
  withBill(state)
  render(<BookworksDraft entityId="A210" invoice={invoice} />)
  await waitFor(() => expect(screen.getByText(text)).toBeTruthy())
  expect(screen.queryByRole('button', { name: 'Preview draft' })).toBeNull()
})
it('says a draft was deleted in Intacct and lets it be previewed and created again', async () => {
  withBill('deleted')
  render(<BookworksDraft entityId="A210" invoice={invoice} />)
  await ready()
  expect(screen.getByText('Draft deleted in Intacct')).toBeTruthy()
  expect(screen.queryByText(/Intacct draft reference/)).toBeNull()
  fireEvent.click(screen.getByRole<HTMLButtonElement>('button', { name: 'Preview draft' }))
  await waitFor(() =>
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Create draft in production Intacct' }),
    ).toBeTruthy(),
  )
})
it('refreshes creation status after an ambiguous failure', async () => {
  api.createDraft.mockRejectedValue(new Error('Check Intacct before retrying'))
  render(<BookworksDraft entityId="A210" invoice={invoice} />)
  await ready()
  fireEvent.click(screen.getByRole<HTMLButtonElement>('button', { name: 'Preview draft' }))
  await waitFor(() =>
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Create draft in production Intacct' }),
    ).toBeTruthy(),
  )
  api.context.mockResolvedValue({
    ...context,
    entry: { status: 'uncertain', billKey: null, entityId: 'A210' },
  })
  fireEvent.click(
    screen.getByRole<HTMLButtonElement>('button', { name: 'Create draft in production Intacct' }),
  )
  await waitFor(() =>
    expect(screen.getByText(/A creation attempt is in progress/)).toBeTruthy(),
  )
  expect(screen.queryByRole('button', { name: 'Preview draft' })).toBeNull()
})
it('detects litre anywhere in PDF text and normalizes invoice-number whitespace', () => {
  expect(inspectInvoiceText('IN 501 quantity per LITRE', 'IN501')).toEqual({
    hasText: true,
    hasLitre: true,
    matchesInvoice: true,
  })
  expect(inspectInvoiceText('', 'IN501').hasText).toBe(false)
})

it('shows freight and adjustment lines and the records combined on the bill', async () => {
  api.preview.mockResolvedValue({
    ...preview,
    totalCents: 13800,
    recordIds: [501, 502],
    extraLines: [
      { kind: 'freight', account: '51050', cents: 2000 },
      { kind: 'adjustment', account: '51050', cents: 500 },
    ],
  })
  render(<BookworksDraft entityId="A210" invoice={invoice} />)
  await ready()
  fireEvent.click(screen.getByRole<HTMLButtonElement>('button', { name: 'Preview draft' }))
  await waitFor(() => expect(screen.getByText('Freight — 51050')).toBeTruthy())
  expect(screen.getByText('Adjustment — 51050')).toBeTruthy()
  expect(screen.getByText(/combines BookWorks records #501, #502/)).toBeTruthy()
})
