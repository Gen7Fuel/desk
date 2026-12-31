// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { apiFetch } from '../api'
import { Route } from '../../routes/_appbar/_fuel/fuel-invoicing'
import { extractFieldsFromRects } from './pdf-extractor'
import { fuelEntry, fuelInvoice } from './test-fixtures'
import type { ComponentType } from 'react'
import type { FuelInvoiceCustomerMapping } from './customer-mappings-api'

vi.mock('../api', () => ({ apiFetch: vi.fn() }))
vi.mock('../permissions', () => ({
  can: () => true,
  getExternalToken: () => 'hub-test-token',
}))
vi.mock('../log-api', () => ({ createLog: vi.fn().mockResolvedValue({}) }))
vi.mock('./pdf-extractor', () => ({ extractFieldsFromRects: vi.fn() }))
vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: object) => ({
    ...options,
    useLoaderData: () => ({ access_token: 'test-token' }),
  }),
  redirect: vi.fn(),
}))

const Page = (Route as unknown as { component: ComponentType }).component
const hubFetch = vi.fn<typeof fetch>()

function hubMappings(mappings: Array<FuelInvoiceCustomerMapping>) {
  return new Response(JSON.stringify({ mappings }))
}

beforeEach(() => {
  vi.clearAllMocks()
  hubFetch.mockReset().mockResolvedValue(hubMappings([]))
  vi.stubGlobal('fetch', hubFetch)
  vi.mocked(extractFieldsFromRects).mockResolvedValue(fuelInvoice())
  vi.mocked(apiFetch).mockResolvedValue({
    ok: true,
    json: () => Promise.resolve({ 'ia::result': { key: 'test-key' } }),
  } as Response)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

// Every request except the read-only check for an existing invoice.
const writes = () =>
  vi
    .mocked(apiFetch)
    .mock.calls.filter(([path]) => !path.includes('invoice-lookup'))

async function upload() {
  const file = new File(['test'], 'invoice.pdf', { type: 'application/pdf' })
  Object.defineProperty(file, 'arrayBuffer', {
    value: () => Promise.resolve(new ArrayBuffer(1)),
  })
  fireEvent.change(document.getElementById('pdf-upload-input')!, {
    target: { files: [file] },
  })
  await waitFor(() => expect(extractFieldsFromRects).toHaveBeenCalled())
  await screen.findByText('Invoice Details')
}

describe('fuel invoicing submission', () => {
  it('uses the current Hub mapping for both Sage writes on each submission', async () => {
    vi.mocked(extractFieldsFromRects).mockResolvedValue(
      fuelInvoice({ shipTo: 'new  site GEN7 123 Example Road' }),
    )
    hubFetch
      .mockResolvedValueOnce(
        hubMappings([
          { shipToName: 'New Site', customerId: 'C90001' },
          { shipToName: 'New Site Gen7', customerId: 'C90002' },
        ]),
      )
      .mockResolvedValueOnce(
        hubMappings([{ shipToName: 'New Site Gen7', customerId: 'C90003' }]),
      )

    render(<Page />)
    for (const customerId of ['C90002', 'C90003']) {
      vi.mocked(apiFetch).mockClear()
      await upload()
      fireEvent.click(screen.getByRole('button', { name: /^Submit to/ }))
      await waitFor(() => expect(screen.queryByText('invoice.pdf')).toBeNull())

      const calls = writes()
      expect(JSON.parse(String(calls[1][1]?.body))).toMatchObject({
        referenceNumber: 'BOL # test-bol - New Site Gen7',
      })
      expect(JSON.parse(String(calls[2][1]?.body))).toMatchObject({
        referenceNumber: expect.stringMatching(
          /^BW#\S+ BOL#test-bol-New Site Gen7$/,
        ),
        customer: { id: customerId },
      })
    }

    expect(hubFetch).toHaveBeenCalledTimes(2)
    expect(hubFetch).toHaveBeenLastCalledWith(
      'https://app.gen7fuel.com/api/locations/fuel-invoice-customers',
      {
        cache: 'no-store',
        headers: { Authorization: 'Bearer hub-test-token' },
      },
    )
  })

  it('rejects an unmapped Ship To before making any Sage requests', async () => {
    vi.mocked(extractFieldsFromRects).mockResolvedValue(
      fuelInvoice({ shipTo: 'Unmapped Gen7 123 Example Road' }),
    )
    hubFetch.mockResolvedValueOnce(
      hubMappings([{ shipToName: 'Unmapped Gen', customerId: 'C90001' }]),
    )
    render(<Page />)
    await upload()
    fireEvent.click(screen.getByRole('button', { name: /^Submit to/ }))
    await screen.findByText(
      'Unknown customer for Ship To: "Unmapped Gen7 123 Example Road"',
    )
    expect(apiFetch).not.toHaveBeenCalled()
  })

  it.each([
    [503, /Could not load fuel invoice customer mappings/],
    [401, /Desk could not access fuel invoice customer mappings/],
    [403, /Desk could not access fuel invoice customer mappings/],
  ])('blocks Sage writes when Hub returns %s', async (status, message) => {
    hubFetch.mockResolvedValueOnce(new Response(null, { status }))
    render(<Page />)
    await upload()
    fireEvent.click(screen.getByRole('button', { name: /^Submit to/ }))
    await screen.findByText(message)
    expect(apiFetch).not.toHaveBeenCalled()
  })

  it('blocks Sage writes when the strongest mapping is ambiguous', async () => {
    hubFetch.mockResolvedValueOnce(
      hubMappings([
        { shipToName: 'Freddies Gen7 LP', customerId: 'C90001' },
        { shipToName: 'freddies  gen7 lp', customerId: 'C90002' },
      ]),
    )
    render(<Page />)
    await upload()
    fireEvent.click(screen.getByRole('button', { name: /^Submit to/ }))
    await screen.findByText(/Multiple customer mappings for Ship To/)
    expect(apiFetch).not.toHaveBeenCalled()
  })
})

describe('fuel invoicing Litres switch', () => {
  it('is labelled and defaults off again after remounting', () => {
    const view = render(<Page />)
    const toggle = screen.getByRole('switch', {
      name: 'Include Litres in Sage AR invoice',
    })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(screen.getByText('Include Litres in Sage AR invoice'))
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    view.unmount()
    render(<Page />)
    expect(
      screen
        .getByRole('switch', { name: /Include Litres/ })
        .getAttribute('aria-checked'),
    ).toBe('false')
  })

  it.each([false, true])(
    'submits the selected mode (%s) and clears the file successfully',
    async (enabled) => {
      render(<Page />)
      if (enabled)
        fireEvent.click(screen.getByRole('switch', { name: /Include Litres/ }))
      await upload()
      fireEvent.click(screen.getByRole('button', { name: /^Submit to/ }))
      await waitFor(() => expect(screen.queryByText('invoice.pdf')).toBeNull())
      expect(writes()).toHaveLength(3)
      const calls = writes()
      expect(calls.map(([url]) => url)).toEqual([
        '/api/sage/attachment',
        '/api/sage/bill',
        '/api/sage/invoice',
      ])
      expect(String(calls[1][1]?.body)).not.toContain('nsp::FUEL_LITRES')
      const product = JSON.parse(String(calls[2][1]?.body)).lines[0]
      if (enabled) expect(product['nsp::FUEL_LITRES']).toBe(10000.125)
      else expect(product).not.toHaveProperty('nsp::FUEL_LITRES')
    },
  )

  it('validates before attachment, AP, or AR writes', async () => {
    vi.mocked(extractFieldsFromRects).mockResolvedValue(
      fuelInvoice({
        tableEntries: [fuelEntry({ qtyNet: '' })],
      }),
    )
    render(<Page />)
    fireEvent.click(screen.getByRole('switch', { name: /Include Litres/ }))
    await upload()
    fireEvent.click(screen.getByRole('button', { name: /^Submit to/ }))
    await screen.findByText(/Invalid Qty Delivered for Regular Gas/)
    expect(apiFetch).not.toHaveBeenCalled()
  })

  it('locks the switch while submitting', async () => {
    let finish!: (response: Response) => void
    vi.mocked(apiFetch).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    render(<Page />)
    await upload()
    fireEvent.click(screen.getByRole('button', { name: /^Submit to/ }))
    expect(
      screen.getByRole<HTMLButtonElement>('switch', { name: /Include Litres/ })
        .disabled,
    ).toBe(true)
    await waitFor(() => expect(apiFetch).toHaveBeenCalled())
    act(() =>
      finish({
        ok: false,
        status: 400,
        json: () => Promise.resolve({ message: 'Test failure' }),
      } as Response),
    )
    await waitFor(() =>
      expect(
        screen.getByRole<HTMLButtonElement>('switch', {
          name: /Include Litres/,
        }).disabled,
      ).toBe(false),
    )
  })
})

describe('fuel invoicing Intacct entity', () => {
  const posted = () =>
    vi
      .mocked(apiFetch)
      .mock.calls.filter(([path]) =>
        ['/api/sage/bill', '/api/sage/invoice'].includes(path),
      )
      .map(([, init]) => ({
        header: (init?.headers as Record<string, string>)['X-Sage-Entity'],
        locations: JSON.parse(String(init?.body)).lines.map(
          (line: { dimensions: { location: { id: string } } }) =>
            line.dimensions.location.id,
        ) as Array<string>,
      }))

  it.each([
    ['A210', null],
    ['T010', 'T010'],
  ])('posts the bill and invoice to %s', async (entity, choose) => {
    vi.mocked(extractFieldsFromRects).mockResolvedValue(
      fuelInvoice({ shipTo: 'Oliver Gen7 LP' }),
    )
    render(<Page />)
    if (choose)
      fireEvent.change(screen.getByLabelText('Post to'), {
        target: { value: choose },
      })
    await upload()
    fireEvent.click(screen.getByRole('button', { name: /^Submit to/ }))
    await screen.findByText(new RegExp(`Submitted to .*${entity}`))
    expect(posted()).toHaveLength(2)

    for (const request of posted()) {
      expect(request.header).toBe(entity)
      expect(new Set(request.locations)).toEqual(new Set([entity]))
    }
  })
})

describe('fuel invoicing new process switch', () => {
  const calls = writes
  const attachmentName = () =>
    JSON.parse(
      String(
        calls().find(([path]) => path === '/api/sage/attachment')?.[1]?.body,
      ),
    ).name as string

  it.each([
    [false, ['bill', 'invoice'], /^NSP Invoice - AP - /],
    [true, ['invoice'], /^Gen7 LP Invoice - AR - /],
  ])('with the switch at %s posts %j', async (on, objects, name) => {
    vi.mocked(extractFieldsFromRects).mockResolvedValue(
      fuelInvoice({ shipTo: 'Oliver Gen7 LP' }),
    )
    render(<Page />)
    if (on) fireEvent.click(screen.getByRole('switch', { name: /New process/ }))
    await upload()
    fireEvent.click(screen.getByRole('button', { name: /^Submit to/ }))
    await screen.findByText(/Submitted to/)

    expect(calls().map(([path]) => path)).toEqual(
      ['attachment', ...objects].map((object) => `/api/sage/${object}`),
    )
    expect(attachmentName()).toMatch(name)
  })
})

describe('fuel invoicing repeat check', () => {
  const reply = (body: object, ok = true) =>
    ({ ok, json: () => Promise.resolve(body) }) as Response

  async function submit(lookup: Response) {
    vi.mocked(extractFieldsFromRects).mockResolvedValue(
      fuelInvoice({ shipTo: 'Oliver Gen7 LP' }),
    )
    vi.mocked(apiFetch).mockImplementation((path) =>
      Promise.resolve(
        path.startsWith('/api/sage/invoice-lookup')
          ? lookup
          : reply({ 'ia::result': { key: 'test-key' } }),
      ),
    )
    render(<Page />)
    await upload()
    fireEvent.click(screen.getByRole('button', { name: /^Submit to/ }))
  }

  it.each([
    [
      reply({ invoice: { key: '1', invoiceNumber: 'A1', state: 'posted' } }),
      /Already in Intacct as invoice A1 \(posted\)/,
    ],
    [reply({}, false), /Could not check Intacct/],
  ])('writes nothing when the check fails', async (lookup, message) => {
    await submit(lookup)
    await screen.findByText(message)
    expect(apiFetch).toHaveBeenCalledTimes(1)
  })
})
