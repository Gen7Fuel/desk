import { beforeEach, describe, expect, it, vi } from 'vitest'
import { apiFetch } from '../api'
import { createInvoice, resolveInvoiceCustomer } from './sage-api'
import { deliveredLitres } from './litres'
import { fuelEntry, fuelInvoice } from './test-fixtures'

vi.mock('../api', () => ({ apiFetch: vi.fn() }))

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(apiFetch).mockResolvedValue({
    ok: true,
    json: () => Promise.resolve({ 'ia::result': { key: 'test-key' } }),
  } as Response)
})

function submittedBody() {
  return JSON.parse(String(vi.mocked(apiFetch).mock.calls[0][1]?.body))
}

describe('AR invoice Ship To mapping', () => {
  it('keeps the more specific legacy alias when the Hub match is shorter', () => {
    expect(
      resolveInvoiceCustomer('  freddies GEN7   lp 123 Example Road ', [
        { shipToName: 'Freddies Gen7', customerId: 'C90001' },
      ]),
    ).toEqual({ siteName: 'Freddies Gen7 LP', customerId: 'C00140' })
  })

  it.each(['Sioux Valley GasMart', 'Sioux Valley Gen7'])(
    'uses the Sioux Valley customer when Ship To starts with %s',
    async (name) => {
      const fields = fuelInvoice({
        shipTo: `${name} Corner of Hwy 1 and Provincial Trunk Hwy 21`,
      })

      await expect(
        createInvoice(fields, 'attachment', 'token', { includeLitres: true }),
      ).resolves.toBe('test-key')
      expect(submittedBody()).toMatchObject({
        attachment: { key: 'attachment' },
        customer: { id: 'C00368' },
        state: 'draft',
      })
    },
  )
})

describe('AR invoice Litres', () => {
  it('keeps the legacy payload by default and when explicitly off', async () => {
    const fields = fuelInvoice()
    await createInvoice(fields, 'attachment', 'token')
    const legacy = submittedBody()
    expect(
      legacy.lines.map((line: { txnAmount: string }) => line.txnAmount),
    ).toEqual(['12000.15', '100.00', '50.00', '110.00'])
    expect(JSON.stringify(legacy)).not.toContain('nsp::FUEL_LITRES')
    vi.mocked(apiFetch).mockClear()
    await createInvoice(fields, 'attachment', 'token', { includeLitres: false })
    expect(submittedBody()).toEqual(legacy)
  })

  it('adds numeric delivered litres only to product lines, preserving all other fields', async () => {
    const fields = fuelInvoice({
      tableEntries: [
        fuelEntry(),
        fuelEntry({
          product: 'D',
          description: 'Diesel',
          qtyNet: '2500.875',
          qtyGross: '3000',
        }),
      ],
    })
    await createInvoice(fields, 'attachment', 'token')
    const legacy = submittedBody()
    vi.mocked(apiFetch).mockClear()
    await createInvoice(fields, 'attachment', 'token', { includeLitres: true })
    const enabled = submittedBody()
    expect(enabled.lines[0]['nsp::FUEL_LITRES']).toBe(10000.125)
    expect(enabled.lines[3]['nsp::FUEL_LITRES']).toBe(2500.875)
    for (const index of [1, 2, 4, 5, 6]) {
      expect(enabled.lines[index]).not.toHaveProperty('nsp::FUEL_LITRES')
    }
    delete enabled.lines[0]['nsp::FUEL_LITRES']
    delete enabled.lines[3]['nsp::FUEL_LITRES']
    expect(enabled).toEqual(legacy)
  })

  it('allows legacy submissions even when delivered quantity is missing', async () => {
    await createInvoice(
      fuelInvoice({ tableEntries: [fuelEntry({ qtyNet: '' })] }),
      'a',
      't',
    )
    expect(apiFetch).toHaveBeenCalledOnce()
  })

  it.each([
    '',
    'abc',
    '12L',
    '1,23',
    '1.2.3',
    'NaN',
    'Infinity',
    '9'.repeat(400),
  ])(
    'rejects invalid delivered quantity %s without an API request',
    async (qtyNet) => {
      await expect(
        createInvoice(
          fuelInvoice({ tableEntries: [fuelEntry({ qtyNet })] }),
          'a',
          't',
          {
            includeLitres: true,
          },
        ),
      ).rejects.toThrow(/Invalid Qty Delivered for Regular Gas/)
      expect(apiFetch).not.toHaveBeenCalled()
    },
  )

  it('rejects an enabled invoice without any products', async () => {
    await expect(
      createInvoice(fuelInvoice({ tableEntries: [] }), 'a', 't', {
        includeLitres: true,
      }),
    ).rejects.toThrow(/No fuel products/)
    expect(apiFetch).not.toHaveBeenCalled()
  })

  it('accepts zero and does not round fractional quantities', () => {
    expect(deliveredLitres(fuelEntry({ qtyNet: '0' }))).toBe(0)
    expect(deliveredLitres(fuelEntry({ qtyNet: ' 12,345.6789 ' }))).toBe(
      12345.6789,
    )
  })
})

describe('AR invoice number', () => {
  const sent = async (entityId: 'A210' | 'T010') => {
    vi.mocked(apiFetch).mockClear()
    await createInvoice(
      fuelInvoice({ shipTo: 'Oliver Gen7 LP', invoiceNumber: '5490' }),
      'attachment',
      'token',
      { entityId },
    )
    return JSON.parse(String(vi.mocked(apiFetch).mock.calls[0][1]?.body))
  }

  it('is sent to the test entity, which does not number invoices', async () => {
    expect((await sent('T010')).invoiceNumber).toMatch(/^TEST-5490-\w+$/)
  })

  it('is left to Intacct in production', async () => {
    expect(await sent('A210')).not.toHaveProperty('invoiceNumber')
  })
})

describe('AR invoice reference', () => {
  it('starts with the BookWorks number so the entry can be found', async () => {
    vi.mocked(apiFetch).mockClear()
    await createInvoice(
      fuelInvoice({
        shipTo: 'Oliver Gen7 LP',
        invoiceNumber: '5490',
        manifest: '700805',
      }),
      'attachment',
      'token',
    )
    const body = JSON.parse(String(vi.mocked(apiFetch).mock.calls[0][1]?.body))
    expect(body.referenceNumber).toBe('BW#5490 BOL#700805-Oliver Gen7 LP')
    expect(body.description).toBe(body.referenceNumber)
    expect(body.lines.at(-1).memo).toBe(
      'Total Freight Charges on BOL#700805-Oliver Gen7 LP',
    )
  })
})

describe('AR invoice reference in the new process', () => {
  it('is only the BookWorks number, with the BOL kept in the description', async () => {
    vi.mocked(apiFetch).mockClear()
    await createInvoice(
      fuelInvoice({
        shipTo: 'Oliver Gen7 LP',
        invoiceNumber: '5517',
        manifest: '128473',
      }),
      'attachment',
      'token',
      { newProcess: true },
    )
    const body = JSON.parse(String(vi.mocked(apiFetch).mock.calls[0][1]?.body))
    expect(body.referenceNumber).toBe('BW#5517')
    expect(body.description).toBe('BW#5517 BOL#128473-Oliver Gen7 LP')
  })
})
