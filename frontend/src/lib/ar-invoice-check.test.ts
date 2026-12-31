import { beforeEach, describe, expect, it, vi } from 'vitest'
import { apiFetch } from './api'
import { assertWeekNotInvoiced } from './ar-invoice-check'

vi.mock('./api', () => ({ apiFetch: vi.fn() }))

const check = () =>
  assertWeekNotInvoiced({
    sageToken: 't',
    customerId: 'C1',
    weekStartDate: '2026-12-28',
    referenceContains: 'charges on account',
  })
const reply = (body: object, ok = true) =>
  vi.mocked(apiFetch).mockResolvedValue({
    ok,
    json: () => Promise.resolve(body),
  } as Response)

beforeEach(() => vi.clearAllMocks())

describe('assertWeekNotInvoiced', () => {
  it('searches the whole Monday to Sunday week', async () => {
    reply({ invoice: null })
    await check()
    const url = new URL(vi.mocked(apiFetch).mock.calls[0][0], 'https://x')
    expect(url.searchParams.get('from')).toBe('2026-12-28')
    expect(url.searchParams.get('to')).toBe('2027-01-03')
  })

  it('stops when an invoice exists', async () => {
    reply({ invoice: { key: '9', invoiceNumber: 'A9', state: 'draft' } })
    await expect(check()).rejects.toThrow('already has invoice A9 (draft)')
  })

  it('stops when Intacct cannot be asked', async () => {
    reply({}, false)
    await expect(check()).rejects.toThrow('Could not check Intacct')
  })
})
